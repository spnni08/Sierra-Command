import { describe, it, expect } from 'vitest';
import { decide, findProblems } from '../scripts/watchdog/check-forward.mjs';

const now = Date.parse('2027-01-02T17:00:00Z');
const health = (bars) => ({ forward_tests: { BTCUSDT: '2027-01-02 16:45:00', ETHUSDT: '2027-01-02 16:45:00', SOLUSDT: '2027-01-02 16:45:00', ...bars } });

describe('forward test alarm', () => {
  it('is quiet while every market is evaluated, up to an hour late', () => {
    expect(findProblems(health(), now)).toEqual([]);
    expect(findProblems(health({ BTCUSDT: '2027-01-02 16:00:00' }), now)).toEqual([]);
  });
  it('names the market that stands still, in Berlin time', () => {
    expect(findProblems(health({ ETHUSDT: '2027-01-02 15:45:00' }), now)).toEqual(['ETHUSDT: letzte ausgewertete Kerze 02.01.27, 16:45 Uhr.']);
  });
  it('reports a market without any evaluation and a missing status', () => {
    expect(findProblems(health({ SOLUSDT: null }), now)).toHaveLength(1);
    expect(findProblems({ forward_tests: null }, now)).toHaveLength(1);
  });
  it('opens one issue, keeps it while it lasts, closes it afterwards', () => {
    expect([decide(['x'], null), decide(['x'], {}), decide([], {}), decide([], null)]).toEqual(['open', 'keep', 'close', 'none']);
  });
});
