// Erzeugt backtest.json für den Ordner „Backtest“ in der 0.9 Library.
//
//   node scripts/rueckblick/build-report.mjs --data /tmp/fp --out /tmp/backtest.json
//
// Rechnet jedes Mal den ganzen Zeitraum ab START neu, aus den Footprints von
// scripts/orderflow/build-footprints.mjs. Enthalten sind nur simulierte Trades,
// nie echte. Die Library fasst sie zu Wochen, Monaten und Quartalen zusammen.
// Details: docs/backtest-rueckblick.md
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import { ADAPTERS, ADAPTER_WARMUP_BARS } from '../../src/backtest/adapters.js';
import { ROW_SIZE, resample } from '../../src/backtest/orderflow/footprint.js';
import { findLongSignals, mirrorCandle } from '../../src/backtest/orderflow/setup1.js';
import { netR, simulate } from '../../src/backtest/orderflow/simulate.js';
import { simulateCandles, tradeNetR } from '../../src/backtest/rueckblick/simulateCandles.js';
import { getCryptoCosts } from '../../src/simulation/crypto-costs.js';
import { getStrategy } from '../../src/strategies/index.js';

const START = '2026-01-01';
const DATA_FROM = '2025-12-01'; // Vorlauf für Daily-Zonen, VPOCs und ATR
const DAY = 86_400_000;
const FUTURES_TAKER = 0.0005; // Binance USDⓈ-M, Standardstufe
const SYMBOLS = Object.keys(ROW_SIZE);

const STRATEGIES = [
  { id: 'crypto_ict_smc', name: 'ICT / SMC', active: true, note: 'Ohne SMT-Bestätigung, die braucht einen zweiten Markt. Deshalb etwas strenger als live.' },
  { id: 'crypto_ict_smc_sl', name: 'ICT / SMC, Stop nachgezogen', active: true, note: 'Stop folgt hier dem ATR, nicht dem letzten Swing.' },
  { id: 'ict_sweep_mss', name: 'ICT Sweep → MSS → FVG', active: true },
  { id: 'ict_sweep_mss_sl', name: 'ICT Sweep → MSS → FVG, Stop nachgezogen', active: true },
  { id: 'orderflow_setup1', name: 'Orderflow Setup 1', active: false, note: '5 min, Einstieg bei Kerzenschluss, Ziel 2R.' },
];
const NOT_TESTED = [
  { id: 'ict_mtf_discretionary', name: 'ICT Multi-Timeframe', reason: 'Die KI entscheidet hier mit, das lässt sich nicht nachspielen.' },
  { id: 'sc_keylevel_sweep', name: 'SC Key-Level Sweep', reason: 'Dafür gibt es noch keinen Backtest.' },
];

const dayString = (t) => new Date(t).toISOString().slice(0, 10);

/** Letzter Tag, der für alle Märkte da ist. Eine Lücke davor ist ein Fehler. */
function lastCommonDay(data) {
  const has = (t) => SYMBOLS.every((s) => existsSync(path.join(data, s, `${dayString(t)}.json.gz`)));
  let t = Date.parse(DATA_FROM);
  while (has(t)) t += DAY;
  const gapDay = dayString(t);
  const newest = SYMBOLS.map((s) => readdirSync(path.join(data, s)).filter((f) => f.endsWith('.json.gz')).sort().at(-1)?.slice(0, 10) ?? '');
  if (newest.every((d) => d > gapDay) || t <= Date.parse(START)) throw new Error(`Daten für ${gapDay} fehlen`);
  return t - DAY;
}

function runSymbol({ data, symbol, lastDay }) {
  const rowSize = ROW_SIZE[symbol];
  const from = Date.parse(START);
  const costPct = FUTURES_TAKER + getCryptoCosts(symbol).typicalSpreadPct / 100 / 2;
  const minutes = [];
  for (let day = Date.parse(DATA_FROM); day <= lastDay; day += DAY) {
    const d = JSON.parse(gunzipSync(readFileSync(path.join(data, symbol, `${dayString(day)}.json.gz`))));
    if (d.rowSize !== rowSize) throw new Error(`${symbol} ${d.day}: Preisstufe ${d.rowSize} statt ${rowSize}`);
    for (const [m, o, h, l, c, lo, buy, sell, hb, hs, lb, ls] of d.minutes) minutes.push({ t: day + m * 60_000, o, h, l, c, lo, buy, sell, hb, hs, lb, ls });
  }

  const rows = [];
  const add = (strategy, t, r) => rows.push({ strategy, symbol, side: t.side, openedAt: t.openedAt, closedAt: t.closedAt, r: Math.round(r * 1000) / 1000, open: t.reason === 'period_end' });

  const candles = resample(minutes, 15).map((k) => ({ timestamp: k.t, open: k.o, high: k.h, low: k.l, close: k.c }));
  for (const { id } of STRATEGIES) {
    const adapter = ADAPTERS[id];
    if (!adapter) continue;
    for (const t of simulateCandles({ candles, strategy: getStrategy(id), adapter, warmupBars: ADAPTER_WARMUP_BARS[id], from })) add(id, t, tradeNetR(t, costPct));
  }

  const long = resample(minutes, 5);
  const bars = minutes.map(({ t, o, h, l, c }) => ({ t, o, h, l, c }));
  for (const side of ['long', 'short']) {
    const s = side === 'short';
    const { signals, ctx } = findLongSignals(s ? long.map(mirrorCandle) : long, rowSize);
    const sideBars = s ? bars.map(({ t, o, h, l, c }) => ({ t, o: -o, h: -l, l: -h, c: -c })) : bars;
    for (const t of simulate({ minutes: sideBars, signals, ctx, tfMin: 5, entryMode: 'market', target: { r: 2 }, from }).trades) {
      add('orderflow_setup1', { ...t, side, closedAt: t.closedAt + 60_000 }, netR(t, costPct));
    }
  }
  return { rows, end: minutes.at(-1).t + 60_000 };
}

if (isMainThread) {
  const { values: args } = parseArgs({ options: { data: { type: 'string' }, out: { type: 'string' } } });
  if (!args.data || !args.out) {
    console.error('Pflicht: --data DIR --out DATEI');
    process.exit(1);
  }
  const lastDay = lastCommonDay(args.data);
  const results = await Promise.all(
    SYMBOLS.map(
      (symbol) =>
        new Promise((resolve, reject) => {
          const w = new Worker(new URL(import.meta.url), { workerData: { data: args.data, symbol, lastDay }, resourceLimits: { maxOldGenerationSizeMb: 6000 } });
          w.on('message', resolve);
          w.on('error', reject);
        }),
    ),
  );
  const rows = results.flatMap((r) => r.rows).sort((a, b) => a.closedAt - b.closedAt);
  const report = {
    version: 1,
    createdAt: Date.now(),
    start: Date.parse(START),
    dataUntil: lastDay + DAY,
    symbols: SYMBOLS,
    strategies: STRATEGIES,
    notTested: NOT_TESTED,
    trades: rows.filter((t) => !t.open).map(({ open, ...t }) => t),
    openTrades: rows.filter((t) => t.open).map(({ strategy, symbol, side, openedAt }) => ({ strategy, symbol, side, openedAt })),
  };
  writeFileSync(args.out, JSON.stringify(report));
  console.log(`Daten bis ${dayString(lastDay)}, ${report.trades.length} Trades, ${report.openTrades.length} offen`);
  for (const { id } of STRATEGIES) {
    for (const symbol of SYMBOLS) {
      const rs = report.trades.filter((t) => t.strategy === id && t.symbol === symbol).map((t) => t.r);
      const sum = rs.reduce((a, b) => a + b, 0);
      console.log(`${id.padEnd(20)} ${symbol} n=${rs.length} Treffer=${((100 * rs.filter((r) => r > 0).length) / rs.length || 0).toFixed(1)}% Summe=${sum.toFixed(1)}R`);
    }
  }
} else {
  parentPort.postMessage(runSymbol(workerData));
}
