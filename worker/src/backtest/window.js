// Requested backtest period -> actual [start, end] in epoch ms.
const DAY_MS = 86_400_000;
export const DEFAULT_WINDOW_DAYS = 30;
// Crypto: what ../market/candleHistory.js holds. Forex/index: Twelve Data
// allows 8 requests per minute and needs one per 50 days.
export const MAX_WINDOW_DAYS = { crypto: 365, forex_index: 180 };

const parse = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN);

/** `start`/`end`: 'YYYY-MM-DD' (UTC days, end day included), both optional. */
export function resolveWindow(assetClass, start, end, now = Date.now()) {
  const endMs = end ? Math.min(parse(end) + DAY_MS, now) : now;
  const startMs = start ? parse(start) : endMs - DEFAULT_WINDOW_DAYS * DAY_MS;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { error: 'invalid_window', message: 'Ungültiges Datum.' };
  }
  if (startMs >= endMs) return { error: 'invalid_window', message: 'Der Beginn muss vor dem Ende liegen.' };
  const maxDays = MAX_WINDOW_DAYS[assetClass];
  if (endMs - startMs > maxDays * DAY_MS) {
    return { error: 'invalid_window', message: `Höchstens ${maxDays} Tage pro Backtest.` };
  }
  if (assetClass === 'crypto' && startMs < now - MAX_WINDOW_DAYS.crypto * DAY_MS - DAY_MS) {
    return { error: 'invalid_window', message: 'Kerzen gibt es nur für die letzten 365 Tage.' };
  }
  return { startMs, endMs };
}
