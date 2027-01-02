// Historical 15m candles for the backtest: Coinbase for crypto
// (../market/candleHistory.js), Twelve Data for forex/index. 15m is the
// timeframe the ICT strategies and the forward tests run on. There is no
// fallback to coarser candles: that would silently test another strategy.
import { loadHistory15m } from '../market/candleHistory.js';

const TWELVE_DATA_API = 'https://api.twelvedata.com';
const DAY_MS = 86_400_000;
// 5000 bars per request are 52 days of 15m bars around the clock.
const TWELVE_DATA_PAGE_MS = 50 * DAY_MS;

const CRYPTO_SYMBOLS = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
const FOREX_INDEX_SYMBOLS = { EURUSD: 'EUR/USD', SPX500: 'SPY', NAS100: 'QQQ' };

export const TIMEFRAME = '15m';
export const BAR_MS = 15 * 60_000;

export function assetClassFor(symbol) {
  const s = String(symbol ?? '').toUpperCase();
  if (CRYPTO_SYMBOLS.has(s)) return 'crypto';
  if (FOREX_INDEX_SYMBOLS[s]) return 'forex_index';
  return null;
}

async function fetchTwelveDataPage(symbol, startMs, endMs, env) {
  const sql = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const upstream = new URL(`${TWELVE_DATA_API}/time_series`);
  upstream.searchParams.set('symbol', FOREX_INDEX_SYMBOLS[symbol]);
  upstream.searchParams.set('interval', '15min');
  upstream.searchParams.set('start_date', sql(startMs));
  upstream.searchParams.set('end_date', sql(endMs));
  upstream.searchParams.set('outputsize', '5000');
  upstream.searchParams.set('timezone', 'UTC'); // default is the exchange's: Sydney for forex, New York for ETFs
  upstream.searchParams.set('apikey', env.TWELVE_DATA_API_KEY);

  const res = await fetch(upstream.toString());
  if (!res.ok) throw new Error(`twelvedata_upstream_error:${res.status}`);
  const data = await res.json();
  if (data.status === 'error' || !Array.isArray(data.values)) {
    throw new Error(`twelvedata_api_error:${data.message ?? 'unknown'}`);
  }
  return data.values.map((v) => ({
    timestamp: Date.parse(`${v.datetime.replace(' ', 'T')}Z`),
    open: parseFloat(v.open),
    high: parseFloat(v.high),
    low: parseFloat(v.low),
    close: parseFloat(v.close),
  }));
}

/** Closed 15m candles from `startMs` to `endMs`, oldest first. */
export async function fetchBacktestCandles(symbol, startMs, endMs, env) {
  if (assetClassFor(symbol) === 'crypto') return loadHistory15m(symbol, startMs, endMs);

  if (!env.TWELVE_DATA_API_KEY) throw new Error('twelvedata_not_configured');
  const byTime = new Map();
  for (let t = startMs; t < endMs; t += TWELVE_DATA_PAGE_MS) {
    for (const c of await fetchTwelveDataPage(symbol, t, Math.min(t + TWELVE_DATA_PAGE_MS, endMs), env)) byTime.set(c.timestamp, c);
  }
  return [...byTime.values()].filter((c) => c.timestamp + BAR_MS <= endMs).sort((a, b) => a.timestamp - b.timestamp);
}
