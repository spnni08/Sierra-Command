import { useEffect, useMemo, useRef, useState } from 'react';

const TZ = 'Europe/Berlin';
const dayFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const fullFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const DAY = 86_400_000;
const M = { top: 12, right: 14, bottom: 22 };

// Round tick values (1/2/2.5/5 × 10^n) that lie inside [min, max].
function niceTicks(min, max, count) {
  const raw = (max - min) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let i = Math.ceil(min / step); i * step <= max; i++) ticks.push(i * step);
  return { ticks, dec: Math.max(0, Math.min(2, Math.ceil(-Math.log10(step) + (step / mag === 2.5 ? 1 : 0)))) };
}

function num(v, dec) {
  return Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
const sign = (v) => (v > 0 ? '+' : v < 0 ? '−' : '');

/**
 * Cumulative result over closed trades, with axes, zero/start line, end value
 * and a readout per trade on hover/tap.
 *
 * trades: [{ at: epoch ms | null, pnl }] in chronological order.
 * With a time for every trade the x axis is a date axis (up to `endAt`, if
 * given); otherwise it counts trades. The line is stepped, since the total
 * only changes when a trade closes.
 */
export default function PnlChart({ trades, start = 0, endAt, unit = '' }) {
  const boxRef = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState(null);

  useEffect(() => {
    const el = boxRef.current;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const byTime = trades.every((t) => Number.isFinite(t.at));
  const points = useMemo(() => {
    let total = start;
    const out = [];
    for (const t of trades) {
      total += Number.isFinite(t.pnl) ? t.pnl : 0;
      out.push({ x: byTime ? t.at : out.length + 1, total, pnl: t.pnl });
    }
    return out;
  }, [trades, start, byTime]);

  const { w, h } = size;
  const suffix = unit ? ` ${unit}` : '';
  const fmtTotal = (v, dec = 2) => (start === 0 ? sign(v) : v < 0 ? '−' : '') + num(v, dec) + suffix;
  const last = points[points.length - 1];

  let chart = null;
  if (w > 0 && h > 0 && last) {
    // points are appended one by one, never spread: a long backtest can hold
    // more trades than Math.min(...) accepts arguments.
    let min = start, max = start;
    for (const p of points) { if (p.total < min) min = p.total; if (p.total > max) max = p.total; }
    const pad = (max - min) * 0.08 || 1;
    const lo = min - pad, hi = max + pad;
    const plotH = h - M.top - M.bottom;
    // At least three labelled values, also in a low chart.
    let count = Math.max(2, Math.floor(plotH / 44));
    let axis = niceTicks(lo, hi, count);
    while (axis.ticks.length < 3) axis = niceTicks(lo, hi, ++count);
    const { ticks, dec } = axis;
    const labels = ticks.map((t) => fmtTotal(t, dec));
    const left = Math.max(...labels.map((l) => l.length)) * 6.1 + 14;
    const plotW = Math.max(1, w - left - M.right);

    const x0 = byTime ? points[0].x : 0;
    const x1 = byTime ? Math.max(endAt ?? last.x, last.x) : last.x;
    const X = (v) => left + (x1 > x0 ? (v - x0) / (x1 - x0) : 0.5) * plotW;
    const Y = (v) => M.top + (1 - (v - lo) / (hi - lo)) * plotH;

    const n = Math.max(1, Math.min(6, Math.floor(plotW / 80)));
    const xTicks = [];
    if (byTime) {
      const fmt = x1 - x0 > 2 * DAY ? dayFmt : timeFmt;
      for (let i = 0; i <= n; i++) {
        const v = x0 + ((x1 - x0) * i) / n;
        const label = fmt.format(v);
        if (!xTicks.some((t) => t.label === label)) xTicks.push({ v, label });
      }
    } else {
      for (const v of niceTicks(0, x1, n).ticks) if (Number.isInteger(v)) xTicks.push({ v, label: String(v) });
    }

    let d = `M ${X(x0)} ${Y(start)}`;
    for (const p of points) d += ` H ${X(p.x)} V ${Y(p.total)}`;
    d += ` H ${X(x1)}`;

    const active = hover !== null ? points[hover] : null;
    const onMove = (e) => {
      const px = e.clientX - boxRef.current.getBoundingClientRect().left;
      let best = 0;
      points.forEach((p, i) => { if (Math.abs(X(p.x) - px) < Math.abs(X(points[best].x) - px)) best = i; });
      setHover(best);
    };
    const tipLeft = active ? Math.min(Math.max(X(active.x) + 10, 4), w - 150) : 0;

    chart = (
      <>
        <svg
          width={w} height={h} role="img"
          aria-label={`Verlauf über ${points.length} Trades, Endstand ${fmtTotal(last.total)}`}
          onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)}
          style={{ display: 'block', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, touchAction: 'pan-y' }}
        >
          <rect width={w} height={h} fill="transparent" />
          {ticks.map((t, i) => (
            <g key={t}>
              <line x1={left} x2={w - M.right} y1={Y(t)} y2={Y(t)} stroke="var(--grid)" />
              <text x={left - 7} y={Y(t)} textAnchor="end" dominantBaseline="middle" fill="var(--txt2)">{labels[i]}</text>
            </g>
          ))}
          <line x1={left} x2={w - M.right} y1={Y(start)} y2={Y(start)} stroke="var(--txt3)" strokeDasharray="3 3" />
          {xTicks.map(({ v, label }, i) => (
            <text
              key={label} x={X(v)} y={h - 7} fill="var(--txt2)"
              textAnchor={xTicks.length === 1 || !byTime ? 'middle' : i === xTicks.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'}
            >{label}</text>
          ))}
          <path d={d} fill="none" stroke={last.total >= start ? 'var(--pos)' : 'var(--neg)'} strokeWidth="2" strokeLinejoin="round" />
          {active && (
            <>
              <line x1={X(active.x)} x2={X(active.x)} y1={M.top} y2={h - M.bottom} stroke="var(--txt3)" />
              <circle cx={X(active.x)} cy={Y(active.total)} r="4" fill="var(--txt)" stroke="var(--chart)" strokeWidth="2" />
            </>
          )}
        </svg>
        {active && (
          <div style={{ position: 'absolute', left: tipLeft, top: 6, width: 146, pointerEvents: 'none', background: 'var(--panel2)', border: '1px solid var(--line2)', padding: '5px 8px', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, lineHeight: 1.6, color: 'var(--txt2)' }}>
            <div>{byTime ? fullFmt.format(active.x) : `Trade ${active.x}`}</div>
            <div>Trade <span style={{ color: 'var(--txt)' }}>{Number.isFinite(active.pnl) ? sign(active.pnl) + num(active.pnl, 2) + suffix : '–'}</span></div>
            <div>Stand <span style={{ color: 'var(--txt)', fontWeight: 600 }}>{fmtTotal(active.total)}</span></div>
          </div>
        )}
      </>
    );
  }

  return <div ref={boxRef} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>{chart}</div>;
}
