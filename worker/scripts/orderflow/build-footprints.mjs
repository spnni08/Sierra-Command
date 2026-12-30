// Lädt die offizielle Binance-Futures-Historie (USDⓈ-M aggTrades, Tagesdateien)
// und verdichtet sie zu 1-Minuten-Footprints: OHLC plus Kauf-/Verkaufsvolumen
// je Preisstufe. Daraus lassen sich Delta, VPOC, Tagesprofil/LVN, Zero Prints
// und unfertige Hochs/Tiefs exakt ableiten; nichts wird geschätzt.
//
//   node scripts/orderflow/build-footprints.mjs --from 2025-12-01 --to 2026-12-29 \
//        --out /tmp/of/fp [--symbols BTCUSDT,ETHUSDT,SOLUSDT] [--jobs 6]
//
// Läuft bewusst NICHT im Cloudflare-Worker: ein Tag BTC sind ~2,5 Mio. Trades.
// Jede Datei wird gegen Binances SHA-256-Prüfsumme geprüft, fertige Tage werden
// übersprungen (Abbruch und Neustart sind gefahrlos). Braucht `unzip`.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { ROW_SIZE } from '../../src/backtest/orderflow/footprint.js';

// Derselbe öffentliche Bucket, den data.binance.vision ausliefert.
const BUCKET = 'https://s3-ap-northeast-1.amazonaws.com/data.binance.vision/data/futures/um/daily/aggTrades';

const { values: args } = parseArgs({
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    out: { type: 'string' },
    symbols: { type: 'string', default: 'BTCUSDT,ETHUSDT,SOLUSDT' },
    jobs: { type: 'string', default: '6' },
  },
});
if (!args.from || !args.to || !args.out) {
  console.error('Pflicht: --from YYYY-MM-DD --to YYYY-MM-DD --out DIR');
  process.exit(1);
}

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}


/** Verdichtet den CSV-Strom eines Tages zu Minuten-Footprints. */
async function aggregateDay(zipPath, symbol, dayStart) {
  const rowSize = ROW_SIZE[symbol];
  const minutes = new Array(1440).fill(null);
  let trades = 0;
  let idGaps = 0;
  let outOfDay = 0;
  let prevId = -1;

  function onLine(line) {
    // agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker
    const c = line.charCodeAt(0);
    if (c < 48 || c > 57) return; // Kopfzeile
    const f = line.split(',');
    const id = +f[0];
    const price = +f[1];
    const qty = +f[2];
    const m = Math.floor((+f[5] - dayStart) / 60000);
    const sell = f[6].charCodeAt(0) === 116; // 't'rue: Käufer war Maker, Verkäufer aggressiv
    if (prevId >= 0 && id !== prevId + 1) idGaps++;
    prevId = id;
    if (m < 0 || m > 1439) {
      outOfDay++;
      return;
    }
    trades++;
    let k = minutes[m];
    if (!k) k = minutes[m] = { o: price, h: price, l: price, c: price, hb: 0, hs: 0, lb: 0, ls: 0, rows: new Map() };
    if (price > k.h) {
      k.h = price;
      k.hb = k.hs = 0;
    }
    if (price < k.l) {
      k.l = price;
      k.lb = k.ls = 0;
    }
    if (price === k.h) sell ? (k.hs += qty) : (k.hb += qty);
    if (price === k.l) sell ? (k.ls += qty) : (k.lb += qty);
    k.c = price;
    const row = Math.floor(price / rowSize + 1e-6);
    let v = k.rows.get(row);
    if (!v) k.rows.set(row, (v = [0, 0]));
    v[sell ? 1 : 0] += qty;
  }

  const child = spawn('unzip', ['-p', zipPath], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((resolve) => child.on('close', resolve));
  let rest = '';
  for await (const chunk of child.stdout) {
    const text = rest + chunk.toString('latin1');
    let start = 0;
    let nl;
    while ((nl = text.indexOf('\n', start)) !== -1) {
      onLine(text.slice(start, nl));
      start = nl + 1;
    }
    rest = text.slice(start);
  }
  if (rest) onLine(rest);
  const code = await exited;
  if (code !== 0) throw new Error(`unzip ${zipPath}: exit ${code}`);

  const r3 = (x) => Math.round(x * 1000) / 1000;
  const out = [];
  minutes.forEach((k, m) => {
    if (!k) return;
    const lo = Math.min(...k.rows.keys());
    const hi = Math.max(...k.rows.keys());
    const buys = [];
    const sells = [];
    for (let r = lo; r <= hi; r++) {
      const v = k.rows.get(r);
      buys.push(v ? r3(v[0]) : 0);
      sells.push(v ? r3(v[1]) : 0);
    }
    out.push([m, k.o, k.h, k.l, k.c, lo, buys, sells, r3(k.hb), r3(k.hs), r3(k.lb), r3(k.ls)]);
  });
  return { symbol, day: new Date(dayStart).toISOString().slice(0, 10), rowSize, trades, idGaps, outOfDay, minutes: out };
}

async function buildDay(symbol, day) {
  const target = path.join(args.out, symbol, `${day}.json.gz`);
  if (existsSync(target)) return 'cached';
  const name = `${symbol}-aggTrades-${day}.zip`;
  const [zip, checksum] = await Promise.all([get(`${BUCKET}/${symbol}/${name}`), get(`${BUCKET}/${symbol}/${name}.CHECKSUM`)]);
  const actual = createHash('sha256').update(zip).digest('hex');
  if (!checksum.toString().startsWith(actual)) throw new Error(`Prüfsumme falsch: ${name}`);
  const tmpZip = path.join(args.out, `.${name}`);
  writeFileSync(tmpZip, zip);
  try {
    const result = await aggregateDay(tmpZip, symbol, Date.parse(`${day}T00:00:00Z`));
    writeFileSync(`${target}.tmp`, gzipSync(JSON.stringify(result), { level: 4 }));
    renameSync(`${target}.tmp`, target);
    return result;
  } finally {
    rmSync(tmpZip, { force: true });
  }
}

const jobsList = [];
for (const symbol of args.symbols.split(',')) {
  if (!ROW_SIZE[symbol]) throw new Error(`Keine Preisstufe für ${symbol} definiert`);
  mkdirSync(path.join(args.out, symbol), { recursive: true });
  for (let t = Date.parse(args.from); t <= Date.parse(args.to); t += 86_400_000) {
    jobsList.push([symbol, new Date(t).toISOString().slice(0, 10)]);
  }
}
let failed = 0;
async function worker() {
  for (let job; (job = jobsList.shift()); ) {
    const [symbol, day] = job;
    try {
      const r = await buildDay(symbol, day);
      if (r === 'cached') continue;
      const warn = r.idGaps || r.outOfDay || r.minutes.length !== 1440 ? '  ACHTUNG' : '';
      console.log(`${symbol} ${day} trades=${r.trades} idGaps=${r.idGaps} outOfDay=${r.outOfDay} minutes=${r.minutes.length}${warn}`);
    } catch (err) {
      failed++;
      console.error(`FEHLER ${symbol} ${day}: ${err.message}`);
    }
  }
}
await Promise.all(Array.from({ length: Number(args.jobs) }, worker));
if (failed) {
  console.error(`${failed} Tage fehlgeschlagen; Befehl erneut starten.`);
  process.exit(1);
}
