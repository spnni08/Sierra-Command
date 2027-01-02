import { useApp } from '../context/AppContext';
import { useAccount } from '../context/AccountProvider';

const cell = { padding: '0 10px', lineHeight: '23px', borderRight: '1px solid var(--line)', whiteSpace: 'nowrap' };
const value = { color: 'var(--txt)' };

export default function Footer() {
  const { dense } = useApp();
  const { demoAccount, floating, openRisk, openRiskNote, positions } = useAccount();
  const modeLabel = dense ? 'ANSICHT: PROFESSIONELL' : 'ANSICHT: EINFACH';

  return (
    <div className="sc-footer" style={{ display: 'flex', alignItems: 'center', gap: 0, background: 'var(--panel2)', borderTop: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt2)', overflow: 'hidden' }}>
      <div style={{ ...cell, color: 'var(--txt)' }}>{modeLabel}</div>
      <div style={cell} title="Fester Betrag, auf den die Positionsgrößen gerechnet werden">Demo-Konto <span style={value}>{demoAccount}</span></div>
      <div style={cell}>Positionen <span style={value}>{positions}</span></div>
      <div style={cell} title={floating.warning ?? undefined}>
        Schwebend <span style={{ color: floating.color ?? 'var(--txt)' }}>{floating.text}</span>
        {floating.warning && <span style={{ color: 'var(--neg)' }}> · {floating.warning}</span>}
      </div>
      <div style={cell} title={openRiskNote}>Offenes Risiko <span style={value}>{openRisk}</span></div>
    </div>
  );
}
