import { useCallback, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import TradingViewWidget from '../components/TradingViewWidget';
import NotAvailable from '../components/NotAvailable';
import BacktestChart from '../components/BacktestChart';
import BacktestPanel from '../components/BacktestPanel';
import BacktestTrades from '../components/BacktestTrades';
import { MARKETS } from '../data/markets';
import { fetchTrades } from '../api/client';
import { useFetch } from '../api/useFetch';
import { useLiveTradePnl } from '../api/useLiveTradePnl';
import { pnlDisplay, fmtUsd, fmtClock, livePriceWarning } from '../lib/pnlFormat';
import { fmtPrice, fmtVolume } from '../lib/statsFormat';
import { fmtDuration } from '../lib/dbTime';
import { marketLabel, sameMarket } from '../lib/symbols';
import StatusPanel from '../api/StatusPanel';
import ErrorBoundary from '../components/ErrorBoundary';

// Sums only the trades a live price was actually resolved for — an open
// position with no live source (per useLiveTradePnl) contributes nothing
// here; livePriceWarning() next to the total says that it is incomplete.
function liveSum(livePnlValues) {
  const withPnl = livePnlValues.filter(Number.isFinite);
  if (withPnl.length === 0) return null;
  return withPnl.reduce((a, b) => a + b, 0);
}

function fmtSignedLivePnlTotal(livePnlValues) {
  const sum = liveSum(livePnlValues);
  return sum === null ? '—' : fmtUsd(sum);
}

function liveTotalColor(trades, livePnl) {
  const sum = liveSum(trades.map(t => livePnl.get(t.id)?.pnl));
  if (sum === null) return 'var(--txt)';
  if (sum === 0) return 'var(--txt)';
  return sum > 0 ? 'var(--pos)' : 'var(--neg)';
}

function toOpenTradeRow(t) {
  return {
    id: t.id,
    symbol: t.symbol,
    market: marketLabel(t.symbol),
    direction: t.direction,
    entry: t.entry,
    volume: t.volume,
    dir: t.direction === 'long' ? 'LONG' : 'SHORT',
    sl: t.sl,
    tp: t.tp,
    vol: fmtVolume(t.volume),
    entryFmt: fmtPrice(t.entry),
    slFmt: fmtPrice(t.sl),
    tpFmt: fmtPrice(t.tp),
    strategy: t.strategy_name || '—', // now joined server-side: trades -> signals -> strategies
    duration: fmtDuration(t.opened_at),
  };
}

const TF = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'];

function tfStyle(active) {
  return {
    padding: '2px 7px', borderLeft: 0, fontFamily: 'inherit',
    border: active ? '1px solid var(--acc)' : '1px solid var(--line2)',
    background: active ? 'var(--acc)' : 'transparent',
    color: active ? '#fff' : 'var(--txt2)',
    cursor: 'pointer',
  };
}

function symBtnStyle(active) {
  return {
    padding: '2px 8px', fontFamily: 'inherit', fontWeight: 700, fontSize: 12,
    border: active ? '1px solid var(--acc)' : '1px solid var(--line2)',
    background: active ? 'var(--acc)' : 'transparent',
    color: active ? '#fff' : 'var(--txt)',
    cursor: 'pointer', letterSpacing: '0.03em',
  };
}

function stepBtnStyle(disabled) {
  return {
    padding: '3px 10px', fontFamily: 'inherit', fontSize: 12, border: '1px solid var(--line2)', background: 'transparent',
    color: 'var(--txt)', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1,
  };
}

// Distance of stop or target from the entry, in percent of the entry.
function fmtDistance(level, entry) {
  if (!Number.isFinite(level) || !Number.isFinite(entry)) return '–';
  const s = (Math.abs(level - entry) / entry * 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (level >= entry ? '+' : '−') + s + ' %';
}

// Entry, stop and target of the open trades in the market the chart shows. The
// free TradingView embed can't draw them as lines (that needs the paid Advanced
// Charts Library), so they stand below it.
function ChartTrades({ market, trades, livePnl, ready, onMarket }) {
  const here = trades.filter((t) => sameMarket(t.symbol, market.sym));
  const elsewhere = MARKETS.filter((m) => m.sym !== market.sym && trades.some((t) => sameMarket(t.symbol, m.sym)));
  const strip = { display: 'flex', alignItems: 'center', gap: '4px 16px', padding: '5px 9px', borderTop: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, background: 'var(--panel2)', flexWrap: 'wrap', color: 'var(--txt2)' };
  const val = { color: 'var(--txt)' };
  if (!ready) return null;
  if (here.length === 0) {
    return (
      <div style={strip}>
        <div>Kein offener Trade in {market.label}.</div>
        {elsewhere.length > 0 && <div>Offen in:</div>}
        {elsewhere.map((m) => <button key={m.sym} onClick={() => onMarket(m.sym)} style={{ ...tfStyle(false), borderLeft: '1px solid var(--line2)' }}>{m.label}</button>)}
      </div>
    );
  }
  return here.map((t) => {
    const pnl = pnlDisplay(livePnl.get(t.id)?.pnl);
    return (
      <div key={t.id} style={strip}>
        <div style={val}>{t.market} {t.dir}</div>
        <div>EINSTIEG <span style={val}>{t.entryFmt}</span></div>
        <div>ZIEL <span style={val}>{t.tpFmt}</span> ({fmtDistance(t.tp, t.entry)})</div>
        <div>STOP <span style={val}>{t.slFmt}</span> ({fmtDistance(t.sl, t.entry)})</div>
        <div>STRATEGIE <span style={val}>{t.strategy}</span></div>
        <div>ERGEBNIS <span style={{ color: pnl.color, fontWeight: 600 }}>{pnl.text}</span></div>
        <div>LAUFZEIT <span style={val}>{t.duration}</span></div>
        {market.etf && <div>Preise des ETF {market.etf}, nicht des Index</div>}
      </div>
    );
  });
}

export default function ProTerminal() {
  const { dense } = useApp();
  const [activeSym, setActiveSym] = useState('BTCUSD');
  const [activeTf, setActiveTf] = useState('M15');

  const loadOpenTrades = useCallback(() => fetchTrades('open'), []);
  // Polled (not fetch-once) so a trade opened/closed elsewhere shows up here
  // without a manual reload — same 20s cadence as the live-price poll.
  const openTradesQ = useFetch(loadOpenTrades, [loadOpenTrades], { pollMs: 20_000 });
  const trades = useMemo(
    () => (Array.isArray(openTradesQ.data) ? openTradesQ.data : []).map(toOpenTradeRow),
    [openTradesQ.data]
  );
  const livePnl = useLiveTradePnl(trades);
  const priceWarning = livePriceWarning([...livePnl.values()]);

  // Result of the last backtest started on this page (see BacktestPanel).
  const [run, setRun] = useState(null);
  const [view, setView] = useState('live'); // left column: 'live' | 'backtest'
  const [selected, setSelected] = useState(null); // index into run.trades
  const chartRef = useRef(null);
  const handleRun = useCallback((result) => {
    setRun(result);
    setSelected(null);
    setView(result ? 'backtest' : 'live');
  }, []);
  const showTrade = (i) => {
    setSelected(i);
    chartRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const backtestShown = view === 'backtest' && run;
  const trade = selected == null ? null : run?.trades[selected];

  return (
    <div className="sc-page-split" style={{ height: '100%', display: 'grid', gridTemplateColumns: dense ? '1fr 340px' : '1fr 300px', gap: 1, background: 'var(--line)', minHeight: 0 }}>
      <div className="sc-stack" style={{ display: 'grid', gridTemplateRows: '1fr auto', gap: 1, background: 'var(--line)', minHeight: 0 }}>

        <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 9px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', flexWrap: 'wrap' }}>
            {run && (
              <div style={{ display: 'flex' }}>
                <button onClick={() => setView('live')} aria-pressed={!backtestShown} style={symBtnStyle(!backtestShown)}>Live-Chart</button>
                <button onClick={() => setView('backtest')} aria-pressed={!!backtestShown} style={symBtnStyle(!!backtestShown)}>Backtest</button>
              </div>
            )}
            {backtestShown ? (
              <>
                <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, color: 'var(--txt2)' }}>
                  {marketLabel(run.run.symbol)} · {trade ? `Trade ${selected + 1} von ${run.trades.length}` : `${run.trades.length} ${run.trades.length === 1 ? 'Einstieg' : 'Einstiege'}`}
                </div>
                <div style={{ flex: 1 }} />
                {trade && (
                  <div style={{ display: 'flex' }}>
                    <button onClick={() => setSelected(selected - 1)} disabled={selected === 0} aria-label="Vorheriger Trade" style={stepBtnStyle(selected === 0)}>‹</button>
                    <button onClick={() => setSelected(selected + 1)} disabled={selected === run.trades.length - 1} aria-label="Nächster Trade" style={stepBtnStyle(selected === run.trades.length - 1)}>›</button>
                    <button onClick={() => setSelected(null)} style={stepBtnStyle(false)}>Alle zeigen</button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 0, fontFamily: "'IBM Plex Mono',monospace" }}>
                  {MARKETS.map(t => (
                    <button key={t.sym} onClick={() => setActiveSym(t.sym)} style={symBtnStyle(t.sym === activeSym)}>{t.label}</button>
                  ))}
                </div>
                <div style={{ width: 1, height: 16, background: 'var(--line)' }} />
                <div style={{ display: 'flex', gap: 0, fontFamily: "'IBM Plex Mono',monospace", fontSize: 10 }}>
                  {TF.map(t => <div key={t} onClick={() => setActiveTf(t)} style={tfStyle(t === activeTf)}>{t}</div>)}
                </div>
              </>
            )}
          </div>
          <div ref={chartRef} className="sc-chart" style={{ flex: 1, minHeight: 0, background: 'var(--chart)' }}>
            {backtestShown
              ? <BacktestChart candles={run.candles} trades={run.trades} selected={selected} onSelect={setSelected} />
              : <TradingViewWidget symbol={activeSym} interval={activeTf} />}
          </div>
          {!backtestShown && (
            <ChartTrades market={MARKETS.find((m) => m.sym === activeSym)} trades={trades} livePnl={livePnl} ready={!!openTradesQ.data} onMarket={setActiveSym} />
          )}
        </div>

        <ErrorBoundary>
        {backtestShown ? (
        <div style={{ background: 'var(--panel)' }}>
          <div style={{ padding: '5px 9px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>Trades im Backtest ({run.trades.length})</div>
          <div className="sc-bt-trades" style={{ maxHeight: 230, overflow: 'auto' }}>
            <BacktestTrades key={run.run.id} trades={run.trades} selected={selected} onSelect={showTrade} />
          </div>
        </div>
        ) : (
        <div style={{ background: 'var(--panel)' }}>
          <div style={{ display: 'flex', alignItems: 'center', padding: '5px 9px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)' }}>
            <div style={{ fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>Aktuelle Trades</div>
            <div style={{ flex: 1 }} />
            <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, color: 'var(--txt2)' }}>
              {trades.length} offen · schwebend{' '}
              <span style={{ color: liveTotalColor(trades, livePnl) }}>{fmtSignedLivePnlTotal(trades.map(t => livePnl.get(t.id)?.pnl))}</span>
              {priceWarning && <span style={{ color: 'var(--neg)' }}> · {priceWarning}</span>}
            </div>
          </div>
          <StatusPanel loading={openTradesQ.loading} error={openTradesQ.error} onRetry={openTradesQ.reload} />
          {!openTradesQ.loading && !openTradesQ.error && (
          <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, overflowX: 'auto' }}>
            <div className="sc-trade-head" style={{ display: 'grid', gridTemplateColumns: '78px 62px 56px 88px 88px 88px 1fr 84px', padding: '4px 9px', color: 'var(--txt3)', borderBottom: '1px solid var(--line)', minWidth: 640 }}>
              <div>MARKT</div><div>RICHTUNG</div><div style={{ textAlign: 'right' }}>MENGE</div><div style={{ textAlign: 'right' }}>EINSTIEG</div><div style={{ textAlign: 'right' }}>STOP</div><div style={{ textAlign: 'right' }}>ZIEL</div><div style={{ textAlign: 'right' }}>STRATEGIE</div><div style={{ textAlign: 'right' }}>ERGEBNIS</div>
            </div>
            {trades.map((t) => {
              const live = livePnl.get(t.id);
              const pnl = pnlDisplay(live?.pnl);
              return (
                <div key={t.id} className="sc-trade-row" style={{ display: 'grid', gridTemplateColumns: '78px 62px 56px 88px 88px 88px 1fr 84px', padding: '5px 9px', borderBottom: '1px solid var(--line)', minWidth: 640 }}>
                  <div style={{ color: 'var(--txt)' }}>{t.market}</div><div style={{ color: 'var(--txt2)' }}>{t.dir}</div>
                  <div data-label="Menge" style={{ textAlign: 'right' }}>{t.vol}</div><div data-label="Einstieg" style={{ textAlign: 'right' }}>{t.entryFmt}</div>
                  <div data-label="Stop" style={{ textAlign: 'right' }}>{t.slFmt}</div><div data-label="Ziel" style={{ textAlign: 'right' }}>{t.tpFmt}</div>
                  <div data-label="Strategie" style={{ textAlign: 'right', color: 'var(--txt2)' }}>{t.strategy}</div>
                  <div className="sc-trade-pnl" style={{ textAlign: 'right', color: pnl.color, fontWeight: 600 }} title={live?.stale ? `Alter Kurs, Stand ${fmtClock(live.asOf)}` : undefined}>{pnl.text}{live?.stale && ' *'}</div>
                </div>
              );
            })}
          </div>
          )}
        </div>
        )}
        </ErrorBoundary>
      </div>

      <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'auto' }}>
        <BacktestPanel run={run} onRun={handleRun} />

        <NotAvailable title="Strategie-Verbesserungen">Die App erzeugt noch keine Vorschläge zu den Strategien.</NotAvailable>
        {dense && (
          <NotAvailable title="Signal-Faktoren">Die App wertet einzelne Signal-Faktoren noch nicht aus.</NotAvailable>
        )}
      </div>
    </div>
  );
}
