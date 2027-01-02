// Forward tests: the ICT strategies trade on paper, on live 15m candles,
// without TradingView. Once per closed 15m bar and symbol the same adapters
// the backtest uses (../backtest/adapters.js) look for an entry on that bar;
// a hit becomes a normal demo trade (source 'binance_testnet', no broker
// order), passes the same risk rules as a webhook signal, and is closed by
// ../cron/checkOpenTrades.js.
//
// Size comes from the risk per trade (../risk/positionSize.js), fees and spread
// are charged when the trade closes (../simulation/tradeCosts.js).
//
// Not covered: orderflow_setup1 (needs tick data, switched off after its
// backtest) and ict_mtf_discretionary (AI-driven, never opens trades).
import { ADAPTERS, ADAPTER_WARMUP_BARS } from '../backtest/adapters.js';
import { initialFixedExit, initialTrailingExit, loadAdapterSettings } from '../backtest/engine.js';
import { atr as computeAtr } from '../backtest/indicators.js';
import { fromSql, toSql } from '../cron/checkOpenTrades.js';
import { MARKET_SYMBOLS, MINUTE_MS, fetchRecent15m, marketSymbol } from '../market/exchangeCandles.js';
import { getDemoAccountUsd, positionSize } from '../risk/positionSize.js';
import { checkRiskRules, checkSessionFilter, describeRiskRejection } from '../risk/riskEngine.js';
import { closeResult } from '../simulation/tradeCosts.js';
import { getStrategy } from '../strategies/index.js';

const BAR_MS = 15 * MINUTE_MS;
// The bar has to be finished at the exchange before it is evaluated; the cron
// runs every 2 minutes, so this costs at most one run.
const BAR_SETTLE_MS = 20_000;

// Variants of one strategy share a signal, a risk decision and a
// position_group_id — same rule as the webhook's base + "(SL)" pair.
const GROUPS = [
  ['crypto_ict_smc', 'crypto_ict_smc_sl'],
  ['ict_sweep_mss', 'ict_sweep_mss_sl'],
];

const stateKey = (symbol) => `forward_last_bar_${symbol}`;

/** Last evaluated 15m bar per symbol (its close, UTC) — served by GET /health. */
export async function getForwardStatus(env) {
  const { results } = await env.DB.prepare(`SELECT key, value FROM app_settings WHERE key LIKE 'forward_last_bar_%'`).all();
  const byKey = new Map(results.map((r) => [r.key, r.value]));
  return Object.fromEntries(MARKET_SYMBOLS.map((s) => [s, byKey.get(stateKey(s)) ?? null]));
}

async function log(env, id, message, timestamp, tradeId = null) {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO activity_log (id, source, message, timestamp, related_trade_id) VALUES (?, 'system', ?, ?, ?)`
  )
    .bind(id, message, timestamp, tradeId)
    .run();
}

function buildAdapter(strategyId, candles, settings) {
  const built = ADAPTERS[strategyId](candles, settings);
  return typeof built === 'function' ? { signalAt: built, trailAnchorAt: null } : built;
}

// Moves the stop of open trailing trades, same rules as the backtest: only
// ever tighter, effective from the next bar on.
async function trailStops(env, openTrades, adapterFor, candles, atrFor) {
  const i = candles.length - 1;
  const barOpen = candles[i].timestamp;
  const barClose = barOpen + BAR_MS;
  for (const trade of openTrades) {
    const strategy = getStrategy(trade.strategy_id);
    const mode = strategy?.exit.mode;
    if (mode !== 'trailing' && mode !== 'levels_trailing') continue;
    if (fromSql(trade.opened_at) > barOpen) continue; // not open for the whole bar
    // The old stop still has to be checked against this bar first.
    if (!trade.checked_until || fromSql(trade.checked_until) < barClose) continue;

    const dir = trade.direction === 'long' ? 1 : -1;
    const close = candles[i].close;
    const levels = [];
    if (mode === 'trailing') {
      const { atrLen, atrMult } = strategy.exit.trailing;
      levels.push(close - dir * atrFor(atrLen)[i] * atrMult);
    } else {
      const risk = Math.abs(trade.entry - trade.sl);
      if (risk > 0 && dir * (close - trade.entry) >= risk) levels.push(trade.entry);
      const anchor = (await adapterFor(trade.strategy_id)).trailAnchorAt?.(i, trade.direction);
      if (anchor != null) levels.push(anchor);
    }
    const current = trade.current_sl ?? trade.sl;
    const next = levels.filter(Number.isFinite).reduce((a, b) => (dir > 0 ? Math.max(a, b) : Math.min(a, b)), current);
    if (next !== current) {
      await env.DB.prepare(`UPDATE trades SET current_sl = ? WHERE id = ? AND status = 'open'`).bind(next, trade.id).run();
    }
  }
}

function findEntry(strategy, adapter, candles, atrFor) {
  const i = candles.length - 1;
  const bar = candles[i];
  for (const direction of ['long', 'short']) {
    const signal = adapter.signalAt(i, direction);
    if (!signal) continue;
    const factors = strategy.evaluate(signal);
    if (!factors.legacyPassed) continue;

    const isLevels = strategy.exit.mode === 'levels' || strategy.exit.mode === 'levels_trailing';
    const entry = isLevels ? signal.entryPrice : bar.close;
    const { sl, tp } = isLevels
      ? { sl: signal.slPrice, tp: signal.tpPrice }
      : strategy.exit.mode === 'trailing'
      ? initialTrailingExit(entry, direction, strategy.exit, atrFor(strategy.exit.trailing.atrLen)[i])
      : initialFixedExit(entry, direction, strategy.exit);
    if (![entry, sl, tp].every(Number.isFinite)) continue;

    // A limit entry fills inside the bar, which can still run on to the stop
    // (engine.js's stoppedOnEntryBar).
    const stopped = isLevels && (direction === 'long' ? bar.low <= sl : bar.high >= sl);
    return { direction, entry, sl, tp, stopped, factors };
  }
  return null;
}

async function openTrade(env, { strategy, symbol, entry: e, riskPct, volume, barClose, groupId }) {
  // Ids follow from strategy, symbol and bar: a repeated run can't open twice.
  const suffix = `fwd-${strategy.key}-${symbol}-${barClose}`;
  const at = toSql(barClose);
  const exitMode = strategy.exit.mode === 'trailing' || strategy.exit.mode === 'levels_trailing' ? 'trailing' : 'fixed';
  const factorState = JSON.stringify({ ...e.factors, origin: 'forward_test' });
  const source = 'binance_testnet';
  const result = e.stopped ? closeResult({ ...e, symbol, source, volume }, e.sl) : null;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO signals (id, strategy_id, symbol, timestamp, score, factor_state, status, exit_mode, created_at)
       VALUES (?, ?, ?, ?, 1, ?, 'converted', ?, ?)`
    ).bind(`sig-${suffix}`, strategy.key, symbol, at, factorState, exitMode, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO trades (id, signal_id, symbol, direction, entry, sl, tp, volume, source, status, pnl, exit_price, costs, exit_mode, timeframe, factor_state, position_group_id, risk_per_trade_pct, checked_until, opened_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '15m', ?, ?, ?, ?, ?, ?)`
    ).bind(
      `trd-${suffix}`, `sig-${suffix}`, symbol, e.direction, e.entry, e.sl, e.tp, volume, source,
      e.stopped ? 'closed' : 'open', result?.pnl ?? null, result?.exitPrice ?? null, result?.costs ?? null, exitMode, factorState, groupId, riskPct, at, at, e.stopped ? at : null
    ),
  ]);
  await log(
    env,
    `log-${suffix}`,
    `Forward-Test ${strategy.label} ${symbol}: ${e.direction.toUpperCase()} @ ${e.entry} (SL ${e.sl}, TP ${e.tp})${e.stopped ? ', in derselben Kerze ausgestoppt' : ''}`,
    at,
    `trd-${suffix}`
  );
  return `trd-${suffix}`;
}

async function runSymbol(env, symbol, now) {
  const { candles } = await fetchRecent15m(symbol, now);
  const barClose = candles.at(-1).timestamp + BAR_MS;
  const state = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(stateKey(symbol)).first();
  if (state && fromSql(state.value) >= barClose) return []; // exchange has no newer bar yet

  // Each adapter pass and indicator runs at most once per symbol.
  const adapters = new Map();
  const adapterFor = async (id) => {
    if (!adapters.has(id)) adapters.set(id, buildAdapter(id, candles, await loadAdapterSettings(id, env)));
    return adapters.get(id);
  };
  const atrs = new Map();
  const atrFor = (len) => {
    if (!atrs.has(len)) atrs.set(len, computeAtr(candles, len));
    return atrs.get(len);
  };

  // Trades that were open at any time during this bar. One that closed within
  // it still blocks a new entry until the next bar, as in the backtest.
  const { results } = await env.DB.prepare(
    `SELECT t.*, s.strategy_id AS strategy_id FROM trades t JOIN signals s ON s.id = t.signal_id
     WHERE t.status = 'open' OR t.closed_at > ?`
  )
    .bind(toSql(barClose - BAR_MS))
    .all();
  const inBar = results.filter((t) => marketSymbol(t.symbol) === symbol);
  await trailStops(env, inBar.filter((t) => t.status === 'open'), adapterFor, candles, atrFor);

  const accountUsd = await getDemoAccountUsd(env);
  const opened = [];
  for (const group of GROUPS) {
    const legs = [];
    for (const id of group) {
      if (candles.length <= ADAPTER_WARMUP_BARS[id]) continue;
      if (inBar.some((t) => t.strategy_id === id)) continue; // one position per strategy and market
      const strategy = getStrategy(id);
      const entry = findEntry(strategy, await adapterFor(id), candles, atrFor);
      if (!entry) continue;

      const row = await env.DB.prepare(
        `SELECT s.active AS active, ss.session_filter AS session_filter, ss.risk_per_trade_pct AS risk_pct
         FROM strategies s LEFT JOIN strategy_settings ss ON ss.strategy_id = s.id WHERE s.id = ?`
      ).bind(id).first();
      let risk = await checkRiskRules(env, { strategyActive: !!row?.active });
      if (risk.ok) risk = checkSessionFilter(JSON.parse(row.session_filter ?? '[]'));
      if (!risk.ok) {
        await log(
          env,
          `log-fwd-block-${id}-${symbol}-${barClose}`,
          `Forward-Test ${strategy.label} ${symbol}: Signal ${entry.direction.toUpperCase()}, aber kein Trade — ${describeRiskRejection(risk)}`,
          toSql(barClose)
        );
        continue;
      }
      // A stop on the wrong side of the entry can't be sized and is no valid trade.
      if (positionSize({ accountUsd, riskPct: row.risk_pct, ...entry }) == null) continue;
      legs.push({ strategy, entry, riskPct: row.risk_pct });
    }
    // Opened only after all legs are decided, so the second leg isn't blocked
    // by the position the first one just took.
    const groupId = `pos-fwd-${group[0]}-${symbol}-${barClose}`;
    for (const leg of legs) {
      const volume = positionSize({ accountUsd, riskPct: leg.riskPct, ...leg.entry, legs: legs.length });
      opened.push(await openTrade(env, { ...leg, volume, symbol, barClose, groupId }));
    }
  }

  await env.DB.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)')
    .bind(stateKey(symbol), toSql(barClose))
    .run();
  return opened;
}

/**
 * Evaluates the newest closed 15m bar of every market that hasn't been
 * evaluated yet. Call after checkOpenTrades (see index.js), so stops are
 * checked before they are moved.
 */
export async function runForwardTests(env, now = Date.now()) {
  const due = Math.floor((now - BAR_SETTLE_MS) / BAR_MS) * BAR_MS;
  const status = await getForwardStatus(env);
  const opened = [];
  const errors = [];
  for (const symbol of MARKET_SYMBOLS) {
    if (status[symbol] && fromSql(status[symbol]) >= due) continue;
    try {
      opened.push(...(await runSymbol(env, symbol, now)));
    } catch (err) {
      errors.push(`${symbol}: ${err.message}`); // retried on the next cron run
    }
  }
  return { opened, errors };
}
