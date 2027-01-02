import { describe, it, expect } from 'vitest';
import { checkBacktestRun, meanRange } from '../../src/lib/backtestCheck.js';

const DAY = 86_400_000;
// 100 days, price 100 -> 80. Trades spread evenly; 1 R = 100 $.
function run(rs, { costR = 0.1, min = 30 } = {}) {
  return {
    candles: Array.from({ length: 101 }, (_, i) => [i * DAY, 100 - i * 0.2, 101, 79, 100 - i * 0.2]),
    options: { capital: 10_000, risk_pct: 1, fee_pct: 0.1, slippage_pct: 0 },
    minMeaningfulTrades: min,
    trades: rs.map((r, i) => ({ r, pnl: r * 100, costs: costR * 100, entry: 100, exit: 100, volume: 25, openedAt: ((i + 0.5) / rs.length) * 100 * DAY })),
  };
}
const repeat = (pattern, n) => Array.from({ length: n }, (_, i) => pattern[i % pattern.length]);

describe('checkBacktestRun', () => {
  it('adds the costs back for the result before costs', () => {
    const c = checkBacktestRun(run(repeat([1, -0.5], 40)));
    expect(c.net.avgR).toBeCloseTo(0.25, 10);
    expect(c.gross.avgR).toBeCloseTo(0.35, 10);
  });

  it.each([
    ['too_few', repeat([2, 1], 29), {}],
    ['edge', repeat([2, -1], 200), {}],
    ['edge_uneven', [...repeat([3, 1], 50), ...repeat([-0.3, -0.1], 150)], {}],
    ['unproven', repeat([1, -1], 100), {}],
    ['costs_eat_edge', repeat([0.5, -1], 200), { costR: 0.8 }],
    ['loss', repeat([0.5, -1], 200), { costR: 0.1 }],
  ])('verdict %s', (verdict, rs, options) => {
    expect(checkBacktestRun(run(rs, options)).verdict).toBe(verdict);
  });

  it('puts every trade into exactly one of four sections', () => {
    const c = checkBacktestRun(run(repeat([1], 40)));
    expect(c.sections.map((s) => s.tradeCount)).toEqual([10, 10, 10, 10]);
    expect(c.positiveSections).toBe(4);
  });

  it('compares with buying and holding, both after costs', () => {
    const c = checkBacktestRun(run(repeat([1, -0.5], 40)));
    expect(c.strategyReturn).toBeCloseTo(0.1, 10);
    // Each trade paid 10 $ on 5,000 $ turnover, so 0.2% per side, spread included.
    expect(c.holdReturn).toBeCloseTo((80 * 0.998) / (100 * 1.002) - 1, 10);
  });

  it('survives a run without trades', () => {
    const c = checkBacktestRun(run([]));
    expect(c).toMatchObject({ verdict: 'too_few', net: { avgR: null, range: null }, strategyReturn: 0 });
  });
});

it('meanRange matches the normal approximation and is repeatable', () => {
  const values = repeat([1, -1], 400); // standard error 0.05
  const [lo, hi] = meanRange(values);
  expect(lo).toBeCloseTo(-0.098, 1);
  expect(hi).toBeCloseTo(0.098, 1);
  expect(hi - lo).toBeGreaterThan(0.17);
  expect(hi - lo).toBeLessThan(0.22);
  expect(meanRange(values)).toEqual([lo, hi]);
});
