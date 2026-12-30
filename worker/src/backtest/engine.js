// Backtest engine: walks a real historical candle series bar-by-bar through
// a strategy's existing evaluate() AND-gate (worker/src/strategies/ —
// reused as-is, not duplicated), simulates trade entries/exits against the
// appropriate cost model, and aggregates performance metrics into a new
// backtest_runs row.
//
// Only strategies with a real indicator adapter (see ./adapters.js) can run
// — see that file's comment for why the others aren't backtestable here.
import { getStrategy } from '../strategies/index.js';
import { getAdapter, PARTIAL_ADAPTERS, ADAPTER_WARMUP_BARS, checkAdapterConstraint } from './adapters.js';
import { fetchHistoricalCandles, assetClassFor, REAL_OHLC_STRATEGY_IDS, cryptoOhlcTimeframeForRange } from './candles.js';
import { resolveWindow } from './window.js';
import { computeMetrics } from './metrics.js';
import { computeSessionBreakdown } from './sessions.js';
import { atr as computeAtr } from './indicators.js';
import { halfSpreadPrice as oandaHalfSpread } from '../simulation/oanda-costs.js';
import { halfSpreadPrice as cryptoHalfSpread, takerFee as cryptoTakerFee } from '../simulation/crypto-costs.js';

// Sized for EMA200, which has no value before 200 bars. Default warmup for every adapter except the ones in
// ADAPTER_WARMUP_BARS (adapters.js) — those are sourced from /ohlc's much
// shorter real-candle series (see candles.js's fetchCryptoRealOhlcCandles)
// and would otherwise permanently fail insufficient_candle_history however
// long a window is requested.
const WARMUP_BARS = 200;

function nowSql() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

// Converts a candle's epoch-ms timestamp to the same naive-UTC
// 'YYYY-MM-DD HH:MM:SS' string shape nowSql() produces (see this file's
// backtest_trades INSERT for why).
function nowSqlFrom(epochMs) {
  return new Date(epochMs).toISOString().replace('T', ' ').slice(0, 19);
}

function makeId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function entryCost(symbol, assetClass, rawPrice, direction) {
  if (assetClass === 'crypto') {
    const half = cryptoHalfSpread(symbol, rawPrice);
    return direction === 'long' ? rawPrice + half : rawPrice - half;
  }
  const half = oandaHalfSpread(symbol);
  return direction === 'long' ? rawPrice + half : rawPrice - half;
}

function exitCost(symbol, assetClass, rawPrice, direction) {
  // Closing crosses the spread the other way — mirrors
  // simulation/execution-engine.js's checkOpenSimulatedTrades.
  if (assetClass === 'crypto') {
    const half = cryptoHalfSpread(symbol, rawPrice);
    return direction === 'long' ? rawPrice - half : rawPrice + half;
  }
  const half = oandaHalfSpread(symbol);
  return direction === 'long' ? rawPrice - half : rawPrice + half;
}

function initialFixedExit(entry, direction, exit) {
  const slDistance = entry * (exit.slPct / 100);
  const sl = direction === 'long' ? entry - slDistance : entry + slDistance;
  const tp = direction === 'long' ? entry + slDistance * exit.tp2RMultiple : entry - slDistance * exit.tp2RMultiple;
  return { sl, tp };
}

function initialSignalOrSltpExit(entry, direction, exit) {
  // Independent SL%/TP% (not an R-multiple of each other, unlike
  // initialFixedExit) — matches v2/v3's Pine source, where
  // v2stoploss_level/v2takeprofit_level are each their own flat percentage
  // off strategy.position_avg_price.
  const slDistance = entry * (exit.slPct / 100);
  const tpDistance = entry * (exit.tpPct / 100);
  const sl = direction === 'long' ? entry - slDistance : entry + slDistance;
  const tp = direction === 'long' ? entry + tpDistance : entry - tpDistance;
  return { sl, tp };
}

function initialTrailingExit(entry, direction, exit, atrValue) {
  const rDistance = (atrValue || entry * 0.01) * exit.trailing.atrMult;
  const sl = direction === 'long' ? entry - rDistance : entry + rDistance;
  const tp = direction === 'long' ? entry + rDistance * exit.tp2RMultiple : entry - rDistance * exit.tp2RMultiple;
  return { sl, tp, rDistance };
}

const VOLUME = { BTCUSDT: 0.1, ETHUSDT: 1.0, SOLUSDT: 10, EURUSD: 1000, SPX500: 1, NAS100: 1 };

export async function runBacktest({ strategyId, symbol, start, end }, env) {
  const strategy = getStrategy(strategyId);
  if (!strategy) return { error: 'unknown_strategy', strategyId };

  const adapter = getAdapter(strategyId);
  if (!adapter) {
    return {
      error: 'no_indicator_adapter',
      strategyId,
      message:
        'This strategy needs data or structure this backtest engine cannot derive: 5-minute candles, tick data, or AI-derived factors. See adapters.js\'s header comment for the exact reason per strategy.',
    };
  }

  const upperSymbol = String(symbol ?? '').toUpperCase();
  const window = resolveWindow(upperSymbol, start, end);
  if (window.error) return { error: window.error };

  const assetClass = assetClassFor(upperSymbol);
  const isRealOhlcStrategy = REAL_OHLC_STRATEGY_IDS.has(strategyId);
  const warmupBars = ADAPTER_WARMUP_BARS[strategyId] ?? WARMUP_BARS;

  // EMA200 (the slowest indicator any /market_chart-backed adapter uses)
  // needs ~200 bars of history before it produces a value — fetch extra
  // lookback padding before the requested window purely for warmup, but
  // only ever open trades on candles inside the actual requested
  // [start, end]. Padding is generous on purpose (indicator warmup days,
  // not trading days) — crypto candles here are CoinGecko's daily
  // /market_chart series (see candles.js), so 220 padding days ≈220 extra
  // daily bars.
  //
  // The /ohlc-backed strategies (isRealOhlcStrategy) skip this entirely:
  // /ohlc has no "extra days before window.start" concept to fetch (it's
  // always "last N days from now" — see candles.js's
  // fetchCryptoRealOhlcCandles), and their warmup (tens of bars, not
  // hundreds — see ADAPTER_WARMUP_BARS) is small enough to just consume the
  // window's own leading bars instead of needing dedicated padding.
  const paddingDays = isRealOhlcStrategy ? 0 : assetClass === 'crypto' ? 220 : 300;
  let fetchStart = new Date(window.start.getTime() - paddingDays * 86_400_000);

  // CoinGecko's free public API caps historical data at 365 days back
  // regardless of the asset's actual launch date (confirmed: requesting
  // further back 401s with error_code 10012, "exceeds the allowed time
  // range... upgrade to a paid plan"). Clamp the fetch (and, if needed, the
  // trading window itself) to that boundary rather than failing outright —
  // same "clamp and flag" pattern as the per-asset minStartDate below.
  let apiLimited = false;
  if (assetClass === 'crypto') {
    const apiLimitStart = new Date(Date.now() - 365 * 86_400_000);
    if (fetchStart < apiLimitStart) {
      fetchStart = apiLimitStart;
      apiLimited = true;
    }
    if (window.start < apiLimitStart) {
      window.start = apiLimitStart;
      apiLimited = true;
    }
  }

  // Refuse locked asset-class / resolution combinations up front (no API
  // call spent). The real-OHLC crypto interval is fully determined by the
  // fetch range, so it can be predicted exactly; the post-fetch check below
  // re-verifies it against what actually came back.
  const preTimeframe = assetClass === 'crypto' && isRealOhlcStrategy ? cryptoOhlcTimeframeForRange(fetchStart, window.end) : null;
  const preGate = checkAdapterConstraint(strategyId, assetClass, preTimeframe);
  if (preGate) return { ...preGate, strategyId };

  let candles;
  let candleTimeframe;
  try {
    ({ candles, timeframe: candleTimeframe } = await fetchHistoricalCandles(upperSymbol, fetchStart, window.end, env, strategyId));
  } catch (err) {
    return { error: 'candle_fetch_failed', message: err.message };
  }

  const postGate = checkAdapterConstraint(strategyId, assetClass, candleTimeframe);
  if (postGate) return { ...postGate, strategyId };

  if (candles.length < warmupBars) {
    return {
      error: 'insufficient_candle_history',
      message: `Need at least ${warmupBars} candles (including warmup lookback) for indicator warmup, got ${candles.length}. Try a longer window.`,
      candleCount: candles.length,
    };
  }

  // Per-strategy configurable thresholds, read from strategy_settings.
  // params_json (see worker/schema.sql, routes/api.js's putStrategySettings)
  // and passed as an adapter's optional 2nd argument — every existing
  // adapter builder only declares (candles) in its signature, so this extra
  // argument is a silent no-op for all of them (purely additive). Only
  // ict_sweep_mss/_sl currently reads it (backtest/ictSweepMssAdapter.js).
  let adapterSettings = {};
  try {
    const settingsRow = await env.DB.prepare('SELECT params_json FROM strategy_settings WHERE strategy_id = ?')
      .bind(strategyId)
      .first();
    if (settingsRow?.params_json) adapterSettings = JSON.parse(settingsRow.params_json);
  } catch {
    // No row, no column (pre-migration D1), or bad JSON — every adapter
    // falls back to its own built-in defaults when settings are empty.
  }

  // An adapter is normally just signalAt(i, direction) (legacy shape, used
  // by every fixed/trailing-SL strategy). A strategy that opts into
  // signal-based exits (see exit.mode === 'signal' below) instead returns
  // { signalAt, closeSignalAt } — closeSignalAt(i) tells the engine "close
  // the open position on this bar", independent of any SL/TP. Purely
  // additive: every existing adapter still returns a bare function and never
  // touches this path. trailAnchorAt (also optional) is read only by
  // exit.mode:'levels_trailing' below.
  const built = adapter(candles, adapterSettings);
  const signalAt = typeof built === 'function' ? built : built.signalAt;
  const closeSignalAt = typeof built === 'function' ? null : built.closeSignalAt ?? null;
  const trailAnchorAt = typeof built === 'function' ? null : built.trailAnchorAt ?? null;
  const atrSeries = strategy.exit.mode === 'trailing' ? computeAtr(candles, strategy.exit.trailing.atrLen) : null;
  const volume = VOLUME[upperSymbol] ?? 1;
  const windowStartMs = window.start.getTime();

  const trades = [];
  let open = null; // { direction, entry, sl, tp, openIndex }

  for (let i = warmupBars; i < candles.length; i++) {
    const candle = candles[i];

    if (open && strategy.exit.mode === 'signal') {
      // Signal-only exit mode: no SL/TP
      // at all — the ONLY way out is the adapter's close signal firing.
      // pyramiding=0 semantics fall out for free here: while `open` is
      // truthy this loop iteration never reaches the entry-signal block
      // below, so a Buy signal firing again mid-position is simply ignored,
      // matching strategy.entry() against an already-open position ID in
      // Pine.
      if (closeSignalAt && closeSignalAt(i, open.direction)) {
        const rawExit = candle.close;
        const fillExit = exitCost(upperSymbol, assetClass, rawExit, open.direction);
        let pnl = (open.direction === 'long' ? fillExit - open.entryFill : open.entryFill - fillExit) * volume;
        if (assetClass === 'crypto') {
          pnl -= cryptoTakerFee(upperSymbol, open.entryFill * volume) + cryptoTakerFee(upperSymbol, fillExit * volume);
        }
        trades.push({ ...open, exitFill: fillExit, exitIndex: i, reason: 'signal', pnl });
        open = null;
      }
      continue;
    }

    if (open && strategy.exit.mode === 'signal_or_sltp') {
      // Racing exit mode: a standing
      // fixed SL/TP bracket runs in parallel with the signal close on every
      // bar a position is open — in Pine, strategy.exit()'s stop/limit is a
      // broker-emulator order checked against the bar's actual intrabar
      // high/low, while strategy.close() on the signal fires at bar close.
      // Convention (reused from the existing fixed/trailing block below,
      // kept for consistency across every exit mode in this engine):
      //   1. Intrabar SL/TP is checked first — it would have already filled
      //      before the bar closes and the signal could be evaluated.
      //   2. If both SL and TP would hit on the same bar (gap/wide-range
      //      bar), SL wins — same tie-break the fixed/trailing block below
      //      already uses (`hitSl ? open.sl : open.tp`).
      //   3. Only if neither SL nor TP hit intrabar is the close-signal
      //      (evaluated at bar close) checked.
      const hitSl = open.direction === 'long' ? candle.low <= open.sl : candle.high >= open.sl;
      const hitTp = open.direction === 'long' ? candle.high >= open.tp : candle.low <= open.tp;
      const signalClose = !hitSl && !hitTp && closeSignalAt && closeSignalAt(i, open.direction);

      if (hitSl || hitTp || signalClose) {
        const rawExit = hitSl ? open.sl : hitTp ? open.tp : candle.close;
        const fillExit = exitCost(upperSymbol, assetClass, rawExit, open.direction);
        let pnl = (open.direction === 'long' ? fillExit - open.entryFill : open.entryFill - fillExit) * volume;
        if (assetClass === 'crypto') {
          pnl -= cryptoTakerFee(upperSymbol, open.entryFill * volume) + cryptoTakerFee(upperSymbol, fillExit * volume);
        }
        trades.push({ ...open, exitFill: fillExit, exitIndex: i, reason: hitSl ? 'sl' : hitTp ? 'tp' : 'signal', pnl });
        open = null;
      }
      continue;
    }

    if (open && strategy.exit.mode === 'levels_trailing') {
      // ict_sweep_mss_sl (rule 10): once price has moved 1R in the trade's
      // favor, move SL to breakeven (entry), then ratchet it forward under
      // every newly-confirmed swing low (long) / over every newly-confirmed
      // swing high (short) — never loosening. TP stays the structure-derived
      // level from entry (same "trailing variant keeps the fixed TP as an
      // emergency cap" convention documented in strategies/shared.js).
      const hitSl = open.direction === 'long' ? candle.low <= open.sl : candle.high >= open.sl;
      const hitTp = open.direction === 'long' ? candle.high >= open.tp : candle.low <= open.tp;

      if (!hitSl && !hitTp) {
        const riskDistance = Math.abs(open.entryFill - open.initialSl);
        const favorable = open.direction === 'long' ? candle.close - open.entryFill : open.entryFill - candle.close;
        if (riskDistance > 0 && favorable >= riskDistance) {
          open.sl = open.direction === 'long' ? Math.max(open.sl, open.entryFill) : Math.min(open.sl, open.entryFill);
        }
        if (trailAnchorAt) {
          const anchor = trailAnchorAt(i, open.direction);
          if (Number.isFinite(anchor)) {
            open.sl = open.direction === 'long' ? Math.max(open.sl, anchor) : Math.min(open.sl, anchor);
          }
        }
      }

      if (hitSl || hitTp) {
        const rawExit = hitSl ? open.sl : open.tp;
        const fillExit = exitCost(upperSymbol, assetClass, rawExit, open.direction);
        let pnl = (open.direction === 'long' ? fillExit - open.entryFill : open.entryFill - fillExit) * volume;
        if (assetClass === 'crypto') {
          pnl -= cryptoTakerFee(upperSymbol, open.entryFill * volume) + cryptoTakerFee(upperSymbol, fillExit * volume);
        }
        trades.push({ ...open, exitFill: fillExit, exitIndex: i, reason: hitSl ? 'sl' : 'tp', pnl });
        open = null;
      }
      continue;
    }

    if (open) {
      const hitSl = open.direction === 'long' ? candle.low <= open.sl : candle.high >= open.sl;
      const hitTp = open.direction === 'long' ? candle.high >= open.tp : candle.low <= open.tp;

      // Trail the stop (never loosens) before checking exits, mirroring a
      // trailing-SL variant's forward behavior.
      if (atrSeries && Number.isFinite(atrSeries[i])) {
        const trailDistance = atrSeries[i] * strategy.exit.trailing.atrMult;
        if (open.direction === 'long') open.sl = Math.max(open.sl, candle.close - trailDistance);
        else open.sl = Math.min(open.sl, candle.close + trailDistance);
      }

      if (hitSl || hitTp) {
        const rawExit = hitSl ? open.sl : open.tp;
        const fillExit = exitCost(upperSymbol, assetClass, rawExit, open.direction);
        let pnl = (open.direction === 'long' ? fillExit - open.entryFill : open.entryFill - fillExit) * volume;
        if (assetClass === 'crypto') {
          pnl -= cryptoTakerFee(upperSymbol, open.entryFill * volume) + cryptoTakerFee(upperSymbol, fillExit * volume);
        }
        trades.push({ ...open, exitFill: fillExit, exitIndex: i, reason: hitSl ? 'sl' : 'tp', pnl });
        open = null;
      }
      continue;
    }

    if (candle.timestamp < windowStartMs) continue; // still in warmup-only padding, no trading yet

    for (const direction of ['long', 'short']) {
      const signal = signalAt(i, direction);
      if (!signal) continue;
      const result = strategy.evaluate(signal);
      // Backtesting is unaffected by the 2026-09-25 live-webhook decision
      // (strategies/shared.js's header comment) — a simulated candle series
      // has no Pine-side gate to trust, so the backtest engine still needs a
      // strict pass/fail here. `legacyPassed` is exactly the old `passed`
      // (hard AND, missing counts as failing), just renamed to make clear
      // routes/webhook.js no longer reads it that way.
      if (!result.legacyPassed) continue;

      // ict_sweep_mss/_sl (exit.mode 'levels'/'levels_trailing'): entry fills
      // at the adapter's own structure-derived limit price (the FVG
      // retracement level) rather than this bar's close — the signal only
      // ever fires on the bar price actually traded through that level (see
      // ictSweepMssAdapter.js's fill scan), so entryPrice is a real,
      // already-validated intrabar price, not a synthetic one.
      const isLevelsMode = strategy.exit.mode === 'levels' || strategy.exit.mode === 'levels_trailing';
      const rawEntry = isLevelsMode && Number.isFinite(signal.entryPrice) ? signal.entryPrice : candle.close;
      const entryFill = entryCost(upperSymbol, assetClass, rawEntry, direction);
      const { sl, tp } =
        strategy.exit.mode === 'signal'
          ? { sl: null, tp: null } // no SL/TP at all — see the signal-only exit block above
          : strategy.exit.mode === 'signal_or_sltp'
          ? initialSignalOrSltpExit(entryFill, direction, strategy.exit)
          : strategy.exit.mode === 'trailing'
          ? initialTrailingExit(entryFill, direction, strategy.exit, atrSeries[i])
          : isLevelsMode
          ? { sl: signal.slPrice, tp: signal.tpPrice }
          : initialFixedExit(entryFill, direction, strategy.exit);

      open = { direction, entryFill, sl, tp, openIndex: i, initialSl: sl };

      // Limit entries fill intrabar, so the same bar can still run on to the
      // stop. (Every other mode enters at the bar's close — nothing left to hit.)
      const stoppedOnEntryBar = isLevelsMode && (direction === 'long' ? candle.low <= sl : candle.high >= sl);
      if (stoppedOnEntryBar) {
        const fillExit = exitCost(upperSymbol, assetClass, sl, direction);
        let pnl = (direction === 'long' ? fillExit - entryFill : entryFill - fillExit) * volume;
        if (assetClass === 'crypto') {
          pnl -= cryptoTakerFee(upperSymbol, entryFill * volume) + cryptoTakerFee(upperSymbol, fillExit * volume);
        }
        trades.push({ ...open, exitFill: fillExit, exitIndex: i, reason: 'sl', pnl });
        open = null;
      }
      break;
    }
  }

  if (open) {
    const last = candles[candles.length - 1];
    const fillExit = exitCost(upperSymbol, assetClass, last.close, open.direction);
    let pnl = (open.direction === 'long' ? fillExit - open.entryFill : open.entryFill - fillExit) * volume;
    if (assetClass === 'crypto') {
      pnl -= cryptoTakerFee(upperSymbol, open.entryFill * volume) + cryptoTakerFee(upperSymbol, fillExit * volume);
    }
    trades.push({ ...open, exitFill: fillExit, exitIndex: candles.length - 1, reason: 'period_end', pnl });
  }

  const metrics = computeMetrics(trades);
  // Tag each trade by its entry (open) timestamp — same convention as the
  // trades[] shape returned below (openedAt = candles[openIndex].timestamp).
  const sessionBreakdown = computeSessionBreakdown(
    trades.map((t) => ({ openedAt: candles[t.openIndex]?.timestamp, pnl: t.pnl }))
  );

  const id = makeId('bt');
  const createdAt = nowSql();
  const timeframeStart = window.start.toISOString().slice(0, 10);
  const timeframeEnd = window.end.toISOString().slice(0, 10);

  await env.DB.prepare(
    `INSERT INTO backtest_runs (id, strategy_id, symbol, timeframe_start, timeframe_end, sharpe, sortino, max_drawdown, profit_factor, out_of_sample_deviation, win_rate, trade_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
  )
    .bind(
      id,
      strategyId,
      upperSymbol,
      timeframeStart,
      timeframeEnd,
      metrics.sharpe,
      metrics.sortino,
      metrics.maxDrawdown,
      metrics.profitFactor,
      metrics.winRate,
      metrics.tradeCount,
      createdAt
    )
    .run();

  for (const bucket of Object.values(sessionBreakdown)) {
    await env.DB.prepare(
      `INSERT INTO backtest_session_breakdown (backtest_run_id, session, trade_count, win_rate, net_pnl)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(id, bucket.session, bucket.trades, bucket.winRate, bucket.netPnl)
      .run();
  }

  // Individual simulated trades (see schema.sql's backtest_trades comment) —
  // what lets /stats/strategies compute exact per-strategy expectancy/
  // realized-RR/wins-losses-breakeven for the "Backtest" source from real
  // numbers, instead of only the aggregate metrics INSERTed above. One
  // batch() call rather than N sequential awaited inserts — a single run can
  // produce hundreds of trades over a long window.
  if (trades.length > 0) {
    const tradeInsert = env.DB.prepare(
      `INSERT INTO backtest_trades (id, backtest_run_id, strategy_id, symbol, direction, entry, sl, tp, exit_price, pnl, reason, timeframe, opened_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    await env.DB.batch(
      trades.map((t) =>
        tradeInsert.bind(
          makeId('btt'),
          id,
          strategyId,
          upperSymbol,
          t.direction,
          t.entryFill,
          t.sl,
          t.tp,
          t.exitFill,
          t.pnl,
          t.reason,
          // The interval fetchHistoricalCandles actually used for this run
          // (see candles.js) — always known, never NULL for a new run.
          candleTimeframe,
          // candles[].timestamp is epoch ms (CoinGecko/Twelve Data's raw
          // format — see candles.js), not the 'YYYY-MM-DD HH:MM:SS' string
          // every other table's timestamps use. Convert here so
          // backtest_trades stays directly comparable (plain string >=/<)
          // against berlinDay.js's range helpers, same as trades/activity_log.
          nowSqlFrom(candles[t.openIndex]?.timestamp),
          nowSqlFrom(candles[t.exitIndex]?.timestamp)
        )
      )
    );
  }

  const run = await env.DB.prepare('SELECT * FROM backtest_runs WHERE id = ?').bind(id).first();

  return {
    run,
    sessionBreakdown,
    window: {
      start: timeframeStart,
      end: timeframeEnd,
      clamped: window.clamped || apiLimited,
      minStartDate: window.minStartDate,
      apiLimited, // true if clamped specifically by CoinGecko's 365-day free-tier cap, not the asset's minStartDate
    },
    candleCount: candles.length,
    candleTimeframe,
    partialAdapter: PARTIAL_ADAPTERS[strategyId] ?? null,
    metrics,
    trades: trades.map((t) => ({
      direction: t.direction,
      entry: t.entryFill,
      exit: t.exitFill,
      sl: t.sl,
      tp: t.tp,
      reason: t.reason,
      pnl: t.pnl,
      timeframe: candleTimeframe,
      openedAt: candles[t.openIndex]?.timestamp,
      closedAt: candles[t.exitIndex]?.timestamp,
    })),
  };
}
