// A closed trade's result is fixed: it is the `pnl` the worker stored from the
// exit price. Only an open trade is valued at the current market price.
export function tradePnl(trade, livePnl) {
  if (trade.status === 'closed') return trade.pnl ?? null;
  return livePnl?.get(trade.id)?.pnl ?? null;
}

// Most recently closed first. /api/trades sorts by opened_at, which is a
// different order as soon as an older trade closes later than a newer one.
export function byClosedAtDesc(a, b) {
  return (b.closed_at ?? '').localeCompare(a.closed_at ?? '');
}

// Activity rows that belong to one of `trades`. System messages and rejected
// signals have no related trade and are dropped.
export function activityForTrades(activity, trades) {
  const ids = new Set(trades.map((t) => t.id));
  return activity.filter((a) => ids.has(a.related_trade_id));
}
