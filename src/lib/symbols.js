// The rest of the app (strategy asset_classes, backtest symbols, the symbol
// tile bar) consistently uses no-separator symbols (EURUSD, BTCUSDT,
// SPX500). Some seeded/real trades rows carry EUR_USD instead — normalized
// for display/matching only, never rewritten in the DB, since that's a
// display-layer inconsistency, not a trade-identity change.
export function normalizeSymbol(sym) {
  return String(sym ?? '').replace(/_/g, '');
}

// One market under all its spellings (chart BTCUSD, trade BTCUSDT, quote BTC)
// and the one name it is shown with everywhere.
const MARKET_SPELLINGS = {
  'BTC/USD': ['BTC', 'BTCUSD', 'BTCUSDT'],
  'ETH/USD': ['ETH', 'ETHUSD', 'ETHUSDT'],
  'SOL/USD': ['SOL', 'SOLUSD', 'SOLUSDT'],
  'EUR/USD': ['EURUSD'],
  'S&P 500': ['SPX500', 'SPX', 'SP500'],
  'NAS 100': ['NAS100', 'NDX', 'NASDAQ'],
};
const LABEL_BY_SYMBOL = Object.fromEntries(
  Object.entries(MARKET_SPELLINGS).flatMap(([label, symbols]) => symbols.map((s) => [s, label]))
);

/** 'BTCUSDT' -> 'BTC/USD'. An unknown symbol is shown as it is. */
export function marketLabel(sym) {
  const s = normalizeSymbol(sym);
  return LABEL_BY_SYMBOL[s] ?? (s || '–');
}

export function sameMarket(a, b) {
  return marketLabel(a) === marketLabel(b);
}
