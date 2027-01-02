import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runBacktest } from '../src/backtest/engine.js';
import { resolveWindow } from '../src/backtest/window.js';
import { ADAPTERS, ADAPTER_WARMUP_BARS } from '../src/backtest/adapters.js';
import { simulateCandles, tradeNetR } from '../src/backtest/rueckblick/simulateCandles.js';
import { getStrategy } from '../src/strategies/index.js';
import { handleStatsRoute } from '../src/routes/stats.js';
import { loadHistory15m, packCandles, unpackCandles } from '../src/market/candleHistory.js';
import { checkBacktest, getBacktestStatus } from '../src/backtest/selfCheck.js';
import { createLocalD1 } from './localD1.js';

const BAR = 900_000;
const DAY = 86_400_000;
const START = '2026-11-01';
const END = '2026-11-20';

// Deterministic random walk, one candle per 15m bar since 2026-10-01.
const FIRST = Date.parse('2026-10-01T00:00:00Z');
const MARKET = (() => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let price = 50_000;
  return Array.from({ length: 80 * 96 }, (_, i) => {
    const open = price;
    const close = open * (1 + (rnd() - 0.5) * 0.012);
    price = close;
    return { timestamp: FIRST + i * BAR, open, close, high: Math.max(open, close) * (1 + rnd() * 0.002), low: Math.min(open, close) * (1 - rnd() * 0.002) };
  });
})();
const candleFile = async (input) => {
  expect(String(input)).toMatch(/kerzen-daten\/BTCUSDT-15m\.json$/);
  return Response.json(packCandles(MARKET));
};

describe('runBacktest', () => {
  let env;
  beforeEach(() => {
    env = { DB: createLocalD1() };
    vi.stubGlobal('fetch', vi.fn(candleFile));
  });
  afterEach(() => vi.unstubAllGlobals());
  const run = (more = {}) => runBacktest({ strategyId: 'crypto_ict_smc', symbol: 'BTCUSDT', start: START, end: END, ...more }, env);

  it.each(['crypto_ict_smc', 'crypto_ict_smc_sl'])('%s: same trades and net R as the shared 15m simulation', async (strategyId) => {
    const res = await run({ strategyId });
    const from = Date.parse(START);
    const expected = simulateCandles({
      candles: MARKET.filter((c) => c.timestamp >= from - 720 * BAR && c.timestamp < Date.parse(END) + DAY),
      strategy: getStrategy(strategyId), adapter: ADAPTERS[strategyId], warmupBars: ADAPTER_WARMUP_BARS[strategyId], from,
    });
    expect(res.candleTimeframe).toBe('15m');
    expect(res.candleCount).toBe(20 * 96);
    expect(expected.length).toBeGreaterThan(5);
    expect(res.trades.map((t) => t.openedAt)).toEqual(expected.map((t) => t.openedAt));
    res.trades.forEach((t, i) => expect(t.r).toBeCloseTo(tradeNetR(expected[i], 0.0011), 8)); // 0.1% fee + half of 0.02% spread
  });

  it('sizes every trade to the same risk and scales with capital and risk', async () => {
    const res = await run();
    for (const t of res.trades) {
      expect(t.volume * Math.abs(t.entry - t.sl)).toBeCloseTo(100, 6); // 1% of 10,000
      expect(t.pnl).toBeCloseTo(t.r * 100, 6);
    }
    const double = await run({ options: { capital: 5000, risk_pct: 4 } });
    expect(double.metrics.netPnl).toBeCloseTo(res.metrics.netPnl * 2, 6);
    expect(double.metrics.totalR).toBeCloseTo(res.metrics.totalR, 8);
  });

  it('applies fee and slippage per side', async () => {
    const res = await run({ options: { fee_pct: 0.05, slippage_pct: 0.03 } });
    const [t] = res.trades;
    expect(t.costs).toBeCloseTo((t.entry + t.exit) * t.volume * (0.0005 + 0.0003 + 0.0001), 8);
  });

  it('stores run and trades; the statistics page reports the same net R', async () => {
    const res = await run();
    const url = new URL('https://x/stats/strategies?source=backtest');
    const { data } = await (await handleStatsRoute(new Request(url), url, env)).json();
    const row = data.rows.find((r) => r.strategyId === 'crypto_ict_smc');
    expect(row.tradeCount).toBe(res.trades.length);
    expect(row.pnlTotalR).toBeCloseTo(res.metrics.totalR, 6);
    expect(res.run).toMatchObject({ trade_count: res.trades.length, timeframe_start: START, timeframe_end: END });
  });

  it('fails openly instead of testing coarser candles', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 403 }));
    expect(await run()).toMatchObject({ error: 'candle_fetch_failed', message: 'candle_file_error:403' });
  });

  it('refuses wrong markets, periods and options before loading anything', async () => {
    expect((await run({ symbol: 'EURUSD' })).error).toBe('unsupported_asset_class');
    expect((await run({ symbol: 'XAUUSD' })).error).toBe('unsupported_symbol');
    expect((await run({ start: '2025-01-01' })).error).toBe('invalid_window');
    expect((await run({ options: { risk_pct: 50 } })).error).toBe('invalid_option');
    expect((await run({ options: { capital: 'viel' } })).error).toBe('invalid_option');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('resolveWindow', () => {
  const now = Date.parse('2027-01-02T12:00:00Z');
  it('defaults to the last 30 days', () => {
    expect(resolveWindow('crypto', undefined, undefined, now)).toEqual({ startMs: now - 30 * DAY, endMs: now });
  });
  it('includes the whole end day, but never the future', () => {
    expect(resolveWindow('crypto', '2026-12-01', '2026-12-10', now).endMs).toBe(Date.parse('2026-12-11'));
    expect(resolveWindow('crypto', '2026-12-01', '2027-01-02', now).endMs).toBe(now);
  });
  it.each([['2026-12-10', '2026-12-01'], ['gestern', undefined], ['2025-12-20', '2026-12-30'], ['2025-10-01', '2025-11-01']])('refuses %s to %s', (a, b) => {
    expect(resolveWindow('crypto', a, b, now).error).toBe('invalid_window');
  });
});

describe('candle history', () => {
  afterEach(() => vi.unstubAllGlobals());
  const last = MARKET.at(-1).timestamp;
  const now = last + 6 * BAR + 60_000;
  const kraken = (until) =>
    Array.from({ length: 720 }, (_, i) => [(until - (719 - i) * BAR) / 1000, '1', '3', '0.5', '2', '0', '7', 1]);
  const stub = (rows) => vi.stubGlobal('fetch', async (input) =>
    String(input).includes('kraken.com') ? Response.json({ error: [], result: { X: rows } }) : Response.json(packCandles(MARKET)));

  it('packs and unpacks without loss, including gaps', () => {
    const gappy = MARKET.slice(0, 50).filter((_, i) => i !== 7);
    expect(unpackCandles(JSON.parse(JSON.stringify(packCandles(gappy))))).toEqual(gappy);
  });

  it('adds the newest closed bars from the exchange, each bar once', async () => {
    stub(kraken(last + 6 * BAR));
    const candles = await loadHistory15m('BTCUSDT', last - 99 * BAR, now, now);
    expect(candles).toHaveLength(105);
    expect(candles.every((c, i) => i === 0 || c.timestamp - candles[i - 1].timestamp === BAR)).toBe(true);
    expect(candles[99]).toEqual(MARKET.at(-1));
    expect(candles[100].close).toBe(2);
  });

  it('refuses a period the data does not cover', async () => {
    stub(kraken(last + 6 * BAR));
    await expect(loadHistory15m('BTCUSDT', FIRST - 30 * DAY, FIRST + 30 * DAY, now)).rejects.toThrow(/candles_incomplete/);
  });

  it('the self check reports failures in /health and retries sooner', async () => {
    const env = { DB: createLocalD1() };
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    await checkBacktest(env, now);
    expect(await getBacktestStatus(env)).toMatchObject({ error: 'candle_file_error:404' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    await checkBacktest(env, now + 5 * 60_000);
    expect(fetch).not.toHaveBeenCalled();
    await checkBacktest(env, now + 16 * 60_000);
    expect(await getBacktestStatus(env)).toMatchObject({ error: 'candle_file_error:500' });
  });
});
