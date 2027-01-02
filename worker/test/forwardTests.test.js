import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import worker from '../src/index.js';
import { checkOpenTrades, toSql } from '../src/cron/checkOpenTrades.js';
import { runForwardTests } from '../src/forward/runForwardTests.js';
import { simulateCandles } from '../src/backtest/rueckblick/simulateCandles.js';
import { ADAPTERS } from '../src/backtest/adapters.js';
import { getStrategy } from '../src/strategies/index.js';
import { createLocalD1 } from './localD1.js';

const MIN = 60_000;
const BAR = 15 * MIN;
const START = Date.parse('2026-12-01T00:00:00Z');
const DAYS = 12;
const TRADE_FROM = START + 4 * 86_400_000;
const END = START + DAYS * 86_400_000;

// Reproducible 1m random walk with bursts, so sweeps, gaps and impulses occur.
function randomMinutes(seed) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let price = 50_000;
  return Array.from({ length: DAYS * 1440 }, (_, i) => {
    const open = price;
    const size = rnd() < 0.02 ? 0.004 : 0.0006;
    const close = open * (1 + (rnd() - 0.5) * size);
    const high = Math.max(open, close) * (1 + rnd() * 0.0002);
    const low = Math.min(open, close) * (1 - rnd() * 0.0002);
    price = close;
    return { timestamp: START + i * MIN, open, high, low, close };
  });
}

function aggregate(minutes, size) {
  const out = [];
  for (let i = 0; i < minutes.length; i += size) {
    const part = minutes.slice(i, i + size);
    out.push({
      timestamp: part[0].timestamp, open: part[0].open, close: part.at(-1).close,
      high: Math.max(...part.map((c) => c.high)), low: Math.min(...part.map((c) => c.low)),
    });
  }
  return out;
}

const minutes = randomMinutes(32);
const series = { 1: minutes, 15: aggregate(minutes, 15), 60: aggregate(minutes, 60), 240: aggregate(minutes, 240) };
let now = TRADE_FROM;

async function exchange(input) {
  const url = new URL(input);
  if (url.searchParams.get('pair') !== 'XBTUSD') return new Response('', { status: 503 });
  const interval = Number(url.searchParams.get('interval'));
  const upTo = Math.floor((now - START) / (interval * MIN)) + 1;
  const rows = series[interval].slice(Math.max(0, upTo - 720), upTo);
  return Response.json({
    error: [],
    result: { XXBTZUSD: rows.map((c) => [c.timestamp / 1000, c.open, c.high, c.low, c.close, 0, 1, 1]), last: 0 },
  });
}

async function setSettings(db, settings) {
  for (const [key, value] of Object.entries(settings)) {
    await db.prepare('UPDATE app_settings SET value = ? WHERE key = ?').bind(value, key).run();
  }
}
const OPEN_LIMITS = { max_open_positions: '999', daily_loss_limit_pct: '999', trading_hours_start_utc: '0', trading_hours_end_utc: '0' };
const loadTrades = async (db) =>
  (await db.prepare('SELECT t.*, s.strategy_id FROM trades t JOIN signals s ON s.id = t.signal_id ORDER BY t.opened_at').all()).results;

beforeAll(() => vi.stubGlobal('fetch', exchange));
afterAll(() => vi.unstubAllGlobals());

describe('forward tests', () => {
  let db;
  let trades;
  beforeAll(async () => {
    db = createLocalD1();
    await setSettings(db, OPEN_LIMITS);
    for (now = TRADE_FROM + MIN; now < END; now += BAR) {
      await checkOpenTrades({ DB: db }, now);
      await runForwardTests({ DB: db }, now);
    }
    trades = await loadTrades(db);
  });

  it.each(Object.keys(ADAPTERS))('%s opens and closes the same trades live as in the backtest', (id) => {
    const expected = simulateCandles({
      candles: series[15], strategy: getStrategy(id), adapter: ADAPTERS[id], warmupBars: 45, from: TRADE_FROM,
    }).filter((t) => t.reason !== 'period_end');
    expect(expected.length).toBeGreaterThan(0);

    const live = trades.filter((t) => t.strategy_id === id && t.status === 'closed');
    const view = (t) => `${t.opened_at} ${t.direction} ${t.entry.toFixed(1)} ${t.exit_price.toFixed(0)}`;
    expect(live.map(view)).toEqual(
      expected.map((t) => view({
        opened_at: toSql(t.openedAt), direction: t.side, entry: t.entry,
        exit_price: t.exit,
      }))
    );
  });

  it('sizes every position for 1 % risk, shared by variants opened together, and charges costs', () => {
    const byPosition = Map.groupBy(trades, (t) => t.position_group_id);
    expect([...byPosition.values()].some((legs) => legs.length === 2)).toBe(true);
    for (const legs of byPosition.values()) {
      const riskUsd = legs.reduce((sum, t) => sum + Math.abs(t.entry - t.sl) * t.volume, 0);
      expect(riskUsd).toBeCloseTo(100, 3); // 1 % of the 10,000 $ demo account
    }
    const closed = trades.filter((t) => t.status === 'closed');
    for (const t of closed) {
      const move = (t.direction === 'long' ? 1 : -1) * (t.exit_price - t.entry) * t.volume;
      // BTC: 0.1 % fee and 0.01 % half spread per side.
      expect(t.costs).toBeCloseTo((t.entry + t.exit_price) * t.volume * 0.0011, 6);
      expect(t.pnl).toBeCloseTo(move - t.costs, 6);
    }
  });

  it('keeps the initial stop and stores the trailed one separately', () => {
    const moved = trades.filter((t) => t.current_sl != null);
    expect(moved.length).toBeGreaterThan(0);
    for (const t of moved) {
      expect(t.exit_mode).toBe('trailing');
      expect(t.direction === 'long' ? t.current_sl > t.sl : t.current_sl < t.sl).toBe(true);
    }
  });

  it('marks trades as 15m and shows the last evaluated bar on /health', async () => {
    expect(new Set(trades.map((t) => t.timeframe))).toEqual(new Set(['15m']));
    const health = await (await worker.fetch(new Request('https://worker.test/health'), { DB: db })).json();
    expect(health.forward_tests).toEqual({ BTCUSDT: toSql(END - BAR), ETHUSDT: null, SOLUSDT: null });
  });
});

describe('forward tests: one bar with a signal', () => {
  const signalBar = () => {
    const [first] = simulateCandles({
      candles: series[15], strategy: getStrategy('crypto_ict_smc'), adapter: ADAPTERS.crypto_ict_smc, warmupBars: 45, from: TRADE_FROM,
    });
    return first.openedAt + MIN;
  };

  it('opens both variants as one position, and only once', async () => {
    const db = createLocalD1();
    await setSettings(db, { ...OPEN_LIMITS, max_open_positions: '1' });
    now = signalBar();
    const first = await runForwardTests({ DB: db }, now);
    expect(first.opened).toHaveLength(2);
    await db.prepare("DELETE FROM app_settings WHERE key LIKE 'forward_last_bar_%'").run(); // simulates a lost state
    await runForwardTests({ DB: db }, now);
    const trades = await loadTrades(db);
    expect(trades).toHaveLength(2);
    expect(new Set(trades.map((t) => t.position_group_id)).size).toBe(1);
    expect(trades.map((t) => t.risk_per_trade_pct)).toEqual([1, 1]);
  });

  it('respects the risk rules and logs why no trade was opened', async () => {
    const db = createLocalD1();
    await setSettings(db, { ...OPEN_LIMITS, auto_trading_enabled: 'false' });
    now = signalBar();
    expect((await runForwardTests({ DB: db }, now)).opened).toEqual([]);
    const { results } = await db.prepare('SELECT message FROM activity_log').all();
    expect(results[0].message).toMatch(/kein Trade — Automatischer Handel ist global deaktiviert/);
  });
});
