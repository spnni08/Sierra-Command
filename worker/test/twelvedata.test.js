import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleTwelveDataRoute } from '../src/routes/twelvedata.js';
import { fetchBacktestCandles } from '../src/backtest/candles.js';

// Without an explicit timezone Twelve Data answers forex in Sydney time, which
// shifted every bar by 10-11 hours and with it the session of each trade.
describe('Twelve Data candles are requested in UTC', () => {
  afterEach(() => vi.unstubAllGlobals());
  const env = { TWELVE_DATA_API_KEY: 'k' };
  const stub = () => {
    const urls = [];
    vi.stubGlobal('fetch', async (input) => {
      urls.push(new URL(input));
      return Response.json({ values: [{ datetime: '2027-01-01 10:00:00', open: '1', high: '1', low: '1', close: '1' }] });
    });
    return urls;
  };

  it('GET /twelvedata/candles', async () => {
    const urls = stub();
    const url = new URL('https://x/twelvedata/candles?symbol=EURUSD&interval=1h');
    await handleTwelveDataRoute(new Request(url), url, env);
    expect(urls[0].searchParams.get('timezone')).toBe('UTC');
  });

  it('forex backtest, in pages below the 5000-bar limit', async () => {
    const urls = stub();
    await fetchBacktestCandles('EURUSD', Date.parse('2026-10-01'), Date.parse('2026-12-30'), env);
    expect(urls.map((u) => u.searchParams.get('start_date'))).toEqual(['2026-10-01 00:00:00', '2026-11-20 00:00:00']);
    expect(urls.every((u) => u.searchParams.get('timezone') === 'UTC' && u.searchParams.get('interval') === '15min')).toBe(true);
  });
});
