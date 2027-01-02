// Global + per-strategy auto-trade risk gate, evaluated ONCE per webhook
// call (per the 2026-09-25 decision: Pine's signal is trusted — see
// routes/webhook.js's header comment — so this is now the only thing that
// can still stop a structurally-valid, accepted signal from opening a real
// trade). A base strategy and its paired "(SL)" trade share one decision:
// they come from the same signal, so checkRiskRules is called once per
// webhook call, before either trade is opened, and its result governs both
// legs of the fan-out (see webhook.js).
//
// Rules run in a fixed order and short-circuit on the first failure — the
// returned `reason` is always the single blocking rule, never a combined
// list, so routes/webhook.js's activity_log entry names exactly one cause:
//   1. Global auto-trading switch (app_settings.auto_trading_enabled)
//   2. Per-strategy active switch (strategies.active)
//   3. Max open positions (app_settings.max_open_positions) — a base trade
//      and its paired "(SL)" trade count as ONE position via
//      trades.position_group_id (see countOpenPositions below)
//   4. Daily loss limit (app_settings.daily_loss_limit_pct) — realized result
//      in percent for the current Europe/Berlin calendar day, see
//      getRealizedPctToday below
//   5. Trading hours (app_settings.trading_hours_start_utc/_end_utc)
//   6. Per-strategy session filter (strategy_settings.session_filter, via
//      lib/sessions.js's sessionOf() — the same session definition used
//      everywhere else in this app, never a separate one)
//
// Deliberately NOT built here (per the 2026-09-25 decision): a correlation
// limit and a news filter — strategy_settings.correlation_limit/
// news_filter_threshold stay stored but unused; the Settings/AutoTrade UI
// shows them greyed out "noch nicht aktiv" instead of pretending they work.
import { sessionOf } from '../lib/sessions.js';
import { berlinDayRangeUtc, berlinDateParts } from '../lib/berlinDay.js';

async function getAppSetting(env, key, fallback) {
  const row = await env.DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(key).first();
  return row?.value ?? fallback;
}

// A base trade and its paired "(SL)" trade share position_group_id (set by
// webhook.js at open time) — COUNT DISTINCT that, falling back to a trade's
// own id when the column is NULL (trades opened before this column existed,
// or any future trade opened outside the fan-out path), so an ungrouped
// trade still counts as exactly one position rather than being silently
// dropped from the count.
export async function countOpenPositions(env) {
  const { results } = await env.DB.prepare(
    `SELECT COALESCE(position_group_id, id) AS pos_key FROM trades WHERE status = 'open'`
  ).all();
  return new Set(results.map((r) => r.pos_key)).size;
}

const DEFAULT_RISK_PER_TRADE_PCT = 1; // strategy_settings.risk_per_trade_pct's schema default

// The limits selectable in Auto-Trade: 2.5 % to 5 % in steps of 0.5.
export const DAILY_LOSS_LIMIT_OPTIONS_PCT = [2.5, 3, 3.5, 4, 4.5, 5];

// One closed trade's result in percent: R multiple (realized price move /
// stop distance) times the strategy's own "Risiko pro Trade" at open time — a full stop
// at 1 % risk is -1 %. There is no account balance anywhere in the schema,
// so this is the only percentage that needs no invented base; it does NOT
// depend on volume, and assumes each trade risked its configured percentage.
// Without a usable stop, R can't be computed: a loss then counts as one full
// stop (cautious — this is a safety limit), anything else as 0.
export function tradeResultPct({ direction, entry, sl, volume, pnl, risk_per_trade_pct }) {
  const risk = Number(risk_per_trade_pct ?? DEFAULT_RISK_PER_TRADE_PCT);
  const result = Number(pnl ?? 0);
  const stopDistance = sl == null ? 0 : direction === 'long' ? entry - sl : sl - entry;
  if (stopDistance > 0 && volume > 0) return (result / volume / stopDistance) * risk;
  return result < 0 ? -risk : 0;
}

// Sum over today's closed positions. A base trade and its paired "(SL)"
// trade are ONE position here too (same rule as countOpenPositions), so the
// legs are averaged rather than counted twice.
export async function getRealizedPctToday(env) {
  const today = berlinDateParts();
  const dateStr = `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`;
  const { startUtc, endUtc } = berlinDayRangeUtc(dateStr);
  const { results } = await env.DB.prepare(
    `SELECT COALESCE(t.position_group_id, t.id) AS pos_key, t.direction, t.entry, t.sl, t.volume, t.pnl,
            COALESCE(t.risk_per_trade_pct, ss.risk_per_trade_pct) AS risk_per_trade_pct
     FROM trades t
     LEFT JOIN signals s ON s.id = t.signal_id
     LEFT JOIN strategy_settings ss ON ss.strategy_id = s.strategy_id
     WHERE t.status = 'closed' AND t.closed_at >= ? AND t.closed_at < ?`
  )
    .bind(startUtc, endUtc)
    .all();

  const positions = new Map();
  for (const row of results) {
    const legs = positions.get(row.pos_key) ?? [];
    legs.push(tradeResultPct(row));
    positions.set(row.pos_key, legs);
  }
  let total = 0;
  for (const legs of positions.values()) total += legs.reduce((a, b) => a + b, 0) / legs.length;
  return total;
}

// The global limits exactly as checkRiskRules enforces them — also served by
// GET /api/risk-settings, so the UI can't drift from the enforced values.
export async function getRiskSettings(env) {
  return {
    autoTradingEnabled: (await getAppSetting(env, 'auto_trading_enabled', 'true')) === 'true',
    maxOpenPositions: Number(await getAppSetting(env, 'max_open_positions', '5')),
    dailyLossLimitPct: Number(await getAppSetting(env, 'daily_loss_limit_pct', '2.5')),
    tradingHoursStartUtc: Number(await getAppSetting(env, 'trading_hours_start_utc', '6')),
    tradingHoursEndUtc: Number(await getAppSetting(env, 'trading_hours_end_utc', '22')),
  };
}

function currentUtcHour() {
  return new Date().getUTCHours();
}

// [start, end) hour-of-day window, UTC. Handles a window that wraps past
// midnight (start > end, e.g. 22-06) the same way, though today's default
// (6-22) doesn't need it — kept general since it's one extra comparison.
function isWithinTradingHours(hour, start, end) {
  if (start === end) return true; // 24h window (degenerate config, not an error)
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

// Changes only the global switch and/or the daily loss limit. Returns an
// error code (nothing written) or null.
export async function updateRiskSettings(env, body) {
  const writes = [];
  if (body?.autoTradingEnabled !== undefined) {
    if (typeof body.autoTradingEnabled !== 'boolean') return 'invalid_auto_trading_enabled';
    writes.push(['auto_trading_enabled', String(body.autoTradingEnabled)]);
  }
  if (body?.dailyLossLimitPct !== undefined) {
    if (!DAILY_LOSS_LIMIT_OPTIONS_PCT.includes(body.dailyLossLimitPct)) return 'invalid_daily_loss_limit_pct';
    writes.push(['daily_loss_limit_pct', String(body.dailyLossLimitPct)]);
  }
  if (writes.length === 0) return 'no_changes';
  for (const [key, value] of writes) {
    await env.DB.prepare(
      `INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
      .bind(key, value)
      .run();
  }
  return null;
}

/**
 * Evaluates the global + per-strategy-active risk rules in order for one
 * accepted signal. Returns { ok: true } or { ok: false, reason: string,
 * detail? } — `reason` is a short, stable machine-readable code;
 * describeRiskRejection() below turns it into the German activity_log
 * sentence. Session-filter is checked separately (checkSessionFilter) since
 * it needs the caller's already-fetched strategy_settings row.
 */
export async function checkRiskRules(env, { strategyActive }) {
  const {
    autoTradingEnabled,
    maxOpenPositions,
    dailyLossLimitPct,
    tradingHoursStartUtc: startHour,
    tradingHoursEndUtc: endHour,
  } = await getRiskSettings(env);

  if (!autoTradingEnabled) {
    return { ok: false, reason: 'auto_trading_disabled' };
  }

  if (!strategyActive) {
    return { ok: false, reason: 'strategy_inactive' };
  }

  if (Number.isFinite(maxOpenPositions)) {
    const openPositions = await countOpenPositions(env);
    if (openPositions >= maxOpenPositions) {
      return { ok: false, reason: 'max_open_positions', detail: { openPositions, maxOpenPositions } };
    }
  }

  if (Number.isFinite(dailyLossLimitPct) && dailyLossLimitPct > 0) {
    const realizedPctToday = await getRealizedPctToday(env);
    // Epsilon: R multiples are float divisions, a sum of exactly -limit must block.
    if (realizedPctToday <= -dailyLossLimitPct + 1e-9) {
      return { ok: false, reason: 'daily_loss_limit', detail: { realizedPctToday, dailyLossLimitPct } };
    }
  }

  if (Number.isFinite(startHour) && Number.isFinite(endHour)) {
    const hour = currentUtcHour();
    if (!isWithinTradingHours(hour, startHour, endHour)) {
      return { ok: false, reason: 'trading_hours', detail: { hour, startHour, endHour } };
    }
  }

  // Session filter is checked separately (checkSessionFilter below) — it
  // needs strategy_settings.session_filter, which the caller already has.
  return { ok: true };
}

// Separate from checkRiskRules because it needs strategy_settings.
// session_filter, which routes/webhook.js already fetches for other
// reasons — avoids a second DB round-trip for the same row. `sessionFilter`
// is the JSON-parsed array from strategy_settings (SESSION_KEYS values, or
// [] for "no restriction" — same convention as api.js's PUT validation and
// AutoTrade.jsx's session presets).
export function checkSessionFilter(sessionFilter) {
  if (!Array.isArray(sessionFilter) || sessionFilter.length === 0) {
    return { ok: true };
  }
  const current = sessionOf(new Date()).key;
  if (!sessionFilter.includes(current)) {
    return { ok: false, reason: 'session_filter', detail: { currentSession: current, allowed: sessionFilter } };
  }
  return { ok: true };
}

// Human-readable (German) rejection sentence per reason code — used by
// routes/webhook.js's activity_log entry. Kept here (not in webhook.js) so
// the wording stays next to the rule that produces the reason code.
export function describeRiskRejection(result) {
  switch (result.reason) {
    case 'auto_trading_disabled':
      return 'Automatischer Handel ist global deaktiviert';
    case 'strategy_inactive':
      return 'Strategie ist deaktiviert';
    case 'max_open_positions':
      return `Max. gleichzeitige Positionen erreicht (${result.detail.openPositions}/${result.detail.maxOpenPositions})`;
    case 'daily_loss_limit':
      return `Tages-Verlustlimit erreicht (realisiert ${result.detail.realizedPctToday.toFixed(2)} % von -${result.detail.dailyLossLimitPct} %)`;
    case 'trading_hours':
      return `Außerhalb der Handelszeiten (${result.detail.hour}:00 UTC, Fenster ${result.detail.startHour}-${result.detail.endHour} UTC)`;
    case 'session_filter':
      return `Session "${result.detail.currentSession}" nicht in Strategie-Session-Filter (${result.detail.allowed.join(', ')})`;
    default:
      return `Risiko-Regel abgelehnt (${result.reason})`;
  }
}
