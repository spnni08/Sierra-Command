import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { clearSettingsSession, fetchCredentials, getSettingsSession, setSettingsSession, unlockSettingsPin } from '../api/client';
import { useFetch } from '../api/useFetch';
import StatusPanel from '../api/StatusPanel';

const PIN_LEN = 6;

// Real connection status only (no add/reveal/rotate flow yet — see
// Settings component comment below on why that's still out of scope).
function ConnectionCard({ title, connected, createdAt, live }) {
  return (
    <div style={{ background: 'var(--panel)', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 9, borderLeft: live ? '2px solid var(--acc)' : undefined }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{title}</div>
        <div style={{ flex: 1 }} />
        <div style={{
          fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, padding: '1px 6px',
          color: connected ? (live ? '#fff' : 'var(--txt2)') : 'var(--txt3)',
          background: connected && live ? 'var(--acc)' : 'transparent',
          border: connected ? '1px solid var(--line2)' : '1px solid var(--line2)',
        }}>{connected ? 'VERBUNDEN' : 'NICHT VERBUNDEN'}</div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <div style={{ color: 'var(--txt2)' }}>Status</div>
          <div>{connected ? `Hinterlegt seit ${createdAt}` : 'Keine Zugangsdaten hinterlegt'}</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
        <button disabled title="Zugangsdaten-Verwaltung (Hinzufügen/Ändern) ist noch nicht angebunden" style={{ background: 'transparent', border: '1px solid var(--line2)', color: 'var(--txt3)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, padding: '4px 10px', cursor: 'not-allowed' }}>
          {connected ? 'NEU VERBINDEN' : 'VERBINDEN'}
        </button>
      </div>
    </div>
  );
}

// Demo-card placeholder for an exchange whose "demo"/sandbox API doesn't
// actually simulate order placement — shown instead of a ConnectionCard so
// nobody wires up credentials expecting real paper trading.
//
// Research (Sep 2026):
//  - MEXC: only offers demo/simulated trading through its web/app UI. There
//    is no documented sandbox order-placement endpoint on the public MEXC
//    API — automation is not possible for demo, only for live trading.
//  - Coinbase: the Advanced Trade API's sandbox environment
//    (api-sandbox.coinbase.com) returns static/mocked responses rather than
//    simulating a real matching engine, so an automated "demo" integration
//    against it wouldn't reflect real order behavior.
function DemoNotAutomatable({ title, reason }) {
  return (
    <div style={{ background: 'var(--panel)', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 9 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{title}</div>
        <div style={{ flex: 1 }} />
        <div style={{
          fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, padding: '1px 6px',
          color: 'var(--txt3)', border: '1px solid var(--line2)',
        }}>NICHT VERFÜGBAR</div>
      </div>
      <div style={{ fontSize: 12, color: 'var(--txt2)', lineHeight: 1.5 }}>
        Keine automatisierte Demo-Anbindung möglich — {reason}
      </div>
    </div>
  );
}

function fmtDe(ts) {
  if (!ts) return '';
  const [date] = ts.split(' ');
  const [y, m, d] = date.split('-');
  return `${d}.${m}.${y}`;
}

function ToggleRow({ label, checked, onChange }) {
  return (
    <div style={{ background: 'var(--panel)', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
      <div style={{ fontSize: 13, flex: 1 }}>{label}</div>
      <button
        onClick={() => onChange(!checked)}
        role="switch"
        aria-checked={checked}
        style={{
          width: 36, height: 18, borderRadius: 0, border: '1px solid var(--line2)', cursor: 'pointer',
          background: checked ? 'var(--acc)' : 'var(--panel3)', position: 'relative', padding: 0, flexShrink: 0,
        }}
      >
        <span style={{
          position: 'absolute', top: 1, left: checked ? 19 : 1, width: 14, height: 14, background: '#fff',
          transition: 'left 0.15s ease',
        }} />
      </button>
    </div>
  );
}

export default function Settings() {
  const { settingsUnlocked, unlockSettings, lockSettings } = useApp();
  const [pinValue, setPinValue] = useState('');
  const [pinError, setPinError] = useState(false);

  // Decodes the "<base64 json>.<base64 hmac>" token's payload just to read
  // its `exp` — the signature itself is opaque here and only re-verified
  // server-side (see worker/src/auth.js's hasSettingsSession, enforced on
  // /api/credentials). This only decides whether to show the PIN pad.
  const tokenIsValid = (token) => {
    if (!token) return false;
    try {
      const [payloadB64] = token.split('.');
      const { exp } = JSON.parse(atob(payloadB64));
      return typeof exp === 'number' && Date.now() < exp;
    } catch {
      return false;
    }
  };

  // Re-unlock on remount (e.g. after navigating away and back) if the
  // session token from an earlier PIN entry is still within its TTL —
  // avoids re-prompting for the PIN every time Settings mounts.
  useEffect(() => {
    if (settingsUnlocked) return;
    if (tokenIsValid(getSettingsSession())) unlockSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePinInput = digit => {
    setPinError(false);
    setPinValue(v => {
      if (v.length >= PIN_LEN) return v;
      const next = v + digit;
      if (next.length === PIN_LEN) {
        (async () => {
          const token = await unlockSettingsPin(next);
          if (token) {
            setSettingsSession(token);
            unlockSettings();
          } else {
            setPinError(true);
            setTimeout(() => setPinValue(''), 300);
          }
        })();
        return '';
      }
      return next;
    });
  };
  const backspace = () => { setPinError(false); setPinValue(v => v.slice(0, -1)); };

  if (!settingsUnlocked) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)' }}>
        <div style={{ background: 'var(--panel)', border: '1px solid var(--line)', padding: '28px 32px', display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'center', width: 280 }}>
          <div style={{ fontSize: 13, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--txt2)' }}>Zugriff geschützt</div>
          <div style={{ fontSize: 12, color: 'var(--txt3)', textAlign: 'center' }}>PIN eingeben, um API-Verwaltung zu öffnen</div>

          <div style={{ display: 'flex', gap: 6 }}>
            {Array.from({ length: PIN_LEN }).map((_, i) => (
              <div key={i} style={{
                width: 32, height: 40, display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontFamily: "'IBM Plex Mono',monospace", fontSize: 20,
                background: 'var(--panel3)', border: `1px solid ${pinError ? 'var(--neg)' : 'var(--line2)'}`, color: 'var(--txt)',
              }}>
                {pinValue[i] ? '•' : ''}
              </div>
            ))}
          </div>

          {pinError && <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--neg)' }}>Falscher PIN</div>}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 6, width: '100%' }}>
            {['1','2','3','4','5','6','7','8','9'].map(d => (
              <button key={d} onClick={() => handlePinInput(d)} style={{ padding: '10px 0', background: 'var(--panel3)', border: '1px solid var(--line2)', color: 'var(--txt)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 14, cursor: 'pointer' }}>{d}</button>
            ))}
            <button onClick={backspace} style={{ padding: '10px 0', background: 'transparent', border: '1px solid var(--line2)', color: 'var(--txt2)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 13, cursor: 'pointer' }}>⌫</button>
            <button onClick={() => handlePinInput('0')} style={{ padding: '10px 0', background: 'var(--panel3)', border: '1px solid var(--line2)', color: 'var(--txt)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 14, cursor: 'pointer' }}>0</button>
            <div />
          </div>
        </div>
      </div>
    );
  }

  return <SettingsPanel onLock={() => { clearSettingsSession(); lockSettings(); }} />;
}

// Mounted only after the PIN unlock, so nothing is requested before it.
function SettingsPanel({ onLock }) {
  const { tradeNotificationsEnabled, setTradeNotifications } = useApp();

  const loadCredentials = useCallback(() => fetchCredentials(), []);
  const credentialsQ = useFetch(loadCredentials, [loadCredentials]);

  // PIN session expired or rejected by the worker: back to the PIN pad.
  const locked = credentialsQ.error?.status === 403;
  useEffect(() => {
    if (locked) onLock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked]);

  const credentialFor = (provider, env) =>
    (credentialsQ.data || []).find(c => c.provider === provider && c.env === env) || null;

  return (
    <div style={{ height: '100%', overflow: 'auto', background: 'var(--line)', display: 'flex', flexDirection: 'column', gap: 1 }}>
      <div style={{ background: 'var(--panel)', display: 'flex', alignItems: 'center', padding: '11px 16px' }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>API-Verwaltung</div>
        <div style={{ flex: 1 }} />
        <button onClick={onLock} style={{ background: 'transparent', border: '1px solid var(--line2)', color: 'var(--txt2)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, padding: '5px 10px', cursor: 'pointer', letterSpacing: '0.06em' }}>SPERREN</button>
      </div>

      <StatusPanel loading={credentialsQ.loading} error={credentialsQ.error} onRetry={credentialsQ.reload} />

      {!credentialsQ.loading && !credentialsQ.error && (<>
      <div style={{ background: 'var(--panel)', padding: '8px 16px', fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase', borderTop: '2px solid var(--line2)' }}>Benachrichtigungen</div>
      <ToggleRow
        label="Trade-Benachrichtigungen"
        checked={tradeNotificationsEnabled}
        onChange={setTradeNotifications}
      />

      <div style={{ background: 'var(--panel)', padding: '8px 16px', fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt3)', textTransform: 'uppercase', borderTop: '2px solid var(--line2)' }}>Demo</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(340px,100%),1fr))', gap: 1, background: 'var(--line)' }}>
        <ConnectionCard
          title="MT5 (OANDA) — Demo-Zugang"
          connected={!!credentialFor('oanda', 'demo')}
          createdAt={fmtDe(credentialFor('oanda', 'demo')?.created_at)}
        />
        <ConnectionCard
          title="Kraken/Binance — Demo (Paper)"
          connected={!!credentialFor('binance', 'demo')}
          createdAt={fmtDe(credentialFor('binance', 'demo')?.created_at)}
        />
        {/* BloFin's demo trading environment (demo-trading-openapi.blofin.com)
            supports full REST/webhook order placement against live market
            data — same shape as the Kraken/Binance paper card above. */}
        <ConnectionCard
          title="BloFin — Demo (Paper)"
          connected={!!credentialFor('blofin', 'demo')}
          createdAt={fmtDe(credentialFor('blofin', 'demo')?.created_at)}
        />
        {/* Bitget's demo trading REST API (paptrading=1 header, or SUSDT-
            denominated demo symbols) places real simulated orders — same
            shape as the Kraken/Binance paper card above. */}
        <ConnectionCard
          title="Bitget — Demo (Paper)"
          connected={!!credentialFor('bitget', 'demo')}
          createdAt={fmtDe(credentialFor('bitget', 'demo')?.created_at)}
        />
        <DemoNotAutomatable
          title="MEXC — Demo"
          reason="MEXC bietet Demo-Trading nur über die Web/App-Oberfläche an, keine automatisierbare Sandbox-API zur Orderausführung."
        />
        <DemoNotAutomatable
          title="Coinbase — Demo"
          reason="Coinbase Advanced Trade Sandbox liefert nur statische/gemockte Antworten, keine echte Order-Simulation."
        />
      </div>

      <div style={{ background: 'var(--acc2)', padding: '8px 16px', fontSize: 11, letterSpacing: '0.1em', color: '#fff', textTransform: 'uppercase', borderTop: '2px solid var(--acc)' }}>Live — Echtes Kapital</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(340px,100%),1fr))', gap: 1, background: 'var(--line)' }}>
        <ConnectionCard
          live
          title="MT5 (OANDA) — Live-Broker"
          connected={!!credentialFor('oanda', 'live')}
          createdAt={fmtDe(credentialFor('oanda', 'live')?.created_at)}
        />
        <ConnectionCard
          live
          title="Kraken/Binance — Live-Exchange"
          connected={!!credentialFor('binance', 'live')}
          createdAt={fmtDe(credentialFor('binance', 'live')?.created_at)}
        />
        <ConnectionCard
          live
          title="MEXC — Live-Exchange"
          connected={!!credentialFor('mexc', 'live')}
          createdAt={fmtDe(credentialFor('mexc', 'live')?.created_at)}
        />
        <ConnectionCard
          live
          title="BloFin — Live-Exchange"
          connected={!!credentialFor('blofin', 'live')}
          createdAt={fmtDe(credentialFor('blofin', 'live')?.created_at)}
        />
        <ConnectionCard
          live
          title="Coinbase — Live-Exchange"
          connected={!!credentialFor('coinbase', 'live')}
          createdAt={fmtDe(credentialFor('coinbase', 'live')?.created_at)}
        />
        <ConnectionCard
          live
          title="Bitget — Live-Exchange"
          connected={!!credentialFor('bitget', 'live')}
          createdAt={fmtDe(credentialFor('bitget', 'live')?.created_at)}
        />
      </div>
      </>)}
    </div>
  );
}
