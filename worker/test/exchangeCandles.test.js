import { describe, it, expect, vi, afterEach } from 'vitest';
import { checkHistorySource, fetch15mRange, fetchCandlesSince, fetchRecent15m, getHistoryStatus, marketSymbol } from '../src/market/exchangeCandles.js';
import { fetchHistoricalCandles } from '../src/backtest/candles.js';
import { createLocalD1 } from './localD1.js';

const MIN = 60_000;
const BAR = 15 * MIN;
const NOW = Date.parse('2027-01-02T12:07:00Z');
const iso = (t) => new Date(t).toISOString();

afterEach(() => vi.unstubAllGlobals());

const krakenRows = (until, minutes, n = 720) =>
  Array.from({ length: n }, (_, i) => [(until - (n - 1 - i) * minutes * MIN) / 1000, '1', '3', '0.5', '2', '0', '7', 1]);

// Coinbase: [time, low, high, open, close, volume], newest first.
function coinbasePage(url) {
  const step = Number(url.searchParams.get('granularity')) * 1000;
  const end = url.searchParams.get('end') ? Date.parse(url.searchParams.get('end')) : Math.floor(NOW / step) * step;
  const start = url.searchParams.get('start') ? Date.parse(url.searchParams.get('start')) : end - 299 * step;
  const rows = [];
  for (let t = end; t >= start; t -= step) rows.push([t / 1000, 0.5, 3, 1, 2, 7]);
  return rows;
}

describe('marketSymbol', () => {
  it.each([['BTC', 'BTCUSDT'], ['BTCUSDT', 'BTCUSDT'], ['BINANCE:ETHUSDT.P', 'ETHUSDT'], ['SOL-USD', 'SOLUSDT'], ['EURUSD', null], ['SOLVUSDT', null], [null, null]])(
    '%s -> %s', (input, expected) => expect(marketSymbol(input)).toBe(expected));
});

describe('recent candles', () => {
  it('reads Kraken and drops the unfinished bar', async () => {
    const current = Date.parse('2027-01-02T12:00:00Z');
    vi.stubGlobal('fetch', async () => Response.json({ error: [], result: { XXBTZUSD: krakenRows(current, 15), last: 1 } }));
    const { candles, source } = await fetchRecent15m('BTCUSDT', NOW);
    expect(source).toBe('kraken');
    expect(candles).toHaveLength(719);
    expect(candles.at(-1)).toEqual({ timestamp: current - BAR, open: 1, high: 3, low: 0.5, close: 2, volume: 7 });
  });

  it.each([
    ['is blocked', async () => new Response('', { status: 403 })],
    ['reports an error', async () => Response.json({ error: ['EService:Unavailable'] })],
    ['stands still', async () => Response.json({ error: [], result: { X: krakenRows(NOW - 57 * 86_400_000, 15) } })],
  ])('falls back to Coinbase when Kraken %s', async (_, kraken) => {
    vi.stubGlobal('fetch', async (u) => {
      const url = new URL(u);
      return url.hostname === 'api.kraken.com' ? kraken() : Response.json(coinbasePage(url));
    });
    const { candles, source } = await fetchRecent15m('BTCUSDT', NOW);
    expect(source).toBe('coinbase');
    expect(candles[0].timestamp).toBeLessThan(candles.at(-1).timestamp);
    expect(candles.at(-1)).toMatchObject({ open: 1, high: 3, low: 0.5, close: 2 });
  });

  it.each([[60, 1], [24 * 60, 15], [10 * 24 * 60, 60], [58 * 24 * 60, 240]])(
    'picks a candle size that reaches back %i minutes', async (age, minutes) => {
      vi.stubGlobal('fetch', async (u) => {
        const iv = Number(new URL(u).searchParams.get('interval'));
        return Response.json({ error: [], result: { X: krakenRows(Math.floor(NOW / (iv * MIN)) * iv * MIN, iv) } });
      });
      const { candles, barMs } = await fetchCandlesSince('BTCUSDT', NOW - age * MIN, NOW);
      expect(barMs).toBe(minutes * MIN);
      expect(candles[0].timestamp).toBeLessThanOrEqual(NOW - age * MIN);
    });
});

describe('15m history for the backtest', () => {
  const end = Date.parse('2026-12-31T00:00:00Z');
  const start = end - 30 * 86_400_000;

  it('pages through 30 days without gaps or duplicates', async () => {
    const spy = vi.fn(async (u) => Response.json(coinbasePage(new URL(u))));
    vi.stubGlobal('fetch', spy);
    const candles = await fetch15mRange('BTCUSDT', start, end);
    expect(candles).toHaveLength(2880);
    expect(spy).toHaveBeenCalledTimes(10);
    expect(iso(candles[0].timestamp)).toBe(iso(start));
    expect(candles.every((c, i) => i === 0 || c.timestamp - candles[i - 1].timestamp === BAR)).toBe(true);
  });

  it('retries a rate-limited page', async () => {
    let call = 0;
    vi.stubGlobal('fetch', async (u) => (call++ === 0 ? new Response('', { status: 429 }) : Response.json(coinbasePage(new URL(u)))));
    expect(await fetch15mRange('BTCUSDT', start, end)).toHaveLength(2880);
  });

  it('records for /health whether the history can be loaded, at most every 6 hours', async () => {
    const env = { DB: createLocalD1() };
    vi.stubGlobal('fetch', async () => new Response('', { status: 403 }));
    await checkHistorySource(env, NOW);
    expect(await getHistoryStatus(env)).toEqual({ at: new Date(NOW).toISOString(), error: 'coinbase_upstream_error:403' });
    vi.stubGlobal('fetch', async (u) => Response.json(coinbasePage(new URL(u))));
    await checkHistorySource(env, NOW + 60 * MIN);
    expect(await getHistoryStatus(env)).toHaveProperty('error');
    await checkHistorySource(env, NOW + 7 * 60 * MIN);
    expect((await getHistoryStatus(env)).bars).toBeGreaterThan(2800);
  });

  it('refuses a series full of holes', async () => {
    let call = 0;
    vi.stubGlobal('fetch', async (u) => Response.json(call++ % 3 === 0 ? [] : coinbasePage(new URL(u))));
    await expect(fetch15mRange('BTCUSDT', start, end)).rejects.toThrow(/coinbase_incomplete/);
  });

  it('is what ICT backtests use up to 30 days; CoinGecko stays the fallback', async () => {
    vi.stubGlobal('fetch', async (u) => Response.json(coinbasePage(new URL(u))));
    expect((await fetchHistoricalCandles('BTCUSDT', new Date(start), new Date(end), {}, 'ict_sweep_mss')).timeframe).toBe('15m');

    vi.stubGlobal('fetch', async (u) => {
      const url = new URL(u);
      if (url.hostname !== 'api.coingecko.com') return new Response('', { status: 403 });
      return Response.json(url.pathname.endsWith('/ohlc') ? [[end - 1, 1, 3, 0.5, 2]] : { total_volumes: [] });
    });
    expect((await fetchHistoricalCandles('BTCUSDT', new Date(start), new Date(end), {}, 'ict_sweep_mss')).timeframe).toBe('4h');
  });
});
