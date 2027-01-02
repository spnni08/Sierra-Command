// Auto-close for open demo trades once SL/TP is hit. Walks the real candles
// since the trade was last checked, bar by bar, so a wick between two cron
// runs and a longer outage are both caught, and a close gets the time it
// really happened. Crypto uses ../market/exchangeCandles.js on every run,
// simulated forex/index trades and EURUSD use ../market/forexCandles.js every
// 15 minutes (shared request quota). Trades of a real OANDA account
// ('oanda_demo','oanda_live') are never touched.
//
// Trailing-SL trades: trades.sl stays the INITIAL stop (statistics and the
// daily loss limit compute R from it); trades.current_sl is the trailed stop,
// moved on every closed 15m bar by ../forward/runForwardTests.js.
// trades.checked_until marks how far a trade has been checked, so a moved stop
// is never applied to bars from before the move.
import { fetchCandlesSince, marketSymbol } from '../market/exchangeCandles.js';
import { fetchForexCandlesSince } from '../market/forexCandles.js';
import { halfSpreadPrice, resolveOandaCostSymbol } from '../simulation/oanda-costs.js';

const CHECKED_SOURCES = ['binance_testnet', 'binance_live', 'oanda_demo_simulated'];

// Which candles a trade is checked against, or null if there are none.
function marketOf(trade) {
  const crypto = trade.source === 'oanda_demo_simulated' ? null : marketSymbol(trade.symbol);
  if (crypto) return { symbol: crypto, forex: false };
  const symbol = resolveOandaCostSymbol(trade.symbol);
  // Index candles are ETF prices: only simulated trades were opened at that
  // scale, a webhook trade carries the real index level.
  if (symbol && (symbol === 'EURUSD' || trade.source === 'oanda_demo_simulated')) return { symbol, forex: true };
  return null;
}

// Candles are mid prices. A long closes at the bid, a short at the ask, same
// spread as on entry (../simulation/execution-engine.js).
function atExitPrice(candles, trade, symbol) {
  const shift = trade.direction === 'long' ? -halfSpreadPrice(symbol) : halfSpreadPrice(symbol);
  return candles.map((c) => ({ ...c, open: c.open + shift, high: c.high + shift, low: c.low + shift, close: c.close + shift }));
}

export function toSql(epochMs) {
  return new Date(epochMs).toISOString().replace('T', ' ').slice(0, 19);
}

export function fromSql(sql) {
  return Date.parse(`${sql.replace(' ', 'T')}Z`);
}

function makeId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function pnlFor(direction, entry, exit, volume) {
  const diff = direction === 'long' ? exit - entry : entry - exit;
  return diff * volume;
}

/**
 * First SL/TP hit in `candles` (oldest first), or null. If one bar touches
 * both, the SL counts — the order inside a bar is unknown, so assume the worse
 * one. A bar that opens beyond the stop fills at its (worse) open.
 */
export function findExit(trade, candles) {
  const isLong = trade.direction === 'long';
  const sl = trade.current_sl ?? trade.sl;
  for (const c of candles) {
    if (sl != null && (isLong ? c.low <= sl : c.high >= sl)) {
      return {
        reason: trade.exit_mode === 'trailing' ? 'trailing_stop' : 'sl',
        fillPrice: isLong ? Math.min(c.open, sl) : Math.max(c.open, sl),
        candle: c,
      };
    }
    if (trade.tp != null && (isLong ? c.high >= trade.tp : c.low <= trade.tp)) {
      return { reason: 'tp', fillPrice: trade.tp, candle: c };
    }
  }
  return null;
}

async function logActivity(env, source, message, relatedTradeId, timestamp) {
  await env.DB.prepare(
    `INSERT INTO activity_log (id, source, message, timestamp, related_trade_id) VALUES (?, ?, ?, ?, ?)`
  )
    .bind(makeId('log'), source, message, timestamp, relatedTradeId)
    .run();
}

/**
 * Checks every open demo trade and closes the ones whose SL/TP was hit.
 * Invoked by the scheduled handler (wrangler.toml [triggers]) and, with
 * `forceForex`, by POST /simulation/oanda/check and /simulation/crypto/check.
 * A symbol without market data is skipped and reported in `errors`; its trades
 * are caught up on the next run.
 */
export async function checkOpenTrades(env, now = Date.now(), { forceForex = false } = {}) {
  const forexDue = forceForex || new Date(now).getUTCMinutes() % 15 < 2; // cron runs every 2 min
  const { results: openTrades } = await env.DB.prepare(
    `SELECT * FROM trades WHERE status = 'open' AND source IN (${CHECKED_SOURCES.map(() => '?').join(',')})`
  )
    .bind(...CHECKED_SOURCES)
    .all();

  // One request per symbol, reaching back to its least recently checked trade.
  const bySymbol = new Map();
  for (const trade of openTrades) {
    const market = marketOf(trade);
    if (!market || (market.forex && !forexDue)) continue;
    const { symbol, forex } = market;
    const since = fromSql(trade.checked_until ?? trade.opened_at);
    const group = bySymbol.get(symbol) ?? { since, forex, trades: [] };
    group.since = Math.min(group.since, since);
    group.trades.push({ trade, since });
    bySymbol.set(symbol, group);
  }

  const closed = [];
  const errors = [];
  for (const [symbol, { since: groupSince, forex, trades }] of bySymbol) {
    let market;
    try {
      market = forex
        ? await fetchForexCandlesSince(symbol, groupSince, env, now)
        : await fetchCandlesSince(symbol, groupSince, now);
    } catch (err) {
      errors.push(err.message);
      continue;
    }
    const { candles, barMs } = market;
    const checkedUntil = candles.at(-1).timestamp + barMs;

    for (const { trade, since } of trades) {
      // The bar a trade was opened in is skipped: part of it lies before the entry.
      const unchecked = candles.filter((c) => c.timestamp >= since);
      const hit = findExit(trade, forex ? atExitPrice(unchecked, trade, symbol) : unchecked);
      if (!hit) {
        if (checkedUntil > since) {
          await env.DB.prepare(`UPDATE trades SET checked_until = ? WHERE id = ? AND status = 'open'`)
            .bind(toSql(checkedUntil), trade.id)
            .run();
        }
        continue;
      }

      const pnl = pnlFor(trade.direction, trade.entry, hit.fillPrice, trade.volume);
      const closedAt = toSql(hit.candle.timestamp + barMs);
      await env.DB.prepare(`UPDATE trades SET status = 'closed', pnl = ?, closed_at = ? WHERE id = ? AND status = 'open'`)
        .bind(pnl, closedAt, trade.id)
        .run();

      const reasonLabel = hit.reason === 'tp' ? 'TP' : hit.reason === 'trailing_stop' ? 'Trailing-SL' : 'SL';
      await logActivity(
        env,
        forex ? 'oanda' : 'binance',
        `Auto-close ${trade.symbol} ${trade.direction.toUpperCase()} ${trade.id}: ${reasonLabel} hit @ ${hit.fillPrice} (pnl ${pnl.toFixed(4)})`,
        trade.id,
        closedAt
      );
      closed.push({ id: trade.id, symbol: trade.symbol, reason: hit.reason, fillPrice: hit.fillPrice, pnl, closedAt });
    }
  }

  return { checked: openTrades.length, closed, errors };
}
