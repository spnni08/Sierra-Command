import { useCallback, useEffect, useState } from 'react';
import { SESSIONS, NEWSLV } from '../data/markets';
import { marketLabel } from '../lib/symbols';
import { useApp } from '../context/AppContext';
import { fetchStrategies, fetchRiskSettings, putRiskSettings, putStrategySettings, patchStrategyActive } from '../api/client';
import { useFetch } from '../api/useFetch';
import StatusPanel from '../api/StatusPanel';
import ErrorBoundary from '../components/ErrorBoundary';

// Real session keys from worker/src/lib/sessions.js's SESSION_KEYS — the
// old 'eu'/'us' vocabulary here had no relation to the session definition
// used anywhere else in the app (Pro-Terminal's session breakdown, the
// strategy-detail modal) and nothing ever validated it beyond
// Array.isArray; this replaces it with the same 3-state toggle UX but real,
// server-validated (routes/api.js) session keys.
const SESSION_FILTER_PRESETS = [
  [], // Alle Sessions
  ['london', 'new_york', 'london_ny_overlap'], // London + New York
  ['london_ny_overlap'], // Nur London/NY Overlap
];

function sameSessionSet(a, b) {
  return a.length === b.length && new Set(a).size === new Set(b).size && a.every((s) => b.includes(s));
}

function sessionIdxFromFilter(filter) {
  if (!Array.isArray(filter)) return 0;
  const idx = SESSION_FILTER_PRESETS.findIndex((preset) => sameSessionSet(preset, filter));
  return idx === -1 ? 0 : idx;
}

function sessionFilterFromIdx(idx) {
  return SESSION_FILTER_PRESETS[idx] ?? [];
}

function newsIdxFromThreshold(t) {
  if (typeof t !== 'number') return 1;
  if (t < 0.4) return 0;
  if (t < 0.55) return 1;
  return 2;
}

function newsThresholdFromIdx(idx) {
  return [0.3, 0.5, 0.6][idx] ?? 0.5;
}

// Muss zu DAILY_LOSS_LIMIT_OPTIONS_PCT im Worker (risk/riskEngine.js) passen.
const LOSS_LIMIT_OPTIONS = [2.5, 3, 3.5, 4, 4.5, 5];

// Werte kommen vom Worker (/api/risk-settings); ohne Antwort „—“ statt
// fester Zahlen, die nicht zum Code passen.
function limitRows(risk) {
  const hour = (h) => `${String(h).padStart(2, '0')}:00`;
  const start = risk?.tradingHoursStartUtc;
  const end = risk?.tradingHoursEndUtc;
  const allDay = start === end || (start === 0 && end === 24);
  return [
    ['Max. gleichzeitige Positionen', risk ? risk.maxOpenPositions : '—'],
    ['Handelszeiten (global)', !risk ? '—' : allDay ? 'rund um die Uhr' : `${hour(start)} – ${hour(end)} UTC`],
  ];
}

function toCardStrategy(row) {
  const factorCount = Array.isArray(row.factor_definition?.factors) ? row.factor_definition.factors.length : 0;
  const settings = row.settings || {};
  return {
    id: row.id,
    name: row.name,
    market: Array.isArray(row.asset_classes) ? row.asset_classes.map(marketLabel).join(', ') : '',
    active: row.active,
    risk: settings.risk_per_trade_pct ?? 1.0,
    sessionIdx: sessionIdxFromFilter(settings.session_filter),
    corr: settings.correlation_limit ?? 0.8,
    newsIdx: newsIdxFromThreshold(settings.news_filter_threshold),
    factors: factorCount ? `${factorCount}/7` : '—',
  };
}

const fmtDec = (v, dec) => Number(v).toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });

function StrategyCard({ st, simple, onToggle, onRisk, onSession, onCorr, onNews }) {
  return (
    <div style={{ background: 'var(--panel)', display: 'flex', flexDirection: 'column', borderTop: '2px solid var(--acc)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '9px 14px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', flexWrap: 'wrap' }}>
        <button onClick={onToggle} style={{ background: 'transparent', border: 0, padding: 0, cursor: 'pointer' }}>
          <span style={{ width: 12, height: 12, border: '1px solid var(--line2)', display: 'block', position: 'relative', background: 'var(--panel3)' }}>
            {st.active && <span style={{ position: 'absolute', inset: 2, background: 'var(--acc)', display: 'block' }} />}
          </span>
        </button>
        <div style={{ fontWeight: 700, fontSize: 12, letterSpacing: '0.03em' }}>{st.name}</div>
        <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 9, color: 'var(--txt3)' }}>{st.market}</div>
        <div style={{ flex: 1 }} />
        {!simple && <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 9, color: 'var(--txt2)' }}>Faktoren {st.factors}</div>}
      </div>

      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', fontFamily: "'IBM Plex Mono',monospace", fontSize: 11 }}>
          <div style={{ flex: 1, color: 'var(--txt2)' }}>Risiko pro Trade</div><div>{fmtDec(st.risk ?? 1, 1)} %</div>
        </div>
        <input type="range" min="0.1" max="2" step="0.1" value={st.risk} onChange={onRisk} style={{ width: '100%', accentColor: 'var(--acc)', height: 14 }} />
      </div>

      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ flex: 1, color: 'var(--txt2)', fontSize: 11 }}>Session-Filter</div>
        <select value={st.sessionIdx} onChange={onSession} aria-label="Session-Filter" style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, padding: '3px 6px', border: '1px solid var(--line2)', background: 'var(--panel3)', color: 'var(--txt)' }}>
          {SESSIONS.map((label, i) => <option key={label} value={i}>{label}</option>)}
        </select>
      </div>

      {/* Korrelationsgrenze/News-Filter: gespeichert (strategy_settings.
          correlation_limit/news_filter_threshold), aber vom Risk-Engine
          (worker/src/risk/riskEngine.js) bewusst NICHT ausgewertet — siehe
          dessen Kopf-Kommentar zur 2026-09-25-Entscheidung. Ausgegraut statt
          entfernt, damit die gespeicherten Werte nicht verloren gehen, falls
          diese Regeln später doch noch gebaut werden. */}
      {!simple && <>
      <div
        title="Noch nicht aktiv — wird derzeit von keiner Risiko-Regel ausgewertet"
        style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)', display: 'flex', flexDirection: 'column', gap: 6, opacity: 0.4 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', fontFamily: "'IBM Plex Mono',monospace", fontSize: 11 }}>
          <div style={{ flex: 1, color: 'var(--txt2)' }}>Korrelationsgrenze (ρ) · noch nicht aktiv</div><div>{fmtDec(st.corr ?? 0.8, 2)}</div>
        </div>
        <input type="range" min="0.5" max="1" step="0.05" value={st.corr} onChange={onCorr} disabled style={{ width: '100%', accentColor: 'var(--acc)', height: 14, cursor: 'not-allowed' }} />
      </div>

      <div
        title="Noch nicht aktiv — wird derzeit von keiner Risiko-Regel ausgewertet"
        style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, opacity: 0.4 }}
      >
        <div style={{ flex: 1, color: 'var(--txt2)', fontSize: 11 }}>News-Filter-Schwelle · noch nicht aktiv</div>
        <button onClick={onNews} disabled style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10, padding: '3px 9px', border: '1px solid var(--line2)', background: 'var(--panel3)', color: 'var(--txt)', cursor: 'not-allowed' }}>{NEWSLV[st.newsIdx]}</button>
      </div>
      </>}
    </div>
  );
}

export default function AutoTrade() {
  const { simple } = useApp();
  const [strategies, setStrategies] = useState([]);

  const loadStrategies = useCallback(() => fetchStrategies(), []);
  const { data, loading, error, reload } = useFetch(loadStrategies, [loadStrategies]);
  const { data: loadedRisk, error: riskError } = useFetch(fetchRiskSettings, []);
  const [savedRisk, setSavedRisk] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  // Gezeigt wird immer der im Worker gespeicherte Stand, nie ein nur lokal
  // umgelegter Schalter: danach richtet sich, ob der Bot wirklich handelt.
  const risk = savedRisk ?? loadedRisk;
  const auto = !!risk?.autoTradingEnabled;

  const saveRisk = async (patch) => {
    setSaving(true);
    setSaveError(false);
    try {
      setSavedRisk(await putRiskSettings(patch));
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (Array.isArray(data)) setStrategies(data.map(toCardStrategy));
  }, [data]);

  const activeCount = strategies.filter(s => s.active).length;
  const autoLabel = !risk ? (riskError ? 'UNBEKANNT' : '—') : auto ? `AKTIV · ${activeCount} Strategien` : 'PAUSIERT';

  const update = (i, patch) => {
    setStrategies(prev => {
      const arr = prev.slice();
      const next = { ...arr[i], ...patch };
      arr[i] = next;

      // Best-effort write-through to the backend; UI stays optimistic even
      // if the write fails (surfaced only via console, not blocking the page).
      if (patch.active !== undefined) {
        patchStrategyActive(next.id, next.active).catch(err => console.error('Failed to save strategy active state', err));
      } else {
        putStrategySettings(next.id, {
          risk_per_trade_pct: next.risk,
          session_filter: sessionFilterFromIdx(next.sessionIdx),
          correlation_limit: next.corr,
          news_filter_threshold: newsThresholdFromIdx(next.newsIdx),
        }).catch(err => console.error('Failed to save strategy settings', err));
      }

      return arr;
    });
  };

  return (
    <div className="sc-page-split" style={{ height: '100%', display: 'grid', gridTemplateRows: 'auto auto auto 1fr', background: 'var(--line)', gap: 1, minHeight: 0 }}>
      <div style={{ background: 'var(--panel)', display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px' }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>Auto-Trade-Einstellungen</div>
        <div style={{ flex: 1 }} />
        {saveError && <div role="alert" style={{ fontSize: 11, color: 'var(--neg)' }}>Nicht gespeichert, bitte erneut versuchen</div>}
        <button disabled={!risk || saving} onClick={() => saveRisk({ autoTradingEnabled: !auto })} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'transparent', border: 0, padding: 0, cursor: 'pointer', opacity: saving ? 0.5 : 1, fontFamily: 'inherit', color: 'var(--txt)' }}>
          <span style={{ width: 34, height: 16, border: '1px solid var(--line2)', background: 'var(--panel3)', display: 'block', position: 'relative' }}>
            {auto
              ? <span style={{ position: 'absolute', top: 1, right: 1, width: 15, height: 12, background: 'var(--acc)', display: 'block' }} />
              : <span style={{ position: 'absolute', top: 1, left: 1, width: 15, height: 12, background: 'var(--line2)', display: 'block' }} />}
          </span>
          <span style={{ fontSize: 12, fontWeight: 600 }}>Automatischer Handel: {autoLabel}</span>
        </button>
      </div>

      <div style={{ background: 'var(--panel)', padding: '11px 16px', display: 'flex', flexWrap: 'wrap', gap: 22 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: "'IBM Plex Mono',monospace", fontSize: 11 }}>
          <span style={{ color: 'var(--txt2)' }}>Tages-Verlustlimit</span>
          {risk ? (
            <select
              value={risk.dailyLossLimitPct}
              disabled={saving}
              onChange={e => saveRisk({ dailyLossLimitPct: Number(e.target.value) })}
              style={{ fontFamily: 'inherit', fontWeight: 600, background: 'var(--panel3)', color: 'var(--txt)', border: '1px solid var(--line2)', padding: '2px 4px' }}
            >
              {LOSS_LIMIT_OPTIONS.map(v => <option key={v} value={v}>−{v.toLocaleString('de-DE', { minimumFractionDigits: 1 })} %</option>)}
            </select>
          ) : <span style={{ fontWeight: 600 }}>—</span>}
        </label>
        {limitRows(risk).map(([label, value]) => (
          <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: "'IBM Plex Mono',monospace", fontSize: 11 }}><div style={{ color: 'var(--txt2)' }}>{label}</div><div style={{ fontWeight: 600 }}>{value}</div></div>
        ))}
      </div>

      <div style={{ padding: '6px 16px', background: 'var(--panel)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase' }}>
        Pro Strategie ({strategies.length})
        {risk?.demoAccountUsd && (
          <div style={{ marginTop: 4, fontSize: 11, letterSpacing: 0, textTransform: 'none', color: 'var(--txt2)' }}>
            „Risiko pro Trade“ bestimmt die Positionsgröße, gerechnet auf ein festes Demo-Konto von {risk.demoAccountUsd.toLocaleString('de-DE')} $. Öffnen normale und SL-Variante zusammen, teilen sie sich das Risiko.
          </div>
        )}
      </div>

      <div style={{ overflow: 'auto', minHeight: 0 }}>
        <StatusPanel loading={loading} error={error} onRetry={reload} />

        <ErrorBoundary message="Strategie-Einstellungen konnten nicht dargestellt werden — unerwartete oder unvollständige Daten.">
          {!loading && !error && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1, background: 'var(--line)' }}>
              {strategies.map((st, i) => (
                <StrategyCard
                  key={st.id}
                  st={st}
                  simple={simple}
                  onToggle={() => update(i, { active: !st.active })}
                  onRisk={e => update(i, { risk: parseFloat(e.target.value) })}
                  onCorr={e => update(i, { corr: parseFloat(e.target.value) })}
                  onSession={e => update(i, { sessionIdx: Number(e.target.value) })}
                  onNews={() => update(i, { newsIdx: (st.newsIdx + 1) % NEWSLV.length })}
                />
              ))}
            </div>
          )}
        </ErrorBoundary>
      </div>
    </div>
  );
}
