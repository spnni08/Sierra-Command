// Real exchange candles (BTC/ETH/SOL vs. USD) for the forward tests, the
// SL/TP check of open demo trades and the 15m backtest. Public endpoints, no
// key. Kraken first, Coinbase as fallback — Binance blocks Cloudflare's IPs,
// and the WAVESCOUT candle feed used before has been frozen since 2026-11-06.
//
// Candles: { timestamp (bar START, epoch ms), open, high, low, close, volume },
// oldest first, closed bars only.
const KRAKEN_API = 'https://api.kraken.com/0/public/OHLC';
const COINBASE_API = 'https://api.exchange.coinbase.com/products';
const HEADERS = { 'User-Agent': 'SierraCommand/1.0', Accept: 'application/json' };
const COINBASE_MAX = 300; // candles per request
const SETTLE_MS = 5_000; // give the exchange a moment to finalize a bar
export const MINUTE_MS = 60_000;

const MARKETS = {
  BTCUSDT: { kraken: 'XBTUSD', coinbase: 'BTC-USD' },
  ETHUSDT: { kraken: 'ETHUSD', coinbase: 'ETH-USD' },
  SOLUSDT: { kraken: 'SOLUSD', coinbase: 'SOL-USD' },
};
export const MARKET_SYMBOLS = Object.keys(MARKETS);

/** 'BTC', 'BTCUSD', 'BINANCE:BTCUSDT.P' -> 'BTCUSDT'; null if not covered. */
export function marketSymbol(symbol) {
  const m = String(symbol ?? '').toUpperCase().replace(/^.*:/, '').match(/^(BTC|ETH|SOL)[-_/]?(USDT?|USDC)?(\.P)?$/);
  return m ? `${m[1]}USDT` : null;
}

async function getJson(url, name, retries = 0) {
  const res = await fetch(url.toString(), { headers: HEADERS });
  // Cloudflare's outgoing IPs are shared, so a rate limit can hit by chance.
  if (retries > 0 && (res.status === 429 || res.status >= 500)) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return getJson(url, name, retries - 1);
  }
  if (!res.ok) throw new Error(`${name}_upstream_error:${res.status}`);
  return res.json();
}

function toCandles(rows) {
  const candles = rows
    .map(([time, open, high, low, close, volume]) => ({
      timestamp: Number(time) * 1000,
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: Number(volume),
    }))
    .filter((c) => [c.timestamp, c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0))
    .sort((a, b) => a.timestamp - b.timestamp);
  return candles.filter((c, i) => i === 0 || c.timestamp !== candles[i - 1].timestamp);
}

async function fromKraken(symbol, minutes) {
  const url = new URL(KRAKEN_API);
  url.searchParams.set('pair', MARKETS[symbol].kraken);
  url.searchParams.set('interval', String(minutes));
  const body = await getJson(url, 'kraken');
  if (body?.error?.length) throw new Error(`kraken_api_error:${body.error.join(',')}`);
  const rows = Object.entries(body?.result ?? {}).find(([key]) => key !== 'last')?.[1];
  if (!Array.isArray(rows)) throw new Error('kraken_bad_response');
  return toCandles(rows.map(([t, o, h, l, c, , v]) => [t, o, h, l, c, v]));
}

async function fromCoinbase(symbol, minutes, range) {
  const url = new URL(`${COINBASE_API}/${MARKETS[symbol].coinbase}/candles`);
  url.searchParams.set('granularity', String(minutes * 60));
  if (range) {
    url.searchParams.set('start', new Date(range.start).toISOString());
    url.searchParams.set('end', new Date(range.end).toISOString());
  }
  const rows = await getJson(url, 'coinbase', range ? 2 : 0);
  if (!Array.isArray(rows)) throw new Error('coinbase_bad_response');
  return toCandles(rows.map(([t, low, high, open, close, v]) => [t, open, high, low, close, v]));
}

// Candle sizes per look-back. Each step fits both Kraken's 720-bar history
// and Coinbase's 300 bars per request; only the coarsest step differs, since
// Kraken has no 6h and Coinbase no 4h bars.
const STEPS = [
  { maxAgeMs: 290 * MINUTE_MS, kraken: 1, coinbase: 1 },
  { maxAgeMs: 290 * 15 * MINUTE_MS, kraken: 15, coinbase: 15 },
  { maxAgeMs: 290 * 60 * MINUTE_MS, kraken: 60, coinbase: 60 },
  { maxAgeMs: Infinity, kraken: 240, coinbase: 360 },
];

async function firstSource(symbol, sizes, now) {
  const errors = [];
  for (const [source, load] of [['kraken', fromKraken], ['coinbase', fromCoinbase]]) {
    try {
      const minutes = sizes[source];
      const barMs = minutes * MINUTE_MS;
      const candles = (await load(symbol, minutes)).filter((c) => c.timestamp + barMs + SETTLE_MS <= now);
      // A feed that answers but stands still is as useless as none — that is
      // exactly how the WAVESCOUT feed failed unnoticed.
      const last = candles.at(-1);
      if (!last || now - last.timestamp > 3 * barMs + 10 * MINUTE_MS) throw new Error(`${source}_stale`);
      return { candles, barMs, source };
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(`no_market_data:${symbol} (${errors.join('; ')})`);
}

/** Latest closed 15m candles (Kraken: 720, Coinbase: 300). */
export function fetchRecent15m(symbol, now = Date.now()) {
  return firstSource(symbol, { kraken: 15, coinbase: 15 }, now);
}

/** Closed candles reaching back to at least `sinceMs`, as fine as available. */
export function fetchCandlesSince(symbol, sinceMs, now = Date.now()) {
  return firstSource(symbol, STEPS.find((s) => now - sinceMs <= s.maxAgeMs), now);
}

/**
 * Complete 15m history for a date range (Coinbase only — Kraken serves no more
 * than 720 bars back). Throws when more than 5% of the bars are missing, so a
 * run never silently tests a series full of holes.
 */
export async function fetch15mRange(symbol, startMs, endMs) {
  const barMs = 15 * MINUTE_MS;
  const first = Math.ceil(startMs / barMs) * barMs;
  const last = Math.floor(Math.min(endMs, Date.now() - SETTLE_MS) / barMs) * barMs - barMs;
  const pages = [];
  for (let t = first; t <= last; t += COINBASE_MAX * barMs) {
    pages.push({ start: t, end: Math.min(t + (COINBASE_MAX - 1) * barMs, last) });
  }
  const byTime = new Map();
  for (let i = 0; i < pages.length; i += 5) { // public limit: 10 requests/s
    const chunk = await Promise.all(pages.slice(i, i + 5).map((p) => fromCoinbase(symbol, 15, p)));
    for (const c of chunk.flat()) if (c.timestamp >= first && c.timestamp <= last) byTime.set(c.timestamp, c);
  }
  const expected = Math.round((last - first) / barMs) + 1;
  if (!(byTime.size >= expected * 0.95)) throw new Error(`coinbase_incomplete:${byTime.size}/${expected}`);
  return [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
}

const HISTORY_CHECK_KEY = 'history_15m_check';
const HISTORY_CHECK_MS = 6 * 60 * MINUTE_MS;

/** Every 6 hours: can the backtest's 15m history (30 days) be loaded from
 * here? Shown in GET /health, since Cloudflare's IPs may be blocked at an
 * exchange that answers everywhere else. */
export async function checkHistorySource(env, now = Date.now()) {
  const last = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(HISTORY_CHECK_KEY).first();
  if (last && now - Date.parse(JSON.parse(last.value).at) < HISTORY_CHECK_MS) return { errors: [] };
  const result = { at: new Date(now).toISOString() };
  try {
    result.bars = (await fetch15mRange('BTCUSDT', now - 30 * 24 * 60 * MINUTE_MS, now)).length;
  } catch (err) {
    result.error = err.message;
  }
  await env.DB.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').bind(HISTORY_CHECK_KEY, JSON.stringify(result)).run();
  return { errors: result.error ? [result.error] : [] };
}

export async function getHistoryStatus(env) {
  const row = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(HISTORY_CHECK_KEY).first();
  return row ? JSON.parse(row.value) : null;
}
