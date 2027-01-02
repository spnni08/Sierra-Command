import { useState } from 'react';
import { fmtBerlinDateTime, fmtInt, fmtPct, fmtR, fmtUsd } from '../lib/statsFormat';

const mono = { fontFamily: "'IBM Plex Mono',monospace" };
const num = (v) => v.toLocaleString('de-DE');
const FORMER_COLUMNS = 'minmax(130px,1.3fr) 70px 70px 110px 110px 90px 150px';

function Figure({ label, value, sub }) {
  return (
    <div>
      <div style={{ fontSize: 11, color: 'var(--txt2)' }}>{label}</div>
      <div style={{ ...mono, fontSize: 14, color: 'var(--txt)', marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--txt2)', marginTop: 1 }}>{sub}</div>}
    </div>
  );
}

// Total over the current strategies, with the normal and the "(SL)" trade of
// one signal counted once.
export function StatsTotal({ summary, isBacktest, simple }) {
  const { total } = summary;
  if (total.tradeCount === 0) return null;
  const costNote = isBacktest ? null
    : total.withoutCosts === 0 ? 'Ergebnisse nach Gebühren und Spread.'
    : total.withoutCosts === total.tradeCount ? 'Ergebnisse noch ohne Gebühren und Spread.'
    : `Ergebnisse nach Gebühren und Spread, außer bei älteren Trades (${num(total.withoutCosts)}).`;
  return (
    <div style={{ background: 'var(--panel)', padding: '11px 12px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 28px' }}>
        <Figure label="Handelsideen" value={fmtInt(total.ideaCount)} sub={`aus ${num(total.tradeCount)} Trades`} />
        <Figure label="Ergebnis" value={simple ? fmtUsd(total.pnlTotalUsd) : fmtR(total.pnlTotalR)} sub={simple ? undefined : fmtUsd(total.pnlTotalUsd)} />
        <Figure label="Trefferquote" value={fmtPct(total.winRate)} />
        {!simple && <Figure label="Erwartung je Idee" value={fmtR(total.expectancyR)} />}
      </div>
      <div style={{ fontSize: 11, color: 'var(--txt2)', marginTop: 8 }}>
        Normale und SL-Variante desselben Signals zählen hier als eine Idee. {!simple && 'R ist der Durchschnitt beider Varianten, Dollar die Summe. '}{costNote}
      </div>
    </div>
  );
}

// Closed trades that no strategy row above contains: removed strategies,
// trades without a strategy, trades without a stored result.
export function FormerTrades({ summary }) {
  const [open, setOpen] = useState(false);
  const { former, withoutResult, closedCount } = summary;
  const formerCount = former.reduce((sum, f) => sum + f.tradeCount, 0);
  if (formerCount + withoutResult === 0) return null;
  return (
    <div style={{ background: 'var(--panel)', padding: '11px 0', flexShrink: 0 }}>
      <div style={{ padding: '0 12px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px' }}>
        <div style={{ flex: '1 1 260px' }}>
          <div style={{ fontSize: 12, fontWeight: 700 }}>Frühere Strategien</div>
          <div style={{ fontSize: 11, color: 'var(--txt2)', marginTop: 2 }}>
            {num(formerCount + withoutResult)} von {num(closedCount)} geschlossenen Trades gehören zu keiner aktuellen Strategie oder haben kein Ergebnis. Sie zählen oben nicht mit.
          </div>
        </div>
        {formerCount > 0 && (
          <button
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            style={{ cursor: 'pointer', fontFamily: 'inherit', fontSize: 11, padding: '5px 10px', background: 'var(--panel3)', border: '1px solid var(--line2)', color: 'var(--txt)' }}
          >
            {open ? 'Ausblenden' : 'Anzeigen'}
          </button>
        )}
      </div>
      {open && (
        <div style={{ ...mono, fontSize: 10, overflowX: 'auto', marginTop: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: FORMER_COLUMNS, gap: 8, padding: '4px 12px', minWidth: 800, color: 'var(--txt3)', borderBottom: '1px solid var(--line)' }}>
            <div>STRATEGIE</div>
            {['TRADES', 'IDEEN', 'ERGEBNIS', 'IN DOLLAR', 'TREFFERQUOTE', 'LETZTER TRADE'].map((h) => <div key={h} style={{ textAlign: 'right' }}>{h}</div>)}
          </div>
          {former.map((f) => (
            <div key={f.strategyId ?? '-'} style={{ display: 'grid', gridTemplateColumns: FORMER_COLUMNS, gap: 8, padding: '6px 12px', minWidth: 800, borderBottom: '1px solid var(--line)' }}>
              <div style={{ color: 'var(--txt)' }}>{f.name ?? 'Ohne Strategie'}</div>
              {[fmtInt(f.tradeCount), fmtInt(f.ideaCount), fmtR(f.pnlTotalR), fmtUsd(f.pnlTotalUsd), fmtPct(f.winRate), fmtBerlinDateTime(f.lastTradeAt)].map((v, i) => (
                <div key={i} style={{ textAlign: 'right', color: 'var(--txt2)' }}>{v}</div>
              ))}
            </div>
          ))}
        </div>
      )}
      {open && withoutResult > 0 && (
        <div style={{ padding: '8px 12px 0', fontSize: 11, color: 'var(--txt2)' }}>
          Dazu {num(withoutResult)} geschlossene Trades ohne gespeichertes Ergebnis.
        </div>
      )}
    </div>
  );
}
