import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleTwelveDataRoute } from '../src/routes/twelvedata.js';
import { fetchHistoricalCandles } from '../src/backtest/candles.js';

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

  it('forex backtest', async () => {
    const urls = stub();
    await fetchHistoricalCandles('EURUSD', new Date('2027-01-01'), new Date('2027-01-02'), env, 'ict_sweep_mss');
    expect(urls[0].searchParams.get('timezone')).toBe('UTC');
  });
});
