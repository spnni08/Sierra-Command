import { beforeEach, describe, expect, it } from 'vitest';
import { handleApiRoute } from '../src/routes/api.js';
import { createLocalD1 } from './localD1.js';

// Runs against real SQLite: paging, search and the filters are all SQL.
let env;
const get = async (path) => {
  const url = new URL(`https://x/api${path}`);
  return (await handleApiRoute(new Request(url), url, env)).json();
};
const ids = (body) => body.data.map((r) => r.id);

beforeEach(async () => {
  env = { DB: createLocalD1() };
  const signal = (id, strategy, symbol) =>
    env.DB.prepare('INSERT INTO signals (id, strategy_id, symbol, timestamp, score) VALUES (?, ?, ?, ?, 1)').bind(id, strategy, symbol, '2026-11-01 00:00:00').run();
  const trade = (id, signalId, symbol, direction, source, opened, closed) =>
    env.DB.prepare(
      'INSERT INTO trades (id, signal_id, symbol, direction, entry, volume, source, status, pnl, opened_at, closed_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)'
    ).bind(id, signalId, symbol, direction, source, closed ? 'closed' : 'open', closed ? 1 : null, opened, closed).run();
  const log = (id, source, message, at, tradeId = null) =>
    env.DB.prepare('INSERT INTO activity_log (id, source, message, timestamp, related_trade_id) VALUES (?, ?, ?, ?, ?)').bind(id, source, message, at, tradeId).run();
  await signal('s1', 'crypto_ict_smc', 'BTCUSDT');
  await signal('s2', 'ict_sweep_mss', 'SPX500');
  await trade('btc-old', 's1', 'BTCUSDT', 'long', 'binance_testnet', '2026-11-01 08:00:00', '2026-11-09 08:00:00');
  await trade('btc-new', 's1', 'BTCUSDT', 'short', 'binance_testnet', '2026-11-03 08:00:00', '2026-11-03 09:00:00');
  await trade('spx', 's2', 'SPX500', 'long', 'oanda_demo_simulated', '2026-11-04 08:00:00', null);
  await trade('eur', null, 'EUR_USD', 'long', 'oanda_demo_simulated', '2026-11-02 08:00:00', null);
  await log('l1', 'system', 'Forward-Test Crypto BTCUSDT: LONG @ 1', '2026-11-01 08:00:00', 'btc-old');
  await log('l2', 'system', 'Webhook abgelehnt', '2026-11-02 08:00:00');
  await log('l3', 'oanda', 'SPX500 LONG eröffnet @ 1', '2026-11-04 08:00:00', 'spx');
});

describe('GET /api/trades, paged', () => {
  it('returns one page and the number of all matches', async () => {
    const first = await get('/trades?limit=3');
    expect(ids(first)).toEqual(['spx', 'btc-new', 'eur']);
    expect(first.total).toBe(4);
    expect(ids(await get('/trades?limit=3&offset=3'))).toEqual(['btc-old']);
  });

  it('sorts closed trades by closing time', async () => {
    expect(ids(await get('/trades?limit=10&status=closed'))).toEqual(['btc-old', 'btc-new']);
  });

  it('finds trades by market, strategy and direction as they are shown', async () => {
    expect(ids(await get('/trades?limit=10&q=btc%2Fusd%20short'))).toEqual(['btc-new']);
    expect(ids(await get('/trades?limit=10&q=EURUSD'))).toEqual(['eur']);
    expect(ids(await get('/trades?limit=10&q=S%26P%20500'))).toEqual(['spx']);
    expect(ids(await get('/trades?limit=10&q=ict%2Fsmc'))).toEqual(['btc-new', 'btc-old']);
    expect(await get('/trades?limit=10&q=%25')).toEqual({ data: [], total: 0 });
  });

  it('filters by source group', async () => {
    expect(ids(await get('/trades?limit=10&group=mt5'))).toEqual(['spx', 'eur']);
    expect((await get('/trades?limit=10&group=exchange')).total).toBe(2);
  });

  it('answers as before without a limit', async () => {
    const body = await get('/trades');
    expect(body.data).toHaveLength(4);
    expect(body).not.toHaveProperty('total');
  });
});

describe('GET /api/activity-log, paged', () => {
  it('returns one page and the total', async () => {
    const body = await get('/activity-log?limit=2');
    expect(ids(body)).toEqual(['l3', 'l2']);
    expect(body.total).toBe(3);
  });

  it('keeps only rows about trades in the chosen state, source and search', async () => {
    expect(ids(await get('/activity-log?limit=9&status=closed'))).toEqual(['l1']);
    expect(ids(await get('/activity-log?limit=9&group=exchange'))).toEqual(['l1']);
    expect(ids(await get('/activity-log?limit=9&q=s%26p'))).toEqual(['l3']);
  });
});
