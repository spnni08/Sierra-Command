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
import { pnlDisplay, fmtPnlNum, fmtClock, livePriceWarning } from '../lib/pnlFormat';
import { normalizeSymbol } from '../lib/symbols';
import StatusPanel from '../api/StatusPanel';
import ErrorBoundary from '../components/ErrorBoundary';

function fmtEntryNum(v, dec = 2) {
  if (v === null || v === undefined) return '—';
  return Number(v).toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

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
  return sum === null ? '—' : fmtPnlNum(sum) + ' €';
}

function liveTotalColor(trades, livePnl) {
  const sum = liveSum(trades.map(t => livePnl.get(t.id)?.pnl));
  if (sum === null) return 'var(--txt)';
  if (sum === 0) return 'var(--txt)';
  return sum > 0 ? 'var(--pos)' : 'var(--neg)';
}

function fmtOpenDuration(openedAt) {
  if (!openedAt) return '—';
  const start = new Date(openedAt.replace(' ', 'T') + 'Z');
  if (Number.isNaN(start.getTime())) return '—';
  const hrs = Math.max(0, (new Date() - start) / 3_600_000);
  return hrs.toFixed(2).replace('.', ',') + ' h';
}


function toOpenTradeRow(t) {
  return {
    id: t.id,
    symbol: normalizeSymbol(t.symbol ?? ''),
    direction: t.direction,
    entry: t.entry,
    volume: t.volume,
    dir: t.direction === 'long' ? 'LONG' : 'SHORT',
    vol: fmtEntryNum(t.volume, 2),
    entryFmt: fmtEntryNum(t.entry, Number(t.entry) < 50 ? 5 : 2),
    sl: fmtEntryNum(t.sl, Number(t.sl) < 50 ? 5 : 2),
    tp: fmtEntryNum(t.tp, Number(t.tp) < 50 ? 5 : 2),
    strategy: t.strategy_name || '—', // now joined server-side: trades -> signals -> strategies
    duration: fmtOpenDuration(t.opened_at),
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

function parseDeNum(s) {
  if (!s) return NaN;
  return parseFloat(String(s).replace(/\./g, '').replace(',', '.'));
}
function fmtSignedPct(v) {
  if (!Number.isFinite(v)) return '—';
  const s = (v * 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v >= 0 ? '+' : '') + s + '%';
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
  const primaryTrade = trades[0] ?? { id: null, entry: NaN, entryFmt: '—', tp: '—', sl: '—', strategy: '—', duration: '—' };
  const entryNum = primaryTrade.entry;
  const tpPct = fmtSignedPct((parseDeNum(primaryTrade.tp) - entryNum) / entryNum);
  const slPct = fmtSignedPct((parseDeNum(primaryTrade.sl) - entryNum) / entryNum);
  const priceWarning = livePriceWarning([...livePnl.values()]);
  const primaryPnl = pnlDisplay(livePnl.get(primaryTrade.id)?.pnl);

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
                  {run.run.symbol} · {trade ? `Trade ${selected + 1} von ${run.trades.length}` : `${run.trades.length} ${run.trades.length === 1 ? 'Einstieg' : 'Einstiege'}`}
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
          {/* The free TradingView embed can't render TP/SL lines on the chart itself
              (no chart-internals access outside the paid Advanced Charts Library), so
              Entry/SL/TP are shown here as a badge row instead — values pulled from the
              same "Aktuelle Trades" table below (primaryTrade), never re-entered. */}
          {!backtestShown && (
          <div style={{ display: 'flex', gap: 16, padding: '5px 9px', borderTop: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, background: 'var(--panel2)', flexWrap: 'wrap' }}>
            <div style={{ color: 'var(--txt2)' }}>EINSTIEG <span style={{ color: 'var(--txt)' }}>{primaryTrade.entryFmt}</span></div>
            <div style={{ color: 'var(--txt2)' }}>TP <span style={{ color: 'var(--txt)' }}>{primaryTrade.tp}</span> <span style={{ color: 'var(--txt3)' }}>({tpPct})</span></div>
            <div style={{ color: 'var(--txt2)' }}>SL <span style={{ color: 'var(--txt)' }}>{primaryTrade.sl}</span> <span style={{ color: 'var(--txt3)' }}>({slPct})</span></div>
            <div style={{ color: 'var(--txt2)' }}>STRATEGIE <span style={{ color: 'var(--txt)' }}>{primaryTrade.strategy}</span></div>
            <div style={{ color: 'var(--txt2)' }}>P/L <span style={{ color: primaryPnl.color, fontWeight: 600 }}>{primaryPnl.text}</span></div>
            <div style={{ flex: 1 }} />
            <div style={{ color: 'var(--txt2)' }}>LAUFZEIT <span style={{ color: 'var(--txt)' }}>{primaryTrade.duration}</span></div>
          </div>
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
              <div>SYMBOL</div><div>RICHTUNG</div><div style={{ textAlign: 'right' }}>VOL.</div><div style={{ textAlign: 'right' }}>EINSTIEG</div><div style={{ textAlign: 'right' }}>SL</div><div style={{ textAlign: 'right' }}>TP</div><div style={{ textAlign: 'right' }}>STRATEGIE</div><div style={{ textAlign: 'right' }}>P/L</div>
            </div>
            {trades.map((t) => {
              const live = livePnl.get(t.id);
              const pnl = pnlDisplay(live?.pnl);
              return (
                <div key={t.id} className="sc-trade-row" style={{ display: 'grid', gridTemplateColumns: '78px 62px 56px 88px 88px 88px 1fr 84px', padding: '5px 9px', borderBottom: '1px solid var(--line)', minWidth: 640 }}>
                  <div style={{ color: 'var(--txt)' }}>{t.symbol}</div><div style={{ color: 'var(--txt2)' }}>{t.dir}</div>
                  <div data-label="Vol." style={{ textAlign: 'right' }}>{t.vol}</div><div data-label="Einstieg" style={{ textAlign: 'right' }}>{t.entryFmt}</div>
                  <div data-label="SL" style={{ textAlign: 'right' }}>{t.sl}</div><div data-label="TP" style={{ textAlign: 'right' }}>{t.tp}</div>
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
