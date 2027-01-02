import { describe, it, expect } from 'vitest';
import { openRisk } from '../../src/lib/openRisk.js';

// src/lib has no test runner of its own (see ui-trades.test.js).
describe('openRisk', () => {
  const long = { id: 'a', direction: 'long', entry: 90000, sl: 89000, volume: 0.05 };

  it('adds up the loss at the stop and counts both variants as one position', () => {
    const trades = [{ ...long, position_group_id: 'g' }, { ...long, id: 'b', position_group_id: 'g' }];
    expect(openRisk(trades)).toEqual({ usd: 100, withoutStop: 0, positions: 1 });
  });

  it('handles shorts, stops in profit and missing stops', () => {
    const trades = [
      { id: 'short', direction: 'short', entry: 100, sl: 102, volume: 10 },
      { ...long, id: 'trailed', sl: 91000 },
      { ...long, id: 'none', sl: null },
    ];
    expect(openRisk(trades)).toEqual({ usd: 20, withoutStop: 1, positions: 3 });
  });

  it('uses the trailed stop, not the original one', () => {
    expect(openRisk([{ ...long, current_sl: 89800 }]).usd).toBe(10);
    expect(openRisk([{ ...long, current_sl: 90500 }]).usd).toBe(0);
  });

  it('is zero without open trades', () => {
    expect(openRisk([])).toEqual({ usd: 0, withoutStop: 0, positions: 0 });
  });
});
