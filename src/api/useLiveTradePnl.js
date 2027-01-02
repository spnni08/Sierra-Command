import { useEffect, useState } from 'react';
import { fetchQuotes } from './client';
import { normalizeSymbol } from '../lib/symbols';

const POLL_INTERVAL_MS = 20_000;

// Trade symbol -> quote symbol of the worker's /quotes. The index instruments
// point at SPX500/NAS100 (ETF scale), not at the real index: that is the scale
// the simulated trades were opened on (see worker/src/market/quotes.js).
const QUOTE_SYMBOL = {
  BTC: 'BTC', BTCUSDT: 'BTC',
  ETH: 'ETH', ETHUSDT: 'ETH',
  SOL: 'SOL', SOLUSDT: 'SOL',
  EURUSD: 'EURUSD',
  SP500: 'SPX500', SPX: 'SPX500', SPX500: 'SPX500',
  NASDAQ: 'NAS100', NDX: 'NAS100', NAS100: 'NAS100',
};

/** Quote symbol for a trade's symbol, or null if there is no price source. */
export function quoteSymbolFor(symbol) {
  return QUOTE_SYMBOL[normalizeSymbol(symbol)] ?? null;
}

/** Distinct quote symbols needed to price `trades`. */
export function quoteSymbolsFor(trades) {
  return [...new Set(trades.map((t) => quoteSymbolFor(t.symbol)).filter(Boolean))].sort();
}

// Same convention as worker/src/simulation/execution-engine.js's pnlFor —
// this is a live mark-to-market approximation (no spread/cost model
// applied), not a prediction of the exact fill price a close would get.
export function pnlFor(direction, entry, currentPrice, volume) {
  const diff = direction === 'long' ? currentPrice - entry : entry - currentPrice;
  return diff * volume;
}

/**
 * Live P/L for a list of open trades, kept current by polling the worker's
 * quotes every 20s. `trades` should be the raw (unformatted) API rows:
 * { id, symbol, direction, entry, volume }.
 *
 * Returns a Map of trade id -> { pnl, price, stale, asOf, loading }. `pnl`/`price` are
 * null when there is no price at all (no source for the symbol, or none
 * received yet). `stale` means the refresh failed and the last known price
 * from `asOf` (epoch ms) is used — callers must show that.
 *
 * Price/PnL only: open/close toasts live in TradeNotificationsProvider.
 */
export function useLiveTradePnl(trades) {
  const [quotes, setQuotes] = useState({});

  // Only the distinct symbols are part of the effect's identity — otherwise
  // every re-created trade array would restart the interval.
  const symbolKey = quoteSymbolsFor(trades).join(',');

  useEffect(() => {
    if (!symbolKey) return undefined;
    let cancelled = false;

    async function poll() {
      const next = await fetchQuotes(symbolKey.split(','));
      if (!cancelled) setQuotes(next);
    }

    poll();
    const id = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbolKey]);

  return new Map(trades.map((t) => {
    const quoteSymbol = quoteSymbolFor(t.symbol);
    const q = quotes[quoteSymbol];
    return [t.id, {
      pnl: q ? pnlFor(t.direction, t.entry, q.price, t.volume) : null,
      price: q?.price ?? null,
      stale: !!q?.stale,
      asOf: q?.asOf ?? null,
      loading: quoteSymbol !== null && !(quoteSymbol in quotes),
    }];
  }));
}
