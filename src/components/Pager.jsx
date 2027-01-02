const btn = (disabled) => ({
  padding: '5px 12px', fontFamily: 'inherit', fontSize: 12, border: '1px solid var(--line2)', background: 'var(--panel3)',
  color: 'var(--txt)', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1,
});

/** "51–100 von 699" with buttons for the neighbouring pages (`page` from 0). Nothing if all fits on one page. */
export default function Pager({ page, pageSize, total, onPage }) {
  if (total <= pageSize && page === 0) return null;
  const from = Math.min(page * pageSize + 1, total);
  const to = Math.min((page + 1) * pageSize, total);
  const first = page === 0;
  const last = to >= total;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', fontSize: 12, color: 'var(--txt2)', borderTop: '1px solid var(--line)' }}>
      <div style={{ flex: 1 }}>{from.toLocaleString('de-DE')}–{to.toLocaleString('de-DE')} von {total.toLocaleString('de-DE')}</div>
      <button onClick={() => onPage(page - 1)} disabled={first} style={btn(first)}>Zurück</button>
      <button onClick={() => onPage(page + 1)} disabled={last} style={btn(last)}>Weiter</button>
    </div>
  );
}
