// What the open trades would lose if every one of them hit its stop now, in
// dollars, without fees and spread. A stop already on the winning side adds
// nothing. Trades without a stop can't be counted and are reported separately.
// positions: a normal trade and its SL variant are one position, as in the
// worker's countOpenPositions (risk/riskEngine.js).
export function openRisk(trades) {
  let usd = 0;
  let withoutStop = 0;
  for (const t of trades) {
    const sl = t.current_sl ?? t.sl; // the trailed stop, as the worker's exit check uses it
    if (!Number.isFinite(sl)) {
      withoutStop++;
      continue;
    }
    const distance = t.direction === 'long' ? t.entry - sl : sl - t.entry;
    usd += Math.max(0, distance) * t.volume;
  }
  return { usd, withoutStop, positions: new Set(trades.map((t) => t.position_group_id ?? t.id)).size };
}
