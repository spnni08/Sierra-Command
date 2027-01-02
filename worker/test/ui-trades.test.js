import { describe, it, expect } from 'vitest';
import { tradePnl, byClosedAtDesc, activityForTrades } from '../../src/lib/trades.js';
import { pnlDisplay, fmtUsd } from '../../src/lib/pnlFormat.js';
import { fmtUsd as statsFmtUsd, fmtBerlinDateTime } from '../../src/lib/statsFormat.js';
import { fmtBerlinShort } from '../../src/lib/dbTime.js';
import { activityMark } from '../../src/lib/activity.js';

// The UI has no test runner of its own, so its pure helpers are tested here
// (same approach as adapter-status-ui.test.js).
describe('UI trade helpers', () => {
  const live = new Map([['a', { pnl: 285.22 }]]);

  it('shows the stored result for a closed trade, not one from the current price', () => {
    expect(tradePnl({ id: 'a', status: 'closed', pnl: 11.35 }, live)).toBe(11.35);
    expect(tradePnl({ id: 'a', status: 'closed', pnl: 0 }, live)).toBe(0);
    expect(tradePnl({ id: 'a', status: 'closed', pnl: null }, live)).toBe(null);
  });

  it('values an open trade at the current price', () => {
    expect(tradePnl({ id: 'a', status: 'open', pnl: null }, live)).toBe(285.22);
    expect(tradePnl({ id: 'b', status: 'open', pnl: null }, live)).toBe(null);
  });

  it('sorts by closing time, newest first', () => {
    const rows = [
      { id: 'opened-last', opened_at: '2026-11-06 09:00:00', closed_at: '2026-11-06 12:00:00' },
      { id: 'closed-last', opened_at: '2026-11-05 09:00:00', closed_at: '2026-11-09 10:18:00' },
    ];
    expect(rows.sort(byClosedAtDesc).map((t) => t.id)).toEqual(['closed-last', 'opened-last']);
  });

  it('keeps only activity rows about the listed trades', () => {
    const activity = [{ id: 1, related_trade_id: 'a' }, { id: 2, related_trade_id: null }, { id: 3, related_trade_id: 'x' }];
    expect(activityForTrades(activity, [{ id: 'a' }]).map((a) => a.id)).toEqual([1]);
  });

  it('uses dollars and Berlin time everywhere', () => {
    expect(pnlDisplay(11.35).text).toBe('+11,35 $');
    expect(statsFmtUsd).toBe(fmtUsd);
    expect(fmtBerlinShort('2026-11-09 10:18:00')).toBe('09.11., 11:18');
    expect(fmtBerlinShort('2026-07-09 10:18:00')).toBe('09.07., 12:18');
    expect(fmtBerlinDateTime('2026-11-09 10:18:00')).toBe('09.11.2026, 11:18');
    expect(fmtBerlinShort(null)).toBe('–');
  });

  it('recognises the messages the worker writes', () => {
    expect(activityMark('Auto-close BTCUSDT SHORT t1: TP hit @ 1 (pnl 2.0000)')).toBe('✕');
    expect(activityMark('Forward-Test ICT/SMC ETHUSDT: SHORT @ 3000 (SL 1, TP 2)')).toBe('▸');
    expect(activityMark('Forward-Test ICT/SMC ETHUSDT: Signal SHORT, aber kein Trade — x')).toBe('·');
    expect(activityMark('Webhook /webhook/x BTCUSDT LONG 0.01 eröffnet @ 1 (SL a, TP b)')).toBe('▸');
  });
});
