import { useApp } from '../context/AppContext';

const cell = { padding: '0 10px', lineHeight: '23px', borderRight: '1px solid var(--line)' };

export default function Footer() {
  const { dense } = useApp();
  const modeLabel = dense ? 'ANSICHT: PROFESSIONELL' : 'ANSICHT: EINFACH';

  return (
    <div className="sc-footer" style={{ display: 'flex', alignItems: 'center', gap: 0, background: 'var(--panel2)', borderTop: '1px solid var(--line)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--txt2)' }}>
      <div style={{ ...cell, color: 'var(--txt)' }}>{modeLabel}</div>
      <div style={cell}>Konto —</div>
      <div style={cell}>Schwebend —</div>
      <div style={cell}>Exposure —</div>
      <div style={{ flex: 1 }} />
      <div style={{ padding: '0 10px', lineHeight: '23px', borderLeft: '1px solid var(--line)' }}>Datenfeed —</div>
      <div style={{ padding: '0 10px', lineHeight: '23px', borderLeft: '1px solid var(--line)' }}>—</div>
    </div>
  );
}
