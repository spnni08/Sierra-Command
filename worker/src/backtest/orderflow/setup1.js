// Orderflow Setup 1 (Regeln von Marvin, 30.12.2026).
//
// Long, Short spiegelverkehrt:
//   1. Preis erreicht eine robuste S&R-Zone: Daily-Support oder ungefüllter LVN von gestern
//   2. Delta wechselt deutlich von negativ auf positiv
//   3. fallende Kerze läuft in die Zone, direkt danach steigende Umkehrkerze
//   4. Umkehrkerze schließt über ihrem eigenen VPOC
//   5. Einstieg nach Kerzenschluss, ideal knapp über dem VPOC der Umkehrkerze
//   6. Stop unter der Zone; bei sehr breiter Zone eng unter dem Tief der Umkehrkerze
//   7. TP A: fest 2R oder 3R
//   8. TP B: nächster Magnet (ungetesteter Tages-VPOC, Zero Print, unfertiges Hoch)
//
// Hier steht nur die Long-Seite. Short läuft über denselben Code auf gespiegelten
// Kerzen (mirrorCandle), damit beide Richtungen garantiert gleich behandelt werden.
//
// Kein Blick in die Zukunft: Zonen entstehen nur aus abgeschlossenen UTC-Tagen,
// ein Signal an Kerze i nutzt nur Kerzen bis einschließlich i.
import { mergeCandles, volumeAndDelta, vpoc, atrSeries } from './footprint.js';

const DAY = 86_400_000;

// Startwerte. Marvins Regeln nennen für „deutlich“, „sehr breit“, „knapp“ und
// „robust“ keine Zahlen; das hier sind Annahmen, keine optimierten Werte.
export const DEFAULT_PARAMS = {
  deltaMinPct: 0.1, // „deutlicher“ Wechsel: Vorkerze <= -10 %, Umkehrkerze >= +10 % Delta am Volumen
  atrLen: 14,
  wideZoneAtr: 2, // „sehr breite“ Zone: höher als 2 x ATR(14) der Zeitebene
  zoneStopBufferAtr: 0.25, // Abstand des Stops unter der Zone
  candleStopBufferAtr: 0.1, // Abstand des engen Stops unter der Umkehrkerze
  dailyPivot: 2, // Daily-Support: Tagestief, tiefer als je 2 Tage davor und danach
  dailyLookbackDays: 30,
  lvnMaxVolume: 0.35, // LVN: geglättetes Volumen unter 35 % des Tagesschnitts je Preisstufe
  lvnSmoothing: 0.02, // Glättungsfenster als Anteil der Tagesspanne
  limitOffsetRows: 1, // Limit-Einstieg: eine Preisstufe über dem VPOC
  limitValidBars: 3,
  magnetLookbackBars: 288,
  magnetMinR: 1, // näher als 1R liegende Magnete werden übersprungen
};

/** Spiegelt eine Kerze an der Preisachse: aus einem Short-Setup wird ein Long-Setup. */
export function mirrorCandle(c) {
  return {
    t: c.t,
    o: -c.o,
    h: -c.l,
    l: -c.h,
    c: -c.c,
    lo: -(c.lo + c.buy.length),
    buy: Float64Array.from(c.sell).reverse(),
    sell: Float64Array.from(c.buy).reverse(),
    hb: c.ls,
    hs: c.lb,
    lb: c.hs,
    ls: c.hb,
  };
}

/** LVNs eines Tagesprofils: dünne Bereiche mit überdurchschnittlichem Volumen auf beiden Seiten. */
export function findLvns(day, rowSize, params = DEFAULT_PARAMS) {
  const n = day.buy.length;
  const half = Math.max(1, Math.round((n * params.lvnSmoothing) / 2));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + day.buy[i] + day.sell[i];
  const mean = prefix[n] / n;
  const smooth = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    smooth[i] = (prefix[b] - prefix[a]) / (b - a);
  }
  let firstHigh = smooth.findIndex((v) => v >= mean);
  let lastHigh = n - 1;
  while (lastHigh >= 0 && smooth[lastHigh] < mean) lastHigh--;
  const out = [];
  if (firstHigh < 0) return out;
  let start = -1;
  for (let i = firstHigh; i <= lastHigh; i++) {
    const thin = smooth[i] < params.lvnMaxVolume * mean;
    if (thin && start < 0) start = i;
    if (!thin && start >= 0) {
      if (i - start >= half) out.push({ bottom: (day.lo + start) * rowSize, top: (day.lo + i) * rowSize });
      start = -1;
    }
  }
  return out;
}

/** Abgeschlossene UTC-Tage mit Profil, VPOC und LVNs. */
export function buildDays(candles, rowSize, params = DEFAULT_PARAMS) {
  const groups = new Map();
  for (const c of candles) {
    const d = Math.floor(c.t / DAY) * DAY;
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d).push(c);
  }
  return [...groups].map(([t, list]) => {
    const day = mergeCandles(list, t);
    return { t, o: day.o, h: day.h, l: day.l, c: day.c, vpoc: vpoc(day, rowSize), lvns: findLvns(day, rowSize, params) };
  });
}

/** Daily-Supports: bestätigte Tages-Swingtiefs; die Zone ist die untere Lunte. */
function dailySupports(days, rowSize, params) {
  const n = params.dailyPivot;
  const out = [];
  for (let d = n; d + n < days.length; d++) {
    let pivot = true;
    for (let k = 1; k <= n; k++) if (days[d - k].l <= days[d].l || days[d + k].l <= days[d].l) pivot = false;
    if (!pivot) continue;
    const bottom = days[d].l;
    out.push({
      type: 'daily',
      bottom,
      top: Math.max(Math.min(days[d].o, days[d].c), bottom + rowSize),
      from: days[d + n].t + DAY, // erst nach dem Bestätigungstag bekannt
      until: days[d].t + (params.dailyLookbackDays + 1) * DAY,
      dead: false,
    });
  }
  return out;
}

/** Nächster Magnet über dem Einstieg, mindestens minDistance entfernt; null, wenn keiner da ist. */
export function findMagnet(ctx, i, entry, minDistance) {
  const { candles, days, rowSize, params } = ctx;
  const floor = entry + minDistance;
  let best = null;
  const offer = (price, type) => {
    if (price >= floor && (!best || price < best.price)) best = { price, type };
  };

  // Höchster Preis seit Kerze k (bis i): alles darüber ist seitdem unberührt.
  let highSince = -Infinity;
  const from = Math.max(0, i - params.magnetLookbackBars);
  for (let k = i; k >= from; k--) {
    const c = candles[k];
    if (c.h > highSince) {
      // Unfertiges Hoch: am Hoch-Tick wurde auch aggressiv verkauft, die Auktion lief nicht aus.
      if (c.hb > 0 && c.hs > 0) offer(c.h, 'unfinished_high');
      // Zero Print: Preisstufe im Kerzeninneren, auf der eine Seite gar nicht gehandelt hat.
      for (let r = 1; r < c.buy.length - 1; r++) {
        const price = (c.lo + r + 0.5) * rowSize;
        if (price > highSince && (c.buy[r] === 0 || c.sell[r] === 0)) offer(price, 'zero_print');
      }
      highSince = c.h;
    }
  }

  // Ungetestete Tages-VPOCs: seit Tagesende nicht mehr gehandelt.
  const now = candles[i].t;
  let k = i;
  let hi = -Infinity;
  let lo = Infinity;
  for (let d = days.length - 1; d >= 0; d--) {
    const day = days[d];
    if (day.t + DAY > now) continue;
    if (day.t < now - (params.dailyLookbackDays + 1) * DAY) break;
    for (; k >= 0 && candles[k].t >= day.t + DAY; k--) {
      hi = Math.max(hi, candles[k].h);
      lo = Math.min(lo, candles[k].l);
    }
    if (day.vpoc > hi || day.vpoc < lo) offer(day.vpoc, 'naked_vpoc');
  }
  return best;
}

/**
 * Findet alle Long-Signale. `candles` sind Footprint-Kerzen der Zeitebene;
 * `funnel` zählt, wie viele Kandidaten jede Regel überstehen.
 */
export function findLongSignals(candles, rowSize, overrides = {}) {
  const params = { ...DEFAULT_PARAMS, ...overrides };
  const days = buildDays(candles, rowSize, params);
  const dayIndex = new Map(days.map((d, i) => [d.t, i]));
  const supports = dailySupports(days, rowSize, params);
  const atr = atrSeries(candles, params.atrLen);
  const flow = candles.map(volumeAndDelta);
  const ctx = { candles, days, rowSize, params };
  const funnel = { zoneTouch: 0, reversal: 0, delta: 0, vpoc: 0 };
  const signals = [];

  let currentDay = null;
  let lvns = [];

  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1];
    const cur = candles[i];

    const d = Math.floor(prev.t / DAY) * DAY;
    if (d !== currentDay) {
      currentDay = d;
      const y = dayIndex.get(d - DAY);
      lvns = y === undefined ? [] : days[y].lvns.map((z) => ({ type: 'lvn', ...z, dead: false }));
    }

    const live = [...lvns, ...supports.filter((z) => prev.t >= z.from && prev.t < z.until)].filter((z) => !z.dead);
    // Regel 3, erster Teil: fallende Kerze öffnet über der Zone, läuft hinein und schließt nicht darunter.
    const falling = prev.c < prev.o;
    const touched = falling ? live.filter((z) => prev.o > z.top && prev.l <= z.top && prev.c >= z.bottom) : [];

    // Zustand der Zonen mit der Vorkerze fortschreiben (nach der Auswahl, vor der nächsten Kerze).
    for (const z of live) {
      if (z.type === 'lvn') {
        if (prev.l <= z.top && prev.h >= z.bottom) z.dead = true; // heute gehandelt = gefüllt
      } else if (prev.c < z.bottom) z.dead = true; // Schlusskurs unter dem Support = gebrochen
    }

    if (!touched.length || !Number.isFinite(atr[i])) continue;
    funnel.zoneTouch++;
    if (!(cur.c > cur.o)) continue;
    funnel.reversal++;
    if (!(flow[i - 1].deltaPct <= -params.deltaMinPct && flow[i].deltaPct >= params.deltaMinPct)) continue;
    funnel.delta++;
    const poc = vpoc(cur, rowSize);
    if (!(cur.c > poc)) continue;
    funnel.vpoc++;

    // Mehrere Zonen: Daily vor LVN, sonst die zuerst erreichte (höchste).
    touched.sort((a, b) => (a.type === b.type ? b.top - a.top : a.type === 'daily' ? -1 : 1));
    const zone = touched[0];
    const wide = zone.top - zone.bottom > params.wideZoneAtr * atr[i];
    const stop = wide
      ? cur.l - params.candleStopBufferAtr * atr[i]
      : Math.min(zone.bottom, prev.l, cur.l) - params.zoneStopBufferAtr * atr[i];

    signals.push({
      i,
      t: cur.t,
      close: cur.c,
      vpoc: poc,
      stop,
      wide,
      zone: { type: zone.type, bottom: zone.bottom, top: zone.top },
      deltaPrev: flow[i - 1].deltaPct,
      deltaCur: flow[i].deltaPct,
      atr: atr[i],
    });
  }
  return { signals, funnel, ctx };
}
