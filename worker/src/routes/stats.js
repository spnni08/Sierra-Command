// GET /stats/strategies — exact per-strategy metrics (winrate excluding
// breakeven, expectancy, realized/planned RR, PnL, last trade) computed
// server-side from real closed trades, never from backtest_runs' aggregate
// columns alone. Bearer-gated automatically (not in auth.js's
// PUBLIC_PREFIXES), same as /backtest.
import { berlinRangeUtc, isValidDateStr } from '../lib/berlinDay.js';
import { baseStrategyId, computeStrategyStatsRow, groupStrategyStats, mergeVariants, normalizeSymbol, realizedR, sessionGroupLabel } from '../stats/computeStats.js';
import { sessionOf } from '../lib/sessions.js';
import { isRegisteredStrategy } from '../strategies/index.js';

// 'demo'/'live' are UI-facing groupings over trades.source's finer-grained
// values (see schema.sql's CHECK constraint) — 'source' is a filter that
// selects exactly one of backtest/demo/live, never a blend of them.
const SOURCE_GROUPS = {
  demo: ['binance_testnet', 'oanda_demo', 'oanda_demo_simulated'],
  live: ['binance_live', 'oanda_live'],
};

// The 3 crypto symbols whose backtest daily candles come from CoinGecko's
// synthetic flat-OHLC /market_chart endpoint (open=high=low=close) rather
// than real intraday-aggregated OHLC — see backtest/candles.js. Forex/index
// daily candles (Twelve Data) are real OHLC and are deliberately NOT
// flagged here, even though they're also '1d' — different data quality,
// different claim.
const CRYPTO_SYMBOLS = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);

function nowSql() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function daysAgoSql(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

// { ok:false } on a bad/incomplete ?range=; { ok:true, fromUtc, toUtc } with
// either bound possibly null (no lower/upper cutoff) otherwise. 7d/30d/90d
// are relative to now (not Berlin-calendar-aligned — "trailing N days", not
// "N calendar days"); 'custom' reuses berlinRangeUtc so ?from=&to= behave
// exactly like every other Berlin-calendar-date filter in this app.
function resolveRange(url) {
  const range = url.searchParams.get('range') || 'all';
  if (range === '7d' || range === '30d' || range === '90d') {
    return { ok: true, fromUtc: daysAgoSql(parseInt(range, 10)), toUtc: null };
  }
  if (range === 'all') {
    return { ok: true, fromUtc: null, toUtc: null };
  }
  if (range === 'custom') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (!isValidDateStr(from) || !isValidDateStr(to) || from > to) return { ok: false };
    const { startUtc, endUtc } = berlinRangeUtc(from, to);
    return { ok: true, fromUtc: startUtc, toUtc: endUtc };
  }
  return { ok: false };
}

export async function handleStatsRoute(request, url, env) {
  const path = url.pathname.replace(/^\/stats/, '');

  if (path === '/strategies' && request.method === 'GET') {
    return strategiesRoute(url, env);
  }

  const strategyMatch = path.match(/^\/strategy\/([^/]+)$/);
  if (strategyMatch && request.method === 'GET') {
    return strategyDetailRoute(url, env, strategyMatch[1]);
  }

  return Response.json({ error: 'not_found', path }, { status: 404 });
}

// Per-session breakdown for the overview page, by entry time. `weekend`
// (Sat/Sun UTC) cuts across the sessions, so it is not part of their sum.
// 1d-timeframe trades have no real entry time and count in neither weekend
// nor a named session (see sessionGroupLabel).
function sessionSummary(trades) {
  const slim = ({ key, tradeCount, winRate, pnlTotalR, pnlTotalUsd }) => ({ session: key, tradeCount, winRate, pnlTotalR, pnlTotalUsd });
  const weekendTrades = trades.filter((t) => sessionGroupLabel(t) !== '–' && sessionOf(t.openedAt).isWeekend);
  return {
    bySession: groupStrategyStats(trades, sessionGroupLabel).map(slim),
    weekend: slim({ key: 'Wochenende', ...computeStrategyStatsRow(weekendTrades) }),
  };
}

// Everything the strategy rows don't show on their own: a total that counts
// the normal and "(SL)" trade of one signal once, and the closed trades that
// belong to no current strategy, grouped by their former strategy. Together
// with `withoutResult` the counts add up to all closed trades in the filter.
function summarize(trades, strategies, allStrategies, withoutResult) {
  const current = new Set(strategies.map((s) => s.id));
  const names = new Map(allStrategies.map((s) => [s.id, s.name]));
  const slim = (list) => {
    const { tradeCount: ideaCount, winRate, pnlTotalR, pnlTotalUsd, expectancyR, lastTradeAt } = computeStrategyStatsRow(mergeVariants(list));
    return {
      tradeCount: list.length, ideaCount, winRate, pnlTotalR, pnlTotalUsd, expectancyR, lastTradeAt,
      withoutCosts: list.filter((t) => t.costs === null).length,
    };
  };

  const shown = trades.filter((t) => current.has(t.strategyId));
  const former = new Map();
  for (const t of trades) {
    if (current.has(t.strategyId)) continue;
    const id = baseStrategyId(t.strategyId);
    if (!former.has(id)) former.set(id, []);
    former.get(id).push(t);
  }
  return {
    total: slim(shown),
    former: [...former.entries()]
      .map(([id, list]) => ({ strategyId: id, name: id === null ? null : names.get(id) ?? names.get(list[0].strategyId) ?? id, ...slim(list) }))
      .sort((a, b) => b.tradeCount - a.tradeCount),
    withoutResult,
    closedCount: trades.length + withoutResult,
  };
}

async function strategiesRoute(url, env) {
  const source = url.searchParams.get('source');
  if (source !== 'backtest' && source !== 'demo' && source !== 'live') {
    return Response.json(
      { error: 'invalid_source', message: 'Expected ?source=backtest|demo|live' },
      { status: 400 }
    );
  }

  const range = resolveRange(url);
  if (!range.ok) {
    return Response.json(
      { error: 'invalid_range', message: 'Expected ?range=7d|30d|90d|all|custom (custom needs ?from=&to=YYYY-MM-DD, from<=to)' },
      { status: 400 }
    );
  }

  const symbol = url.searchParams.get('symbol') || null;

  try {
    const { results: allStrategies } = await env.DB.prepare(
      'SELECT id, name, active FROM strategies ORDER BY created_at ASC'
    ).all();
    const strategies = allStrategies.filter((s) => isRegisteredStrategy(s.id));

    let tradeRows;
    let withoutResult = 0;
    let openCounts = new Map();
    if (source === 'backtest') {
      tradeRows = await fetchBacktestTrades(env, { symbol, ...range });
    } else {
      const sources = SOURCE_GROUPS[source];
      const closed = await fetchLiveTrades(env, { sources, symbol, ...range });
      tradeRows = closed.filter((t) => t.pnl != null);
      withoutResult = closed.length - tradeRows.length;
      openCounts = await fetchOpenCounts(env, { sources, symbol });
    }

    const byStrategy = new Map();
    for (const row of tradeRows) {
      // No signal_id or an orphaned signal: belongs to no strategy row, but
      // is still counted in summarize() below.
      if (!row.strategyId) continue;
      const list = byStrategy.get(row.strategyId);
      if (list) list.push(row);
      else byStrategy.set(row.strategyId, [row]);
    }

    const rows = strategies.map((s) => {
      const strategyTrades = byStrategy.get(s.id) ?? [];
      const stats = computeStrategyStatsRow(strategyTrades);
      return {
        strategyId: s.id,
        name: s.name,
        active: !!s.active,
        openCount: openCounts.get(s.id) ?? 0,
        // Only meaningful for backtest results — live/demo trades were
        // never simulated on any candle source at all. See CRYPTO_SYMBOLS
        // above for exactly which (symbol, timeframe) combination this
        // flags.
        hasSyntheticDailyCandles:
          source === 'backtest' && strategyTrades.some((t) => t.timeframe === '1d' && CRYPTO_SYMBOLS.has(t.symbol)),
        ...stats,
        ...sessionSummary(strategyTrades),
      };
    });

    const summary = summarize(tradeRows, strategies, allStrategies, withoutResult);
    return Response.json({ data: { rows, summary, generatedAt: nowSql() } });
  } catch (err) {
    return Response.json({ error: 'db_error', message: err.message }, { status: 500 });
  }
}

// Trade-sort accessors for the "Alle Trades" tab's pagination — a small,
// fixed set (not every column is sortable server-side, only these).
const TRADE_SORT_ACCESSORS = {
  closedAt: (t) => t.closedAt,
  openedAt: (t) => t.openedAt,
  pnl: (t) => t.pnl,
  symbol: (t) => t.symbol,
  timeframe: (t) => t.timeframe,
  session: (t) => sessionGroupLabel(t),
};

function sortTrades(trades, sortKey, dir) {
  const accessor = TRADE_SORT_ACCESSORS[sortKey] ?? TRADE_SORT_ACCESSORS.closedAt;
  return [...trades].sort((a, b) => {
    const va = accessor(a);
    const vb = accessor(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string') return dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
    return dir === 'asc' ? va - vb : vb - va;
  });
}

// Picks the single best (symbol, session) combination among the
// byAssetSession groups that meet the minimum-trades threshold — ranked
// by expectancyR when at least one qualifying combo has one, falling back
// to expectancyUsd only when none do (never mixing the two within one
// ranking). null (plus the caller showing an explicit "no combination
// reached the threshold" message) when nothing qualifies at all.
const BEST_COMBO_MIN_TRADES = 10;

function pickBestCombo(byAssetSession) {
  const qualifying = byAssetSession.filter((c) => c.tradeCount >= BEST_COMBO_MIN_TRADES);
  if (qualifying.length === 0) return null;

  const withR = qualifying.filter((c) => c.expectancyR != null);
  const metric = withR.length > 0 ? 'expectancyR' : 'expectancyUsd';
  const pool = withR.length > 0 ? withR : qualifying.filter((c) => c.expectancyUsd != null);
  if (pool.length === 0) return null;

  const best = pool.reduce((a, b) => (b[metric] > a[metric] ? b : a));
  return { symbol: best.symbol, session: best.session, metric, value: best[metric], tradeCount: best.tradeCount };
}

async function strategyDetailRoute(url, env, strategyId) {
  const source = url.searchParams.get('source');
  if (source !== 'backtest' && source !== 'demo' && source !== 'live') {
    return Response.json(
      { error: 'invalid_source', message: 'Expected ?source=backtest|demo|live' },
      { status: 400 }
    );
  }

  const range = resolveRange(url);
  if (!range.ok) {
    return Response.json(
      { error: 'invalid_range', message: 'Expected ?range=7d|30d|90d|all|custom (custom needs ?from=&to=YYYY-MM-DD, from<=to)' },
      { status: 400 }
    );
  }

  try {
    const strategy = await env.DB.prepare('SELECT id, name, active FROM strategies WHERE id = ?').bind(strategyId).first();
    if (!strategy) {
      return Response.json({ error: 'not_found', message: 'strategy does not exist' }, { status: 404 });
    }

    let trades;
    let openCount = 0;
    if (source === 'backtest') {
      trades = await fetchBacktestTrades(env, { strategyId, ...range });
    } else {
      const sources = SOURCE_GROUPS[source];
      trades = (await fetchLiveTrades(env, { sources, strategyId, ...range })).filter((t) => t.pnl != null);
      const openCounts = await fetchOpenCounts(env, { sources, strategyId });
      openCount = openCounts.get(strategyId) ?? 0;
    }

    const overall = computeStrategyStatsRow(trades);

    const byAsset = groupStrategyStats(trades, (t) => normalizeSymbol(t.symbol)).map(({ key, ...stats }) => ({
      symbol: key,
      ...stats,
    }));
    const bySession = groupStrategyStats(trades, sessionGroupLabel).map(({ key, ...stats }) => ({
      session: key,
      ...stats,
    }));
    const byAssetSession = groupStrategyStats(
      trades,
      (t) => `${normalizeSymbol(t.symbol)}::${sessionGroupLabel(t)}`
    ).map(({ key, ...stats }) => {
      const [symbol, session] = key.split('::');
      return { symbol, session, ...stats };
    });
    const bestCombo = pickBestCombo(byAssetSession);

    const tradeSymbol = url.searchParams.get('tradeSymbol') || null;
    const tradeSession = url.searchParams.get('tradeSession') || null;
    const tradeWeekend = url.searchParams.get('tradeWeekend') === 'true';
    const tradesLimit = Math.min(Math.max(parseInt(url.searchParams.get('tradesLimit'), 10) || 50, 1), 500);
    const tradesOffset = Math.max(parseInt(url.searchParams.get('tradesOffset'), 10) || 0, 0);
    const tradesSort = url.searchParams.get('tradesSort') || 'closedAt';
    const tradesDir = url.searchParams.get('tradesDir') === 'asc' ? 'asc' : 'desc';

    let filteredTrades = trades;
    if (tradeSymbol) filteredTrades = filteredTrades.filter((t) => normalizeSymbol(t.symbol) === tradeSymbol);
    if (tradeSession) filteredTrades = filteredTrades.filter((t) => sessionGroupLabel(t) === tradeSession);
    if (tradeWeekend) filteredTrades = filteredTrades.filter((t) => sessionOf(t.openedAt).isWeekend);
    const sortedTrades = sortTrades(filteredTrades, tradesSort, tradesDir);
    const total = sortedTrades.length;
    const rows = sortedTrades.slice(tradesOffset, tradesOffset + tradesLimit).map((t) => ({
      id: t.id,
      symbol: t.symbol,
      timeframe: t.timeframe,
      session: sessionGroupLabel(t),
      isWeekend: sessionOf(t.openedAt).isWeekend,
      direction: t.direction,
      entry: t.entry,
      sl: t.sl,
      tp: t.tp,
      exit: t.exit,
      pnl: t.pnl,
      realizedR: realizedR(t),
      reason: t.reason,
      openedAt: t.openedAt,
      closedAt: t.closedAt,
    }));

    return Response.json({
      data: {
        strategyId: strategy.id,
        name: strategy.name,
        active: !!strategy.active,
        openCount,
        // Same rule as strategiesRoute's per-row field (see CRYPTO_SYMBOLS
        // above) — computed here too since the modal no longer has a
        // byAssetTimeframe to derive it from client-side, and this must
        // reflect the full (unfiltered-by-tradeSymbol/tradeSession) trade
        // set, same as `trades` above.
        hasSyntheticDailyCandles: source === 'backtest' && trades.some((t) => t.timeframe === '1d' && CRYPTO_SYMBOLS.has(t.symbol)),
        overall,
        byAsset,
        bySession,
        byAssetSession,
        bestCombo,
        trades: { rows, total, limit: tradesLimit, offset: tradesOffset },
      },
    });
  } catch (err) {
    return Response.json({ error: 'db_error', message: err.message }, { status: 500 });
  }
}

// Only the latest backtest_runs row per (strategy_id, symbol) contributes —
// a strategy re-run after this feature shipped (or after a logic change)
// must not double-count trades from a superseded run. If a strategy has
// been backtested on multiple symbols and no ?symbol= filter narrows it,
// each symbol's own latest run is included (never an arbitrary single pick).
async function fetchBacktestTrades(env, { symbol, fromUtc, toUtc, strategyId }) {
  const clauses = [];
  const params = [];
  if (strategyId) {
    clauses.push('bt.strategy_id = ?');
    params.push(strategyId);
  }
  if (symbol) {
    clauses.push('bt.symbol = ?');
    params.push(symbol);
  }
  if (fromUtc) {
    clauses.push('bt.closed_at >= ?');
    params.push(fromUtc);
  }
  if (toUtc) {
    clauses.push('bt.closed_at < ?');
    params.push(toUtc);
  }
  const where = clauses.length ? `AND ${clauses.join(' AND ')}` : '';

  const sql = `
    WITH latest_runs AS (
      SELECT id, strategy_id, symbol,
        ROW_NUMBER() OVER (PARTITION BY strategy_id, symbol ORDER BY created_at DESC) AS rn
      FROM backtest_runs
    )
    SELECT bt.id, bt.strategy_id, bt.symbol, bt.timeframe, bt.direction, bt.entry, bt.sl, bt.tp,
           bt.exit_price, bt.pnl, bt.reason, bt.opened_at, bt.closed_at
    FROM backtest_trades bt
    JOIN latest_runs lr ON lr.id = bt.backtest_run_id AND lr.rn = 1
    WHERE 1=1 ${where}
  `;
  const stmt = params.length ? env.DB.prepare(sql).bind(...params) : env.DB.prepare(sql);
  const { results } = await stmt.all();

  // exit_price is stored explicitly on backtest_trades (see schema.sql), so
  // diff is exact, no derivation needed — direction decides which side of
  // entry/exit counts as favorable.
  return results.map((r) => ({
    id: r.id,
    strategyId: r.strategy_id,
    symbol: r.symbol,
    timeframe: r.timeframe,
    direction: r.direction,
    pnl: r.pnl,
    entry: r.entry,
    sl: r.sl,
    tp: r.tp,
    exit: r.exit_price,
    reason: r.reason,
    openedAt: r.opened_at,
    closedAt: r.closed_at,
    diff: r.direction === 'long' ? r.exit_price - r.entry : r.entry - r.exit_price,
  }));
}

// Same JOIN shape as routes/api.js's getTrades. Includes closed trades without
// a pnl; the callers decide what to do with them.
async function fetchLiveTrades(env, { sources, symbol, fromUtc, toUtc, strategyId }) {
  const clauses = [
    `t.status = 'closed'`,
    `t.source IN (${sources.map(() => '?').join(',')})`,
  ];
  const params = [...sources];
  if (strategyId) {
    clauses.push('s.strategy_id = ?');
    params.push(strategyId);
  }
  if (symbol) {
    clauses.push('t.symbol = ?');
    params.push(symbol);
  }
  if (fromUtc) {
    clauses.push('t.closed_at >= ?');
    params.push(fromUtc);
  }
  if (toUtc) {
    clauses.push('t.closed_at < ?');
    params.push(toUtc);
  }

  const sql = `SELECT t.id, s.strategy_id, t.symbol, t.timeframe, t.direction, t.entry, t.sl, t.tp,
                      t.pnl, t.volume, t.exit_price, t.costs, t.position_group_id, t.opened_at, t.closed_at
    FROM trades t
    LEFT JOIN signals s ON s.id = t.signal_id
    WHERE ${clauses.join(' AND ')}`;
  const { results } = await env.DB.prepare(sql).bind(...params).all();

  return results.map((r) => {
    const diff = r.volume && r.pnl != null ? r.pnl / r.volume : null;
    // Trades closed before exit_price was stored have a pnl without costs, so
    // entry ± diff is exactly their fill price. `reason` (sl/tp/manual) is not
    // stored in `trades` at all and stays null, never guessed.
    const exit = r.exit_price ?? (diff == null ? null : r.direction === 'long' ? r.entry + diff : r.entry - diff);
    return {
      id: r.id,
      strategyId: r.strategy_id,
      symbol: r.symbol,
      timeframe: r.timeframe,
      direction: r.direction,
      pnl: r.pnl,
      entry: r.entry,
      sl: r.sl,
      tp: r.tp,
      exit,
      reason: null,
      openedAt: r.opened_at,
      closedAt: r.closed_at,
      positionGroupId: r.position_group_id,
      costs: r.costs ?? null,
      diff,
    };
  });
}

// Open trades never enter the stats (only closed trades have a realized
// outcome) but are reported separately per strategy so the UI can show
// "offen: n" without implying they're part of the winrate/PnL numbers.
// Backtest has no open-trades concept (engine.js force-closes everything at
// the simulated window's end) — the caller never calls this for source
// 'backtest'.
async function fetchOpenCounts(env, { sources, symbol, strategyId }) {
  const clauses = [`t.status = 'open'`, `t.source IN (${sources.map(() => '?').join(',')})`];
  const params = [...sources];
  if (strategyId) {
    clauses.push('s.strategy_id = ?');
    params.push(strategyId);
  }
  if (symbol) {
    clauses.push('t.symbol = ?');
    params.push(symbol);
  }
  const sql = `SELECT s.strategy_id, COUNT(*) as cnt
    FROM trades t
    LEFT JOIN signals s ON s.id = t.signal_id
    WHERE ${clauses.join(' AND ')}
    GROUP BY s.strategy_id`;
  const { results } = await env.DB.prepare(sql).bind(...params).all();

  const map = new Map();
  for (const r of results) {
    if (r.strategy_id) map.set(r.strategy_id, r.cnt);
  }
  return map;
}
