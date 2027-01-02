import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchStrategies, runBacktest } from '../api/client';
import { useFetch } from '../api/useFetch';
import { BACKTEST_ADAPTER_STATUS } from '../lib/backtestAdapters';
import { fmtInt, fmtPct, fmtR, fmtUsd } from '../lib/statsFormat';
import { marketLabel } from '../lib/symbols';
import BacktestCheck from './BacktestCheck';
import BacktestCompare from './BacktestCompare';
import ErrorBoundary from './ErrorBoundary';
import PnlChart from './PnlChart';

const MONO = "'IBM Plex Mono',monospace";
const DAY_MS = 86_400_000;
const CRYPTO = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
// Limits of worker/src/backtest/window.js and engine.js (RUN_OPTIONS).
const PERIODS = { crypto: [30, 90, 180, 365], forex: [30, 90, 180] };
const DEFAULT_FEE = { crypto: '0,1', forex: '0' };

// Same buckets as worker/src/lib/sessions.js. Every trade is in exactly one.
const SESSIONS = [
  ['asia', 'Asien'],
  ['london', 'London'],
  ['new_york', 'New York'],
  ['london_ny_overlap', 'London/New York'],
  ['asia_london_overlap', 'Asien/London'],
  ['outside', 'Außerhalb'],
];

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const day = (iso) => iso.split('-').reverse().join('.');
// The last `days` days including today (UTC days, like the worker's).
const lastDays = (days) => ({ start: isoDay(Date.now() - (days - 1) * DAY_MS), end: isoDay(Date.now()) });
const num = (v, dec = 2) => (v == null ? '–' : v.toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec }));
const toNumber = (text) => Number(text.trim().replace(',', '.'));
// "10.000" means ten thousand here, unlike in the percent fields.
const toAmount = (text) => toNumber(text.trim().replace(/\.(?=\d{3}(\D|$))/g, ''));

const inputStyle = { width: '100%', minWidth: 0, boxSizing: 'border-box', background: 'var(--panel3)', border: '1px solid var(--line2)', color: 'var(--txt)', fontFamily: 'inherit', fontSize: 12, padding: '5px 6px' };

function Field({ label, children }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, color: 'var(--txt2)' }}>
      <span style={{ fontSize: 11 }}>{label}</span>
      {children}
    </label>
  );
}

function SectionTitle({ children }) {
  return <div style={{ padding: '6px 9px', borderBottom: '1px solid var(--line)', background: 'var(--panel2)', fontSize: 11, letterSpacing: '0.1em', color: 'var(--txt2)', textTransform: 'uppercase' }}>{children}</div>;
}

function Metric({ label, children }) {
  return (
    <div style={{ background: 'var(--panel)', padding: '8px 9px' }}>
      <div style={{ fontSize: 11, color: 'var(--txt2)', letterSpacing: '0.08em' }}>{label}</div>
      <div style={{ fontFamily: MONO, fontSize: 16, marginTop: 2 }}>{children}</div>
    </div>
  );
}

function Notice({ strong, children }) {
  return (
    <div style={{ padding: '9px', fontFamily: MONO, fontSize: 12, lineHeight: 1.5, color: strong ? 'var(--txt)' : 'var(--txt2)', background: strong ? 'var(--accsoft)' : 'var(--panel2)', borderBottom: '1px solid var(--line)' }}>{children}</div>
  );
}

function describeError(body) {
  if (body.error === 'candle_fetch_failed') return `Die Kerzen konnten nicht geladen werden: ${body.message}`;
  if (body.error === 'no_indicator_adapter') return `Für diese Strategie ist kein Backtest möglich. ${body.message ?? ''}`;
  return body.message || 'Der Backtest ist fehlgeschlagen.';
}

function Result({ run }) {
  const { metrics: m, options, trades, candles } = run;
  const curve = useMemo(() => trades.map((t) => ({ at: t.closedAt, pnl: t.pnl })), [trades]);
  const topRef = useRef(null);
  // On a phone chart and trades appear above the form and push it away: go to
  // the figures.
  useEffect(() => {
    if (window.matchMedia('(max-width: 768px)').matches) topRef.current.scrollIntoView({ block: 'start' });
  }, []);
  const few = m.tradeCount < run.minMeaningfulTrades;
  const facts = [
    ['Zeitraum', `${day(run.window.start)} bis ${day(run.window.end)}`],
    ['Kerzen', `${run.candleCount.toLocaleString('de-DE')} × 15 min`],
    ['Kapital', `${num(options.capital, 0)} $`],
    ['Risiko pro Trade', `${num(options.risk_pct)} %`],
    ['Gebühr + Slippage je Seite', `${num(options.fee_pct)} % + ${num(options.slippage_pct)} %`],
    ['Kosten gesamt', `${num(m.costs)} $`],
  ];
  return (
    <>
      <div ref={topRef} />
      {few && (
        <Notice strong>
          <b>Wenig aussagekräftig:</b> {m.tradeCount === 1 ? 'nur 1 Trade' : m.tradeCount === 0 ? 'keine Trades' : `nur ${m.tradeCount} Trades`} im Zeitraum. Ab etwa {run.minMeaningfulTrades} Trades lässt sich etwas ablesen. Wähle einen längeren Zeitraum.
        </Notice>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1, background: 'var(--line)', borderBottom: '1px solid var(--line)' }}>
        <Metric label="ERGEBNIS NACH KOSTEN">{fmtUsd(m.netPnl)}</Metric>
        <Metric label="ERGEBNIS IN R">{fmtR(m.totalR)}</Metric>
        <Metric label="TRADES">{fmtInt(m.tradeCount)}</Metric>
        <Metric label="TREFFERQUOTE">{fmtPct(m.winRate)}</Metric>
        <Metric label="PROFIT-FAKTOR">{num(m.profitFactor)}</Metric>
        <Metric label="MAX. RÜCKGANG">{fmtPct(m.maxDrawdown == null ? null : Math.abs(m.maxDrawdown))}</Metric>
        <Metric label="SHARPE">{num(m.sharpe)}</Metric>
        <Metric label="SORTINO">{num(m.sortino)}</Metric>
      </div>
      <div style={{ fontFamily: MONO, fontSize: 12 }}>
        {facts.map(([label, value]) => (
          <div key={label} style={{ display: 'flex', gap: 8, padding: '4px 9px', borderBottom: '1px solid var(--line)' }}>
            <div style={{ flex: 1, color: 'var(--txt2)' }}>{label}</div><div>{value}</div>
          </div>
        ))}
      </div>

      <SectionTitle>Kontoverlauf</SectionTitle>
      <div style={{ height: 150, flexShrink: 0, background: 'var(--chart)', borderBottom: '1px solid var(--line)' }}>
        {trades.length > 0
          ? <PnlChart trades={curve} start={options.capital} endAt={candles.at(-1)?.[0]} />
          : <div style={{ padding: 12, fontFamily: MONO, fontSize: 12, color: 'var(--txt2)' }}>Keine Trades im Zeitraum.</div>}
      </div>

      <SectionTitle>Wie glaubwürdig ist das?</SectionTitle>
      <BacktestCheck run={run} />

      <SectionTitle>Backtest und Forward-Test</SectionTitle>
      <BacktestCompare run={run} />

      <SectionTitle>Nach Session</SectionTitle>
      <div style={{ fontFamily: MONO, fontSize: 12 }}>
        {SESSIONS.map(([key, label]) => {
          const s = run.sessionBreakdown[key];
          return (
            <div key={key} style={{ display: 'grid', gridTemplateColumns: '1fr 62px 62px 92px', padding: '4px 9px', borderBottom: '1px solid var(--line)' }}>
              <div style={{ color: 'var(--txt2)' }}>{label}</div>
              <div style={{ textAlign: 'right' }}>{s?.trades ?? 0} Tr.</div>
              <div style={{ textAlign: 'right' }}>{fmtPct(s?.trades ? s.winRate : null)}</div>
              <div style={{ textAlign: 'right' }}>{fmtUsd(s?.trades ? s.netPnl : null)}</div>
            </div>
          );
        })}
      </div>

      <Notice>
        {run.partialAdapter ? `${run.partialAdapter} ` : ''}
        Das Tageslimit und die Grenze von 5 offenen Positionen rechnet der Backtest nicht mit. Jeder Trade riskiert denselben Betrag, Gewinne werden nicht wieder angelegt.
      </Notice>
    </>
  );
}

// Form, run and figures of a backtest. `onRun` gets the result (null while a
// new one is running), so the page can show its chart and trades.
export default function BacktestPanel({ run, onRun }) {
  const loadStrategies = useCallback(() => fetchStrategies(), []);
  const strategiesQ = useFetch(loadStrategies, [loadStrategies]);
  const strategies = (Array.isArray(strategiesQ.data) ? strategiesQ.data : []).filter((s) => BACKTEST_ADAPTER_STATUS[s.id]);

  const [form, setForm] = useState({ strategyId: '', symbol: '', days: null, start: '', end: '', capital: '10000', risk: '1', fee: null, slippage: '0' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const strategy = strategies.find((s) => s.id === form.strategyId) ?? strategies[0];
  const symbols = strategy?.asset_classes?.length ? strategy.asset_classes : CRYPTO;
  const symbol = symbols.includes(form.symbol) ? form.symbol : symbols[0];
  const market = CRYPTO.includes(symbol) ? 'crypto' : 'forex';
  const periods = PERIODS[market];
  const maxDays = periods.at(-1);
  // Own dates ('custom'), else a preset: the longest one unless chosen.
  const days = form.days === 'custom' ? 'custom' : Math.min(form.days ?? maxDays, maxDays);
  const period = days === 'custom' ? { start: form.start, end: form.end } : lastDays(days);
  const fee = form.fee ?? DEFAULT_FEE[market];

  const start = async () => {
    const options = { capital: toAmount(form.capital), risk_pct: toNumber(form.risk), fee_pct: toNumber(fee), slippage_pct: toNumber(form.slippage) };
    if ([form.capital, form.risk, fee, form.slippage].some((v) => !v.trim()) || Object.values(options).some(Number.isNaN)) {
      setError('Bitte Kapital, Risiko, Gebühr und Slippage als Zahl eintragen.');
      return;
    }
    if (!period.start || !period.end) {
      setError('Bitte Beginn und Ende wählen.');
      return;
    }
    setBusy(true);
    setError(null);
    onRun(null);
    try {
      const body = await runBacktest(strategy.id, symbol, { ...period, options });
      if (body.error) setError(describeError(body));
      else onRun(body.data);
    } catch (err) {
      setError(`Der Server hat nicht geantwortet: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  const textInput = (key, value) => (
    <input inputMode="decimal" value={value} onChange={(e) => set({ [key]: e.target.value })} style={inputStyle} />
  );
  const dateInput = (key) => (
    <input
      type="date" value={period[key]} min={lastDays(365).start} max={isoDay(Date.now())}
      onChange={(e) => set({ ...period, days: 'custom', [key]: e.target.value })} style={inputStyle}
    />
  );
  const two = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 };

  return (
    <>
      <SectionTitle>Backtest</SectionTitle>
      <form
        onSubmit={(e) => { e.preventDefault(); start(); }}
        style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 9px', borderBottom: '1px solid var(--line)', fontFamily: MONO, fontSize: 12 }}
      >
        <div style={two}>
          <Field label="Strategie">
            <select value={strategy?.id ?? ''} onChange={(e) => set({ strategyId: e.target.value })} disabled={!strategy} style={inputStyle}>
              {!strategy && <option value="">{strategiesQ.loading ? 'Lädt…' : 'Nicht geladen'}</option>}
              {strategies.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Markt">
            <select value={symbol} onChange={(e) => set({ symbol: e.target.value })} style={inputStyle}>
              {symbols.map((s) => <option key={s} value={s}>{marketLabel(s)}</option>)}
            </select>
          </Field>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          {periods.map((d) => (
            <button
              key={d} type="button" aria-pressed={days === d} onClick={() => set({ days: d })}
              style={{ flex: 1, padding: '5px 0', fontFamily: 'inherit', fontSize: 12, cursor: 'pointer', border: '1px solid', borderColor: days === d ? 'var(--acc)' : 'var(--line2)', background: days === d ? 'var(--acc)' : 'transparent', color: days === d ? '#fff' : 'var(--txt2)' }}
            >
              {d === 365 ? '1 Jahr' : `${d} Tage`}
            </button>
          ))}
        </div>
        <div style={two}>
          <Field label="Von">{dateInput('start')}</Field>
          <Field label="Bis">{dateInput('end')}</Field>
          <Field label="Kapital in $">{textInput('capital', form.capital)}</Field>
          <Field label="Risiko pro Trade in %">{textInput('risk', form.risk)}</Field>
          <Field label="Gebühr je Seite in %">{textInput('fee', fee)}</Field>
          <Field label="Slippage je Seite in %">{textInput('slippage', form.slippage)}</Field>
        </div>
        <button
          type="submit" disabled={busy || !strategy}
          style={{ fontFamily: 'inherit', fontSize: 12, padding: '8px 10px', letterSpacing: '0.06em', background: 'var(--acc)', border: 0, color: '#fff', cursor: busy || !strategy ? 'not-allowed' : 'pointer', opacity: busy || !strategy ? 0.5 : 1 }}
        >
          {busy ? 'LÄUFT…' : 'BACKTEST STARTEN'}
        </button>
        <div style={{ color: 'var(--txt2)', lineHeight: 1.5 }}>Gerechnet wird auf 15-Minuten-Kerzen mit denselben Regeln wie im Forward-Test. Der übliche Spread kommt zu Gebühr und Slippage dazu.</div>
      </form>

      {strategiesQ.error && <Notice strong>Die Strategien konnten nicht geladen werden: {strategiesQ.error.message}</Notice>}
      {error && <Notice strong>{error}</Notice>}
      {run && (
        <ErrorBoundary key={run.run.id} message="Das Backtest-Ergebnis konnte nicht dargestellt werden.">
          <Result run={run} />
        </ErrorBoundary>
      )}
    </>
  );
}
