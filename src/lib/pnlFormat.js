// Shared P/L number formatting + color used by every open/closed trades
// table (ProTerminal, LogPage). Green for profit, red for loss, neutral
// text color for exactly zero or "no value at all".
export function fmtPnlNum(v, dec = 2) {
  return (v >= 0 ? '+' : '−') + Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

// Every P/L in this app is price distance × volume on a USD-quoted market
// (BTCUSDT, EURUSD, SPX500, ...), so the amount is in dollars. Nothing converts
// to euros, so nothing may be labelled '€'.
export function fmtUsd(v, dec = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–';
  return fmtPnlNum(v, dec) + ' $';
}

export function pnlDisplay(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return { text: '–', color: 'var(--txt2)' };
  }
  if (value === 0) return { text: fmtUsd(value), color: 'var(--txt)' };
  return { text: fmtUsd(value), color: value > 0 ? 'var(--pos)' : 'var(--neg)' };
}

/** Epoch ms -> "13:05" Berlin time, with the date if it is not today's. */
export function fmtClock(ms) {
  if (!Number.isFinite(ms)) return '—';
  const opts = { timeZone: 'Europe/Berlin' };
  const time = new Date(ms).toLocaleTimeString('de-DE', { ...opts, hour: '2-digit', minute: '2-digit' });
  const day = new Date(ms).toLocaleDateString('de-DE', { ...opts, day: '2-digit', month: '2-digit' });
  const today = new Date().toLocaleDateString('de-DE', { ...opts, day: '2-digit', month: '2-digit' });
  return day === today ? time : `${day} ${time}`;
}

/**
 * What is wrong with a floating total, or null if every price is current.
 * `livePnl`: values of useLiveTradePnl's Map for the open trades.
 */
export function livePriceWarning(livePnl) {
  const missing = livePnl.filter((p) => p.pnl === null && !p.loading).length;
  const stale = livePnl.filter((p) => p.pnl !== null && p.stale);
  const parts = [];
  if (missing > 0) parts.push(`unvollständig: ${missing} von ${livePnl.length} ohne Kurs`);
  if (stale.length > 0) parts.push(`${stale.length} mit altem Kurs (Stand ${fmtClock(Math.min(...stale.map((p) => p.asOf)))})`);
  return parts.length > 0 ? parts.join(' · ') : null;
}
