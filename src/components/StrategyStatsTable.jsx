const GRID = { display: 'grid', gridTemplateColumns: 'minmax(150px,1fr) repeat(5, 104px)', gap: 8, padding: '5px 12px', borderBottom: '1px solid var(--line)', minWidth: 734 };

// The dashboard's strategy table. rows: { id, name, active, cells }, where
// cells holds one entry per column ('text' or { text, color }) and is falsy
// when the strategy has no figures yet: then the row says so in words.
export function StrategyStatsTable({ columns, rows, emptyText }) {
  return (
    <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, overflow: 'auto', maxHeight: 240 }}>
      <div style={{ ...GRID, color: 'var(--txt3)', position: 'sticky', top: 0, background: 'var(--panel)' }}>
        <div>STRATEGIE</div>
        {columns.map(c => <div key={c} style={{ textAlign: 'right' }}>{c}</div>)}
      </div>
      {rows.map(row => (
        <div key={row.id} style={GRID}>
          <div style={{ color: row.active ? 'var(--txt)' : 'var(--txt3)' }}>{row.name}</div>
          {row.cells
            ? row.cells.map((c, i) => <div key={columns[i]} style={{ textAlign: 'right', color: c?.color }}>{c?.text ?? c}</div>)
            : <div style={{ gridColumn: '2 / -1', textAlign: 'right', color: 'var(--txt3)' }}>{emptyText}</div>}
        </div>
      ))}
    </div>
  );
}
