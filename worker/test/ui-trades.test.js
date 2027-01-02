import { describe, it, expect } from 'vitest';
import { tradePnl, byClosedAtDesc } from '../../src/lib/trades.js';
import { pnlDisplay, fmtUsd } from '../../src/lib/pnlFormat.js';
import { fmtUsd as statsFmtUsd, fmtBerlinDateTime } from '../../src/lib/statsFormat.js';
import { fmtBerlinShort, fmtDuration } from '../../src/lib/dbTime.js';
import { activityMark, activityText } from '../../src/lib/activity.js';
import { marketLabel, sameMarket } from '../../src/lib/symbols.js';
import { pageForLocation, pathForPage, PAGE_TITLES } from '../../src/lib/routes.js';

// The UI has no test runner of its own, so its pure helpers are tested here
// (same approach as adapter-status-ui.test.js).
describe('UI trade helpers', () => {
  const live = new Map([['a', { pnl: 285.22 }]]);

  it('shows the stored result for a closed trade, not one from the current price', () => {
    expect(tradePnl({ id: 'a', status: 'closed', pnl: 11.35 }, live)).toBe(11.35);
    expect(tradePnl({ id: 'a', status: 'closed', pnl: 0 }, live)).toBe(0);
    expect(tradePnl({ id: 'a', status: 'closed', pnl: null }, live)).toBe(null);
  });

  it('values an open trade at the current price', () => {
    expect(tradePnl({ id: 'a', status: 'open', pnl: null }, live)).toBe(285.22);
    expect(tradePnl({ id: 'b', status: 'open', pnl: null }, live)).toBe(null);
  });

  it('sorts by closing time, newest first', () => {
    const rows = [
      { id: 'opened-last', opened_at: '2026-11-06 09:00:00', closed_at: '2026-11-06 12:00:00' },
      { id: 'closed-last', opened_at: '2026-11-05 09:00:00', closed_at: '2026-11-09 10:18:00' },
    ];
    expect(rows.sort(byClosedAtDesc).map((t) => t.id)).toEqual(['closed-last', 'opened-last']);
  });

  it('uses dollars and Berlin time everywhere', () => {
    expect(pnlDisplay(11.35).text).toBe('+11,35 $');
    expect(statsFmtUsd).toBe(fmtUsd);
    expect(fmtBerlinShort('2026-11-09 10:18:00')).toBe('09.11., 11:18');
    expect(fmtBerlinShort('2026-07-09 10:18:00')).toBe('09.07., 12:18');
    expect(fmtBerlinDateTime('2026-11-09 10:18:00')).toBe('09.11.2026, 11:18');
    expect(fmtBerlinShort(null)).toBe('–');
  });

  it('recognises the messages the worker writes', () => {
    expect(activityMark('Auto-close BTCUSDT SHORT t1: TP hit @ 1 (pnl 2.0000)')).toBe('✕');
    expect(activityMark('Forward-Test ICT/SMC ETHUSDT: SHORT @ 3000 (SL 1, TP 2)')).toBe('▸');
    expect(activityMark('Forward-Test ICT/SMC ETHUSDT: Signal SHORT, aber kein Trade — x')).toBe('·');
    expect(activityMark('Webhook /webhook/x BTCUSDT LONG 0.01 eröffnet @ 1 (SL a, TP b)')).toBe('▸');
  });
});

describe('UI activity text', () => {
  it('shows worker messages without ids, paths and unrounded prices', () => {
    const cases = {
      'Auto-close BTCUSDT SHORT trade-1798891907987-a1b2c3: TP hit @ 47137.812345 (pnl 11.3512, Kosten 0.4000)':
        'BTC/USD Short geschlossen bei 47.137,81: Ziel erreicht, +11,35 $',
      'Auto-close EURUSD LONG t1: Trailing-SL hit @ 1.0854321': 'EUR/USD Long geschlossen bei 1,08543: nachgezogener Stop erreicht',
      'Webhook /webhook/ict_sweep_mss SPX500 LONG 1.234567 eröffnet @ 590.123 (SL payload, TP computed)': 'S&P 500 Long eröffnet bei 590,12',
      'Forward-Test Crypto ICT/SMC (SL) ETHUSDT: SHORT @ 3000.456 (SL 3050.1, TP 2900), in derselben Kerze ausgestoppt':
        'Forward-Test: ETH/USD Short eröffnet bei 3.000,46 (Stop 3.050,10, Ziel 2.900,00), in derselben Kerze ausgestoppt',
      'Forward-Test ICT Sweep SOLUSDT: Signal LONG, aber kein Trade — Tages-Verlustlimit erreicht (realisiert -2.61 % von -2.5 %)':
        'Forward-Test: SOL/USD Long-Signal, aber kein Trade: Tages-Verlustlimit erreicht (realisiert −2,61 % von −2,5 %) · ICT Sweep',
      'Webhook /webhook/ict_sweep_mss_sl BTCUSDT: Signal angenommen, aber kein Trade — Session "outside" nicht in Strategie-Session-Filter (london, new_york)':
        'BTC/USD: Signal, aber kein Trade: Session Außerhalb ist für diese Strategie nicht freigegeben (erlaubt: London, New York) · ICT Sweep (SL)',
      'Webhook /webhook/old_one: abgelehnt — falsches Secret': 'TradingView-Signal für old one abgelehnt: falsches Passwort',
      'Webhook /webhook/old_one: Warnung — Secret fehlt': 'TradingView-Signal für old one trotz Warnung verarbeitet: Passwort fehlt',
    };
    for (const [message, text] of Object.entries(cases)) expect(activityText(message)).toBe(text);
  });

  it('never invents a value and leaves unknown messages alone', () => {
    expect(activityText('Auto-close BTCUSDT LONG t1: SL hit @ NaN')).toContain('NaN');
    expect(activityText('Wartung am Montag')).toBe('Wartung am Montag');
  });
});

describe('UI markets, durations and addresses', () => {
  it('treats all spellings of a market as one', () => {
    expect(['BTCUSDT', 'BTCUSD', 'EUR_USD', 'NAS100', 'XRPUSDT'].map(marketLabel)).toEqual(['BTC/USD', 'BTC/USD', 'EUR/USD', 'NAS 100', 'XRPUSDT']);
    expect(sameMarket('ETHUSDT', 'ETHUSD')).toBe(true);
    expect(sameMarket('ETHUSDT', 'BTCUSD')).toBe(false);
  });

  it('writes durations in units people read', () => {
    const from = '2026-11-01 00:00:00';
    expect(fmtDuration(from, '2026-11-01 00:45:00')).toBe('45 min');
    expect(fmtDuration(from, '2026-11-01 03:20:00')).toBe('3 h 20 min');
    expect(fmtDuration(from, '2026-11-03 05:00:00')).toBe('2 T 5 h');
    expect(fmtDuration(null, null)).toBe('–');
  });

  it('gives every page its own address and keeps older links working', () => {
    for (const page of Object.keys(PAGE_TITLES)) expect(pageForLocation({ pathname: pathForPage(page), search: '' })).toBe(page);
    expect(pageForLocation({ pathname: '/log/', search: '' })).toBe('log');
    expect(pageForLocation({ pathname: '/', search: '?date=2026-11-09' })).toBe('log');
    expect(pageForLocation({ pathname: '/', search: '?view=cards' })).toBe('auswertung');
    expect(pageForLocation({ pathname: '/gibt-es-nicht', search: '' })).toBe('dash');
  });
});
