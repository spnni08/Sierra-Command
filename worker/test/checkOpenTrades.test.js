import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkOpenTrades, findExit, toSql } from '../src/cron/checkOpenTrades.js';
import { createLocalD1 } from './localD1.js';

const MIN = 60_000;
const NOW = Date.parse('2027-01-02T12:00:30Z');
const bar = (t, open, high = open, low = open, close = open) => ({ timestamp: t, open, high, low, close });

// Kraken answer: 1 bar per interval up to NOW, flat at `price` unless `special`
// (keyed by bar start) says otherwise.
function krakenFeed(price, special = {}) {
  return async (input) => {
    const url = new URL(input);
    if (url.hostname !== 'api.kraken.com') return new Response('blocked', { status: 403 });
    const ms = Number(url.searchParams.get('interval')) * MIN;
    const rows = [];
    for (let t = Math.floor(NOW / ms) * ms - 719 * ms; t <= NOW; t += ms) {
      const [o, h, l, c] = special[t] ?? [price, price, price, price];
      rows.push([t / 1000, `${o}`, `${h}`, `${l}`, `${c}`, '0', '1', 1]);
    }
    return Response.json({ error: [], result: { XXBTZUSD: rows, last: 0 } });
  };
}

async function insertTrade(db, overrides) {
  const t = {
    id: 'trd-1', symbol: 'BTCUSDT', direction: 'long', entry: 100, sl: 90, tp: 120, volume: 2, source: 'binance_testnet',
    exit_mode: 'fixed', opened_at: toSql(NOW - 60 * MIN), current_sl: null, checked_until: null, ...overrides,
  };
  const cols = Object.keys(t);
  await db.prepare(`INSERT INTO trades (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...Object.values(t)).run();
}
const getTrade = (db, id = 'trd-1') => db.prepare('SELECT * FROM trades WHERE id = ?').bind(id).first();

describe('findExit', () => {
  const long = { direction: 'long', sl: 90, tp: 120, exit_mode: 'fixed' };
  const short = { direction: 'short', sl: 110, tp: 80, exit_mode: 'fixed' };
  it.each([
    ['long SL', long, bar(0, 95, 96, 89), 'sl', 90],
    ['long TP', long, bar(0, 115, 121, 114), 'tp', 120],
    ['short SL', short, bar(0, 105, 111, 104), 'sl', 110],
    ['short TP', short, bar(0, 85, 86, 79), 'tp', 80],
    ['both in one bar counts as SL', long, bar(0, 100, 125, 85), 'sl', 90],
    ['long gap through the SL fills at the open', long, bar(0, 85, 86, 84), 'sl', 85],
    ['short gap through the SL fills at the open', short, bar(0, 115, 116, 114), 'sl', 115],
  ])('%s', (_, trade, candle, reason, fillPrice) => {
    expect(findExit(trade, [candle])).toMatchObject({ reason, fillPrice });
  });

  it('uses the trailed stop instead of the initial one', () => {
    const trade = { ...long, exit_mode: 'trailing', current_sl: 105 };
    expect(findExit(trade, [bar(0, 106, 107, 104)])).toMatchObject({ reason: 'trailing_stop', fillPrice: 105 });
  });

  it('takes the first hit in time and returns null without one', () => {
    expect(findExit(long, [bar(0, 100), bar(1, 115, 121, 114), bar(2, 95, 96, 80)]).reason).toBe('tp');
    expect(findExit(long, [bar(0, 100)])).toBeNull();
  });
});

describe('checkOpenTrades', () => {
  let db;
  beforeEach(() => { db = createLocalD1(); });
  afterEach(() => vi.unstubAllGlobals());

  it('closes on a wick between two runs, with the time and price of the hit', async () => {
    const hitAt = Date.parse('2027-01-02T11:40:00Z');
    vi.stubGlobal('fetch', krakenFeed(100, { [hitAt]: [100, 100, 88, 100] }));
    await insertTrade(db);
    const result = await checkOpenTrades({ DB: db }, NOW);
    expect(result).toMatchObject({ checked: 1, errors: [], closed: [{ id: 'trd-1', reason: 'sl', fillPrice: 90 }] });
    const trade = await getTrade(db);
    expect(trade).toMatchObject({ status: 'closed', exit_price: 90, closed_at: '2027-01-02 11:41:00' });
    // (100 + 90) * 2 BTC * (0.1 % fee + 0.01 % half spread)
    expect(trade.costs).toBeCloseTo(0.418, 9);
    expect(trade.pnl).toBeCloseTo(-20.418, 9);
    const log = await db.prepare('SELECT * FROM activity_log').first();
    expect(log.message).toMatch(/SL hit/);
    expect(log.related_trade_id).toBe('trd-1');
  });

  it('catches up a trade left open for weeks (the BTC shorts from 2026-11-05)', async () => {
    const hitAt = Date.parse('2026-11-08T20:00:00Z');
    vi.stubGlobal('fetch', krakenFeed(75000, { [hitAt]: [75000, 75500, 73000, 74000] }));
    await insertTrade(db, { direction: 'short', entry: 75698.79, sl: 76455.78, tp: 74563.31, volume: 0.01, opened_at: '2026-11-05 22:50:01' });
    const { closed } = await checkOpenTrades({ DB: db }, NOW);
    expect(closed).toMatchObject([{ reason: 'tp', fillPrice: 74563.31, closedAt: '2026-11-09 00:00:00' }]);
  });

  it('remembers how far it checked and never looks at earlier bars again', async () => {
    const before = Date.parse('2027-01-02T11:30:00Z');
    vi.stubGlobal('fetch', krakenFeed(100, { [before]: [100, 100, 96, 100] }));
    await insertTrade(db, { exit_mode: 'trailing' });
    await checkOpenTrades({ DB: db }, NOW);
    expect(await getTrade(db)).toMatchObject({ status: 'open', checked_until: '2027-01-02 12:00:00' });

    await db.prepare('UPDATE trades SET current_sl = 98').run(); // moved after the 96 wick
    await checkOpenTrades({ DB: db }, NOW);
    expect((await getTrade(db)).status).toBe('open');
  });

  it('leaves trades open and reports it when no source answers', async () => {
    vi.stubGlobal('fetch', async () => new Response('blocked', { status: 403 }));
    await insertTrade(db);
    const result = await checkOpenTrades({ DB: db }, NOW);
    expect(result.closed).toEqual([]);
    expect(result.errors[0]).toMatch(/no_market_data:BTCUSDT/);
    expect(await getTrade(db)).toMatchObject({ status: 'open', checked_until: null });
  });

  it('never touches trades of a real OANDA account or symbols without market data', async () => {
    vi.stubGlobal('fetch', krakenFeed(1));
    await insertTrade(db, { id: 'oanda', source: 'oanda_demo' });
    await insertTrade(db, { id: 'other', symbol: 'XAUUSD' });
    const result = await checkOpenTrades({ DB: db }, NOW);
    expect(result).toEqual({ checked: 1, closed: [], errors: [] });
  });
});

describe('checkOpenTrades — forex and indices', () => {
  const env = () => ({ DB: db, TWELVE_DATA_API_KEY: 'k' });
  // The long from 2026-09-10 that stayed open far below its stop.
  const EUR = {
    symbol: 'EURUSD', entry: 1.16285, sl: 1.15, tp: 1.17, volume: 1000,
    source: 'oanda_demo_simulated', opened_at: '2026-09-10 16:25:11',
  };
  let db;
  let requests;
  const stubTwelve = (values) => {
    requests = [];
    vi.stubGlobal('fetch', async (input) => {
      requests.push(new URL(input));
      return Response.json(typeof values === 'function' ? values() : { values: [...values].reverse() });
    });
  };
  const row = (datetime, open, high = open, low = open, close = open) =>
    ({ datetime, open: `${open}`, high: `${high}`, low: `${low}`, close: `${close}` });
  beforeEach(() => { db = createLocalD1(); });
  afterEach(() => vi.unstubAllGlobals());

  it('closes a months-old EURUSD trade at the stop, dated to the real hit', async () => {
    stubTwelve([
      row('2026-09-10 16:00:00', 1.1628, 1.18, 1.16), // entry bar, not checked
      row('2026-09-16 15:00:00', 1.1535),
      row('2026-09-16 16:00:00', 1.1535, 1.1543, 1.146, 1.1469),
      row('2026-11-20 08:00:00', 1.098, 1.1859, 1.095), // later TP touch is irrelevant
    ]);
    await insertTrade(db, EUR);
    const { closed, errors } = await checkOpenTrades(env(), NOW);
    expect(errors).toEqual([]);
    expect(closed).toMatchObject([{ reason: 'sl', fillPrice: 1.15, closedAt: '2026-09-16 17:00:00' }]);
    expect(closed[0].pnl).toBeCloseTo(-12.85, 6);
    expect(requests[0].searchParams.get('interval')).toBe('1h');
    expect(requests[0].searchParams.get('timezone')).toBe('UTC');
    expect((await db.prepare('SELECT source FROM activity_log').first()).source).toBe('oanda');
  });

  it('counts the spread: a long hits its stop at the bid, its target only half a spread higher', async () => {
    stubTwelve([row('2027-01-01 10:00:00', 1.1601, 1.17, 1.16)]);
    await insertTrade(db, { ...EUR, opened_at: '2027-01-01 09:00:00' });
    expect((await checkOpenTrades(env(), NOW)).closed).toEqual([]);
    stubTwelve([row('2027-01-01 10:15:00', 1.1601, 1.161, 1.15003)]);
    expect((await checkOpenTrades(env(), NOW)).closed).toMatchObject([{ reason: 'sl' }]);
  });

  it('asks Twelve Data only every 15 minutes unless forced', async () => {
    stubTwelve([row('2027-01-01 10:00:00', 1.16)]);
    await insertTrade(db, EUR);
    await checkOpenTrades(env(), NOW + 4 * MIN);
    expect(requests).toHaveLength(0);
    await checkOpenTrades(env(), NOW + 4 * MIN, { forceForex: true });
    expect(requests).toHaveLength(1);
  });

  it('a used-up quota leaves the trade open and unchecked, crypto is still checked', async () => {
    const kraken = krakenFeed(85);
    vi.stubGlobal('fetch', async (input) =>
      new URL(input).hostname === 'api.twelvedata.com' ? Response.json({ status: 'error', code: 429 }) : kraken(input));
    await insertTrade(db, { ...EUR, id: 'eur' });
    await insertTrade(db, { id: 'btc' });
    const { closed, errors } = await checkOpenTrades(env(), NOW);
    expect(closed).toMatchObject([{ id: 'btc' }]);
    expect(errors).toEqual(['twelvedata_api_error:EURUSD:429']);
    expect(await getTrade(db, 'eur')).toMatchObject({ status: 'open', checked_until: null });
  });

  it('checks index trades only when they were opened at the ETF scale', async () => {
    stubTwelve([row('2027-01-01 15:00:00', 700, 701, 690)]);
    await insertTrade(db, { id: 'sim', symbol: 'SPX500', entry: 723, sl: 710, tp: 750, source: 'oanda_demo_simulated', opened_at: '2027-01-01 14:00:00' });
    await insertTrade(db, { id: 'hook', symbol: 'SPX500', entry: 7250, sl: 7200, tp: 7300, opened_at: '2027-01-01 14:00:00' });
    const { closed } = await checkOpenTrades(env(), NOW);
    expect(closed.map((c) => c.id)).toEqual(['sim']);
  });
});
