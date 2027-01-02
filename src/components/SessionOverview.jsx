import { Fragment } from 'react';
import { sessionLabel } from '../lib/sessions';
import { fmtInt, fmtPct, fmtR } from '../lib/statsFormat';

// Labels as delivered by the worker (worker/src/lib/sessions.js's
// SESSION_LABELS), in the order of the trading day. Every session is always
// shown, so an empty one reads as "no trades" instead of being missing.
const SESSIONS = [
  { label: 'Asia', hint: '09:00–18:00 Tokio' },
  { label: 'Asia/London Overlap', hint: 'Asien und London gleichzeitig offen' },
  { label: 'London', hint: '08:00–16:30 London' },
  { label: 'London/NY Overlap', hint: 'London und New York gleichzeitig offen' },
  { label: 'New York', hint: '08:00–17:00 New York' },
  { label: 'Außerhalb', hint: 'Keine der drei Sessions offen' },
];
// Trades auf Tageskerzen haben keine echte Einstiegszeit.
const NO_SESSION = { label: '–', hint: 'Backtest auf Tageskerzen, keine Session bestimmbar' };
const WEEKEND = { label: 'Wochenende', hint: 'Samstag und Sonntag (UTC), quer über alle Sessions' };

const stickyCell = { position: 'sticky', left: 0, background: 'var(--panel)', padding: '6px 8px 6px 12px', zIndex: 1 };
const rule = { borderBottom: '1px solid var(--line)' };

function Cell({ stats, divider }) {
  const empty = !stats || stats.tradeCount === 0;
  return (
    <div style={{ ...rule, padding: '6px 8px', textAlign: 'right', borderLeft: divider ? '1px solid var(--line2)' : 'none' }}>
      <div style={{ color: empty ? 'var(--txt3)' : 'var(--txt)' }}>{empty ? '–' : fmtR(stats.pnlTotalR)}</div>
      {!empty && (
        <div style={{ fontSize: 11, color: 'var(--txt3)', whiteSpace: 'nowrap' }}>
          {fmtInt(stats.tradeCount)} Tr. · {fmtPct(stats.winRate)}
        </div>
      )}
    </div>
  );
}

// Strategy x session table on the evaluation page: result in R, below it
// number of trades and win rate. A session is assigned by the entry time.
export default function SessionOverview({ rows, onOpenDetail }) {
  const shown = rows.filter((r) => r.tradeCount > 0);
  const hasNoSession = shown.some((r) => r.bySession?.some((s) => s.session === NO_SESSION.label));
  const sessions = hasNoSession ? [...SESSIONS, NO_SESSION] : SESSIONS;
  const columns = [...sessions, WEEKEND];

  return (
    <div style={{ background: 'var(--panel)', flex: '1 0 auto' }}>
      <div style={{ padding: '11px 12px 8px' }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>Nach Session</div>
        <div style={{ fontSize: 12, color: 'var(--txt3)', marginTop: 2 }}>
          Ergebnis in R, darunter Trades und Trefferquote. Es zählt die Einstiegszeit.
        </div>
      </div>
      <div style={{ overflowX: 'auto', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: `minmax(120px, 1.3fr) repeat(${columns.length}, minmax(92px, 1fr))`, minWidth: 'max-content' }}>
          <div style={{ ...stickyCell, ...rule, color: 'var(--txt3)', alignSelf: 'stretch' }}>STRATEGIE</div>
          {columns.map((c) => (
            <div key={c.label} title={c.hint} style={{ ...rule, padding: '6px 8px', textAlign: 'right', color: 'var(--txt3)', borderLeft: c === WEEKEND ? '1px solid var(--line2)' : 'none' }}>
              {sessionLabel(c.label)}
            </div>
          ))}
          {shown.map((row) => (
            <Fragment key={row.strategyId}>
              <div style={{ ...stickyCell, ...rule }}>
                <button
                  onClick={() => onOpenDetail(row.strategyId)}
                  title="Details anzeigen"
                  style={{ all: 'unset', cursor: 'pointer', color: 'var(--txt)', textDecoration: 'underline', textDecorationColor: 'var(--line2)', textUnderlineOffset: 2 }}
                >
                  {row.name}
                </button>
              </div>
              {sessions.map((c) => (
                <Cell key={c.label} stats={row.bySession?.find((s) => s.session === c.label)} />
              ))}
              <Cell stats={row.weekend} divider />
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}
