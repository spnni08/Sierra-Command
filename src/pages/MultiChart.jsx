import { useCallback, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import TradingViewWidget from '../components/TradingViewWidget';
import NotAvailable from '../components/NotAvailable';
import { MARKETS } from '../data/markets';
import { fetchActivityLog } from '../api/client';
import { useFetch } from '../api/useFetch';

function toBotActivityRow(a) {
  const closed = /geschlossen/.test(a.message);
  const opened = /eröffnet|eroeffnet/.test(a.message);
  const timePart = (a.timestamp || '').split(' ')[1] || a.timestamp;
  return { time: timePart, mark: closed ? '✕' : opened ? '▸' : '·', text: a.message };
}

function ChartTile({ tile }) {
  return (
    <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)' }}>
        <div style={{ fontWeight: 600, fontSize: 11, letterSpacing: '0.04em' }}>{tile.label}</div>
        <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 9, color: 'var(--txt3)', border: '1px solid var(--line2)', padding: '0 4px' }}>{tile.tf}</div>
      </div>
      <div style={{ flex: 1, minHeight: 0, background: 'var(--chart)' }}>
        <TradingViewWidget symbol={tile.sym} interval={tile.tf} />
      </div>
    </div>
  );
}

export default function MultiChart() {
  const { dense } = useApp();

  const loadActivity = useCallback(() => fetchActivityLog(), []);
  const activityQ = useFetch(loadActivity, [loadActivity]);
  const botActivity = useMemo(
    () => (activityQ.data || []).slice(0, 6).map(toBotActivityRow),
    [activityQ.data]
  );

  return (
    <div className="sc-page-split" style={{ height: '100%', display: 'grid', gridTemplateColumns: dense ? '1fr 268px' : '1fr', gap: 1, background: 'var(--line)', minHeight: 0 }}>
      <div className="sc-tiles" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(290px,1fr))', gridAutoRows: 'minmax(210px,1fr)', gap: 1, background: 'var(--line)', overflow: 'auto', minHeight: 0 }}>
        {MARKETS.map(tile => <ChartTile key={tile.sym} tile={tile} />)}
      </div>

      {dense && (
        <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'auto' }}>
          <div style={{ padding: '6px 9px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>Bot-Aktivität</div>
          <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, lineHeight: 1.75, padding: '7px 9px', borderBottom: '1px solid var(--line)', color: 'var(--txt2)' }}>
            {botActivity.map((a, i) => (
              <div key={i}>
                <span style={{ color: 'var(--txt3)' }}>{a.time}</span>{' '}
                <span style={{ color: a.mark === '·' ? 'var(--txt3)' : 'var(--acc)' }}>{a.mark}</span> {a.text}
              </div>
            ))}
          </div>

          <NotAvailable title="Strategie-Matrix & Faktor-Auslastung">
            Die App wertet einzelne Signal-Faktoren noch nicht aus. Die echten Ergebnisse je Strategie stehen in der Auswertung.
          </NotAvailable>
        </div>
      )}
    </div>
  );
}
