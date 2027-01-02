import { useCallback, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useAccount } from '../context/AccountProvider';
import { fetchTrades, fetchStrategies, fetchBacktestRuns, fetchPnlCalendar, fetchStrategyStats } from '../api/client';
import { berlinDateParts } from '../lib/berlinDay';
import { fmtUsd, pnlDisplay } from '../lib/pnlFormat';
import { parseDbTimestamp, fmtBerlinShort, fmtBerlinDate } from '../lib/dbTime';
import { byClosedAtDesc } from '../lib/trades';
import { useFetch } from '../api/useFetch';
import PnlChart from '../components/PnlChart';
import StatusPanel from '../api/StatusPanel';
import { StrategyStatsTable } from '../components/StrategyStatsTable';
import { groupIdeas } from '../lib/ideas';
import { fmtInt, fmtR, fmtPct as fmtStatPct } from '../lib/statsFormat';

function fmtNum(v, dec = 2) {
  if (v === null || v === undefined) return '—';
  return v.toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
function fmtPct(v) {
  if (v === null || v === undefined) return '—';
  return (v * 100).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%';
}

// Backtest mode: figures of the strategy's latest run, or null without one.
function toBacktestStatRow(strategy, backtestRuns) {
  const latest = backtestRuns.find(r => r.strategy_id === strategy.id);
  return {
    id: strategy.id,
    name: strategy.name,
    active: strategy.active,
    cells: latest && [
      latest.symbol,
      fmtInt(latest.trade_count),
      fmtStatPct(latest.win_rate),
      fmtNum(latest.profit_factor),
      latest.max_drawdown == null ? '–' : { text: '−' + fmtStatPct(Math.abs(latest.max_drawdown)), color: latest.max_drawdown ? 'var(--neg)' : undefined },
    ],
  };
}

// Live/demo mode: figures over all closed demo trades, same source as Auswertung.
function toDemoStatRow(row) {
  return {
    id: row.strategyId,
    name: row.name,
    active: row.active,
    cells: (row.tradeCount > 0 || row.openCount > 0) && [
      fmtInt(row.openCount),
      fmtInt(row.tradeCount),
      fmtStatPct(row.winRate),
      fmtR(row.expectancyR),
      fmtR(row.pnlTotalR),
    ],
  };
}

// Why a value is missing: still loading, not reachable, or really none.
function missingNote(q, none) {
  return q.loading ? 'Lade Daten…' : q.error ? 'Nicht abrufbar' : none;
}

// '2027-01-02…' -> '02.01.2027'
function fmtDay(ts) {
  return String(ts).slice(0, 10).split('-').reverse().join('.');
}

function fmtHours(openedAt, closedAt) {
  const start = parseDbTimestamp(openedAt);
  const end = parseDbTimestamp(closedAt);
  const hrs = Math.max(0, (end - start) / 3_600_000);
  return hrs.toFixed(1).replace('.', ',') + ' h';
}

// Some seeded/real trades rows carry EUR_USD instead of the rest of the
// app's no-separator convention (EURUSD, BTCUSDT, SPX500) — normalized for
// display only, not rewritten in the DB.
function normalizeSymbol(sym) {
  return String(sym ?? '').replace(/_/g, '');
}

function toClosedRow(t) {
  const pnl = pnlDisplay(t.pnl);
  return {
    time: fmtBerlinShort(t.closed_at),
    symbol: normalizeSymbol(t.symbol),
    dir: t.direction === 'long' ? 'LONG' : 'SHORT',
    strategy: t.strategy_name || '—',
    duration: fmtHours(t.opened_at, t.closed_at || t.opened_at),
    pnl: pnl.text,
    pnlColor: pnl.color,
  };
}

// Real win rate + trade count over closed trades within the trailing N
// days — no live account/margin system exists in the schema (see schema.sql:
// only strategies/signals/trades/backtest_runs), so this is the one KPI in
// that row derivable from real data at all.
function computeTrailingStats(closedTrades, days) {
  const cutoff = Date.now() - days * 86_400_000;
  const inWindow = closedTrades.filter((t) => t.closed_at && parseDbTimestamp(t.closed_at).getTime() >= cutoff);
  if (inWindow.length === 0) return null;
  // The normal and the SL variant of one signal count once, by their sum.
  const ideas = groupIdeas(inWindow);
  const wins = ideas.filter((legs) => legs.reduce((sum, t) => sum + (t.pnl ?? 0), 0) > 0).length;
  return { winRate: wins / ideas.length, count: ideas.length };
}

function segBtn(active) {
  return {
    padding: '4px 12px', borderLeft: 0, cursor: 'pointer', fontFamily: 'inherit', letterSpacing: '0.06em',
    border: `1px solid ${active ? 'var(--acc)' : 'var(--line2)'}`,
    background: active ? 'var(--acc)' : 'transparent',
    color: active ? '#fff' : 'var(--txt2)',
  };
}

export default function Dashboard({ goAutoSettings, goLog }) {
  const { dense } = useApp();
  const account = useAccount();
  const [dashMode, setDashMode] = useState('live');
  const isBacktest = dashMode === 'backtest';

  const loadClosedTrades = useCallback(() => fetchTrades('closed'), []);
  // Polled — headline numbers (balance/win-rate/etc.) were previously frozen
  // at whatever they were on mount, in both live and backtest mode.
  const closedQ = useFetch(loadClosedTrades, [loadClosedTrades], { pollMs: 20_000 });
  const recentClosedTrades = useMemo(
    () => [...(closedQ.data || [])].sort(byClosedAtDesc).slice(0, 5).map(toClosedRow),
    [closedQ.data]
  );

  // Live/Demo equity curve: 90 days is an UPPER BOUND on the lookback
  // window, not a claim about how much history actually exists — real
  // trading only started 2026-09-14 (see activity_log), so the label below
  // reflects the actual span of the trades being plotted (however many
  // days that turns out to be) instead of a hardcoded "90 Tage" that would
  // overstate it. Backtest mode never touches this — it has its own
  // "Keine Kurve verfügbar" branch below, since backtest_runs stores only
  // summary metrics, no trade-by-trade history to plot.
  const EQUITY_WINDOW_DAYS = 90;
  // `curve` is the realized PnL of every closed trade in the window, oldest
  // first. Not an account balance: the schema has no starting balance.
  const liveEquity = useMemo(() => {
    const now = Date.now();
    const curve = (closedQ.data || [])
      .filter((t) => t.closed_at)
      .map((t) => ({ at: parseDbTimestamp(t.closed_at).getTime(), pnl: t.pnl }))
      .filter((t) => t.at >= now - EQUITY_WINDOW_DAYS * 86_400_000)
      .sort((a, b) => a.at - b.at);
    const spanDays = curve.length ? Math.max(1, Math.ceil((now - curve[0].at) / 86_400_000)) : null;
    return { curve, spanDays, now };
  }, [closedQ.data]);

  const loadStrategyStats = useCallback(
    () => Promise.all([fetchStrategies(), fetchBacktestRuns()]),
    []
  );
  const strategyStatsQ = useFetch(loadStrategyStats, [loadStrategyStats], { pollMs: 30_000 });
  const loadDemoStats = useCallback(() => fetchStrategyStats({ source: 'demo', range: 'all' }), []);
  const demoStatsQ = useFetch(loadDemoStats, [loadDemoStats], { pollMs: 60_000 });
  const statsQ = isBacktest ? strategyStatsQ : demoStatsQ;
  const strategies = strategyStatsQ.data?.[0] ?? [];
  const strategyStats = useMemo(() => {
    if (!isBacktest) return (demoStatsQ.data?.rows ?? []).map(toDemoStatRow);
    const [list, runs] = strategyStatsQ.data ?? [[], []];
    return list.map(row => toBacktestStatRow(row, runs));
  }, [isBacktest, demoStatsQ.data, strategyStatsQ.data]);
  // /api/backtest-runs is ordered by created_at DESC (see routes/api.js), so
  // [1] (index 0 is [strategies, backtestRuns]) index 1's first entry is the
  // single most recent real backtest run across ANY strategy — used as the
  // Backtest-mode KPI row below. Not an aggregate across all runs (those
  // aren't comparable across different strategies/symbols/windows) — just
  // the latest one, clearly labeled with which strategy/symbol it's from.
  const latestBacktestRun = strategyStatsQ.data?.[1]?.[0] ?? null;

  const loadPnlCalendar = useCallback(() => fetchPnlCalendar(), []);
  const pnlCalendarQ = useFetch(loadPnlCalendar, [loadPnlCalendar], { pollMs: 30_000 });

  const trailing30 = useMemo(() => computeTrailingStats(closedQ.data || [], 30), [closedQ.data]);
  const todayStats = useMemo(() => {
    const cal = pnlCalendarQ.data;
    if (!cal) return null;
    // /api/pnl-calendar buckets by Europe/Berlin calendar day (see
    // worker/src/routes/api.js's getPnlCalendar) — must look up "today"
    // the same way, or this disagrees with the real bucket during the
    // ~1-2h window around midnight Berlin time.
    const { year, month, day } = berlinDateParts();
    if (cal.year !== year || cal.month !== month) return null;
    return cal.days?.[String(day)] ?? { mt5: 0, exch: 0, total: 0 };
  }, [pnlCalendarQ.data]);
  const monthPnlBySource = useMemo(() => {
    const cal = pnlCalendarQ.data;
    if (!cal?.days) return null;
    const totals = Object.values(cal.days).reduce(
      (acc, d) => ({ mt5: acc.mt5 + d.mt5, exch: acc.exch + d.exch, total: acc.total + d.total }),
      { mt5: 0, exch: 0, total: 0 }
    );
    return totals;
  }, [pnlCalendarQ.data]);

  const run = latestBacktestRun;
  const noRun = missingNote(strategyStatsQ, 'Noch kein Backtest gespeichert');
  const kpis = isBacktest
    ? [
        {
          label: 'Trefferquote (Backtest)',
          val: run ? fmtPct(run.win_rate) : '—',
          sub: run ? `${strategies.find(s => s.id === run.strategy_id)?.name ?? run.strategy_id} · ${run.symbol}` : noRun,
        },
        { label: 'Profit-Faktor (Backtest)', val: run ? fmtNum(run.profit_factor) : '—', sub: run ? 'Gewinne geteilt durch Verluste, über 1 ist ein Plus' : noRun },
        { label: 'Trades (Backtest)', val: run ? fmtInt(run.trade_count) : '—', sub: run ? `Zeitraum ${fmtDay(run.timeframe_start)} bis ${fmtDay(run.timeframe_end)}` : noRun },
        {
          label: 'Max. Drawdown (letzter Lauf)',
          val: run?.max_drawdown != null ? '−' + fmtPct(Math.abs(run.max_drawdown)) : '—',
          sub: run ? `Lauf vom ${fmtBerlinDate(run.created_at)}` : noRun,
          color: run?.max_drawdown ? 'var(--neg)' : undefined,
        },
      ]
    : [
        { label: 'Demo-Konto', val: account.demoAccount, sub: 'Fester Betrag für die Positionsgrößen, kein echter Kontostand' },
        {
          label: 'Ergebnis heute',
          val: todayStats ? fmtUsd(todayStats.total) : '—',
          sub: todayStats ? 'aus geschlossenen Trades' : missingNote(pnlCalendarQ, 'Keine Trades heute'),
          color: todayStats?.total ? pnlDisplay(todayStats.total).color : undefined,
        },
        {
          label: 'Trefferquote 30 T.',
          val: trailing30 ? fmtPct(trailing30.winRate) : '—',
          sub: trailing30 ? `${trailing30.count} Handelsideen` : missingNote(closedQ, 'Keine geschlossenen Trades in 30 Tagen'),
        },
        { label: 'Offenes Risiko', val: account.openRisk, sub: account.openRiskNote },
      ];

  const equityTitle = isBacktest
    ? 'Equity-Kurve · Backtest'
    : `Kumulierte PnL${liveEquity.spanDays ? ` · ${liveEquity.spanDays} Tage` : ''} (realisierte Trades)`;

  return (
    <div style={{ height: '100%', overflow: 'auto', background: 'var(--line)', display: 'flex', flexDirection: 'column', gap: 1 }}>
      <div style={{ background: 'var(--panel)', display: 'flex', alignItems: 'center', gap: 10, padding: '8px 16px', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>Datenquelle</div>
        <div style={{ display: 'flex', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
          <button onClick={() => setDashMode('live')} style={{ ...segBtn(!isBacktest), borderLeft: `1px solid ${!isBacktest ? 'var(--acc)' : 'var(--line2)'}` }}>LIVE / DEMO</button>
          <button onClick={() => setDashMode('backtest')} style={segBtn(isBacktest)}>BACKTEST</button>
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt3)' }}>
          {isBacktest ? 'Letzter Backtest-Lauf, keine echten Positionen' : 'Zusammengeführt: MT5 + Kraken/Binance'}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 1, background: 'var(--line)' }}>
        {kpis.slice(0, 3).map(k => (
          <div key={k.label} style={{ background: 'var(--panel)', padding: '14px 16px' }}>
            <div style={{ fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>{k.label}</div>
            <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 26, marginTop: 6, color: k.color }}>{k.val}</div>
            <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt2)', marginTop: 3 }}>{k.sub}</div>
          </div>
        ))}
        {dense && (() => { const k = kpis[3]; return (
          <div style={{ background: 'var(--panel)', padding: '14px 16px' }}>
            <div style={{ fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>{k.label}</div>
            <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 26, marginTop: 6, color: k.color }}>{k.val}</div>
            <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt2)', marginTop: 3 }}>{k.sub}</div>
          </div>
        ); })()}
      </div>

      <div className="sc-split" style={{ display: 'grid', gridTemplateColumns: dense ? '1fr 340px' : '1fr 300px', gap: 1, background: 'var(--line)', flex: '1 1 384px', minHeight: 384 }}>
        <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 260 }}>
          <div style={{ display: 'flex', alignItems: 'center', padding: '6px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)' }}>
            <div style={{ fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>{equityTitle}</div>
          </div>
          <div style={{ flex: 1, minHeight: 180, background: 'var(--chart)' }}>
            {isBacktest ? (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt3)' }}>
                Keine Kurve verfügbar — backtest_runs speichert nur Kennzahlen, keine Trade-für-Trade-Historie
              </div>
            ) : !closedQ.data ? (
              <StatusPanel loading={closedQ.loading} error={closedQ.error} onRetry={closedQ.reload} />
            ) : liveEquity.curve.length > 0 ? (
              <PnlChart trades={liveEquity.curve} endAt={liveEquity.now} unit="$" />
            ) : (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt3)' }}>
                Keine geschlossenen Trades in den letzten 90 Tagen
              </div>
            )}
          </div>
        </div>

        <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'auto' }}>
          <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>PNL nach Quelle · aktueller Monat</div>
          {!monthPnlBySource ? (
            <div style={{ padding: '11px 12px', borderBottom: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt3)' }}>
              {missingNote(pnlCalendarQ, 'Keine Daten für diesen Monat')}
            </div>
          ) : (() => {
            const maxAbs = Math.max(Math.abs(monthPnlBySource.mt5), Math.abs(monthPnlBySource.exch), 1);
            return (
          <div style={{ padding: '11px 12px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 9 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
              <div style={{ width: 9, height: 9, background: 'var(--txt2)' }} />
              <div style={{ flex: 1, color: 'var(--txt2)' }}>MT5/OANDA · Forex/Indizes</div><div style={{ color: 'var(--txt)' }}>{fmtUsd(monthPnlBySource.mt5)}</div>
            </div>
            <div style={{ height: 6, background: 'var(--panel3)' }}><div style={{ width: `${Math.abs(monthPnlBySource.mt5) / maxAbs * 100}%`, height: '100%', background: 'var(--txt2)' }} /></div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
              <div style={{ width: 9, height: 9, background: 'var(--acc)' }} />
              <div style={{ flex: 1, color: 'var(--txt2)' }}>Binance · Krypto</div><div style={{ color: 'var(--txt)' }}>{fmtUsd(monthPnlBySource.exch)}</div>
            </div>
            <div style={{ height: 6, background: 'var(--panel3)' }}><div style={{ width: `${Math.abs(monthPnlBySource.exch) / maxAbs * 100}%`, height: '100%', background: 'var(--acc)' }} /></div>
            <div style={{ display: 'flex', alignItems: 'center', paddingTop: 4, borderTop: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
              <div style={{ flex: 1, color: 'var(--txt2)' }}>Gesamt</div><div style={{ fontWeight: 600 }}>{fmtUsd(monthPnlBySource.total)}</div>
            </div>
          </div>
            ); })()}
          <div style={{ padding: '11px 12px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>Konto-Kennzahlen</div>
            {[
              ['Offene Positionen', account.positions],
              ['Schwebendes Ergebnis', account.floating.text, account.floating.color, account.floating.warning],
              ['Tages-Verlustlimit', account.limits ? `−${fmtNum(account.limits.dailyLossLimitPct, 1)} %` : '—'],
            ].map(([label, val, color, warning]) => (
              <div key={label} style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 9px', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
                <div style={{ flex: 1, color: 'var(--txt2)' }}>{label}</div><div style={{ color }}>{val}</div>
                {warning && <div style={{ flexBasis: '100%', color: 'var(--neg)' }}>{warning}</div>}
              </div>
            ))}
          </div>
          <button onClick={goAutoSettings} style={{ display: 'flex', alignItems: 'center', gap: 9, background: 'transparent', border: 0, borderBottom: '1px solid var(--line)', padding: '11px 12px', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--txt)', textAlign: 'left' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Auto-Trade-Einstellungen</div>
              <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt2)', marginTop: 2 }}>
                {strategyStatsQ.data ? `${strategies.filter(s => s.active).length} von ${strategies.length} Strategien aktiv` : missingNote(strategyStatsQ, '')}
              </div>
            </div>
            <div style={{ color: 'var(--acctxt)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 14 }}>→</div>
          </button>
          <button onClick={goLog} style={{ display: 'flex', alignItems: 'center', gap: 9, background: 'transparent', border: 0, padding: '11px 12px', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--txt)', textAlign: 'left' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Log & PNL-Kalender</div>
              <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt2)', marginTop: 2 }}>Volle Historie, offene Trades, Tagesergebnisse</div>
            </div>
            <div style={{ color: 'var(--acctxt)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 14 }}>→</div>
          </button>
        </div>
      </div>

      <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
        <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>Strategie-Statistik · {isBacktest ? 'letzter Backtest je Strategie' : 'Demo-Trades'}</div>
        <StatusPanel loading={statsQ.loading} error={statsQ.error} onRetry={statsQ.reload} />
        {!statsQ.loading && !statsQ.error && (
          <StrategyStatsTable
            columns={isBacktest ? ['MARKT', 'TRADES', 'TREFFERQUOTE', 'PROFIT-F.', 'MAX. DD'] : ['OFFEN', 'TRADES', 'TREFFERQUOTE', 'JE TRADE', 'ERGEBNIS']}
            emptyText={isBacktest ? 'Noch kein Backtest gelaufen' : 'Noch keine Trades'}
            rows={strategyStats}
          />
        )}
      </div>

      {dense && (
        <div style={{ background: 'var(--panel)' }}>
          <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>Letzte Abschlüsse</div>
          <StatusPanel loading={closedQ.loading} error={closedQ.error} onRetry={closedQ.reload} />
          {!closedQ.loading && !closedQ.error && (
            <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, overflowX: 'auto' }}>
              <div className="sc-trade-head" style={{ display: 'grid', gridTemplateColumns: '110px 90px 70px 1fr 90px 90px', padding: '4px 12px', color: 'var(--txt3)', borderBottom: '1px solid var(--line)', minWidth: 560 }}>
                <div>ZEIT</div><div>SYMBOL</div><div>RICHTUNG</div><div>STRATEGIE</div><div style={{ textAlign: 'right' }}>DAUER</div><div style={{ textAlign: 'right' }}>ERGEBNIS</div>
              </div>
              {recentClosedTrades.map((t, i, arr) => (
                <div key={i} className="sc-trade-row" style={{ display: 'grid', gridTemplateColumns: '110px 90px 70px 1fr 90px 90px', padding: '5px 12px', borderBottom: i < arr.length - 1 ? '1px solid var(--line)' : 'none', minWidth: 560 }}>
                  <div data-label="Zeit" style={{ color: 'var(--txt2)' }}>{t.time}</div><div>{t.symbol}</div><div style={{ color: 'var(--txt2)' }}>{t.dir}</div>
                  <div data-label="Strategie" style={{ color: 'var(--txt2)' }}>{t.strategy}</div><div data-label="Dauer" style={{ textAlign: 'right', color: 'var(--txt2)' }}>{t.duration}</div>
                  <div className="sc-trade-pnl" style={{ textAlign: 'right', color: t.pnlColor }}>{t.pnl}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
