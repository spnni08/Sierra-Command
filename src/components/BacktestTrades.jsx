import { useState } from 'react';
import { fmtPrice } from '../lib/statsFormat';

// Few on a phone, where the figures come below the list.
const PAGE = window.matchMedia('(max-width: 768px)').matches ? 8 : 50;
const COLUMNS = '60px 92px 92px 84px 84px 84px 84px minmax(90px, 1fr) 64px 92px';
const REASON = { sl: 'Stop', tp: 'Ziel', period_end: 'Ende des Zeitraums' };

const fmtTime = (ts) =>
  new Date(ts).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
const signed = (v) => (v >= 0 ? '+' : '−') + Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Every trade of the run, newest first. A row opens the trade in the chart.
export default function BacktestTrades({ trades, selected, onSelect }) {
  const [limit, setLimit] = useState(PAGE);
  const rows = trades.map((t, i) => ({ t, i })).reverse().slice(0, limit);
  const right = { textAlign: 'right' };
  return (
    <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, overflowX: 'auto' }}>
      <div className="sc-trade-head" style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 8, padding: '4px 9px', color: 'var(--txt2)', borderBottom: '1px solid var(--line)', minWidth: 880 }}>
        <div>RICHTUNG</div><div>EINSTIEG AM</div><div>AUSSTIEG AM</div>
        <div style={right}>EINSTIEG</div><div style={right}>STOP</div><div style={right}>ZIEL</div><div style={right}>AUSSTIEG</div>
        <div>GRUND</div><div style={right}>R</div><div style={right}>ERGEBNIS</div>
      </div>
      {rows.map(({ t, i }) => {
        const color = t.pnl > 0 ? 'var(--pos)' : 'var(--neg)';
        return (
          <div
            key={t.openedAt}
            className="sc-trade-row"
            role="button"
            tabIndex={0}
            onClick={() => onSelect(i)}
            onKeyDown={(e) => { if (e.key === 'Enter') onSelect(i); }}
            style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 8, padding: '5px 9px', borderBottom: '1px solid var(--line)', minWidth: 880, cursor: 'pointer', background: i === selected ? 'var(--panel3)' : 'transparent' }}
          >
            <div style={{ fontWeight: 600 }}>{t.direction === 'long' ? 'LONG' : 'SHORT'}</div>
            <div data-label="Einstieg am">{fmtTime(t.openedAt)}</div>
            <div data-label="Ausstieg am">{fmtTime(t.closedAt)}</div>
            <div data-label="Einstieg" style={right}>{fmtPrice(t.entry)}</div>
            <div data-label="Stop" style={right}>{fmtPrice(t.sl)}</div>
            <div data-label="Ziel" style={right}>{fmtPrice(t.tp)}</div>
            <div data-label="Ausstieg" style={right}>{fmtPrice(t.exit)}</div>
            <div data-label="Grund" style={{ color: 'var(--txt2)' }}>{REASON[t.reason] ?? t.reason}</div>
            <div data-label="R" style={{ ...right, color }}>{signed(t.r)}</div>
            <div className="sc-trade-pnl" style={{ ...right, color, fontWeight: 600 }}>{signed(t.pnl)} $</div>
          </div>
        );
      })}
      {trades.length > limit && (
        <button onClick={() => setLimit(limit + PAGE)} style={{ all: 'unset', cursor: 'pointer', display: 'block', width: '100%', boxSizing: 'border-box', padding: '10px 9px', textAlign: 'center', color: 'var(--txt)' }}>
          Weitere anzeigen ({trades.length - limit})
        </button>
      )}
    </div>
  );
}
