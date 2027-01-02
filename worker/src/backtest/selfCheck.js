// Every 6 hours the cron runs a full one-year backtest pass without storing
// it. GET /health shows the outcome, so a broken candle source is visible
// without logging in to the app.
import { ADAPTERS, ADAPTER_WARMUP_BARS } from './adapters.js';
import { fetchBacktestCandles } from './candles.js';
import { simulateCandles } from './rueckblick/simulateCandles.js';
import { getStrategy } from '../strategies/index.js';

const KEY = 'backtest_self_check';
const INTERVAL_MS = 6 * 3_600_000;
const RETRY_MS = 15 * 60_000;
const ID = 'ict_sweep_mss';

export async function getBacktestStatus(env) {
  const row = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(KEY).first();
  return row ? JSON.parse(row.value) : null;
}

export async function checkBacktest(env, now = Date.now()) {
  const last = await getBacktestStatus(env);
  if (last && now - Date.parse(last.at) < (last.error ? RETRY_MS : INTERVAL_MS)) return { errors: [] };
  const save = (value) =>
    env.DB.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').bind(KEY, JSON.stringify(value)).run();
  const at = new Date(now).toISOString();
  // Saved first: if the run exceeds a Worker limit, this entry remains.
  await save({ at, error: 'aborted' });
  try {
    const candles = await fetchBacktestCandles('BTCUSDT', now - 365 * 86_400_000, now, env);
    const trades = simulateCandles({ candles, strategy: getStrategy(ID), adapter: ADAPTERS[ID], warmupBars: ADAPTER_WARMUP_BARS[ID] });
    await save({ at, bars: candles.length, trades: trades.length });
    return { errors: [] };
  } catch (err) {
    await save({ at, error: err.message });
    return { errors: [err.message] };
  }
}
