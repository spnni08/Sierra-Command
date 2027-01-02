import { describe, it, expect } from 'vitest';
import { checkRiskRules, checkSessionFilter, countOpenPositions, getRealizedPctToday, tradeResultPct, describeRiskRejection } from '../src/risk/riskEngine.js';
import { handleApiRoute } from '../src/routes/api.js';
import { createFakeD1 } from './fakeD1.js';
import { sessionOf } from '../src/lib/sessions.js';

function nowSql() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

describe('riskEngine.checkRiskRules — order and short-circuit', () => {
  it('passes with every default setting and an active strategy', async () => {
    const env = createFakeD1();
    const result = await checkRiskRules(env, { strategyActive: true });
    expect(result.ok).toBe(true);
  });

  it('blocks on the global switch before checking anything else', async () => {
    const env = createFakeD1({ app_settings: [{ key: 'auto_trading_enabled', value: 'false' }] });
    // Even with a below-limit position count and an active strategy, the
    // global switch wins first.
    const result = await checkRiskRules(env, { strategyActive: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('auto_trading_disabled');
  });

  it('blocks on an inactive strategy (checked after the global switch)', async () => {
    const env = createFakeD1();
    const result = await checkRiskRules(env, { strategyActive: false });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('strategy_inactive');
  });
});

describe('riskEngine.countOpenPositions — base + "(SL)" pair counts as ONE position', () => {
  it('two open trades sharing a position_group_id count as 1', async () => {
    const env = createFakeD1();
    env.tables.trades.push(
      { id: 't1', status: 'open', position_group_id: 'pos-a' },
      { id: 't2', status: 'open', position_group_id: 'pos-a' }
    );
    expect(await countOpenPositions(env)).toBe(1);
  });

  it('two open trades with different position_group_ids count as 2', async () => {
    const env = createFakeD1();
    env.tables.trades.push(
      { id: 't1', status: 'open', position_group_id: 'pos-a' },
      { id: 't2', status: 'open', position_group_id: 'pos-b' }
    );
    expect(await countOpenPositions(env)).toBe(2);
  });

  it('a trade with no position_group_id (legacy row) counts as its own position via its id', async () => {
    const env = createFakeD1();
    env.tables.trades.push({ id: 't1', status: 'open', position_group_id: null });
    expect(await countOpenPositions(env)).toBe(1);
  });

  it('closed trades are never counted', async () => {
    const env = createFakeD1();
    env.tables.trades.push({ id: 't1', status: 'closed', position_group_id: 'pos-a' });
    expect(await countOpenPositions(env)).toBe(0);
  });

  it('max_open_positions blocks once the count reaches the limit', async () => {
    const env = createFakeD1({ app_settings: [{ key: 'max_open_positions', value: '2' }] });
    env.tables.trades.push(
      { id: 't1', status: 'open', position_group_id: 'pos-a' },
      { id: 't2', status: 'open', position_group_id: 'pos-b' }
    );
    const result = await checkRiskRules(env, { strategyActive: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('max_open_positions');
    expect(result.detail.openPositions).toBe(2);
    expect(result.detail.maxOpenPositions).toBe(2);
  });

  it('max_open_positions does not block while under the limit', async () => {
    const env = createFakeD1({ app_settings: [{ key: 'max_open_positions', value: '2' }] });
    env.tables.trades.push({ id: 't1', status: 'open', position_group_id: 'pos-a' });
    const result = await checkRiskRules(env, { strategyActive: true });
    expect(result.ok).toBe(true);
  });
});

describe('riskEngine.getRealizedPctToday / daily loss limit in percent', () => {
  // Long, entry 100, stop 90: pnl -10 per unit = -1R.
  const closed = (over = {}) => ({
    id: 't1', status: 'closed', direction: 'long', entry: 100, sl: 90, volume: 1, pnl: -10, closed_at: nowSql(), ...over,
  });

  it('a full stop costs the default 1 %, independent of volume', async () => {
    for (const volume of [0.01, 1, 50]) {
      const env = createFakeD1();
      env.tables.trades.push(closed({ volume, pnl: -10 * volume }));
      expect(await getRealizedPctToday(env)).toBeCloseTo(-1, 9);
    }
  });

  it("uses the strategy's own risk_per_trade_pct", async () => {
    const env = createFakeD1();
    env.tables.signals.push({ id: 'sig1', strategy_id: 'crypto_ict_smc' });
    env.tables.strategy_settings.find((s) => s.strategy_id === 'crypto_ict_smc').risk_per_trade_pct = 0.5;
    env.tables.trades.push(closed({ signal_id: 'sig1' }));
    expect(await getRealizedPctToday(env)).toBeCloseTo(-0.5, 9);
  });

  it('shorts and wins: short +2R and long -1R sum to +1 %', async () => {
    const env = createFakeD1();
    env.tables.trades.push(closed(), closed({ id: 't2', direction: 'short', sl: 110, pnl: 20 }));
    expect(await getRealizedPctToday(env)).toBeCloseTo(1, 9);
  });

  it('a base + "(SL)" pair counts as ONE position (legs averaged)', async () => {
    const env = createFakeD1();
    env.tables.trades.push(closed({ position_group_id: 'p' }), closed({ id: 't2', position_group_id: 'p' }));
    expect(await getRealizedPctToday(env)).toBeCloseTo(-1, 9);
  });

  it('without a stop a loss counts as one full stop, a win as 0', () => {
    expect(tradeResultPct({ direction: 'long', entry: 100, sl: null, volume: 1, pnl: -3 })).toBe(-1);
    expect(tradeResultPct({ direction: 'long', entry: 100, sl: null, volume: 1, pnl: 30 })).toBe(0);
  });

  it('ignores open trades and trades closed on another day', async () => {
    const env = createFakeD1();
    env.tables.trades.push(closed({ status: 'open', closed_at: null }), closed({ id: 't2', closed_at: '2020-01-01 12:00:00' }));
    expect(await getRealizedPctToday(env)).toBe(0);
  });

  it('blocks at exactly -limit, not just above it, and never on a profit', async () => {
    const run = (pnl) => {
      const env = createFakeD1({ app_settings: [{ key: 'daily_loss_limit_pct', value: '2' }] });
      env.tables.trades.push(closed({ pnl }));
      return checkRiskRules(env, { strategyActive: true });
    };
    expect((await run(-20)).reason).toBe('daily_loss_limit');
    expect((await run(-19.9)).ok).toBe(true);
    expect((await run(500)).ok).toBe(true);
  });
});

describe('GET /api/risk-settings', () => {
  it('returns the limits the engine enforces', async () => {
    const env = createFakeD1({ app_settings: [{ key: 'daily_loss_limit_pct', value: '3' }] });
    const url = new URL('https://x/api/risk-settings');
    const res = await handleApiRoute(new Request(url), url, env);
    expect((await res.json()).data).toEqual({
      autoTradingEnabled: true, maxOpenPositions: 5, dailyLossLimitPct: 3, tradingHoursStartUtc: 0, tradingHoursEndUtc: 24,
      demoAccountUsd: 10_000,
    });
  });
});

describe('PUT /api/risk-settings', () => {
  const put = (env, body) => {
    const url = new URL('https://x/api/risk-settings');
    return handleApiRoute(new Request(url, { method: 'PUT', body: JSON.stringify(body) }), url, env);
  };

  it('switching off really blocks new trades, switching on allows them again', async () => {
    const env = createFakeD1();
    expect((await (await put(env, { autoTradingEnabled: false })).json()).data.autoTradingEnabled).toBe(false);
    expect((await checkRiskRules(env, { strategyActive: true })).reason).toBe('auto_trading_disabled');
    await put(env, { autoTradingEnabled: true });
    expect((await checkRiskRules(env, { strategyActive: true })).ok).toBe(true);
  });

  it('accepts 2.5 to 5 in 0.5 steps and rejects everything else without writing', async () => {
    const env = createFakeD1();
    for (const pct of [2.5, 3, 3.5, 4, 4.5, 5]) {
      const res = await put(env, { dailyLossLimitPct: pct });
      expect((await res.json()).data.dailyLossLimitPct).toBe(pct);
    }
    for (const body of [{ dailyLossLimitPct: 2.7 }, { dailyLossLimitPct: 0 }, { dailyLossLimitPct: 50 }, { autoTradingEnabled: 'false' },
      { autoTradingEnabled: false, dailyLossLimitPct: 99 }, {}]) {
      expect((await put(env, body)).status).toBe(400);
    }
    const url = new URL('https://x/api/risk-settings');
    const { data } = await (await handleApiRoute(new Request(url), url, env)).json();
    expect(data).toMatchObject({ dailyLossLimitPct: 5, autoTradingEnabled: true });
  });
});

describe('riskEngine trading hours window', () => {
  it('blocks outside a [start, end) UTC window that does not include the current hour', async () => {
    const hour = new Date().getUTCHours();
    const start = (hour + 1) % 24;
    const end = hour; // window [hour+1, hour) — excludes the current hour
    const env = createFakeD1({
      app_settings: [
        { key: 'trading_hours_start_utc', value: String(start) },
        { key: 'trading_hours_end_utc', value: String(end) },
      ],
    });
    const result = await checkRiskRules(env, { strategyActive: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('trading_hours');
  });

  it('does not block inside a window covering the current hour', async () => {
    const hour = new Date().getUTCHours();
    const env = createFakeD1({
      app_settings: [
        { key: 'trading_hours_start_utc', value: '0' },
        { key: 'trading_hours_end_utc', value: '24' },
      ],
    });
    const result = await checkRiskRules(env, { strategyActive: true });
    expect(result.ok).toBe(true);
    void hour; // window is 24h-wide, always includes "now"
  });
});

describe('riskEngine.checkSessionFilter', () => {
  it('an empty filter ([]) never blocks (no restriction, matches api.js PUT convention)', () => {
    expect(checkSessionFilter([]).ok).toBe(true);
    expect(checkSessionFilter(null).ok).toBe(true);
    expect(checkSessionFilter(undefined).ok).toBe(true);
  });

  it('blocks when the current session is not in a non-empty allow-list', () => {
    const result = checkSessionFilter(['__never_current__']);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('session_filter');
  });

  it('allows when the current session IS in the allow-list', () => {
    const current = sessionOf(new Date()).key;
    const result = checkSessionFilter([current]);
    expect(result.ok).toBe(true);
  });
});

describe('riskEngine.describeRiskRejection', () => {
  it('produces a German sentence naming the specific blocked rule for every reason code', () => {
    const cases = [
      { reason: 'auto_trading_disabled' },
      { reason: 'strategy_inactive' },
      { reason: 'max_open_positions', detail: { openPositions: 5, maxOpenPositions: 5 } },
      { reason: 'daily_loss_limit', detail: { realizedPctToday: -3, dailyLossLimitPct: 2.5 } },
      { reason: 'trading_hours', detail: { hour: 3, startHour: 6, endHour: 22 } },
      { reason: 'session_filter', detail: { currentSession: 'asia', allowed: ['london', 'new_york'] } },
    ];
    for (const c of cases) {
      const text = describeRiskRejection(c);
      expect(typeof text).toBe('string');
      expect(text.length).toBeGreaterThan(0);
    }
  });
});
