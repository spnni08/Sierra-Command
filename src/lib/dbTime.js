// D1 timestamps are naive UTC strings ('YYYY-MM-DD HH:MM:SS'). Every place that
// shows one goes through here, so the same trade has the same time
// (Europe/Berlin) on every page.
const BERLIN_TZ = 'Europe/Berlin';

export function parseDbTimestamp(ts) {
  return new Date(String(ts ?? '').replace(' ', 'T') + 'Z');
}

function fmt(ts, options) {
  const d = parseDbTimestamp(ts);
  if (Number.isNaN(d.getTime())) return '–';
  return new Intl.DateTimeFormat('de-DE', { timeZone: BERLIN_TZ, ...options }).format(d);
}

// '09.11.2026, 11:18'
export function fmtBerlinDateTime(ts) {
  return fmt(ts, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// '09.11., 11:18' — compact, for the trade and activity lists.
export function fmtBerlinShort(ts) {
  return fmt(ts, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// '09.11.2026'
export function fmtBerlinDate(ts) {
  return fmt(ts, { day: '2-digit', month: '2-digit', year: 'numeric' });
}
