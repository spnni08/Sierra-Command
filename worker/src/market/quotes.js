// Current prices plus their change for the header ticker and the floating P/L.
//
// Why not /coingecko/price and /twelvedata/price: neither returns a change,
// and Twelve Data's free tier (8 credits/min, 800/day, one credit per symbol)
// was used up by the 20s ticker poll alone, after which every price was a 502.
// So crypto and EUR/USD come from exchanges without a key. Twelve Data is only
// asked for the two ETFs and, while the forex market is closed, for EUR/USD.
//
// A quote: { price, changePct, changeBasis, source, asOf, stale }
//   changePct    percent, e.g. -4.6
//   changeBasis  '24h' | 'prev_close'
//   asOf         epoch ms of the last successful fetch
//   stale        true when the latest refresh failed and this is the last
//                known price
import { MINUTE_MS } from './exchangeCandles.js';

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; SierraCommand/1.0)', Accept: 'application/json' };
const DAY_MS = 86_400_000;
const TIMEOUT_MS = 6_000;

async function getJson(url, name) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${name}_upstream_error:${res.status}`);
  return res.json();
}

function quote(price, reference, changeBasis, source) {
  const p = Number(price);
  const ref = Number(reference);
  if (!(Number.isFinite(p) && p > 0)) throw new Error(`${source}_bad_response`);
  const changePct = Number.isFinite(ref) && ref > 0 ? ((p - ref) / ref) * 100 : null;
  return { price: p, changePct, changeBasis, source };
}

// 15m bars of the last 24h; the last (unfinished) one closes at the current price.
const kraken = (pair) => async (_env, now) => {
  const since = Math.floor((now - DAY_MS) / 1000) - 1;
  const body = await getJson(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=15&since=${since}`, 'kraken');
  if (body?.error?.length) throw new Error(`kraken_api_error:${body.error.join(',')}`);
  const rows = Object.entries(body?.result ?? {}).find(([key]) => key !== 'last')?.[1];
  const last = rows?.at(-1);
  // A feed that answers but stands still is no current price.
  if (!last || now - last[0] * 1000 > 60 * MINUTE_MS) throw new Error('kraken_stale');
  // No honest 24h change if the history does not reach back that far.
  const reference = now - rows[0][0] * 1000 > DAY_MS - 60 * MINUTE_MS ? rows[0][1] : null;
  return quote(last[4], reference, '24h', 'kraken');
};

const coinbase = (product) => async () => {
  const d = await getJson(`https://api.exchange.coinbase.com/products/${product}/stats`, 'coinbase');
  return quote(d?.last, d?.open, '24h', 'coinbase'); // open = price 24h ago
};

const twelveData = (symbol) => async (env) => {
  if (!env.TWELVE_DATA_API_KEY) throw new Error('twelvedata_not_configured');
  const url = new URL('https://api.twelvedata.com/quote');
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('apikey', env.TWELVE_DATA_API_KEY);
  const d = await getJson(url.toString(), 'twelvedata');
  // Throttled requests come back as 200 with {"status":"error"}.
  if (d?.status === 'error') throw new Error(`twelvedata_api_error:${d.code ?? ''}`);
  return quote(d?.close, d?.previous_close, 'prev_close', 'twelvedata');
};

const yahoo = (symbol) => async () => {
  const d = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`, 'yahoo');
  const meta = d?.chart?.result?.[0]?.meta;
  return quote(meta?.regularMarketPrice, meta?.chartPreviousClose, 'prev_close', 'yahoo');
};

const FAST_TTL = 15_000;
const TWELVE_TTL = 10 * MINUTE_MS; // 3 symbols every 10 min = 432 of 800 credits/day at most

// Kraken trades EUR/USD on weekends too and drifts away from the forex market's
// closing price (16 pips on 2027-01-02), which the charts keep showing.
// Forex closes Friday 17:00 and reopens Sunday 17:00, New York time.
const newYork = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
function forexClosed(now) {
  const parts = Object.fromEntries(newYork.formatToParts(now).map((p) => [p.type, p.value]));
  const late = Number(parts.hour) >= 17;
  return parts.weekday === 'Sat' || (parts.weekday === 'Fri' && late) || (parts.weekday === 'Sun' && !late);
}

// SPX500/NAS100 are the SPY/QQQ ETFs: simulated trades were opened on that
// scale, so their P/L has to be computed on it too. SPX/NDX are the real
// indices, for display only. Never mix the two.
const QUOTES = {
  BTC: { ttl: FAST_TTL, sources: [kraken('XBTUSD'), coinbase('BTC-USD')] },
  ETH: { ttl: FAST_TTL, sources: [kraken('ETHUSD'), coinbase('ETH-USD')] },
  SOL: { ttl: FAST_TTL, sources: [kraken('SOLUSD'), coinbase('SOL-USD')] },
  EURUSD: { ttl: FAST_TTL, sources: [kraken('EURUSD')], closed: { ttl: TWELVE_TTL, sources: [twelveData('EUR/USD'), kraken('EURUSD')] } },
  SPX500: { ttl: TWELVE_TTL, sources: [twelveData('SPY')] },
  NAS100: { ttl: TWELVE_TTL, sources: [twelveData('QQQ')] },
  SPX: { ttl: MINUTE_MS, sources: [yahoo('^GSPC')] },
  NDX: { ttl: MINUTE_MS, sources: [yahoo('^NDX')] },
};
export const QUOTE_SYMBOLS = Object.keys(QUOTES);

const cacheKey = (symbol) => new Request(`https://quotes.sierra-command.internal/v1/${symbol}`);

async function readCache(symbol) {
  try {
    return (await (await caches.default.match(cacheKey(symbol)))?.json()) ?? null;
  } catch {
    return null;
  }
}

async function writeCache(symbol, entry) {
  try {
    await caches.default.put(
      cacheKey(symbol),
      Response.json(entry, { headers: { 'Cache-Control': 'public, max-age=86400' } })
    );
  } catch {
    // a missing cache only costs an extra upstream request
  }
}

/**
 * Current quote, or null if there has never been one. A failed refresh returns
 * the last known quote marked stale and is not repeated before the TTL is over,
 * so an exhausted upstream is not hammered further (at most a minute if there
 * is no known quote to show meanwhile).
 */
export async function getQuote(symbol, env, now = Date.now()) {
  const config = QUOTES[symbol];
  const { ttl, sources } = (forexClosed(now) && config.closed) || config;
  const cached = await readCache(symbol);
  if (cached && now < cached.retryAt) return cached.quote;

  let result = null;
  for (const source of sources) {
    try {
      result = { ...(await source(env, now)), asOf: now, stale: false };
      break;
    } catch (err) {
      console.warn(`quote ${symbol}: ${err.message}`);
    }
  }
  if (!result && cached?.quote) result = { ...cached.quote, stale: true };
  await writeCache(symbol, { retryAt: now + (result ? ttl : Math.min(ttl, MINUTE_MS)), quote: result });
  return result;
}
