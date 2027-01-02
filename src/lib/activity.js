// Marks an activity row as "trade opened" (▸) or "trade closed" (✕), from the
// messages the worker writes: 'Auto-close … TP hit @ …' (checkOpenTrades.js),
// '… eröffnet @ …' (webhook.js), 'Forward-Test …: LONG @ …' (runForwardTests.js).
export function activityMark(message) {
  if (/geschlossen|^Auto-close /.test(message)) return '✕';
  if (/eröffnet @|^Forward-Test .*: (LONG|SHORT) @/.test(message)) return '▸';
  return '·';
}
