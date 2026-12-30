import { describe, it, expect } from 'vitest';
import { mergeCandles, resample, volumeAndDelta, vpoc } from '../src/backtest/orderflow/footprint.js';
import { findLongSignals, findLvns, findMagnet, mirrorCandle, DEFAULT_PARAMS } from '../src/backtest/orderflow/setup1.js';
import { simulate, netR } from '../src/backtest/orderflow/simulate.js';

const DAY = 86_400_000;
const M5 = 300_000;

// Kerze aus einer Liste [Preisstufe, Kauf, Verkauf]; Stufenhöhe 1.
function candle(t, o, c, rows) {
  const lo = Math.min(...rows.map((r) => r[0]));
  const hi = Math.max(...rows.map((r) => r[0]));
  const buy = new Float64Array(hi - lo + 1);
  const sell = new Float64Array(hi - lo + 1);
  for (const [r, b, s] of rows) {
    buy[r - lo] = b;
    sell[r - lo] = s;
  }
  return { t, o, h: hi + 1, l: lo, c, lo, buy, sell, hb: 1, hs: 0, lb: 0, ls: 1 };
}
const flat = (t, p) => candle(t, p + 0.4, p + 0.6, [[p, 5, 5]]);

// Gestern: viel Volumen bei 100-109 und 120-129, dünn dazwischen (110-119).
// Heute: Kurs bei 125, fallende Kerze ins LVN, dann Umkehrkerze.
function lvnScenario({ prev, cur } = {}) {
  const out = [];
  for (let i = 0; i < 288; i++) out.push(i % 2 ? flat(i * M5, 100 + (i % 10)) : flat(i * M5, 120 + (i % 10)));
  const profile = [];
  for (let r = 110; r < 120; r++) profile.push([r, 0.5, 0.5]);
  out[287] = candle(287 * M5, 125.2, 125.5, [...profile, [125, 5, 5]]);
  for (let i = 0; i < 20; i++) out.push(flat(DAY + i * M5, 125));
  out.push(prev ?? candle(DAY + 20 * M5, 125.5, 117.5, [[125, 2, 4], [120, 2, 8], [117, 2, 10]]));
  out.push(cur ?? candle(DAY + 21 * M5, 117.5, 121.5, [[117, 6, 4], [118, 20, 6], [121, 10, 2]]));
  out.push(flat(DAY + 22 * M5, 121));
  return out;
}

describe('Footprint', () => {
  it('fasst Minuten zu Kerzen zusammen: OHLC, Delta, VPOC und Volumen am Hoch-Tick', () => {
    const a = candle(0, 10, 11.5, [[10, 1, 2], [11, 3, 0]]);
    const b = candle(60_000, 11.5, 9.5, [[9, 0, 7], [10, 1, 1], [11, 2, 0]]);
    const [m] = resample([a, b], 5);
    expect([m.o, m.h, m.l, m.c]).toEqual([10, 12, 9, 9.5]);
    expect(volumeAndDelta(m)).toMatchObject({ volume: 17, delta: -3 });
    expect(vpoc(m, 1)).toBe(9.5);
    expect(m.hb).toBe(2); // beide Minuten hatten dasselbe Hoch
    expect(m.lb + m.ls).toBe(1); // nur die zweite hatte das Tief
  });
});

describe('Setup 1: Regeln', () => {
  it('findet das LVN zwischen zwei Volumenbergen', () => {
    const day = mergeCandles(lvnScenario().slice(0, 288));
    // Dünn sind 110-119; die 3-Stufen-Glättung mischt an beiden Rändern eine Stufe Volumenberg ein.
    expect(findLvns(day, 1)).toEqual([{ bottom: 111, top: 119 }]);
  });

  it('meldet ein Long-Signal, wenn alle Regeln erfüllt sind', () => {
    const { signals } = findLongSignals(lvnScenario(), 1);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ i: 309, vpoc: 118.5, zone: { type: 'lvn' } });
    expect(signals[0].stop).toBeLessThan(117);
  });

  it.each([
    ['Schluss unter dem eigenen VPOC', { cur: candle(DAY + 21 * M5, 117.5, 118.2, [[117, 6, 4], [118, 5, 1], [121, 20, 6]]) }],
    ['kein positiver Delta-Wechsel', { cur: candle(DAY + 21 * M5, 117.5, 121.5, [[117, 4, 6], [118, 13, 13], [121, 2, 2]]) }],
    ['Vorkerze ohne negatives Delta', { prev: candle(DAY + 20 * M5, 125.5, 117.5, [[125, 4, 4], [117, 5, 5]]) }],
    ['Umkehrkerze fällt', { cur: candle(DAY + 21 * M5, 119.5, 118.9, [[117, 6, 4], [118, 20, 6]]) }],
    ['Vorkerze schließt unter der Zone', { prev: candle(DAY + 20 * M5, 125.5, 108, [[125, 2, 4], [108, 2, 10]]) }],
  ])('kein Signal: %s', (_name, override) => {
    expect(findLongSignals(lvnScenario(override), 1).signals).toHaveLength(0);
  });

  it('kein Signal, wenn das LVN heute schon gehandelt wurde (gefüllt)', () => {
    const c = lvnScenario();
    c[288 + 5] = candle(c[288 + 5].t, 125.5, 125.6, [[115, 1, 1], [125, 5, 5]]);
    expect(findLongSignals(c, 1).signals).toHaveLength(0);
  });

  it('nutzt bei sehr breiter Zone den engen Stop unter der Umkehrkerze', () => {
    const wide = findLongSignals(lvnScenario(), 1, { wideZoneAtr: 0.1 }).signals[0];
    expect(wide.wide).toBe(true);
    expect(wide.stop).toBeCloseTo(117 - DEFAULT_PARAMS.candleStopBufferAtr * wide.atr);
    const normal = findLongSignals(lvnScenario(), 1, { wideZoneAtr: 1e9 }).signals[0];
    expect(normal.stop).toBeCloseTo(normal.zone.bottom - DEFAULT_PARAMS.zoneStopBufferAtr * normal.atr);
  });

  it('Short ist exakt spiegelverkehrt: gespiegelte Kerzen liefern keine Longs, doppelt gespiegelt dieselben', () => {
    const c = lvnScenario();
    const mirrored = c.map(mirrorCandle);
    expect(findLongSignals(mirrored, 1).signals).toHaveLength(0);
    expect(findLongSignals(mirrored.map(mirrorCandle), 1).signals).toEqual(findLongSignals(c, 1).signals);
  });

  it('schaut nicht in die Zukunft: spätere Kerzen ändern ein Signal nicht', () => {
    const c = lvnScenario();
    const before = findLongSignals(c.slice(0, 310), 1).signals;
    const later = [...c, ...Array.from({ length: 300 }, (_, i) => flat(DAY + (23 + i) * M5, 90 + (i % 60)))];
    expect(findLongSignals(later, 1).signals.filter((s) => s.i <= 309)).toEqual(before);
  });
});

describe('Magnete', () => {
  const ctx = (candles, days = []) => ({ candles, days, rowSize: 1, params: DEFAULT_PARAMS });
  it('nimmt unfertige Hochs und überspringt fertige', () => {
    const a = { ...candle(0, 105, 104, [[104, 1, 1], [109, 5, 5]]), hb: 3, hs: 2 };
    const b = candle(M5, 104, 100, [100, 101, 102, 103, 104].map((r) => [r, 1, 1]));
    expect(findMagnet(ctx([a, b]), 1, 100, 2)).toEqual({ price: 105.5, type: 'zero_print' });
    const full = { ...a, buy: a.buy.map(() => 1), sell: a.sell.map(() => 1) };
    expect(findMagnet(ctx([full, b]), 1, 100, 2)).toEqual({ price: 110, type: 'unfinished_high' });
    expect(findMagnet(ctx([{ ...full, hs: 0 }, b]), 1, 100, 2)).toBeNull();
  });
  it('nimmt einen Tages-VPOC nur, solange er ungetestet ist', () => {
    const days = [{ t: 0, vpoc: 115 }];
    const c = [candle(DAY, 101, 100, [[100, 5, 5], [101, 5, 5]])];
    expect(findMagnet(ctx(c, days), 0, 100, 1)).toEqual({ price: 115, type: 'naked_vpoc' });
    const tested = [candle(DAY, 101, 100, Array.from({ length: 20 }, (_, i) => [100 + i, 5, 5]))];
    expect(findMagnet(ctx(tested, days), 0, 100, 1)).toBeNull();
  });
});

describe('Simulation', () => {
  const signal = { i: 0, t: 0, vpoc: 99.5, stop: 90, wide: false, zone: { type: 'lvn' } };
  const ctx = { params: DEFAULT_PARAMS, rowSize: 1 };
  const bar = (k, o, h, l, c) => ({ t: M5 + k * 60_000, o, h, l, c });
  const go = (minutes, extra = {}) => simulate({ minutes, signals: [signal], ctx, tfMin: 5, entryMode: 'market', target: { r: 2 }, ...extra }).trades[0];

  it('steigt zur Eröffnung nach Kerzenschluss ein und trifft 2R', () => {
    const t = go([bar(0, 100, 101, 99, 100), bar(1, 100, 121, 100, 120)]);
    expect(t).toMatchObject({ entry: 100, exit: 120, reason: 'tp' });
    expect(netR(t, 0)).toBe(2);
    expect(netR(t, 0.001)).toBeCloseTo(2 - 0.022);
  });
  it('zählt den Stop, wenn eine Minute Stop und Ziel trifft', () => {
    expect(go([bar(0, 100, 125, 89, 100)])).toMatchObject({ exit: 90, reason: 'sl' });
  });
  it('füllt den Stop bei einer Kurslücke zum schlechteren Kurs', () => {
    expect(go([bar(0, 100, 101, 99, 100), bar(1, 85, 86, 84, 85)])).toMatchObject({ exit: 85, reason: 'sl' });
  });
  it('Limit: füllt nur unter dem Limit und wertet das Ziel nicht in der Füllminute', () => {
    const limit = { entryMode: 'limit' };
    expect(go([bar(0, 105, 106, 100.5, 104)], limit)).toBeUndefined();
    const t = go([bar(0, 105, 130, 100, 104), bar(1, 104, 105, 89, 90)], limit);
    expect(t).toMatchObject({ entry: 100.5, exit: 90, reason: 'sl' });
  });
});
