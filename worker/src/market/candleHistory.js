// 15m history for the backtest. One year per market lies as a file in the
// branch `kerzen-daten`, rebuilt every 6 hours by GitHub Actions
// (scripts/candles/build-candles.mjs); the newest bars come straight from the
// exchange. Loading the history itself from Coinbase fails from here: it
// rate-limits Cloudflare's shared IPs (429, seen 2027-01-02).
import { fetchRecent15m } from './exchangeCandles.js';

const FILES = 'https://raw.githubusercontent.com/spnni08/Sierra-Command/kerzen-daten';
const BAR_MS = 15 * 60_000;
// A year plus the lead-in every backtest needs.
export const HISTORY_DAYS = 375;

/** Candles -> { start, rows }: one [open, high, low, close] per bar, null for a missing one. */
export function packCandles(candles) {
  const start = candles[0].timestamp;
  const rows = new Array((candles.at(-1).timestamp - start) / BAR_MS + 1).fill(null);
  for (const c of candles) rows[(c.timestamp - start) / BAR_MS] = [c.open, c.high, c.low, c.close];
  return { start, rows };
}

export function unpackCandles({ start, rows }) {
  const candles = [];
  rows.forEach((r, i) => {
    if (r) candles.push({ timestamp: start + i * BAR_MS, open: r[0], high: r[1], low: r[2], close: r[3] });
  });
  return candles;
}

/** Closed 15m candles in [startMs, endMs). Throws if more than 5% are missing. */
export async function loadHistory15m(symbol, startMs, endMs, now = Date.now()) {
  const res = await fetch(`${FILES}/${symbol}-15m.json`);
  if (!res.ok) throw new Error(`candle_file_error:${res.status}`);
  let candles = unpackCandles(await res.json());
  const fileEnd = candles.at(-1).timestamp + BAR_MS;
  if (fileEnd < Math.min(endMs, now - 2 * BAR_MS)) {
    const { candles: recent } = await fetchRecent15m(symbol, now);
    candles = candles.concat(recent.filter((c) => c.timestamp >= fileEnd).map(({ timestamp, open, high, low, close }) => ({ timestamp, open, high, low, close })));
  }
  candles = candles.filter((c) => c.timestamp >= startMs && c.timestamp + BAR_MS <= endMs);
  const expected = Math.floor((endMs - startMs) / BAR_MS);
  if (candles.length < expected * 0.95) throw new Error(`candles_incomplete:${candles.length}/${expected}`);
  return candles;
}
