// Auto-close for open crypto demo trades once SL/TP is hit. Walks the real
// exchange candles (../market/exchangeCandles.js) since the trade was last
// checked, bar by bar, so a wick between two cron runs and a longer outage
// are both caught, and a close gets the time it really happened. Only touches
// source IN ('binance_testnet','binance_live'); OANDA-simulated trades have
// their own check in ../simulation/execution-engine.js.
//
// Trailing-SL trades: trades.sl stays the INITIAL stop (statistics and the
// daily loss limit compute R from it); trades.current_sl is the trailed stop,
// moved on every closed 15m bar by ../forward/runForwardTests.js.
// trades.checked_until marks how far a trade has been checked, so a moved stop
// is never applied to bars from before the move.
import { fetchCandlesSince, marketSymbol } from '../market/exchangeCandles.js';

const CRYPTO_SOURCES = ['binance_testnet', 'binance_live'];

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

async function logActivity(env, message, relatedTradeId, timestamp) {
  await env.DB.prepare(
    `INSERT INTO activity_log (id, source, message, timestamp, related_trade_id) VALUES (?, ?, ?, ?, ?)`
  )
    .bind(makeId('log'), 'binance', message, timestamp, relatedTradeId)
    .run();
}

/**
 * Checks every open crypto trade and closes the ones whose SL/TP was hit.
 * Invoked by the scheduled handler (wrangler.toml [triggers]) and by
 * POST /simulation/crypto/check. A symbol without market data is skipped and
 * reported in `errors`; its trades are caught up on the next run.
 */
export async function checkOpenTrades(env, now = Date.now()) {
  const { results: openTrades } = await env.DB.prepare(
    `SELECT * FROM trades WHERE status = 'open' AND source IN (${CRYPTO_SOURCES.map(() => '?').join(',')})`
  )
    .bind(...CRYPTO_SOURCES)
    .all();

  // One request per symbol, reaching back to its least recently checked trade.
  const bySymbol = new Map();
  for (const trade of openTrades) {
    const symbol = marketSymbol(trade.symbol);
    if (!symbol) continue; // no market data for this instrument
    const since = fromSql(trade.checked_until ?? trade.opened_at);
    const group = bySymbol.get(symbol) ?? { since, trades: [] };
    group.since = Math.min(group.since, since);
    group.trades.push({ trade, since });
    bySymbol.set(symbol, group);
  }

  const closed = [];
  const errors = [];
  for (const [symbol, { since: groupSince, trades }] of bySymbol) {
    let market;
    try {
      market = await fetchCandlesSince(symbol, groupSince, now);
    } catch (err) {
      errors.push(err.message);
      continue;
    }
    const { candles, barMs } = market;
    const checkedUntil = candles.at(-1).timestamp + barMs;

    for (const { trade, since } of trades) {
      // The bar a trade was opened in is skipped: part of it lies before the entry.
      const hit = findExit(trade, candles.filter((c) => c.timestamp >= since));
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
        `Auto-close ${trade.symbol} ${trade.direction.toUpperCase()} ${trade.id}: ${reasonLabel} hit @ ${hit.fillPrice} (pnl ${pnl.toFixed(4)})`,
        trade.id,
        closedAt
      );
      closed.push({ id: trade.id, symbol: trade.symbol, reason: hit.reason, fillPrice: hit.fillPrice, pnl, closedAt });
    }
  }

  return { checked: openTrades.length, closed, errors };
}
