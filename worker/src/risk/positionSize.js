// Position size from risk: a full stop loses `riskPct` percent of the demo
// account, before costs. The account is a fixed notional
// (app_settings.demo_account_usd): it does not grow or shrink with results, so
// trades from different months stay comparable.
export const DEFAULT_DEMO_ACCOUNT_USD = 10_000;
export const DEFAULT_RISK_PER_TRADE_PCT = 1; // strategy_settings.risk_per_trade_pct's schema default

export async function getDemoAccountUsd(env) {
  const row = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind('demo_account_usd').first();
  const value = Number(row?.value);
  return value > 0 ? value : DEFAULT_DEMO_ACCOUNT_USD;
}

/**
 * Units to trade (BTC, ETH, EUR, index units; every market here is quoted in
 * USD). `legs`: variants of one signal opened together split its risk, so the
 * normal and the "(SL)" trade of one idea risk `riskPct` in total, not twice.
 * Null when the stop is missing or on the wrong side of the entry.
 */
export function positionSize({ accountUsd, riskPct, direction, entry, sl, legs = 1 }) {
  if (entry == null || sl == null) return null;
  const stopDistance = direction === 'long' ? entry - sl : sl - entry;
  const riskUsd = (accountUsd * Number(riskPct ?? DEFAULT_RISK_PER_TRADE_PCT)) / 100 / legs;
  if (!(stopDistance > 0) || !(riskUsd > 0)) return null;
  return Number((riskUsd / stopDistance).toPrecision(8));
}
