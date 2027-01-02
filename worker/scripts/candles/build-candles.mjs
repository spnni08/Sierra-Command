// Writes one year of 15m candles per market for the app's backtest:
//   node scripts/candles/build-candles.mjs --out <dir>
// Run by .github/workflows/backtest-kerzen.yml. The worker reads the files
// (src/market/candleHistory.js), because Coinbase rate-limits Cloudflare's
// shared IPs and can't be relied on from there.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MARKET_SYMBOLS, fetch15mRange } from '../../src/market/exchangeCandles.js';
import { HISTORY_DAYS, packCandles } from '../../src/market/candleHistory.js';

const { values: { out } } = parseArgs({ options: { out: { type: 'string' } } });
if (!out) throw new Error('--out fehlt');
mkdirSync(out, { recursive: true });

const now = Date.now();
for (const symbol of MARKET_SYMBOLS) {
  const candles = await fetch15mRange(symbol, now - HISTORY_DAYS * 86_400_000, now);
  writeFileSync(path.join(out, `${symbol}-15m.json`), JSON.stringify(packCandles(candles)));
  console.log(`${symbol}: ${candles.length} Kerzen bis ${new Date(candles.at(-1).timestamp).toISOString()}`);
}
