// Footprint-Grundlagen: Preisstufen, Zusammenfassen von 1-Minuten-Footprints zu
// 5-/15-Minuten-Kerzen und Tagesprofilen, Delta und VPOC.
//
// Kerze (candle): { t, o, h, l, c, lo, buy[], sell[], hb, hs, lb, ls }
//   t        Startzeit (epoch ms), Kerzen sind [t, t + tf)
//   lo       Index der untersten Preisstufe; Stufe r deckt [r, r+1) * rowSize ab
//   buy/sell aggressives Kauf-/Verkaufsvolumen je Stufe ab lo
//   hb/hs    Kauf-/Verkaufsvolumen exakt am Hoch-Tick, lb/ls am Tief-Tick

/** Höhe einer Footprint-Zeile in USDT, rund 1 bis 2 Basispunkte des Preises. */
export const ROW_SIZE = { BTCUSDT: 5, ETHUSDT: 0.2, SOLUSDT: 0.01 };

/** Führt chronologische Kerzen/Minuten zu einer zusammen. */
export function mergeCandles(parts, t = parts[0].t) {
  let lo = Infinity;
  let hi = -Infinity;
  let h = -Infinity;
  let l = Infinity;
  for (const p of parts) {
    if (p.lo < lo) lo = p.lo;
    if (p.lo + p.buy.length > hi) hi = p.lo + p.buy.length;
    if (p.h > h) h = p.h;
    if (p.l < l) l = p.l;
  }
  const buy = new Float64Array(hi - lo);
  const sell = new Float64Array(hi - lo);
  let hb = 0;
  let hs = 0;
  let lb = 0;
  let ls = 0;
  for (const p of parts) {
    const off = p.lo - lo;
    for (let i = 0; i < p.buy.length; i++) {
      buy[off + i] += p.buy[i];
      sell[off + i] += p.sell[i];
    }
    if (p.h === h) {
      hb += p.hb;
      hs += p.hs;
    }
    if (p.l === l) {
      lb += p.lb;
      ls += p.ls;
    }
  }
  return { t, o: parts[0].o, h, l, c: parts[parts.length - 1].c, lo, buy, sell, hb, hs, lb, ls };
}

/** Fasst 1-Minuten-Kerzen zu Kerzen von tfMin Minuten zusammen (UTC-Raster). */
export function resample(minutes, tfMin) {
  const tf = tfMin * 60_000;
  const out = [];
  let bucket = [];
  let start = null;
  for (const m of minutes) {
    const s = Math.floor(m.t / tf) * tf;
    if (s !== start) {
      if (bucket.length) out.push(mergeCandles(bucket, start));
      bucket = [];
      start = s;
    }
    bucket.push(m);
  }
  if (bucket.length) out.push(mergeCandles(bucket, start));
  return out;
}

export function volumeAndDelta(c) {
  let buy = 0;
  let sell = 0;
  for (let i = 0; i < c.buy.length; i++) {
    buy += c.buy[i];
    sell += c.sell[i];
  }
  const volume = buy + sell;
  return { volume, delta: buy - sell, deltaPct: volume > 0 ? (buy - sell) / volume : 0 };
}

/** VPOC: Mitte der Preisstufe mit dem höchsten Volumen; bei Gleichstand die nähere zur Kerzenmitte. */
export function vpoc(c, rowSize) {
  const mid = (c.buy.length - 1) / 2;
  let best = 0;
  let bestVol = -1;
  for (let i = 0; i < c.buy.length; i++) {
    const v = c.buy[i] + c.sell[i];
    if (v > bestVol || (v === bestVol && Math.abs(i - mid) < Math.abs(best - mid))) {
      bestVol = v;
      best = i;
    }
  }
  return (c.lo + best + 0.5) * rowSize;
}

/** Wilder-ATR, Wert an Index i nutzt nur Kerzen bis einschließlich i. */
export function atrSeries(candles, len) {
  const out = new Array(candles.length).fill(NaN);
  let atr = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].c;
    const tr = Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc));
    if (i <= len) {
      atr += tr / len;
      if (i === len) out[i] = atr;
    } else {
      atr = (atr * (len - 1) + tr) / len;
      out[i] = atr;
    }
  }
  return out;
}
