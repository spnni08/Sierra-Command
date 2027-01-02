// Real candles for the simulated forex/index trades (Twelve Data), used by
// ../cron/checkOpenTrades.js. Same candle shape as ./exchangeCandles.js.
//
// The free quota (800 requests/day, 8/min) is shared with the app's live
// prices, so a request may be refused. That only delays a check: the next one
// reads every candle since the last successful check.
const TWELVE_DATA_API = 'https://api.twelvedata.com';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SETTLE_MS = 5_000;
const MAX_BARS = 5000; // per request

// The free tier has no index quotes, so the indices run on their tracking ETF,
// which trades at a different scale (SPY is roughly SPX/10).
export const TWELVE_DATA_SYMBOLS = { EURUSD: 'EUR/USD', SPX500: 'SPY', NAS100: 'QQQ' };

// Each step stays below MAX_BARS even if the market never closed.
const STEPS = [
  { maxAgeMs: 50 * DAY_MS, interval: '15min', minutes: 15 },
  { maxAgeMs: 200 * DAY_MS, interval: '1h', minutes: 60 },
  { maxAgeMs: Infinity, interval: '1day', minutes: 1440 },
];

/** Closed candles reaching back to `sinceMs`, oldest first. Ends at the last
 * close while the market is shut (weekend). */
export async function fetchForexCandlesSince(symbol, sinceMs, env, now = Date.now()) {
  if (!env.TWELVE_DATA_API_KEY) throw new Error('twelvedata_not_configured');
  const { interval, minutes } = STEPS.find((s) => now - sinceMs <= s.maxAgeMs);
  const barMs = minutes * MINUTE_MS;

  const url = new URL(`${TWELVE_DATA_API}/time_series`);
  url.searchParams.set('symbol', TWELVE_DATA_SYMBOLS[symbol]);
  url.searchParams.set('interval', interval);
  url.searchParams.set('outputsize', String(Math.min(MAX_BARS, Math.ceil((now - sinceMs) / barMs) + 2)));
  url.searchParams.set('timezone', 'UTC'); // default is the exchange's: Sydney for forex, New York for ETFs
  url.searchParams.set('apikey', env.TWELVE_DATA_API_KEY);

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error(`twelvedata_upstream_error:${symbol}:${res.status}`);
  const data = await res.json();
  // Errors can also arrive as 200 with {"status":"error"}.
  if (data.status === 'error' || !Array.isArray(data.values)) {
    throw new Error(`twelvedata_api_error:${symbol}:${data.code ?? 'bad_response'}`);
  }
  const candles = data.values
    .map((v) => ({
      timestamp: Date.parse(v.datetime.includes(':') ? `${v.datetime.replace(' ', 'T')}Z` : `${v.datetime}T00:00:00Z`),
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
    }))
    .filter((c) => [c.timestamp, c.open, c.high, c.low, c.close].every((n) => Number.isFinite(n) && n > 0))
    .filter((c) => c.timestamp + barMs + SETTLE_MS <= now)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (candles.length === 0) throw new Error(`no_market_data:${symbol}`);
  return { candles, barMs, source: 'twelvedata' };
}
