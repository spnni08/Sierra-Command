import { useMemo } from 'react';
import { checkBacktestRun } from '../lib/backtestCheck';
import { fmtInt, fmtPct, fmtR } from '../lib/statsFormat';

const VERDICTS = {
  too_few: ['Zu wenige Trades', 'Daraus lässt sich weder ein Vorteil noch ein Nachteil ablesen.'],
  edge: ['Vorteil nach Kosten erkennbar', 'Der Durchschnitt bleibt auch im ungünstigen Fall im Plus. Ob das so weitergeht, zeigt erst der Forward-Test.'],
  edge_uneven: ['Vorteil nur in einzelnen Abschnitten', 'Insgesamt im Plus, aber höchstens die Hälfte der Zeitabschnitte war positiv. Das Ergebnis hängt an wenigen guten Phasen.'],
  unproven: ['Kein Vorteil nachweisbar', 'Die Spanne nach Kosten reicht von Minus bis Plus, das Ergebnis kann Zufall sein.'],
  costs_eat_edge: ['Kosten fressen den Vorteil', 'Vor Kosten ist ein Vorteil erkennbar, nach Gebühren und Spread bleibt ein Verlust.'],
  loss: ['Verlust nach Kosten', 'Auch vor Kosten ist kein Vorteil nachweisbar.'],
};

const day = new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: '2-digit' });
const signedPct = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + fmtPct(Math.abs(v));
const range = (r) => (r ? `${fmtR(r[0])} bis ${fmtR(r[1])}` : '–');

const row = { display: 'grid', gap: 4, padding: '4px 9px', borderBottom: '1px solid var(--line)' };
const right = { textAlign: 'right' };
const note = { padding: '6px 9px', color: 'var(--txt2)', lineHeight: 1.5, borderBottom: '1px solid var(--line)' };

// Is the result more than luck? See ../lib/backtestCheck.js.
export default function BacktestCheck({ run }) {
  const check = useMemo(() => checkBacktestRun(run), [run]);
  const [title, text] = VERDICTS[check.verdict];
  const averages = { ...row, gridTemplateColumns: '1fr 72px 150px' };
  const sections = { ...row, gridTemplateColumns: '1fr 62px 92px' };
  return (
    <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
      <div style={{ padding: 9, lineHeight: 1.5, background: 'var(--accsoft)', borderBottom: '1px solid var(--line)' }}>
        <b>{title}.</b> {text}
      </div>

      <div style={{ ...averages, color: 'var(--txt2)' }}>
        <div>Ø pro Trade</div><div style={right}>Ergebnis</div><div style={right}>Spanne (95 %)</div>
      </div>
      {[['Vor Kosten', check.gross], ['Nach Kosten', check.net]].map(([label, s]) => (
        <div key={label} style={averages}>
          <div style={{ color: 'var(--txt2)' }}>{label}</div><div style={right}>{fmtR(s.avgR)}</div><div style={right}>{range(s.range)}</div>
        </div>
      ))}
      <div style={note}>So stark kann der Durchschnitt allein durch Zufall schwanken (ungefährer 95-%-Vertrauensbereich, Trades als unabhängig gerechnet).</div>

      <div style={{ ...sections, color: 'var(--txt2)' }}>
        <div>Zeitabschnitt</div><div style={right}>Trades</div><div style={right}>nach Kosten</div>
      </div>
      {check.sections.map((s) => (
        <div key={s.start} style={sections}>
          <div style={{ color: 'var(--txt2)' }}>{day.format(s.start)} bis {day.format(s.end)}</div>
          <div style={right}>{fmtInt(s.tradeCount)}</div><div style={right}>{fmtR(s.totalR)}</div>
        </div>
      ))}
      <div style={note}>{check.positiveSections} von {check.sections.length} Abschnitten im Plus.</div>

      {[['Strategie', check.strategyReturn], ['Kaufen und Halten', check.holdReturn]].map(([label, value]) => (
        <div key={label} style={{ ...row, gridTemplateColumns: '1fr 92px' }}>
          <div style={{ color: 'var(--txt2)' }}>{label}</div><div style={right}>{signedPct(value)}</div>
        </div>
      ))}
      <div style={note}>Beides nach Kosten, in % vom Kapital. Kaufen und Halten setzt das ganze Kapital ein, die Strategie riskiert pro Trade nur einen kleinen Teil.</div>
    </div>
  );
}
