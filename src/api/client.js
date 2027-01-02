// Thin fetch helper for the Cloudflare Worker + D1 backend: structural data
// (strategies, trades, activity log, backtest runs) plus the live current-
// price quotes (/quotes) used for the ticker and mark-to-market P/L.

const BASE_URL = 'https://sierra-command-worker.vinhehemar.workers.dev';

// Bearer token used on every protected Worker request (see
// worker/src/auth.js's checkBearerToken). Since PR #58 this is obtained by
// logging in with the fixed username/password (see
// src/components/LoginGate.jsx, POST /api/auth/login) rather than pasting
// the raw API_ACCESS_TOKEN — the value stored here is the short-lived
// signed session token that login hands back, which the worker accepts
// alongside the raw token. Kept in localStorage, not sessionStorage, so it
// survives a browser restart; cleared automatically on a 401 so an
// expired/revoked token re-prompts (LoginGate) instead of looping silently.
const TOKEN_KEY = 'sierra_api_token';

export function getApiToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setApiToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // localStorage unavailable (private mode, blocked storage, ...) — the
    // token just won't persist across reloads; not fatal for this session.
  }
}

export function clearApiToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // see setApiToken
  }
}

function authHeaders() {
  const token = getApiToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// Public routes never send the bearer token (there's nothing to check it
// against on the worker side for these — see worker/src/auth.js's
// PUBLIC_PREFIXES) and never trigger the 401-clears-token reset below, since
// they can't 401 for a bad token in the first place.
const PUBLIC_PATH_PREFIXES = ['/quotes', '/api/public'];
function isPublicPath(path) {
  return PUBLIC_PATH_PREFIXES.some((p) => path.startsWith(p));
}

// A 401 on a protected route means the stored token is wrong or was
// rotated server-side — clear it and reload so TokenGate re-prompts, rather
// than leaving the app stuck silently re-sending a dead token.
function handleUnauthorized(path) {
  if (isPublicPath(path)) return;
  clearApiToken();
  if (typeof window !== 'undefined') window.location.reload();
}

// Logs in against the fixed single account and returns the session token on
// success, or null on any failure (bad credentials, network error, ...) —
// LoginGate renders a generic inline error either way, matching the
// worker's deliberately generic 401 body (never reveals which field was
// wrong).
export async function login(username, password) {
  try {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body.data?.token || null;
  } catch {
    return null;
  }
}

async function getJson(path, extraHeaders) {
  return (await getBody(path, extraHeaders)).data;
}

async function getBody(path, extraHeaders = {}) {
  const res = await fetch(`${BASE_URL}${path}`, { headers: { ...authHeaders(), ...extraHeaders } });
  if (res.status === 401) handleUnauthorized(path);
  if (!res.ok) {
    throw Object.assign(new Error(`Server antwortete mit ${res.status}`), { status: res.status });
  }
  return res.json();
}

// Globale Limits, wie sie der Risk-Engine im Worker wirklich anwendet.
export function fetchRiskSettings() {
  return getJson('/api/risk-settings');
}

// `patch`: { autoTradingEnabled?, dailyLossLimitPct? } — antwortet mit dem
// gespeicherten Stand.
export async function putRiskSettings(patch) {
  const res = await fetch(`${BASE_URL}/api/risk-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(patch),
  });
  if (res.status === 401) handleUnauthorized('/api/risk-settings');
  if (!res.ok) throw new Error(`Server antwortete mit ${res.status}`);
  return (await res.json()).data;
}

export function fetchStrategies() {
  return getJson('/api/strategies');
}

// `date` (optional, 'YYYY-MM-DD' Europe/Berlin calendar day — see
// src/lib/berlinDay.js) is composable with `status`: the worker AND-combines
// them (see worker/src/routes/api.js's getTrades).
export function fetchTrades(status, date) {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (date) params.set('date', date);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return getJson(`/api/trades${qs}`);
}

// One page of the Log page's two lists ('/api/trades' or '/api/activity-log'):
// { rows, total }. `filters`: { status, date, group: 'mt5'|'exchange', q }.
export const LOG_PAGE_SIZE = 25;
async function fetchLogPage(path, { page, ...filters }) {
  const params = new URLSearchParams({ limit: LOG_PAGE_SIZE, offset: page * LOG_PAGE_SIZE });
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const body = await getBody(`${path}?${params}`);
  return { rows: body.data, total: body.total ?? body.data.length };
}
export const fetchTradesPage = (options) => fetchLogPage('/api/trades', options);
export const fetchActivityPage = (options) => fetchLogPage('/api/activity-log', options);

// `date` composable with `source`, same convention as fetchTrades.
export function fetchActivityLog(source, date) {
  const params = new URLSearchParams();
  if (source) params.set('source', source);
  if (date) params.set('date', date);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return getJson(`/api/activity-log${qs}`);
}

export function fetchBacktestRuns(strategyId) {
  const qs = strategyId ? `?strategy_id=${encodeURIComponent(strategyId)}` : '';
  return getJson(`/api/backtest-runs${qs}`);
}

// Unlike getJson, a non-2xx response here is not necessarily a transport
// failure — /backtest/run returns structured 400s for known conditions
// (no_indicator_adapter, candle_fetch_failed, insufficient_candle_history)
// that the UI needs to render as specific messages, not a generic "worker
// unreachable" error. So this always resolves with the parsed body and lets
// the caller branch on `body.error` vs `body.data`.
// options: { capital, risk_pct, fee_pct, slippage_pct }, limits in
// worker/src/backtest/engine.js (RUN_OPTIONS).
export async function runBacktest(strategyId, symbol, { start, end, options }) {
  const res = await fetch(`${BASE_URL}/backtest/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ strategy_id: strategyId, symbol, start, end, options }),
  });
  if (res.status === 401) handleUnauthorized('/backtest/run');
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error(`Server antwortete mit ${res.status} (keine gültige JSON-Antwort)`);
  }
  if (!res.ok && !body.error) {
    throw new Error(`Server antwortete mit ${res.status}`);
  }
  return body;
}

// { source: 'backtest'|'demo'|'live' (required), range: '7d'|'30d'|'90d'|'all'|'custom',
// from, to (only for range='custom', 'YYYY-MM-DD'), symbol }. See
// worker/src/routes/stats.js for the exact query-param contract.
export function fetchStrategyStats({ source, range, from, to, symbol }) {
  const params = new URLSearchParams();
  params.set('source', source);
  if (range) params.set('range', range);
  if (range === 'custom' && from) params.set('from', from);
  if (range === 'custom' && to) params.set('to', to);
  if (symbol) params.set('symbol', symbol);
  return getJson(`/stats/strategies?${params.toString()}`);
}

// Per-strategy breakdown (by asset, by session, by asset x session) plus
// a paginated/filterable trade list — see worker/src/routes/stats.js's
// strategyDetailRoute. `tradeSymbol`/`tradeSession`/`tradeWeekend`/
// `tradesLimit`/`tradesOffset`/`tradesSort`/`tradesDir` only affect the
// `trades` sub-list (e.g. a matrix-cell click), never the
// byAsset/bySession/byAssetSession groupings, which always reflect the
// full source/range-filtered trade set.
export function fetchStrategyDetail(
  strategyId,
  { source, range, from, to, tradeSymbol, tradeSession, tradeWeekend, tradesLimit, tradesOffset, tradesSort, tradesDir }
) {
  const params = new URLSearchParams();
  params.set('source', source);
  if (range) params.set('range', range);
  if (range === 'custom' && from) params.set('from', from);
  if (range === 'custom' && to) params.set('to', to);
  if (tradeSymbol) params.set('tradeSymbol', tradeSymbol);
  if (tradeSession) params.set('tradeSession', tradeSession);
  if (tradeWeekend) params.set('tradeWeekend', 'true');
  if (tradesLimit) params.set('tradesLimit', tradesLimit);
  if (tradesOffset) params.set('tradesOffset', tradesOffset);
  if (tradesSort) params.set('tradesSort', tradesSort);
  if (tradesDir) params.set('tradesDir', tradesDir);
  return getJson(`/stats/strategy/${encodeURIComponent(strategyId)}?${params.toString()}`);
}

export function fetchPnlCalendar(year, month) {
  const params = new URLSearchParams();
  if (year) params.set('year', year);
  if (month) params.set('month', month);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return getJson(`/api/pnl-calendar${qs}`);
}

// Token from the Settings PIN unlock (30 min). The worker demands it on top of
// the login for /api/credentials. Per tab only; the in-memory copy covers
// browsers with blocked sessionStorage.
const SETTINGS_SESSION_KEY = 'sierra_settings_session';
let settingsSession = null;

export function getSettingsSession() {
  if (settingsSession) return settingsSession;
  try {
    return sessionStorage.getItem(SETTINGS_SESSION_KEY) || '';
  } catch {
    return '';
  }
}

export function setSettingsSession(token) {
  settingsSession = token;
  try {
    sessionStorage.setItem(SETTINGS_SESSION_KEY, token);
  } catch {
    // in-memory copy above still works
  }
}

export function clearSettingsSession() {
  settingsSession = null;
  try {
    sessionStorage.removeItem(SETTINGS_SESSION_KEY);
  } catch {
    // see setSettingsSession
  }
}

// Rejects with `err.status === 403` when the PIN session is missing/expired.
export function fetchCredentials() {
  return getJson('/api/credentials', { 'X-Settings-Session': getSettingsSession() });
}

export async function putStrategySettings(strategyId, settings) {
  const res = await fetch(`${BASE_URL}/api/strategy-settings/${encodeURIComponent(strategyId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(settings),
  });
  if (res.status === 401) handleUnauthorized('/api/strategy-settings');
  if (!res.ok) {
    throw new Error(`Server antwortete mit ${res.status}`);
  }
  const body = await res.json();
  return body.data;
}

// PIN unlock for the Settings page — see worker/src/routes/api.js's
// handleSettingsUnlock. Not wrapped by handleUnauthorized: a wrong PIN here
// is an expected 401 the caller (Settings.jsx) handles itself as "falscher
// PIN", not "the API token is bad" (this route is itself protected by the
// bearer token like everything else, so a token problem would already have
// surfaced elsewhere first).
export async function unlockSettingsPin(pin) {
  const res = await fetch(`${BASE_URL}/api/settings/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ pin }),
  });
  if (!res.ok) return null;
  const body = await res.json();
  return body.data?.token || null;
}

// Current quotes from the worker's /quotes (see worker/src/market/quotes.js):
// { symbol: { price, changePct, changeBasis, source, asOf, stale } | null }.
// Never throws. If the worker can't be reached, or has no price, the last
// quote seen in this tab is returned marked stale, so a failed poll never
// silently drops a position out of the floating P/L.
const lastQuotes = {};

export async function fetchQuotes(symbols) {
  if (symbols.length === 0) return {};
  let quotes = {};
  try {
    const res = await fetch(`${BASE_URL}/quotes?symbol=${encodeURIComponent(symbols.join(','))}`, {
      signal: AbortSignal.timeout(15_000), // a hanging request must count as failed, too
    });
    if (res.ok) quotes = (await res.json()).data?.quotes ?? {};
  } catch {
    // unreachable — handled below like a missing quote
  }
  return Object.fromEntries(symbols.map((s) => {
    if (quotes[s]) lastQuotes[s] = quotes[s];
    return [s, quotes[s] ?? (lastQuotes[s] ? { ...lastQuotes[s], stale: true } : null)];
  }));
}

// Last 15m bar the forward tests evaluated per market, or null if the worker
// can't be reached: { BTCUSDT: '2027-01-02 11:45:00' (bar close, UTC), ... }.
export async function fetchForwardStatus() {
  try {
    const res = await fetch(`${BASE_URL}/health`);
    return res.ok ? (await res.json()).forward_tests ?? null : null;
  } catch {
    return null;
  }
}

export async function patchStrategyActive(strategyId, active) {
  const res = await fetch(`${BASE_URL}/api/strategies/${encodeURIComponent(strategyId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ active }),
  });
  if (res.status === 401) handleUnauthorized('/api/strategies');
  if (!res.ok) {
    throw new Error(`Server antwortete mit ${res.status}`);
  }
  const body = await res.json();
  return body.data;
}
