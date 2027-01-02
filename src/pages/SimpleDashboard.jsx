import { useCallback, useMemo } from 'react';
import { fetchPnlCalendar, fetchRiskSettings, fetchTrades } from '../api/client';
import { useFetch } from '../api/useFetch';
import { useLiveTradePnl } from '../api/useLiveTradePnl';
import StatusPanel from '../api/StatusPanel';
import PnlChart from '../components/PnlChart';
import { berlinDateParts } from '../lib/berlinDay';
import { parseDbTimestamp, fmtBerlinShort } from '../lib/dbTime';
import { groupIdeas } from '../lib/ideas';
import { livePriceWarning, pnlDisplay } from '../lib/pnlFormat';
import { fmtPct } from '../lib/statsFormat';
import { marketLabel } from '../lib/symbols';
import { byClosedAtDesc } from '../lib/trades';

const DAYS = 30;
const DAY_MS = 86_400_000;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const count = (n, one, many) => `${n.toLocaleString('de-DE')} ${n === 1 ? one : many}`;

function Tile({ label, value, sub }) {
  const shown = pnlDisplay(value);
  return (
    <div style={{ background: 'var(--panel)', padding: '18px 20px' }}>
      <div style={{ fontSize: 13, color: 'var(--txt2)' }}>{label}</div>
      <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 28, marginTop: 6, color: shown.color }}>{shown.text}</div>
      <div style={{ fontSize: 13, color: 'var(--txt2)', marginTop: 4 }}>{sub}</div>
    </div>
  );
}

function TradeList({ title, rows, empty }) {
  return (
    <div style={{ background: 'var(--panel)' }}>
      <div style={{ padding: '14px 20px 6px', fontSize: 14, fontWeight: 600 }}>{title}</div>
      {rows.length === 0 && <div style={{ padding: '4px 20px 16px', fontSize: 13, color: 'var(--txt2)' }}>{empty}</div>}
      {rows.map((r) => (
        <div key={r.id} style={{ display: 'flex', alignItems: 'baseline', gap: 12, padding: '9px 20px', borderTop: '1px solid var(--line)', fontSize: 13 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <span style={{ fontWeight: 600 }}>{r.market}</span> <span style={{ color: 'var(--txt2)' }}>{r.side}</span>
            <div style={{ fontSize: 12, color: 'var(--txt2)', marginTop: 2 }}>{r.when}</div>
          </div>
          <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontWeight: 600, color: r.pnl.color, whiteSpace: 'nowrap' }}>{r.pnl.text}</div>
        </div>
      ))}
    </div>
  );
}

// The normal and the "(SL)" trade of one signal are shown as one line here.
function toRow(legs, pnls, when) {
  const [first] = legs;
  return {
    id: first.id,
    market: marketLabel(first.symbol),
    side: first.direction === 'long' ? 'Long' : 'Short',
    when,
    pnl: pnlDisplay(pnls.every(Number.isFinite) ? sum(pnls) : null),
  };
}

// The dashboard of the "Einfach" view: how is it going, what is open, is the
// bot trading. Everything else is in "Professionell".
export default function SimpleDashboard({ goTo }) {
  const loadOpen = useCallback(() => fetchTrades('open'), []);
  const loadClosed = useCallback(() => fetchTrades('closed'), []);
  const loadCalendar = useCallback(() => fetchPnlCalendar(), []);
  const openQ = useFetch(loadOpen, [loadOpen], { pollMs: 20_000 });
  const closedQ = useFetch(loadClosed, [loadClosed], { pollMs: 20_000 });
  const calendarQ = useFetch(loadCalendar, [loadCalendar], { pollMs: 30_000 });
  const riskQ = useFetch(fetchRiskSettings, [], { pollMs: 30_000 });

  const open = openQ.data ?? [];
  const livePnl = useLiveTradePnl(open);
  const openPnls = open.map((t) => livePnl.get(t.id)?.pnl);
  const openIdeas = groupIdeas(open);
  const priceWarning = livePriceWarning([...livePnl.values()]);
  const floating = open.length > 0 && openPnls.some(Number.isFinite) ? sum(openPnls.filter(Number.isFinite)) : null;

  const today = berlinDateParts();
  const cal = calendarQ.data;
  const todayTotal = !cal ? null : cal.year === today.year && cal.month === today.month ? cal.days?.[String(today.day)]?.total ?? 0 : null;

  const recent = useMemo(() => {
    const now = Date.now();
    const closed = [...(closedQ.data ?? [])].filter((t) => t.closed_at).sort(byClosedAtDesc);
    const inWindow = closed.filter((t) => Number.isFinite(t.pnl) && parseDbTimestamp(t.closed_at).getTime() >= now - DAYS * DAY_MS);
    const ideas = groupIdeas(inWindow);
    return {
      now,
      total: inWindow.length ? sum(inWindow.map((t) => t.pnl)) : null,
      ideas: ideas.length,
      winRate: ideas.length ? ideas.filter((legs) => sum(legs.map((t) => t.pnl)) > 0).length / ideas.length : null,
      curve: inWindow.map((t) => ({ at: parseDbTimestamp(t.closed_at).getTime(), pnl: t.pnl })).reverse(),
      last: groupIdeas(closed).slice(0, 5).map((legs) => toRow(legs, legs.map((t) => t.pnl), `geschlossen ${fmtBerlinShort(legs[0].closed_at)}`)),
    };
  }, [closedQ.data]);

  const risk = riskQ.data;
  const botText = !risk ? (riskQ.error ? 'Status des automatischen Handels ist gerade nicht abrufbar.' : 'Status wird geladen…')
    : risk.autoTradingEnabled ? 'Der automatische Handel ist an (Demo-Konto).' : 'Der automatische Handel ist aus.';
  const link = { background: 'var(--panel3)', border: '1px solid var(--line2)', color: 'var(--txt)', fontFamily: 'inherit', fontSize: 13, padding: '7px 14px', cursor: 'pointer' };

  return (
    <div style={{ height: '100%', overflow: 'auto', background: 'var(--line)', display: 'flex', flexDirection: 'column', gap: 1 }}>
      <div style={{ background: 'var(--panel)', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, padding: '12px 20px', fontSize: 14 }}>
        <div style={{ flex: '1 1 240px' }}>{botText}</div>
        <button onClick={() => goTo('autosettings')} style={link}>Ändern</button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 1 }}>
        <Tile label="Ergebnis heute" value={todayTotal} sub={calendarQ.error ? 'Gerade nicht abrufbar' : 'aus geschlossenen Trades'} />
        <Tile
          label="Gerade offen" value={floating}
          sub={openQ.error ? 'Gerade nicht abrufbar' : !openQ.data ? 'Wird geladen…' : open.length === 0 ? 'Kein Trade offen' : `${count(openIdeas.length, 'Trade', 'Trades')}${priceWarning ? ` · ${priceWarning}` : ''}`}
        />
        <Tile
          label={`Letzte ${DAYS} Tage`} value={recent.total}
          sub={closedQ.error ? 'Gerade nicht abrufbar' : !closedQ.data ? 'Wird geladen…' : recent.ideas === 0 ? 'Keine geschlossenen Trades' : `${count(recent.ideas, 'Trade', 'Trades')}, ${fmtPct(recent.winRate, 0)} davon im Plus`}
        />
      </div>

      <div style={{ background: 'var(--panel)' }}>
        <div style={{ padding: '14px 20px 6px', fontSize: 14, fontWeight: 600 }}>Verlauf der letzten {DAYS} Tage</div>
        <div style={{ height: 240, background: 'var(--chart)' }}>
          <StatusPanel loading={closedQ.loading} error={closedQ.error} onRetry={closedQ.reload} />
          {closedQ.data && !closedQ.error && (recent.curve.length > 0
            ? <PnlChart trades={recent.curve} endAt={recent.now} unit="$" />
            : <div style={{ padding: '16px 20px', fontSize: 13, color: 'var(--txt2)' }}>Keine geschlossenen Trades in diesem Zeitraum.</div>)}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(320px,100%),1fr))', gap: 1, flex: '1 0 auto' }}>
        <TradeList
          title="Offene Trades"
          rows={openIdeas.map((legs) => toRow(legs, legs.map((t) => livePnl.get(t.id)?.pnl), `seit ${fmtBerlinShort(legs[0].opened_at)}`))}
          empty={openQ.error ? 'Gerade nicht abrufbar.' : openQ.data ? 'Gerade ist kein Trade offen.' : 'Wird geladen…'}
        />
        <div style={{ background: 'var(--panel)' }}>
          <TradeList title="Zuletzt geschlossen" rows={recent.last} empty={closedQ.error ? 'Gerade nicht abrufbar.' : closedQ.data ? 'Noch keine geschlossenen Trades.' : 'Wird geladen…'} />
          <div style={{ padding: '12px 20px' }}><button onClick={() => goTo('log')} style={link}>Alle Trades ansehen</button></div>
        </div>
      </div>
    </div>
  );
}
