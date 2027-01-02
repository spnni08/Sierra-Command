import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { createLocalD1 } from './localD1.js';
import { getRiskSettings } from '../src/risk/riskEngine.js';
import { handleStatsRoute } from '../src/routes/stats.js';

const MIGRATION = readFileSync(new URL('../migrations/open-trading-hours.sql', import.meta.url), 'utf8');

const setWindow = async (db, start, end) => {
  await db.prepare("UPDATE app_settings SET value = ? WHERE key = 'trading_hours_start_utc'").bind(start).run();
  await db.prepare("UPDATE app_settings SET value = ? WHERE key = 'trading_hours_end_utc'").bind(end).run();
};
const window = async (db) => {
  const { tradingHoursStartUtc, tradingHoursEndUtc } = await getRiskSettings({ DB: db });
  return [tradingHoursStartUtc, tradingHoursEndUtc];
};

describe('trading hours default', () => {
  it('a fresh database is open around the clock', async () => {
    expect(await window(createLocalD1())).toEqual([0, 24]);
  });

  it.each([
    ['moves the former 6-22 default', ['6', '22'], [0, 24]],
    ['keeps a custom window', ['6', '20'], [6, 20]],
  ])('deploy migration %s', async (_name, before, after) => {
    const db = createLocalD1();
    await setWindow(db, ...before);
    await db.prepare(MIGRATION).run();
    expect(await window(db)).toEqual(after);
    await db.prepare(MIGRATION).run();
    expect(await window(db)).toEqual(after);
  });
});

describe('GET /stats/strategies — session breakdown of demo trades', () => {
  it('groups by entry time and counts the weekend across sessions', async () => {
    const db = createLocalD1();
    const addTrade = async (id, openedAt, pnl) => {
      await db.prepare("INSERT INTO signals (id, strategy_id, symbol, timestamp, score) VALUES (?, 'crypto_ict_smc', 'BTCUSDT', ?, 1)").bind(`s-${id}`, openedAt).run();
      await db.prepare(`INSERT INTO trades (id, signal_id, symbol, direction, entry, sl, tp, volume, source, status, pnl, timeframe, opened_at, closed_at)
        VALUES (?, ?, 'BTCUSDT', 'long', 100, 90, 120, 1, 'binance_testnet', 'closed', ?, '15m', ?, '2026-01-20 00:00:00')`).bind(id, `s-${id}`, pnl, openedAt).run();
    };
    await addTrade('a', '2026-01-14 02:00:00', 20); // Wednesday, Asia
    await addTrade('b', '2026-01-17 03:00:00', -10); // Saturday, Asia
    await addTrade('c', '2026-01-14 23:00:00', -10); // Wednesday, no session open

    const url = new URL('https://x/stats/strategies?source=demo');
    const { data } = await (await handleStatsRoute(new Request(url), url, { DB: db })).json();
    const row = data.rows.find((r) => r.strategyId === 'crypto_ict_smc');
    const by = Object.fromEntries(row.bySession.map((s) => [s.session, s]));
    expect(by.Asia).toMatchObject({ tradeCount: 2, winRate: 0.5, pnlTotalR: 1 });
    expect(by['Außerhalb']).toMatchObject({ tradeCount: 1, pnlTotalR: -1 });
    expect(row.weekend).toMatchObject({ tradeCount: 1, pnlTotalR: -1 });
  });
});
