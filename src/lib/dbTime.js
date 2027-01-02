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

// How long a trade ran (until now, if it is still open): '45 min', '3 h 20 min',
// '2 T 5 h'.
export function fmtDuration(openedAt, closedAt) {
  const start = parseDbTimestamp(openedAt).getTime();
  const end = closedAt ? parseDbTimestamp(closedAt).getTime() : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return '–';
  const minutes = Math.max(0, Math.round((end - start) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} T ${hours % 24} h`;
}
