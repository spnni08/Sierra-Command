import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import worker from '../src/index.js';
import { getQuote } from '../src/market/quotes.js';

const MIN = 60_000;
const NOW = Date.parse('2027-01-02T12:07:00Z');
const env = { TWELVE_DATA_API_KEY: 'k' };
let calls;

// 15m bars from 24h ago until the running bar: first opens at 50000, last closes at 47000.
const krakenBody = (until = Date.parse('2027-01-02T12:00:00Z'), n = 96) => ({
  error: [],
  result: {
    XXBTZUSD: Array.from({ length: n }, (_, i) => [(until - (n - 1 - i) * 15 * MIN) / 1000, '50000', '50000', '46000', '47000', '0', '1', 1]),
    last: 1,
  },
});

function stubFetch(byHost) {
  vi.stubGlobal('fetch', async (u) => {
    const { hostname } = new URL(u);
    calls.push(hostname);
    const reply = byHost[hostname];
    return reply instanceof Function ? reply(new URL(u)) : reply === undefined ? new Response('', { status: 429 }) : Response.json(reply);
  });
}

beforeEach(() => {
  calls = [];
  const store = new Map();
  vi.stubGlobal('caches', { default: {
    match: async (r) => store.get(r.url)?.clone(),
    put: async (r, res) => void store.set(r.url, res),
  } });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('getQuote', () => {
  it('reports the change over 24h, not since the last poll', async () => {
    stubFetch({ 'api.kraken.com': krakenBody() });
    expect(await getQuote('BTC', env, NOW)).toEqual({ price: 47000, changePct: -6, changeBasis: '24h', source: 'kraken', asOf: NOW, stale: false });
  });

  it('gives no change rather than a wrong one when the history is too short', async () => {
    stubFetch({ 'api.kraken.com': krakenBody(undefined, 10) });
    expect(await getQuote('BTC', env, NOW)).toMatchObject({ price: 47000, changePct: null });
  });

  it.each([
    ['is down', undefined],
    ['stands still', krakenBody(NOW - 3 * 60 * MIN)],
    ['reports an error', { error: ['EGeneral:Too many requests'] }],
  ])('uses Coinbase when Kraken %s', async (_, kraken) => {
    stubFetch({ 'api.kraken.com': kraken, 'api.exchange.coinbase.com': { open: '50', last: '55' } });
    expect(await getQuote('BTC', env, NOW)).toMatchObject({ price: 55, changePct: 10, source: 'coinbase' });
  });

  it('keeps the last price, marked stale, and does not hammer a failing source', async () => {
    stubFetch({ 'api.twelvedata.com': { close: '723', previous_close: '730' } });
    await getQuote('SPX500', env, NOW);
    stubFetch({ 'api.twelvedata.com': { status: 'error', code: 429 } });
    expect(await getQuote('SPX500', env, NOW + 2 * MIN)).toMatchObject({ price: 723, stale: false });
    expect(calls).toHaveLength(1); // still cached
    expect(await getQuote('SPX500', env, NOW + 11 * MIN)).toMatchObject({ price: 723, stale: true, asOf: NOW });
    await getQuote('SPX500', env, NOW + 12 * MIN);
    expect(calls).toHaveLength(2);
    stubFetch({ 'api.twelvedata.com': { close: '724', previous_close: '730' } });
    expect(await getQuote('SPX500', env, NOW + 22 * MIN)).toMatchObject({ price: 724, stale: false });
  });

  it('takes EUR/USD from Kraken on weekdays and the forex close on weekends', async () => {
    const monday = Date.parse('2027-01-04T12:07:00Z');
    stubFetch({ 'api.kraken.com': krakenBody(Date.parse('2027-01-04T12:00:00Z')), 'api.twelvedata.com': { close: '1.05438', previous_close: '1.053' } });
    expect((await getQuote('EURUSD', env, NOW)).source).toBe('twelvedata');
    expect((await getQuote('EURUSD', env, monday)).source).toBe('kraken');
  });

  it.each([
    ['2027-01-08T21:30:00Z', 'kraken'], ['2027-01-08T22:30:00Z', 'twelvedata'], // winter
    ['2027-07-09T20:30:00Z', 'kraken'], ['2027-07-09T21:30:00Z', 'twelvedata'], // summer
    ['2027-07-11T20:30:00Z', 'twelvedata'], ['2027-07-11T21:30:00Z', 'kraken'],
  ])('follows New York time for the forex weekend: %s -> %s', async (iso, source) => {
    const now = Date.parse(iso);
    stubFetch({ 'api.kraken.com': krakenBody(now), 'api.twelvedata.com': { close: '1.05', previous_close: '1.05' } });
    expect((await getQuote('EURUSD', env, now)).source).toBe(source);
  });

  it('retries within a minute when there is no price to show yet', async () => {
    stubFetch({});
    expect(await getQuote('SPX500', env, NOW)).toBeNull();
    stubFetch({ 'api.twelvedata.com': { close: '723', previous_close: '730' } });
    expect(await getQuote('SPX500', env, NOW + 30_000)).toBeNull();
    expect(await getQuote('SPX500', env, NOW + MIN)).toMatchObject({ price: 723 });
  });

  it('keeps the real index and the ETF apart', async () => {
    stubFetch({
      'api.twelvedata.com': { close: '723.09', previous_close: '723.41' },
      'query1.finance.yahoo.com': { chart: { result: [{ meta: { regularMarketPrice: 7250, chartPreviousClose: 7200 } }] } },
    });
    expect((await getQuote('SPX', env, NOW)).price).toBe(7250);
    expect((await getQuote('SPX500', env, NOW)).price).toBe(723.09);
  });
});

describe('GET /quotes', () => {
  const get = (qs) => worker.fetch(new Request(`https://w.test/quotes${qs}`), env);

  it('is public, and one failing source does not take the others down', async () => {
    stubFetch({ 'api.exchange.coinbase.com': { open: '50', last: '55' } });
    const res = await get('?symbol=BTC,EURUSD');
    expect(res.status).toBe(200);
    const { quotes } = (await res.json()).data;
    expect(quotes.BTC.price).toBe(55);
    expect(quotes.EURUSD).toBeNull();
  });

  it('rejects unknown symbols', async () => {
    expect((await get('?symbol=DOGE')).status).toBe(400);
    expect((await get('')).status).toBe(400);
  });
});
