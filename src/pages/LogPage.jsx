import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { fetchTradesPage, fetchActivityPage, fetchPnlCalendar, LOG_PAGE_SIZE } from '../api/client';
import { useFetch } from '../api/useFetch';
import { useLiveTradePnl } from '../api/useLiveTradePnl';
import { pnlDisplay, fmtUsd } from '../lib/pnlFormat';
import { fmtBerlinShort, fmtDuration } from '../lib/dbTime';
import { fmtPrice, fmtVolume } from '../lib/statsFormat';
import { tradePnl } from '../lib/trades';
import { marketLabel } from '../lib/symbols';
import { activityMark, activityText } from '../lib/activity';
import { todayBerlinDateStr, berlinDateParts, isValidDateStr } from '../lib/berlinDay';
import StatusPanel from '../api/StatusPanel';
import ErrorBoundary from '../components/ErrorBoundary';
import Pager from '../components/Pager';

// Builds the calendar grid (leading blanks + one cell per day of the month)
// from the real per-day PnL totals returned by /api/pnl-calendar.
function buildCalendarCells(year, month, days) {
  const first = new Date(year, month - 1, 1);
  const lead = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    const day = days?.[d];
    if (!day) {
      cells.push({ day: d, hasData: false });
    } else {
      cells.push({ day: d, hasData: true, mt5: day.mt5, exch: day.exch, total: day.total });
    }
  }
  return cells;
}

function segBtn(active, first) {
  return {
    padding: '4px 10px', borderLeft: first ? undefined : 0, cursor: 'pointer', fontFamily: 'inherit',
    border: `1px solid ${active ? 'var(--acc)' : 'var(--line2)'}`,
    background: active ? 'var(--acc)' : 'transparent',
    color: active ? '#fff' : 'var(--txt2)',
  };
}

const calNavBtn = {
  padding: '2px 9px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11, lineHeight: 1.4,
  border: '1px solid var(--line2)', background: 'var(--panel3)', color: 'var(--txt)',
};

const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

// The calendar month a day filter falls into; null (no filter) = current month.
function monthOf(dateStr) {
  if (!dateStr) return null;
  const [year, month] = dateStr.split('-').map(Number);
  return { year, month };
}

// 'YYYY-MM-DD' -> 'DD.MM.YYYY', for the day-filter empty-state messages.
function fmtDeDate(dateStr) {
  const [y, m, d] = dateStr.split('-');
  return `${d}.${m}.${y}`;
}

function toRowTrade(t) {
  return {
    id: t.id,
    status: t.status,
    pnl: t.pnl,
    symbol: t.symbol, // raw: useLiveTradePnl finds the price by it
    market: marketLabel(t.symbol),
    direction: t.direction,
    entry: t.entry,
    volume: t.volume,
    dir: t.direction === 'long' ? 'LONG' : 'SHORT',
    vol: fmtVolume(t.volume),
    entryFmt: fmtPrice(t.entry),
    sl: fmtPrice(t.sl),
    tp: fmtPrice(t.tp),
    strategy: t.strategy_name || '—',
    factor: '—',
    when: t.status === 'closed' ? `geschlossen ${fmtBerlinShort(t.closed_at)}` : `offen seit ${fmtBerlinShort(t.opened_at)}`,
    duration: fmtDuration(t.opened_at, t.closed_at),
  };
}

const SOURCE_LABEL = { binance: 'Binance', oanda: 'MT5', system: 'System' };

function toRowActivity(a) {
  const text = activityText(a.message);
  return {
    id: a.id,
    time: fmtBerlinShort(a.timestamp),
    src: SOURCE_LABEL[a.source] ?? a.source,
    mark: activityMark(a.message),
    text: a.strategy_name ? `${text} · ${a.strategy_name}` : text,
  };
}

// The value, once it has not changed for `ms` (typing in the search field).
function useDebounced(value, ms) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

// Page number of a list that starts over as soon as its filters change.
function usePage(filterKey) {
  const [state, setState] = useState({ filterKey, page: 0 });
  const setPage = useCallback((page) => setState({ filterKey, page }), [filterKey]);
  return [state.filterKey === filterKey ? state.page : 0, setPage];
}

const TRADE_COLUMNS = {
  pro: '74px 74px 70px 92px 92px 92px minmax(130px, 1.4fr) 60px 84px minmax(96px, 1fr)',
  simple: '90px 80px minmax(150px, 1fr) 190px 110px',
};
const TRADE_MIN_WIDTH = { pro: 960, simple: 680 };

export default function LogPage() {
  const { dense, simple } = useApp();
  const [logStatus, setLogStatus] = useState('all');
  const [logSrc, setLogSrc] = useState('all');
  const [searchText, setSearchText] = useState('');
  const search = useDebounced(searchText.trim(), 300);

  // The active day filter ('YYYY-MM-DD', Europe/Berlin), synced to the
  // ?date= URL param via history.pushState/popstate (this app has no
  // router — see App.jsx's matching initial-page read). null = unfiltered.
  const [dateFilter, setDateFilterState] = useState(() => {
    const d = new URLSearchParams(window.location.search).get('date');
    return isValidDateStr(d) ? d : null;
  });
  // Month shown in the PNL calendar; null follows the current month.
  const [calMonth, setCalMonth] = useState(() => monthOf(dateFilter));
  const applyDateFilter = useCallback((dateStr) => {
    setDateFilterState(dateStr);
    if (dateStr) setCalMonth(monthOf(dateStr));
    const url = dateStr ? `?date=${dateStr}` : window.location.pathname;
    window.history.pushState({ date: dateStr ?? null }, '', url);
  }, []);
  useEffect(() => {
    const onPopState = () => {
      const param = new URLSearchParams(window.location.search).get('date');
      const d = isValidDateStr(param) ? param : null;
      setDateFilterState(d);
      if (d) setCalMonth(monthOf(d));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // "Einfach" has no source filter, so a choice made before must not stay on
  // invisibly.
  const group = simple || logSrc === 'all' ? '' : logSrc;
  const status = logStatus === 'all' ? '' : logStatus;
  const filterKey = [status, group, dateFilter ?? '', search].join('|');
  const [tradesPage, setTradesPage] = usePage(filterKey);
  const [activityPage, setActivityPage] = usePage(filterKey);

  const loadTrades = useCallback(
    () => fetchTradesPage({ status, group, date: dateFilter, q: search, page: tradesPage }),
    [status, group, dateFilter, search, tradesPage]
  );
  // With OFFEN/GESCHLOSSEN only the rows about such trades.
  const loadActivity = useCallback(
    () => (simple ? Promise.resolve({ rows: [], total: 0 }) : fetchActivityPage({ status, group, date: dateFilter, q: search, page: activityPage })),
    [simple, status, group, dateFilter, search, activityPage]
  );
  const loadPnlCalendar = useCallback(() => fetchPnlCalendar(calMonth?.year, calMonth?.month), [calMonth]);
  // All three polled — trades/activity so new events show up without a
  // reload, calendar so a trade closing updates the day's total live.
  const tradesQ = useFetch(loadTrades, [loadTrades], { pollMs: 20_000 });
  const activityQ = useFetch(loadActivity, [loadActivity], { pollMs: 20_000 });
  const calendarQ = useFetch(loadPnlCalendar, [loadPnlCalendar], { pollMs: 30_000 });

  // Filters, search and paging happen on the server (worker/src/routes/api.js),
  // so the lists below hold just the page that is shown.
  const trades = useMemo(() => (tradesQ.data?.rows ?? []).map(toRowTrade), [tradesQ.data]);
  const tradesTotal = tradesQ.data?.total ?? 0;
  const activityLog = useMemo(() => (activityQ.data?.rows ?? []).map(toRowActivity), [activityQ.data]);
  const activityTotal = activityQ.data?.total ?? 0;

  const calRaw = useMemo(() => {
    if (!calendarQ.data) return [];
    return buildCalendarCells(calendarQ.data.year, calendarQ.data.month, calendarQ.data.days);
  }, [calendarQ.data]);
  // Browsing to another month keeps the day filter; its day is only
  // highlighted while its own month is shown.
  const highlightedDay = useMemo(() => {
    if (!dateFilter || !calendarQ.data) return null;
    const [y, m, d] = dateFilter.split('-').map(Number);
    return y === calendarQ.data.year && m === calendarQ.data.month ? d : null;
  }, [dateFilter, calendarQ.data]);
  const selDay = calRaw.find(c => c && c.day === highlightedDay && c.hasData);
  const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const today = berlinDateParts();
  const shownMonth = calMonth ?? today;
  const isCurrentMonth = shownMonth.year === today.year && shownMonth.month === today.month;
  const calendarTitle = `${MONTH_NAMES[shownMonth.month - 1]} ${shownMonth.year}`;
  const shiftMonth = (delta) => {
    const d = new Date(Date.UTC(shownMonth.year, shownMonth.month - 1 + delta, 1));
    setCalMonth({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
  };
  const livePnl = useLiveTradePnl(trades.filter(t => t.status !== 'closed'));
  const tradesPanelLabel =
    (logStatus === 'open' ? 'Offene Trades' : logStatus === 'closed' ? 'Geschlossene Trades' : 'Alle Trades')
    + (dateFilter ? ` · ${fmtDeDate(dateFilter)}` : '');
  const nothingFound = (what) =>
    `Keine ${what}${dateFilter ? ` am ${fmtDeDate(dateFilter)}` : ''}${search ? ` zu „${search}“` : ''}.`;
  const columns = TRADE_COLUMNS[simple ? 'simple' : 'pro'];
  const minWidth = TRADE_MIN_WIDTH[simple ? 'simple' : 'pro'];
  const right = { textAlign: 'right' };

  return (
    <div style={{ height: '100%', overflow: 'auto', background: 'var(--line)', display: 'flex', flexDirection: 'column', gap: 1 }}>
      <div style={{ background: 'var(--panel)', display: 'flex', alignItems: 'center', gap: 14, padding: '8px 14px', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>Status</div>
        <div style={{ display: 'flex', fontFamily: "'IBM Plex Mono',monospace", fontSize: 10 }}>
          <button onClick={() => setLogStatus('all')} style={segBtn(logStatus === 'all', true)}>ALLE</button>
          <button onClick={() => setLogStatus('open')} style={segBtn(logStatus === 'open')}>OFFEN</button>
          <button onClick={() => setLogStatus('closed')} style={segBtn(logStatus === 'closed')}>GESCHLOSSEN</button>
        </div>
        {!simple && <>
        <div style={{ width: 1, height: 16, background: 'var(--line)' }} />
        <div style={{ fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>Quelle</div>
        <div style={{ display: 'flex', fontFamily: "'IBM Plex Mono',monospace", fontSize: 10 }}>
          <button onClick={() => setLogSrc('all')} style={segBtn(logSrc === 'all', true)}>ALLE</button>
          <button onClick={() => setLogSrc('mt5')} style={segBtn(logSrc === 'mt5')}>MT5</button>
          <button onClick={() => setLogSrc('exchange')} style={segBtn(logSrc === 'exchange')}>KRAKEN/BINANCE</button>
        </div>
        </>}
        <div style={{ width: 1, height: 16, background: 'var(--line)' }} />
        <div style={{ fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>Tag</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: "'IBM Plex Mono',monospace", fontSize: 10 }}>
          <input
            type="date"
            value={dateFilter ?? ''}
            max={todayBerlinDateStr()}
            onChange={(e) => applyDateFilter(e.target.value || null)}
            style={{
              fontFamily: 'inherit', fontSize: 10, padding: '3px 6px',
              background: 'var(--panel3)', border: `1px solid ${dateFilter ? 'var(--acc)' : 'var(--line2)'}`, color: 'var(--txt)',
            }}
          />
          {dateFilter && (
            <button onClick={() => applyDateFilter(null)} style={segBtn(false, true)}>FILTER ENTFERNEN</button>
          )}
        </div>
        <input
          type="search"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="Trades suchen"
          title="Nach Markt, Strategie oder Richtung suchen, zum Beispiel: BTC/USD long"
          aria-label="Trades und Aktivität durchsuchen"
          style={{ flex: '1 1 200px', maxWidth: 320, minWidth: 0, fontFamily: 'inherit', fontSize: 12, padding: '4px 8px', background: 'var(--panel3)', border: `1px solid ${search ? 'var(--acc)' : 'var(--line2)'}`, color: 'var(--txt)' }}
        />
      </div>

      <div className="sc-split" style={{ display: 'grid', gridTemplateColumns: dense ? '1fr 320px' : '1fr 280px', gap: 1, background: 'var(--line)', flex: '1 0 auto' }}>
        <div className="sc-stack" style={{ display: 'grid', gridTemplateRows: simple ? '1fr' : 'auto 1fr', gap: 1, background: 'var(--line)', minWidth: 0 }}>
          <ErrorBoundary>
          <div style={{ background: 'var(--panel)' }}>
            <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>{tradesPanelLabel} ({tradesTotal.toLocaleString('de-DE')})</div>
            <StatusPanel loading={tradesQ.loading && !tradesQ.data} error={tradesQ.error} onRetry={tradesQ.reload} />
            {tradesQ.data && !tradesQ.error && trades.length === 0 && (
              <div style={{ padding: '14px 12px', fontSize: 12, color: 'var(--txt2)' }}>{nothingFound('Trades')}</div>
            )}
            {!tradesQ.error && trades.length > 0 && (
              <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, overflowX: 'auto', opacity: tradesQ.loading ? 0.5 : 1 }}>
                <div className="sc-trade-head" style={{ display: 'grid', gridTemplateColumns: columns, gap: 8, padding: '4px 10px', color: 'var(--txt3)', borderBottom: '1px solid var(--line)', minWidth }}>
                  <div>MARKT</div><div>RICHTUNG</div>
                  {simple ? <><div>STRATEGIE</div><div>ZEIT</div></> : <>
                    <div style={right}>MENGE</div><div style={right}>EINSTIEG</div><div style={right}>STOP</div><div style={right}>ZIEL</div><div>STRATEGIE</div><div style={right}>FAKTOR</div><div style={right}>LAUFZEIT</div>
                  </>}
                  <div style={right}>ERGEBNIS</div>
                </div>
                {trades.map((t) => {
                  const pnl = pnlDisplay(tradePnl(t, livePnl));
                  return (
                    <div key={t.id} className="sc-trade-row" style={{ display: 'grid', gridTemplateColumns: columns, gap: 8, padding: '5px 10px', borderBottom: '1px solid var(--line)', minWidth }}>
                      <div style={{ color: 'var(--txt)' }}>{t.market}</div><div style={{ color: 'var(--txt2)' }}>{t.dir}</div>
                      {simple ? <>
                        <div data-label="Strategie" style={{ color: 'var(--txt2)' }}>{t.strategy}</div>
                        <div data-label="Zeit" style={{ color: 'var(--txt2)' }}>{t.when}</div>
                      </> : <>
                        <div data-label="Menge" style={right}>{t.vol}</div><div data-label="Einstieg" style={right}>{t.entryFmt}</div>
                        <div data-label="Stop" style={right}>{t.sl}</div><div data-label="Ziel" style={right}>{t.tp}</div>
                        <div data-label="Strategie" style={{ color: 'var(--txt2)' }}>{t.strategy}</div>
                        <div className="sc-hide-mobile" style={{ textAlign: 'right', color: 'var(--acc)' }}>{t.factor}</div>
                        <div data-label="Laufzeit" style={{ textAlign: 'right', color: 'var(--txt2)' }}>{t.duration}</div>
                      </>}
                      <div className="sc-trade-pnl" style={{ textAlign: 'right', color: pnl.color, fontWeight: 600 }}>{pnl.text}</div>
                    </div>
                  );
                })}
              </div>
            )}
            {!tradesQ.error && <Pager page={tradesPage} pageSize={LOG_PAGE_SIZE} total={tradesTotal} onPage={setTradesPage} />}
          </div>
          </ErrorBoundary>

          {!simple && (
          <ErrorBoundary>
          <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>
              {logStatus !== 'all' ? 'Aktivität zu diesen Trades' : 'Aktivitäts-Historie'}{dateFilter ? ` · ${fmtDeDate(dateFilter)}` : ''} ({activityTotal.toLocaleString('de-DE')})
            </div>
            <StatusPanel loading={activityQ.loading && !activityQ.data} error={activityQ.error} onRetry={activityQ.reload} />
            {activityQ.data && !activityQ.error && activityLog.length === 0 && (
              <div style={{ padding: '14px 10px', fontSize: 12, color: 'var(--txt2)' }}>{nothingFound('Log-Einträge')}</div>
            )}
            {!activityQ.error && activityLog.length > 0 && (
              <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, lineHeight: 1.9, padding: '7px 10px', opacity: activityQ.loading ? 0.5 : 1 }}>
                {activityLog.map((a) => (
                  <div key={a.id} style={{ borderBottom: '1px solid var(--line)', padding: '3px 0', color: 'var(--txt2)', overflowWrap: 'anywhere' }}>
                    <span style={{ color: 'var(--txt3)' }}>{a.time}</span>{' '}
                    <span style={{ color: 'var(--txt3)', width: 52, display: 'inline-block' }}>{a.src}</span>{' '}
                    <span style={{ color: a.mark === '·' ? 'var(--txt3)' : 'var(--acc)' }}>{a.mark}</span> {a.text}
                  </div>
                ))}
              </div>
            )}
            {!activityQ.error && <Pager page={activityPage} pageSize={LOG_PAGE_SIZE} total={activityTotal} onPage={setActivityPage} />}
          </div>
          </ErrorBoundary>
          )}
        </div>

        <ErrorBoundary>
        <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'auto' }}>
          <div style={{ padding: '6px 12px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>Ergebnis-Kalender</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 12px 0' }}>
            <button onClick={() => shiftMonth(-1)} aria-label="Vorheriger Monat" title="Vorheriger Monat" className="sc-cal-nav" style={calNavBtn}>‹</button>
            <button onClick={() => shiftMonth(1)} disabled={isCurrentMonth} aria-label="Nächster Monat" title="Nächster Monat" className="sc-cal-nav" style={{ ...calNavBtn, opacity: isCurrentMonth ? 0.35 : 1, cursor: isCurrentMonth ? 'default' : 'pointer' }}>›</button>
            <div style={{ flex: 1, fontSize: 12, fontWeight: 600, paddingLeft: 4 }}>{calendarTitle}</div>
            {!isCurrentMonth && (
              <button onClick={() => setCalMonth(null)} className="sc-cal-nav" style={calNavBtn}>Aktueller Monat</button>
            )}
          </div>
          <StatusPanel loading={calendarQ.loading} error={calendarQ.error} onRetry={calendarQ.reload} />
          {!calendarQ.loading && !calendarQ.error && (
          <div style={{ padding: '10px 12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3, fontFamily: "'IBM Plex Mono',monospace", fontSize: 9, color: 'var(--txt3)', textAlign: 'center', marginBottom: 4 }}>
              {WEEKDAYS.map(d => <div key={d}>{d}</div>)}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 3 }}>
              {calRaw.map((c, i) => {
                if (!c) return <div key={i} />;
                const selected = c.day === highlightedDay;
                let bg, border, dayColor, pnlShort, pnlColor;
                if (!c.hasData) {
                  bg = selected ? 'var(--panel3)' : 'var(--panel)';
                  border = selected ? 'var(--acc)' : 'var(--line)';
                  dayColor = 'var(--txt3)'; pnlShort = ''; pnlColor = 'var(--txt3)';
                } else {
                  const neg = c.total < 0;
                  pnlShort = (c.total >= 0 ? '+' : '−') + Math.abs(Math.round(c.total));
                  pnlColor = neg ? 'var(--acc)' : 'var(--txt)';
                  bg = neg ? 'var(--accsoft)' : 'var(--panel3)';
                  border = selected ? 'var(--acc)' : (neg ? 'var(--acc2)' : 'var(--line2)');
                  dayColor = 'var(--txt2)';
                }
                return (
                  <button
                    key={i}
                    onClick={() => applyDateFilter(`${calendarQ.data.year}-${pad2(calendarQ.data.month)}-${pad2(c.day)}`)}
                    style={{ aspectRatio: '1', background: bg, border: `1px solid ${border}`, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontFamily: "'IBM Plex Mono',monospace", padding: 2 }}
                  >
                    <div style={{ fontSize: 9, color: dayColor }}>{c.day}</div>
                    {c.hasData && <div style={{ fontSize: 8, color: pnlColor, marginTop: 1 }}>{pnlShort}</div>}
                  </button>
                );
              })}
            </div>
          </div>
          )}
          <div style={{ padding: '10px 12px', borderTop: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>{highlightedDay ? `Ergebnis am ${highlightedDay}.${simple ? '' : ' nach Quelle'}` : 'Kein Tag ausgewählt'}</div>
            {!simple && <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontFamily: "'IBM Plex Mono',monospace", fontSize: 11 }}>
              <div style={{ width: 9, height: 9, background: 'var(--txt2)' }} /><div style={{ flex: 1, color: 'var(--txt2)' }}>MT5</div><div>{selDay ? fmtUsd(selDay.mt5) : '—'}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontFamily: "'IBM Plex Mono',monospace", fontSize: 11 }}>
              <div style={{ width: 9, height: 9, background: 'var(--acc)' }} /><div style={{ flex: 1, color: 'var(--txt2)' }}>Kraken/Binance</div><div>{selDay ? fmtUsd(selDay.exch) : '—'}</div>
            </div>
            </>}
            <div style={{ display: 'flex', alignItems: 'center', paddingTop: 5, borderTop: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 11 }}>
              <div style={{ flex: 1, color: 'var(--txt2)' }}>Gesamt</div><div style={{ fontWeight: 600 }}>{selDay ? fmtUsd(selDay.total) : '—'}</div>
            </div>
          </div>
        </div>
        </ErrorBoundary>
      </div>
    </div>
  );
}
