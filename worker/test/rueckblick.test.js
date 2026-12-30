import { describe, expect, it } from 'vitest';
import { simulateCandles, tradeNetR } from '../src/backtest/rueckblick/simulateCandles.js';

const M15 = 900_000;
const bar = (i, open, high, low, close) => ({ timestamp: i * M15, open, high, low, close });
const pass = { evaluate: () => ({ legacyPassed: true }) };
const signalOn = (index, signal, side = 'long') => () => (i, s) => (i === index && s === side ? signal : null);
const levels = { entryPrice: 100, slPrice: 90, tpPrice: 120 };

describe('simulateCandles', () => {
  it('Ziel erreicht: Ergebnis in R, Kosten auf beiden Seiten', () => {
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 100, 110, 95, 108), bar(2, 108, 121, 107, 119)];
    const [t] = simulateCandles({ candles, strategy: { ...pass, exit: { mode: 'levels' } }, adapter: signalOn(0, levels), warmupBars: 0 });
    expect(t).toMatchObject({ side: 'long', exit: 120, reason: 'tp', openedAt: M15, closedAt: 3 * M15 });
    expect(tradeNetR(t, 0)).toBe(2);
    expect(tradeNetR(t, 0.001)).toBeCloseTo(2 - 0.22 / 10);
  });

  it('Stop und Ziel in einer Kerze: der Stop zählt, auch im Short', () => {
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 100, 125, 75, 100)];
    const run = (signal, side) => simulateCandles({ candles, strategy: { ...pass, exit: { mode: 'levels' } }, adapter: signalOn(0, signal, side), warmupBars: 0 })[0];
    expect(run(levels, 'long').reason).toBe('sl');
    const short = run({ entryPrice: 100, slPrice: 110, tpPrice: 80 }, 'short');
    expect(short.reason).toBe('sl');
    expect(tradeNetR(short, 0)).toBe(-1);
  });

  it('Kurslücke hinter den Stop: der schlechtere Eröffnungskurs gilt', () => {
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 85, 88, 84, 86)];
    const [t] = simulateCandles({ candles, strategy: { ...pass, exit: { mode: 'levels' } }, adapter: signalOn(0, levels), warmupBars: 0 });
    expect(tradeNetR(t, 0)).toBe(-1.5);
  });

  it('nachgezogener Stop gilt erst ab der nächsten Kerze', () => {
    const adapter = () => ({ signalAt: signalOn(0, levels)(), trailAnchorAt: () => null });
    // Kerze 1 schließt 1R im Plus und war vorher unter dem Einstieg: Stop wandert erst danach auf 100.
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 100, 111, 95, 110), bar(2, 110, 111, 99, 105)];
    const [t] = simulateCandles({ candles, strategy: { ...pass, exit: { mode: 'levels_trailing' } }, adapter, warmupBars: 0 });
    expect(t).toMatchObject({ exit: 100, reason: 'sl', closedAt: 3 * M15 });
    expect(tradeNetR(t, 0)).toBe(0);
  });

  it('eröffnet nichts vor `from` und meldet offene Trades am Datenende', () => {
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 100, 101, 99, 100)];
    const opts = { candles, strategy: { ...pass, exit: { mode: 'levels' } }, adapter: signalOn(0, levels), warmupBars: 0 };
    expect(simulateCandles({ ...opts, from: M15 })).toHaveLength(1); // öffnet genau bei `from`
    expect(simulateCandles({ ...opts, from: M15 + 1 })).toEqual([]);
    expect(simulateCandles(opts)[0].reason).toBe('period_end');
  });
});
