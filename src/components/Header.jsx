import { useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { fetchForwardStatus, fetchQuotes } from '../api/client';
import { fmtClock } from '../lib/pnlFormat';
import { PAGE_TITLES } from '../lib/routes';

const TICKER_POLL_MS = 20_000;

// The header's "MÄRKTE" ticker. The two indices show the real index like the
// charts do; if that source is down, `fallback` shows the ETF under its own
// name — SPY is not "S&P 500", its price is about a tenth of the index.
const TICKER_ROWS = [
  { sym: 'BTC/USD', symbol: 'BTC', dec: 2 },
  { sym: 'ETH/USD', symbol: 'ETH', dec: 2 },
  { sym: 'SOL/USD', symbol: 'SOL', dec: 2 },
  { sym: 'EUR/USD', symbol: 'EURUSD', dec: 5 },
  { sym: 'S&P 500', symbol: 'SPX', dec: 2, fallback: { sym: 'SPY (ETF)', symbol: 'SPX500' } },
  { sym: 'NAS 100', symbol: 'NDX', dec: 2, fallback: { sym: 'QQQ (ETF)', symbol: 'NAS100' } },
];

function fmtTickerPrice(v, dec) {
  if (!Number.isFinite(v)) return '—';
  return v.toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fmtTickerChg(pct) {
  if (!Number.isFinite(pct)) return '—';
  const s = Math.abs(pct).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (pct >= 0 ? '+' : '−') + s + ' %';
}

function toTickerQuote(row, quotes) {
  return quotes[row.symbol] ?? quotes[row.fallback?.symbol] ?? null;
}

const ok = (text, title) => ({ text, title, color: 'var(--txt)' });
const bad = (text, title) => ({ text, title, color: 'var(--neg)' });

function feedStatus(tickerQuotes, loading) {
  if (loading) return ok('—', 'Kurse werden geladen');
  const failed = tickerQuotes.filter((q) => !q || q.stale).length;
  if (failed === 0) return ok('AKTUELL', 'Alle Kurse oben sind aktuell');
  if (failed === tickerQuotes.length) return bad('AUSGEFALLEN', 'Kein Kurs kann gerade abgerufen werden');
  return bad(`${failed} VON ${tickerQuotes.length} GESTÖRT`, 'Diese Kurse fehlen oder sind alt');
}

const ENGINE_POLL_MS = 60_000;
// The worker evaluates every 15m bar within about 3 minutes of its close, so
// an older last bar means at least one was missed.
const ENGINE_MAX_AGE_MS = 35 * 60_000;

// "Engine" = the worker's forward tests, judged by the last bar they really
// evaluated (the market that is furthest behind counts).
function engineStatus(forward, now) {
  const bars = Object.values(forward ?? {}).map((t) => (t ? Date.parse(`${t.replace(' ', 'T')}Z`) : NaN));
  if (bars.length === 0) return bad('UNBEKANNT', 'Der Server antwortet nicht oder meldet keinen Stand');
  const oldest = Math.min(...bars);
  if (Number.isNaN(oldest)) return bad('STEHT', 'Mindestens ein Markt wurde noch nie ausgewertet');
  if (now - oldest > ENGINE_MAX_AGE_MS) return bad(`STEHT SEIT ${fmtClock(oldest)}`, 'Seitdem wurde mindestens ein Markt nicht mehr ausgewertet');
  return ok('LÄUFT', `Letzte ausgewertete 15-Minuten-Kerze: ${fmtClock(oldest)}`);
}

function useEngineStatus() {
  const [status, setStatus] = useState(ok('—', 'Wird geprüft'));
  useEffect(() => {
    let cancelled = false;
    async function poll() {
      const forward = await fetchForwardStatus();
      if (!cancelled) setStatus(engineStatus(forward, Date.now()));
    }
    poll();
    const id = setInterval(poll, ENGINE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);
  return status;
}

// Change is over 24h (crypto, EUR/USD) or since the previous close (indices) —
// the tooltip says which.
function toTickerRow(row, quotes) {
  const q = toTickerQuote(row, quotes);
  const shown = !quotes[row.symbol] && q ? row.fallback : row;
  return {
    key: row.symbol,
    sym: shown.sym,
    price: fmtTickerPrice(q?.price, row.dec),
    chg: fmtTickerChg(q?.changePct),
    staleSince: q?.stale ? fmtClock(q.asOf) : null,
    title: q ? (q.changeBasis === '24h' ? 'Änderung in den letzten 24 Stunden' : 'Änderung seit dem letzten Börsenschluss') : 'Kein Kurs verfügbar',
  };
}

function useTickerPrices() {
  const [quotes, setQuotes] = useState({});
  // Real round-trip time of this poll in ms — the header's "LATENZ" figure.
  const [latencyMs, setLatencyMs] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      const t0 = performance.now();
      const next = await fetchQuotes(TICKER_ROWS.map((r) => r.symbol));
      if (cancelled) return;
      const latency = Math.round(performance.now() - t0);
      // Only ask for the ETFs when needed: their source has a small daily quota.
      const etfs = TICKER_ROWS.filter((r) => r.fallback && !next[r.symbol]).map((r) => r.fallback.symbol);
      const etfQuotes = await fetchQuotes(etfs);
      if (cancelled) return;
      setLatencyMs(latency);
      setQuotes({ ...next, ...etfQuotes });
    }

    poll();
    const id = setInterval(poll, TICKER_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  return {
    rows: TICKER_ROWS.map((r) => toTickerRow(r, quotes)),
    feed: feedStatus(TICKER_ROWS.map((r) => toTickerQuote(r, quotes)), latencyMs === null),
    latencyLabel: latencyMs == null ? '—' : `${latencyMs} ms`,
  };
}


// Group A: chart/analysis pages. Group B: operations/config pages.
// "Dashboard" deliberately stays out of both, per design — it's the one
// standalone direct tab.
const GROUPS = [
  {
    key: 'groupA',
    label: 'Analyse',
    items: ['multi', 'pro', 'auswertung'],
  },
  {
    key: 'groupB',
    label: 'Verwaltung',
    items: ['autosettings', 'settings', 'log'],
  },
];

// "Einfach" has no menus: the pages it needs, next to each other. The
// Pro-Terminal (backtests) belongs to "Professionell".
const SIMPLE_PAGES = ['dash', 'multi', 'log', 'auswertung', 'autosettings', 'settings'];

const tabBtn = {
  position: 'relative', background: 'transparent', border: 0, borderRight: '1px solid var(--line)',
  color: 'var(--txt)', fontFamily: 'inherit', fontSize: 11, letterSpacing: '0.06em', padding: '0 16px',
  cursor: 'pointer', textTransform: 'uppercase', height: '100%', whiteSpace: 'nowrap', flexShrink: 0,
};

function PageTab({ pageKey, page, setPage }) {
  return (
    <button onClick={() => setPage(pageKey)} aria-current={page === pageKey ? 'page' : undefined} style={tabBtn}>
      {PAGE_TITLES[pageKey]}
      {page === pageKey && (
        <span style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2, background: 'var(--acc)' }} />
      )}
    </button>
  );
}

// Angular/kantig dropdown menu — square corners, hard borders, no shadow
// softness beyond the existing panel/line theme tokens, matching the rest
// of the app's chrome in both light and dark themes.
function GroupDropdown({ group, page, setPage, lastVisitedByGroup, setLastVisited }) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState(null);
  const ref = useRef(null);
  const active = group.items.includes(page);
  const lastVisited = lastVisitedByGroup[group.key];

  useEffect(() => {
    if (!open) return;
    function onDocClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  // The header bar clips overflow (horizontal ticker scroll), so an
  // absolutely-positioned menu inside it would be cut off — fixed-position
  // it instead, anchored to the trigger button's own on-screen rect.
  function toggleOpen() {
    if (!open && ref.current) {
      const r = ref.current.getBoundingClientRect();
      setMenuPos({ top: r.bottom, left: Math.max(0, Math.min(r.left, window.innerWidth - 220)) });
    }
    setOpen(o => !o);
  }

  function go(pageKey) {
    setPage(pageKey);
    setLastVisited(group.key, pageKey);
    setOpen(false);
  }

  function goQuickSelect() {
    if (lastVisited) {
      setPage(lastVisited);
      setOpen(false);
    }
  }

  return (
    <div ref={ref} style={{ position: 'relative', display: 'flex', flexShrink: 0 }}>
      <button
        onClick={toggleOpen}
        style={{ ...tabBtn, display: 'flex', alignItems: 'center', gap: 5 }}
      >
        {group.label}
        <span style={{ fontSize: 8 }}>{open ? '▲' : '▼'}</span>
        {active && (
          <span style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2, background: 'var(--acc)' }} />
        )}
      </button>

      {open && menuPos && (
        <div style={{
          position: 'fixed', top: menuPos.top, left: menuPos.left, minWidth: 200, zIndex: 50,
          background: 'var(--panel)', border: '1px solid var(--line2)',
        }}>
          {lastVisited && (
            <button
              onClick={goQuickSelect}
              style={{
                display: 'block', width: '100%', textAlign: 'left', background: 'var(--panel2)', border: 0,
                borderBottom: '1px solid var(--line2)', color: 'var(--txt2)', fontFamily: 'inherit', fontSize: 10,
                letterSpacing: '0.05em', padding: '8px 12px', cursor: 'pointer', textTransform: 'uppercase',
              }}
            >
              Schnellauswahl: {PAGE_TITLES[lastVisited]}
            </button>
          )}
          {group.items.map(key => (
            <button
              key={key}
              onClick={() => go(key)}
              style={{
                display: 'block', width: '100%', textAlign: 'left', background: page === key ? 'var(--accsoft)' : 'transparent',
                border: 0, borderBottom: '1px solid var(--line)', color: 'var(--txt)', fontFamily: 'inherit',
                fontSize: 11, letterSpacing: '0.04em', padding: '9px 12px', cursor: 'pointer', textTransform: 'uppercase',
              }}
            >
              {PAGE_TITLES[key]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Header({ page, setPage }) {
  const { theme, toggleTheme, dense, setPro, setSimple, lastVisitedByGroup, setLastVisited } = useApp();
  const themeLabel = theme === 'dark' ? 'DUNKEL' : 'HELL';
  const { rows: ticker, latencyLabel, feed } = useTickerPrices();
  const engine = useEngineStatus();
  const goSimple = () => {
    setSimple();
    if (!SIMPLE_PAGES.includes(page)) setPage('dash');
  };

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'stretch', background: 'var(--panel)', borderBottom: '1px solid var(--line)', height: 38, overflowX: 'auto', overflowY: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '0 14px 0 12px', borderRight: '1px solid var(--line)', flexShrink: 0, whiteSpace: 'nowrap' }}>
          <div style={{ width: 13, height: 13, background: 'var(--acc)', flexShrink: 0 }} />
          <div className="sc-hide-mobile" style={{ fontWeight: 700, letterSpacing: '0.14em', fontSize: 12 }}>
            SIERRA<span style={{ color: 'var(--txt3)', fontWeight: 500 }}> COMMAND</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'stretch', flexShrink: 0 }}>
          {dense ? <PageTab pageKey="dash" page={page} setPage={setPage} /> : SIMPLE_PAGES.map(key => (
            <PageTab key={key} pageKey={key} page={page} setPage={setPage} />
          ))}
          {dense && GROUPS.map(g => (
            <GroupDropdown
              key={g.key}
              group={g}
              page={page}
              setPage={setPage}
              lastVisitedByGroup={lastVisitedByGroup}
              setLastVisited={setLastVisited}
            />
          ))}
        </div>

        <div style={{ flex: 1, minWidth: 12 }} />

        <div style={{ display: 'flex', alignItems: 'center', gap: 0, borderLeft: '1px solid var(--line)', flexShrink: 0, whiteSpace: 'nowrap' }}>
          <div className="sc-hide-mobile" style={{ padding: '0 10px', fontSize: 10, color: 'var(--txt3)', letterSpacing: '0.08em' }}>ANSICHT</div>
          <button className="sc-hide-mobile" onClick={setPro} style={{ ...tabBtn, borderLeft: '1px solid var(--line)', fontSize: 11, padding: '0 12px' }}>
            Professionell
            {dense && <span style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2, background: 'var(--acc)' }} />}
          </button>
          <button className="sc-hide-mobile" onClick={goSimple} style={{ ...tabBtn, borderLeft: '1px solid var(--line)', fontSize: 11, padding: '0 12px' }}>
            Einfach
            {!dense && <span style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2, background: 'var(--acc)' }} />}
          </button>
          <button className="sc-only-mobile" onClick={dense ? goSimple : setPro} style={{ ...tabBtn, fontSize: 11, padding: '0 12px' }}>
            {dense ? 'Einfache Ansicht' : 'Profi-Ansicht'}
          </button>
          <button onClick={toggleTheme} style={{ background: 'transparent', border: 0, borderRight: '1px solid var(--line)', color: 'var(--txt2)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, padding: '0 12px', height: '100%', cursor: 'pointer', letterSpacing: '0.06em' }}>
            {themeLabel}
          </button>
          <div className="sc-hide-mobile" style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '0 14px' }}>
            <div style={{ width: 7, height: 7, background: 'var(--acc)' }} />
            <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, color: 'var(--txt2)' }}>DEMO-KONTO</div>
          </div>
        </div>
      </div>

      <div className="sc-ticker" style={{ display: 'flex', whiteSpace: 'nowrap', alignItems: 'center', gap: 0, background: 'var(--panel2)', borderBottom: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, height: 30, overflowX: 'auto', overflowY: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', height: '100%' }}>
          <div style={{ padding: '0 10px', color: 'var(--txt3)', letterSpacing: '0.08em', borderRight: '1px solid var(--line)', lineHeight: '29px' }}>MÄRKTE</div>
          {ticker.map(t => (
            <div key={t.key} title={t.title} style={{ flexShrink: 0, padding: '0 11px', borderRight: '1px solid var(--line)', lineHeight: '29px' }}>
              <span style={{ color: 'var(--txt2)' }}>{t.sym}</span>{' '}
              <span style={{ color: 'var(--txt)' }}>{t.price}</span>{' '}
              <span style={{ color: 'var(--txt3)' }}>{t.chg}</span>
              {t.staleSince && <span style={{ color: 'var(--neg)' }}> Stand {t.staleSince}</span>}
            </div>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        {/* Sticky: must stay visible when outage notes make the ticker wider than the screen. */}
        <div className="sc-ticker-status" style={{ display: 'flex', alignItems: 'center', height: '100%', borderLeft: '1px solid var(--line)', background: 'var(--panel2)', right: 0 }}>
          <div title={engine.title} style={{ padding: '0 11px', lineHeight: '29px', color: 'var(--txt2)' }}>ENGINE <span style={{ color: engine.color }}>{engine.text}</span></div>
          <div title={feed.title} style={{ padding: '0 11px', lineHeight: '29px', borderLeft: '1px solid var(--line)', color: 'var(--txt2)' }}>KURSE <span style={{ color: feed.color }}>{feed.text}</span></div>
          {dense && <>
          {/* Real round-trip time of the ticker's own price poll (see
              useTickerPrices) — was a static "12 ms" mockup value before;
              TICKS/S was removed outright rather than faked, since this app
              polls REST endpoints and has no actual tick feed to count. */}
          <div style={{ padding: '0 11px', lineHeight: '29px', borderLeft: '1px solid var(--line)', color: 'var(--txt2)' }}>LATENZ <span style={{ color: 'var(--txt)' }}>{latencyLabel}</span></div>
          </>}
        </div>
      </div>
    </>
  );
}
