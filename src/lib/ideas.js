// The normal and the "(SL)" trade of one signal are one idea. Same grouping as
// the worker's mergeVariants (worker/src/stats/computeStats.js): shared
// position_group_id, for older trades same strategy, market, direction and
// entry time. Returns the trades per idea.
export function groupIdeas(trades) {
  const ideas = new Map();
  for (const t of trades) {
    const base = t.strategy_id?.replace(/_sl$/, '');
    const key = t.position_group_id ?? (base ? [base, t.symbol, t.direction, t.opened_at].join('|') : t.id);
    const legs = ideas.get(key);
    if (legs) legs.push(t);
    else ideas.set(key, [t]);
  }
  return [...ideas.values()];
}
