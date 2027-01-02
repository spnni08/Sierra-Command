import { describe, it, expect } from 'vitest';
import { positionSize } from '../src/risk/positionSize.js';
import { closeResult } from '../src/simulation/tradeCosts.js';
import { handleWebhookRoute } from '../src/routes/webhook.js';
import { createLocalD1 } from './localD1.js';

const base = { accountUsd: 10_000, riskPct: 1, direction: 'long' };

describe('positionSize', () => {
  it.each([
    ['BTC', 95_000, 94_050],
    ['SOL', 190, 188.1],
    ['EURUSD', 1.16285, 1.15],
  ])('%s: a full stop loses 1 %% of the account', (_, entry, sl) => {
    expect(positionSize({ ...base, entry, sl }) * (entry - sl)).toBeCloseTo(100, 3);
  });

  it('scales with the risk setting and splits it between variants', () => {
    expect(positionSize({ ...base, entry: 100, sl: 90 })).toBe(10);
    expect(positionSize({ ...base, entry: 100, sl: 90, riskPct: 0.5 })).toBe(5);
    expect(positionSize({ ...base, entry: 100, sl: 90, legs: 2 })).toBe(5);
    expect(positionSize({ ...base, direction: 'short', entry: 100, sl: 110 })).toBe(10);
  });

  it('is null without a usable stop', () => {
    expect(positionSize({ ...base, entry: 100, sl: null })).toBeNull();
    expect(positionSize({ ...base, entry: 100, sl: 110 })).toBeNull();
    expect(positionSize({ ...base, entry: 100, sl: 100 })).toBeNull();
  });
});

describe('closeResult', () => {
  it('does not charge the spread twice on simulated forex trades', () => {
    const t = { symbol: 'EURUSD', source: 'oanda_demo_simulated', direction: 'long', entry: 1.16, volume: 1000 };
    expect(closeResult(t, 1.15).costs).toBe(0);
    expect(closeResult({ ...t, source: 'binance_testnet' }, 1.15).costs).toBeCloseTo(0.05, 9); // entry half only
  });
});

describe('webhook position size', () => {
  const post = (db, body) => {
    const url = new URL('https://worker.test/webhook/crypto_ict_smc');
    return handleWebhookRoute(new Request(url, { method: 'POST', body: JSON.stringify(body) }), url, { DB: db });
  };
  const riskUsd = async (db) => {
    const { results } = await db.prepare('SELECT * FROM trades').all();
    return results.map((t) => Math.abs(t.entry - t.sl) * t.volume);
  };

  it('risks 1 % in total on both variants, whatever volume the payload asks for', async () => {
    for (const payload of [{ symbol: 'BTCUSDT', price: 95_000 }, { symbol: 'SOLUSDT', price: 190, volume: 0.01 }]) {
      const db = createLocalD1();
      await post(db, { ...payload, direction: 'long' });
      const risks = await riskUsd(db);
      expect(risks).toHaveLength(2);
      for (const r of risks) expect(r).toBeCloseTo(50, 3);
    }
  });

  it('follows the strategy setting and the demo account', async () => {
    const db = createLocalD1();
    await db.prepare("UPDATE app_settings SET value = '20000' WHERE key = 'demo_account_usd'").run();
    await db.prepare("UPDATE strategy_settings SET risk_per_trade_pct = 0.5 WHERE strategy_id = 'crypto_ict_smc'").run();
    await post(db, { symbol: 'ETHUSDT', direction: 'short', price: 1500 });
    const risks = await riskUsd(db);
    expect(risks[0]).toBeCloseTo(50, 3); // 0.5 % of 20,000, half of it
    expect(risks[1]).toBeCloseTo(100, 3);
  });
});
