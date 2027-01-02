// Backtest of the app: real 15m candles (./candles.js), the same trade
// simulation as the daily review (./rueckblick/simulateCandles.js, which the
// forward test follows bar by bar), then position size and costs, then the
// result is stored in backtest_runs / backtest_trades.
//
// Every trade risks the same amount (capital x risk %), without compounding.
// Limits across strategies (open positions, daily loss) are not simulated.
import { getStrategy } from '../strategies/index.js';
import { getAdapter, PARTIAL_ADAPTERS, ADAPTER_WARMUP_BARS, checkAdapterConstraint } from './adapters.js';
import { BAR_MS, TIMEFRAME, assetClassFor, fetchBacktestCandles } from './candles.js';
import { resolveWindow } from './window.js';
import { computeMetrics } from './metrics.js';
import { computeSessionBreakdown } from './sessions.js';
import { simulateCandles } from './rueckblick/simulateCandles.js';
import { halfSpreadPrice as oandaHalfSpread } from '../simulation/oanda-costs.js';
import { getCryptoCosts, halfSpreadPrice as cryptoHalfSpread } from '../simulation/crypto-costs.js';

// History before the first possible entry, as much as the forward test sees.
const PADDING_MS = 720 * BAR_MS;
// Below this a result says little; the UI warns.
export const MIN_MEANINGFUL_TRADES = 30;

const toSql = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const makeId = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export function initialFixedExit(entry, direction, exit) {
  const slDistance = entry * (exit.slPct / 100);
  const sl = direction === 'long' ? entry - slDistance : entry + slDistance;
  const tp = direction === 'long' ? entry + slDistance * exit.tp2RMultiple : entry - slDistance * exit.tp2RMultiple;
  return { sl, tp };
}

export function initialTrailingExit(entry, direction, exit, atrValue) {
  const rDistance = (atrValue || entry * 0.01) * exit.trailing.atrMult;
  const sl = direction === 'long' ? entry - rDistance : entry + rDistance;
  const tp = direction === 'long' ? entry + rDistance * exit.tp2RMultiple : entry - rDistance * exit.tp2RMultiple;
  return { sl, tp, rDistance };
}

export const VOLUME = { BTCUSDT: 0.1, ETHUSDT: 1.0, SOLUSDT: 10, EURUSD: 1000, SPX500: 1, NAS100: 1 };

// Per-strategy thresholds from strategy_settings.params_json (see
// worker/schema.sql, routes/api.js's putStrategySettings), passed as an
// adapter's optional 2nd argument. Only ict_sweep_mss/_sl reads it.
export async function loadAdapterSettings(strategyId, env) {
  try {
    const row = await env.DB.prepare('SELECT params_json FROM strategy_settings WHERE strategy_id = ?').bind(strategyId).first();
    return row?.params_json ? JSON.parse(row.params_json) : {};
  } catch {
    // No column (pre-migration D1) or bad JSON — the adapter falls back to
    // its own built-in defaults when settings are empty.
    return {};
  }
}

// Adjustable per run: [min, max, default]. Percent values; fee and slippage
// are per side, slippage comes on top of the spread.
export const RUN_OPTIONS = {
  capital: [100, 10_000_000, 10_000],
  risk_pct: [0.1, 10, 1],
  fee_pct: [0, 2, null], // default: the market's usual fee
  slippage_pct: [0, 2, 0],
};

function resolveOptions(input, symbol, assetClass) {
  const options = {};
  for (const [key, [min, max, fallback]] of Object.entries(RUN_OPTIONS)) {
    const given = input[key];
    const value = given == null || given === '' ? fallback : Number(given);
    if (value !== null && !(value >= min && value <= max)) {
      return { error: 'invalid_option', message: `${key} muss zwischen ${min} und ${max} liegen.` };
    }
    options[key] = value;
  }
  options.fee_pct ??= assetClass === 'crypto' ? getCryptoCosts(symbol).takerFeePct : 0;
  return options;
}

// Simulated trade -> position size, costs and net result.
function settle(trade, { symbol, assetClass, options }) {
  const dir = trade.side === 'long' ? 1 : -1;
  const halfSpread = (price) => (assetClass === 'crypto' ? cryptoHalfSpread(symbol, price) : oandaHalfSpread(symbol));
  const costAt = (price) => price * ((options.fee_pct + options.slippage_pct) / 100) + halfSpread(price);
  const volume = (options.capital * options.risk_pct) / 100 / trade.risk;
  const costs = (costAt(trade.entry) + costAt(trade.exit)) * volume;
  const pnl = dir * (trade.exit - trade.entry) * volume - costs;
  return {
    direction: trade.side,
    entry: trade.entry,
    exit: trade.exit,
    sl: trade.stop,
    tp: trade.target,
    reason: trade.reason,
    volume,
    costs,
    pnl,
    r: pnl / (trade.risk * volume),
    timeframe: TIMEFRAME,
    openedAt: trade.openedAt,
    closedAt: trade.closedAt,
  };
}

async function storeRun(env, { strategyId, symbol, start, end, metrics, sessionBreakdown, trades }) {
  const id = makeId('bt');
  const statements = [
    env.DB.prepare(
      `INSERT INTO backtest_runs (id, strategy_id, symbol, timeframe_start, timeframe_end, sharpe, sortino, max_drawdown, profit_factor, out_of_sample_deviation, win_rate, trade_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
    ).bind(id, strategyId, symbol, start, end, metrics.sharpe, metrics.sortino, metrics.maxDrawdown, metrics.profitFactor, metrics.winRate, metrics.tradeCount, toSql(Date.now())),
  ];
  const session = env.DB.prepare(
    'INSERT INTO backtest_session_breakdown (backtest_run_id, session, trade_count, win_rate, net_pnl) VALUES (?, ?, ?, ?, ?)'
  );
  for (const b of Object.values(sessionBreakdown)) statements.push(session.bind(id, b.session, b.trades, b.winRate, b.netPnl));
  const trade = env.DB.prepare(
    `INSERT INTO backtest_trades (id, backtest_run_id, strategy_id, symbol, direction, entry, sl, tp, exit_price, pnl, reason, timeframe, volume, opened_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const t of trades) {
    statements.push(
      trade.bind(makeId('btt'), id, strategyId, symbol, t.direction, t.entry, t.sl, t.tp, t.exit, t.pnl, t.reason, t.timeframe, t.volume, toSql(t.openedAt), toSql(t.closedAt))
    );
  }
  await env.DB.batch(statements);
  return env.DB.prepare('SELECT * FROM backtest_runs WHERE id = ?').bind(id).first();
}

/**
 * `start`/`end`: 'YYYY-MM-DD', see ./window.js. `options`: see RUN_OPTIONS.
 * Known problems come back as { error, message }, never as an exception.
 */
export async function runBacktest({ strategyId, symbol: rawSymbol, start, end, options: input = {} }, env) {
  const strategy = getStrategy(strategyId);
  if (!strategy) return { error: 'unknown_strategy', strategyId };
  const adapter = getAdapter(strategyId);
  if (!adapter) {
    return { error: 'no_indicator_adapter', strategyId, message: 'Sie braucht Tickdaten oder KI-Entscheidungen, die sich aus Kerzen nicht nachspielen lassen.' };
  }

  const symbol = String(rawSymbol ?? '').toUpperCase();
  const assetClass = assetClassFor(symbol);
  if (!assetClass) return { error: 'unsupported_symbol', message: `Unbekannter Markt: ${symbol}` };
  const blocked = checkAdapterConstraint(strategyId, assetClass);
  if (blocked) return { ...blocked, strategyId };
  const window = resolveWindow(assetClass, start, end);
  if (window.error) return window;
  const options = resolveOptions(input, symbol, assetClass);
  if (options.error) return options;

  let candles;
  try {
    candles = await fetchBacktestCandles(symbol, window.startMs - PADDING_MS, window.endMs, env);
  } catch (err) {
    return { error: 'candle_fetch_failed', message: err.message };
  }
  const warmupBars = ADAPTER_WARMUP_BARS[strategyId];
  if (candles.length <= warmupBars) {
    return { error: 'insufficient_candle_history', message: `Nur ${candles.length} Kerzen im Zeitraum, nötig sind mehr als ${warmupBars}.` };
  }

  const trades = simulateCandles({
    candles, strategy, adapter, warmupBars, from: window.startMs, settings: await loadAdapterSettings(strategyId, env),
  }).map((t) => settle(t, { symbol, assetClass, options }));

  const metrics = {
    ...computeMetrics(trades, options.capital),
    netPnl: trades.reduce((sum, t) => sum + t.pnl, 0),
    costs: trades.reduce((sum, t) => sum + t.costs, 0),
    totalR: trades.reduce((sum, t) => sum + t.r, 0),
  };
  const sessionBreakdown = computeSessionBreakdown(trades);
  const period = { start: toSql(window.startMs).slice(0, 10), end: toSql(window.endMs - 1).slice(0, 10) };
  const run = await storeRun(env, { strategyId, symbol, ...period, metrics, sessionBreakdown, trades });

  const shown = candles.filter((c) => c.timestamp >= window.startMs);
  return {
    run,
    sessionBreakdown,
    window: period,
    options,
    candleCount: shown.length,
    candleTimeframe: TIMEFRAME,
    partialAdapter: PARTIAL_ADAPTERS[strategyId] ?? null,
    minMeaningfulTrades: MIN_MEANINGFUL_TRADES,
    metrics,
    trades,
    candles: shown.map((c) => [c.timestamp, c.open, c.high, c.low, c.close]), // for the chart
  };
}
