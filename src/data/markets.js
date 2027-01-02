// The markets shown as chart tiles / symbol buttons, with the timeframe the
// Multi-Chart opens them in. `etf`: simulated index trades are priced with this
// ETF, about a tenth of the index or less (see worker/src/market/quotes.js).
export const MARKETS = [
  { sym: 'BTCUSD', label: 'BTC/USD', tf: 'M15' },
  { sym: 'ETHUSD', label: 'ETH/USD', tf: 'M15' },
  { sym: 'SOLUSD', label: 'SOL/USD', tf: 'M5' },
  { sym: 'EURUSD', label: 'EUR/USD', tf: 'M30' },
  { sym: 'SPX500', label: 'S&P 500', tf: 'H1', etf: 'SPY' },
  { sym: 'NAS100', label: 'NAS 100', tf: 'H1', etf: 'QQQ' },
];

// Same session keys/definition as worker/src/lib/sessions.js's sessionOf()
// (Asia/London/New York + their overlaps) — see AutoTrade.jsx's
// SESSION_FILTER_PRESETS for exactly which keys each label stores.
export const SESSIONS = ['Alle Sessions', 'London + New York', 'Nur London/New York gleichzeitig'];
export const NEWSLV = ['Niedrig', 'Mittel', 'Hoch'];
