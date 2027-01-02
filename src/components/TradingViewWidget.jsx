import { useEffect, useRef, useId, useState } from 'react';
import { useApp } from '../context/AppContext';

// Maps the app's internal symbol codes to TradingView ticker syntax for the
// free TradingView "Advanced Chart" embed widget (tv.js). This is the public,
// no-key embed — NOT the paid, self-hosted Advanced Charts Library.
//
// Symbol choices, verified against TradingView's own symbol pages:
//  - BTC/ETH/SOL: BINANCE:<X>USDT — Binance is TradingView's standard,
//    always-available crypto data source for these pairs.
//  - EURUSD: FX:EURUSD — TradingView's FX (ICE) consolidated feed.
//  - S&P 500: FOREXCOM:SPXUSD — two prior symbols were tried and both
//    failed in the free embed: SP:SPX / NASDAQ:NDX (raw index feeds) fell
//    back to the widget's default demo symbol (AAPL); OANDA:SPX500USD then
//    loaded but showed "This symbol is only available at TradingView"
//    (a paid/login-gated symbol on the free embed, despite resolving).
//    FOREXCOM:SPXUSD is a FOREX.com-provided CFD tracking the S&P 500,
//    used in TradingView's own free-widget examples.
//  - NASDAQ: FOREXCOM:NSXUSD — same reasoning, FOREX.com's Nasdaq-100 CFD.
export const TV_SYMBOL_MAP = {
  BTC: 'BINANCE:BTCUSDT',
  BTCUSD: 'BINANCE:BTCUSDT',
  ETH: 'BINANCE:ETHUSDT',
  ETHUSD: 'BINANCE:ETHUSDT',
  SOL: 'BINANCE:SOLUSDT',
  SOLUSD: 'BINANCE:SOLUSDT',
  EURUSD: 'FX:EURUSD',
  'S&P500': 'FOREXCOM:SPXUSD',
  SPX500: 'FOREXCOM:SPXUSD',
  NASDAQ: 'FOREXCOM:NSXUSD',
  NAS100: 'FOREXCOM:NSXUSD',
};

// TradingView interval codes: 1, 5, 15, 30, 60, 240, D, W, M.
const TF_TO_TV_INTERVAL = {
  M1: '1', M5: '5', M15: '15', M30: '30',
  H1: '60', H4: '240', D1: 'D', W1: 'W',
};

let tvScriptPromise = null;
function loadTvScript() {
  if (window.TradingView) return Promise.resolve();
  if (!tvScriptPromise) {
    tvScriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://s3.tradingview.com/tv.js';
      s.async = true;
      s.onload = resolve;
      s.onerror = (err) => {
        tvScriptPromise = null; // the next chart tries again
        s.remove();
        reject(err);
      };
      document.head.appendChild(s);
    });
  }
  return tvScriptPromise;
}

/**
 * Reusable free TradingView "Advanced Chart" embed widget.
 *
 * Known limitation (see README "TradingView widget color scheme" section):
 * the app uses a deliberate neutral grey (up) /
 * black (down) color scheme instead of TradingView's default green/red.
 * The free embed widget DOES expose `overrides` for
 * `mainSeriesProperties.candleStyle.*`, so we apply the same neutral
 * palette here, read live from the app's CSS custom properties, keeping
 * the TradingView chart visually consistent with the rest of the app.
 *
 * @param {string} symbol - internal symbol code (see TV_SYMBOL_MAP), or a
 *   raw TradingView ticker (e.g. "BINANCE:BTCUSDT") if it already contains ":".
 * @param {string} interval - internal timeframe code (M1/M5/M15/H1/H4/D1/...)
 *   or a raw TradingView interval code.
 */
export default function TradingViewWidget({ symbol, interval = 'M15', height }) {
  const { theme } = useApp();
  const containerId = 'tv-widget-' + useId().replace(/[:]/g, '');
  const containerRef = useRef(null);
  const widgetRef = useRef(null);
  // Which chart has finished (or failed); anything else is still loading.
  const chartKey = `${symbol}|${interval}|${theme}`;
  const [done, setDone] = useState({ key: null, failed: false });

  useEffect(() => {
    let cancelled = false;
    const host = containerRef.current;
    if (!host) return undefined;

    const tvSymbol = symbol.includes(':') ? symbol : (TV_SYMBOL_MAP[symbol] || symbol);
    const tvInterval = TF_TO_TV_INTERVAL[interval] || interval;

    const cs = getComputedStyle(host.closest('[data-theme]') || document.documentElement);
    const C = (k, fallback) => cs.getPropertyValue(k).trim() || fallback;
    const upColor = C('--up', '#a2a2ab');
    const downColor = C('--down', '#0d0d10');
    const downEdge = C('--downedge', downColor);
    const wickColor = C('--wick', upColor);
    const bg = C('--chart', theme === 'dark' ? '#0c0c0e' : '#ffffff');
    const gridColor = C('--grid', theme === 'dark' ? '#1a1a1e' : '#e9ecf0');

    loadTvScript().then(() => {
      if (cancelled || !containerRef.current || !window.TradingView) return;
      host.innerHTML = '';
      widgetRef.current = new window.TradingView.widget({
        autosize: true,
        symbol: tvSymbol,
        interval: tvInterval,
        timezone: 'Europe/Berlin',
        theme: theme === 'dark' ? 'dark' : 'light',
        style: '1',
        locale: 'de_DE',
        toolbar_bg: bg,
        enable_publishing: false,
        allow_symbol_change: false,
        hide_side_toolbar: true,
        hide_top_toolbar: false,
        withdateranges: false,
        save_image: false,
        container_id: containerId,
        // Neutral grey/black candle scheme.
        overrides: {
          'mainSeriesProperties.candleStyle.upColor': upColor,
          'mainSeriesProperties.candleStyle.downColor': downColor,
          'mainSeriesProperties.candleStyle.borderUpColor': upColor,
          'mainSeriesProperties.candleStyle.borderDownColor': downEdge,
          'mainSeriesProperties.candleStyle.wickUpColor': wickColor,
          'mainSeriesProperties.candleStyle.wickDownColor': wickColor,
          'paneProperties.background': bg,
          'paneProperties.vertGridProperties.color': gridColor,
          'paneProperties.horzGridProperties.color': gridColor,
        },
      });
      // The free embed has no "chart ready" callback; its frame's load event
      // is the earliest sign that there is something to see.
      const finish = () => { if (!cancelled) setDone({ key: chartKey, failed: false }); };
      const frame = host.querySelector('iframe');
      if (frame) frame.addEventListener('load', finish, { once: true });
      else finish();
    }).catch(() => {
      if (!cancelled) setDone({ key: chartKey, failed: true });
    });

    return () => {
      cancelled = true;
      setDone({ key: null, failed: false }); // switching back loads the chart again
      if (host) host.innerHTML = '';
      widgetRef.current = null;
    };
    // Re-create the widget whenever symbol, interval or theme changes —
    // the free embed has no supported "update in place" API for these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, interval, theme]);

  return (
    <div style={{ position: 'relative', width: '100%', height: height || '100%', overflow: 'hidden' }}>
      <div id={containerId} ref={containerRef} style={{ width: '100%', height: '100%' }} />
      {(done.key !== chartKey || done.failed) && (
        <div role="status" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12, textAlign: 'center', background: 'var(--chart)', color: 'var(--txt2)', fontSize: 12 }}>
          {done.key === chartKey ? 'Der Chart von TradingView konnte nicht geladen werden.' : 'Chart wird geladen…'}
        </div>
      )}
    </div>
  );
}
