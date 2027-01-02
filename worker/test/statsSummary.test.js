import { describe, it, expect, beforeEach } from 'vitest';
import { handleStatsRoute } from '../src/routes/stats.js';
import { createLocalD1 } from './localD1.js';

let db;
let n;
beforeEach(() => { db = createLocalD1(); n = 0; });

async function addStrategy(id, name) {
  await db.prepare('INSERT INTO strategies (id, name) VALUES (?, ?)').bind(id, name).run();
}
// 1 unit, stop 10 away: pnl 10 = 1R.
async function addTrade(strategyId, over = {}) {
  const id = `t${++n}`;
  if (strategyId) {
    await db.prepare("INSERT INTO signals (id, strategy_id, symbol, timestamp, score) VALUES (?, ?, 'BTCUSDT', '2026-10-01 10:00:00', 1)").bind(`s${n}`, strategyId).run();
  }
  const t = {
    id, signal_id: strategyId ? `s${n}` : null, symbol: 'BTCUSDT', direction: 'long', entry: 100, sl: 90, tp: 120, volume: 1,
    source: 'binance_testnet', status: 'closed', pnl: 10, opened_at: '2026-10-01 10:00:00', closed_at: '2026-10-01 12:00:00', ...over,
  };
  const cols = Object.keys(t);
  await db.prepare(`INSERT INTO trades (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...Object.values(t)).run();
}
async function stats(query = 'source=demo', path = 'strategies') {
  const url = new URL(`https://w.test/stats/${path}?${query}`);
  return (await (await handleStatsRoute(new Request(url), url, { DB: db })).json()).data;
}

describe('GET /stats/strategies summary', () => {
  it('accounts for every closed trade, including removed strategies, no strategy and no result', async () => {
    await addStrategy('old_trend', 'Alter Trend');
    await addStrategy('old_trend_sl', 'Alter Trend (SL)');
    await addTrade('crypto_ict_smc');
    for (const day of ['01', '02', '03']) {
      const opened_at = `2026-10-${day} 08:00:00`;
      await addTrade('old_trend', { opened_at, pnl: -10 });
      await addTrade('old_trend_sl', { opened_at, pnl: 20 });
    }
    await addTrade(null);
    await addTrade('old_trend', { pnl: null });
    await addTrade('crypto_ict_smc', { status: 'open', pnl: null, closed_at: null });
    await addTrade('crypto_ict_smc', { source: 'binance_live' });

    const { rows, summary } = await stats();
    expect(rows.reduce((sum, r) => sum + r.tradeCount, 0)).toBe(1);
    expect(summary.closedCount).toBe(9);
    expect(summary.withoutResult).toBe(1);
    expect(summary.total).toMatchObject({ tradeCount: 1, ideaCount: 1, pnlTotalR: 1 });
    expect(summary.former).toMatchObject([
      { strategyId: 'old_trend', name: 'Alter Trend', tradeCount: 6, ideaCount: 3, pnlTotalR: 1.5, winRate: 1 },
      { strategyId: null, name: null, tradeCount: 1, ideaCount: 1 },
    ]);
  });

  it('counts the normal and the SL trade of one signal as one idea', async () => {
    await addTrade('crypto_ict_smc', { position_group_id: 'p1', pnl: -10 });
    await addTrade('crypto_ict_smc_sl', { position_group_id: 'p1', pnl: -4, closed_at: '2026-10-01 11:00:00' });
    await addTrade('crypto_ict_smc', { position_group_id: 'p2', pnl: 20 });
    await addTrade('ict_sweep_mss', { position_group_id: 'p3', pnl: 20 }); // same bar, other strategy

    const { rows, summary } = await stats();
    expect(rows.find((r) => r.strategyId === 'crypto_ict_smc_sl').tradeCount).toBe(1);
    expect(summary.total.tradeCount).toBe(4);
    expect(summary.total.ideaCount).toBe(3);
    expect(summary.total.pnlTotalR).toBeCloseTo(-0.7 + 2 + 2, 9);
    expect(summary.total.winRate).toBeCloseTo(2 / 3, 9);
    expect(summary.total.pnlTotalUsd).toBe(26); // the money actually booked
  });

  it('reports R after costs, and the real exit price next to it', async () => {
    await addTrade('crypto_ict_smc', { pnl: -12, exit_price: 90, costs: 2 });
    await addTrade('crypto_ict_smc', { pnl: -10, opened_at: '2026-10-02 10:00:00' });
    const { rows, summary } = await stats();
    expect(rows.find((r) => r.strategyId === 'crypto_ict_smc').pnlTotalR).toBeCloseTo(-2.2, 9);
    expect(summary.total.withoutCosts).toBe(1);

    const detail = await stats('source=demo&tradesSort=openedAt&tradesDir=asc', 'strategy/crypto_ict_smc');
    expect(detail.trades.rows.map((t) => [t.exit, t.realizedR])).toEqual([[90, -1.2], [90, -1]]);
  });
});
