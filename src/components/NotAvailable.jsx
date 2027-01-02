// Section for a planned feature without a data source yet: says so in plain
// words instead of previewing it with example numbers.
export default function NotAvailable({ title, children }) {
  return (
    <>
      <div style={{ padding: '6px 9px', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>{title}</div>
      <div style={{ padding: '9px', fontSize: 12, lineHeight: 1.5, color: 'var(--txt2)' }}>
        Noch keine Daten. {children}
      </div>
    </>
  );
}
