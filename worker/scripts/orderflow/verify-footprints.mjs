// Gegenprobe: vergleicht die selbst gebauten Minuten-Footprints mit Binances
// eigenen 1-Minuten-Kerzen (Hoch/Tief, Volumen, Taker-Kaufvolumen = Delta).
// Einzelne Minuten dürfen minimal abweichen: Trades genau auf der Minutengrenze
// rechnet Binance teils der Nachbarminute zu. Tagessummen müssen passen.
//   node scripts/orderflow/verify-footprints.mjs --data /tmp/of/fp --month 2026-11
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({ options: { data: { type: 'string' }, month: { type: 'string' }, symbols: { type: 'string', default: 'BTCUSDT,ETHUSDT,SOLUSDT' } } });
const BUCKET = 'https://s3-ap-northeast-1.amazonaws.com/data.binance.vision/data/futures/um/monthly/klines';
const tmp = mkdtempSync(path.join(tmpdir(), 'klines-'));
for (const s of a.symbols.split(',')) {
  const zip = path.join(tmp, `${s}.zip`);
  const res = await fetch(`${BUCKET}/${s}/1m/${s}-1m-${a.month}.zip`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${s} ${a.month}`);
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  const rows = execFileSync('unzip', ['-p', zip], { maxBuffer: 1 << 28 }).toString().trim().split('\n').filter((l) => /^\d/.test(l)).map((l) => l.split(',').map(Number));
  let compared = 0;
  let volumeOff = 0;
  let maxPriceBp = 0;
  const days = new Map();
  const cache = new Map();
  for (const [t, , h, l, , vol, , , , takerBuy] of rows) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (!cache.has(day)) {
      const f = path.join(a.data, s, `${day}.json.gz`);
      cache.set(day, existsSync(f) ? new Map(JSON.parse(gunzipSync(readFileSync(f))).minutes.map((m) => [m[0], m])) : null);
    }
    const m = cache.get(day)?.get((t % 86_400_000) / 60_000);
    if (!m) continue;
    compared++;
    maxPriceBp = Math.max(maxPriceBp, (Math.abs(m[2] - h) / h) * 1e4, (Math.abs(m[3] - l) / l) * 1e4);
    const buy = m[6].reduce((x, y) => x + y, 0);
    const sell = m[7].reduce((x, y) => x + y, 0);
    if (Math.abs(buy + sell - vol) > vol * 0.01) volumeOff++;
    const d = days.get(day) ?? [0, 0, 0, 0];
    [buy + sell, vol, buy, takerBuy].forEach((x, i) => (d[i] += x));
    days.set(day, d);
  }
  const worst = (i) => (Math.max(...[...days.values()].map((d) => Math.abs(d[i] / d[i + 1] - 1))) * 100).toFixed(4);
  console.log(`${s} ${a.month}: ${compared}/${rows.length} Minuten; Volumen >1 % daneben: ${volumeOff}; Hoch/Tief max. ${maxPriceBp.toFixed(2)} bp; größte Tagesabweichung Volumen ${worst(0)} %, Kaufvolumen ${worst(2)} %`);
}
rmSync(tmp, { recursive: true });
