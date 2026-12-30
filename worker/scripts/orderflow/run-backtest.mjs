// Backtest für Orderflow Setup 1 auf den Footprints aus build-footprints.mjs.
//
//   node scripts/orderflow/run-backtest.mjs --data /tmp/of/fp --symbol BTCUSDT \
//        --from 2026-01-01 --to 2026-12-29 --out /tmp/of/result-BTCUSDT.json
//
// Tage vor --from dienen nur als Vorlauf (Daily-Zonen, VPOCs, ATR).
// --params '{"deltaMinPct":0.15}' überschreibt einzelne Startwerte.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { ROW_SIZE, resample } from '../../src/backtest/orderflow/footprint.js';
import { DEFAULT_PARAMS, findLongSignals, mirrorCandle } from '../../src/backtest/orderflow/setup1.js';
import { simulate, summarize, netR } from '../../src/backtest/orderflow/simulate.js';
import { getCryptoCosts } from '../../src/simulation/crypto-costs.js';

const { values: args } = parseArgs({
  options: {
    data: { type: 'string' },
    symbol: { type: 'string' },
    from: { type: 'string' },
    warmup: { type: 'string', default: '31' }, // Vorlauftage vor --from
    to: { type: 'string', default: '9999-12-31' },
    out: { type: 'string' },
    params: { type: 'string', default: '{}' },
    sweep: { type: 'boolean', default: false },
  },
});
const { symbol } = args;
const rowSize = ROW_SIZE[symbol];
const from = Date.parse(args.from);
const costs = getCryptoCosts(symbol);
const halfSpread = costs.typicalSpreadPct / 100 / 2;
// Kosten je Seite: ohne; Binance-Futures-Standardgebühr (Taker 0,05 %); Kostenmodell der App (Spot 0,1 %).
const COSTS = { gross: 0, futures: 0.0005 + halfSpread, app: costs.takerFeePct / 100 + halfSpread };

const dir = path.join(args.data, symbol);
const files = readdirSync(dir).filter((f) => f.endsWith('.json.gz')).sort()
  .filter((f) => f.slice(0, 10) <= args.to && Date.parse(f.slice(0, 10)) >= from - Number(args.warmup) * 86_400_000);
const minutes = [];
for (const f of files) {
  const d = JSON.parse(gunzipSync(readFileSync(path.join(dir, f))));
  if (d.rowSize !== rowSize) throw new Error(`${f}: Preisstufe ${d.rowSize} statt ${rowSize}, bitte neu bauen`);
  const t0 = Date.parse(`${d.day}T00:00:00Z`);
  for (const [m, o, h, l, c, lo, buy, sell, hb, hs, lb, ls] of d.minutes) {
    minutes.push({ t: t0 + m * 60_000, o, h, l, c, lo, buy, sell, hb, hs, lb, ls });
  }
}
// Lückenprüfung: fehlende Tage oder Minuten werden gemeldet, nie aufgefüllt.
const expected = (minutes.at(-1).t - minutes[0].t) / 60_000 + 1;
const data = { first: new Date(minutes[0].t).toISOString(), last: new Date(minutes.at(-1).t).toISOString(), days: files.length, minutes: minutes.length, missingMinutes: expected - minutes.length };

const ENTRIES = ['market', 'limit'];
const TARGETS = { '2R': { r: 2 }, '3R': { r: 3 }, magnet: { magnet: true } };
const bars = { long: minutes.map(({ t, o, h, l, c }) => ({ t, o, h, l, c })) };
bars.short = bars.long.map(({ t, o, h, l, c }) => ({ t, o: -o, h: -l, l: -h, c: -c }));

function run(candlesByTf, tfMin, overrides, full) {
  const sides = {};
  for (const side of ['long', 'short']) sides[side] = findLongSignals(candlesByTf[tfMin][side], rowSize, overrides);
  const variants = {};
  for (const entryMode of ENTRIES) {
    for (const [name, target] of Object.entries(TARGETS)) {
      const all = [];
      const skipped = {};
      for (const side of ['long', 'short']) {
        const { signals, ctx } = sides[side];
        const r = simulate({ minutes: bars[side], signals, ctx, tfMin, entryMode, target, from });
        skipped[side] = r.skipped;
        for (const t of r.trades) all.push({ side, ...t });
      }
      all.sort((a, b) => a.openedAt - b.openedAt);
      const stats = {};
      for (const [k, pct] of Object.entries(COSTS)) stats[k] = summarize(all.map((t) => netR(t, pct)));
      const v = { stats, skipped, avgRiskPct: all.length ? all.reduce((a, t) => a + t.risk / Math.abs(t.entry), 0) / all.length : null };
      if (full) {
        v.trades = all.map((t) => {
          const s = t.side === 'short' ? -1 : 1;
          return { side: t.side, openedAt: t.openedAt, closedAt: t.closedAt, entry: s * t.entry, exit: s * t.exit, stop: s * t.stop, target: s * t.target, reason: t.reason, zoneType: t.zoneType, wide: t.wide, magnet: t.magnet, r: { gross: netR(t, 0), futures: netR(t, COSTS.futures), app: netR(t, COSTS.app) } };
        });
      }
      variants[`${entryMode}/${name}`] = v;
    }
  }
  const count = (side) => sides[side].signals.filter((s) => s.t >= from).length;
  return { funnel: { long: sides.long.funnel, short: sides.short.funnel }, signals: { long: count('long'), short: count('short') }, variants };
}

const candlesByTf = {};
for (const tf of [5, 15]) {
  const long = resample(minutes, tf);
  candlesByTf[tf] = { long, short: long.map(mirrorCandle) };
}
const overrides = JSON.parse(args.params);
const result = { symbol, from: args.from, to: data.last, data, params: { ...DEFAULT_PARAMS, ...overrides }, rowSize, costsPerSide: COSTS, timeframes: {} };
for (const tf of [5, 15]) result.timeframes[tf] = run(candlesByTf, tf, overrides, true);
if (args.sweep) {
  // Robustheitsprüfung, keine Auswahl: ändert jeweils nur einen Startwert.
  result.sweep = {};
  const grid = { deltaMinPct: [0, 0.05, 0.15, 0.2, 0.3], wideZoneAtr: [1, 4, 1e9], lvnMaxVolume: [0.2, 0.5], zoneStopBufferAtr: [0.1, 0.5] };
  for (const tf of [5, 15]) for (const [p, vals] of Object.entries(grid)) for (const v of vals) {
    const r = run(candlesByTf, tf, { ...overrides, [p]: v }, false);
    result.sweep[`${tf}|${p}=${v}`] = Object.fromEntries(Object.entries(r.variants).map(([k, x]) => [k, x.stats]));
  }
}
writeFileSync(args.out, JSON.stringify(result));
console.log(symbol, JSON.stringify(data));
for (const tf of [5, 15]) {
  const r = result.timeframes[tf];
  console.log(tf + 'm', JSON.stringify(r.funnel), JSON.stringify(r.signals));
  for (const [k, v] of Object.entries(r.variants)) console.log('  ', k.padEnd(14), Object.entries(v.stats).map(([c, s]) => `${c}: n=${s.n} wr=${((s.winRate ?? 0) * 100).toFixed(1)}% avg=${s.avgR?.toFixed(3)} t=${s.tStat?.toFixed(2)}`).join(' | '));
}
