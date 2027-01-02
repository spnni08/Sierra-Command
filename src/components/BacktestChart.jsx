import { useEffect, useRef, useState } from 'react';

const BAR_MS = 15 * 60_000;
const AXIS_W = 62;
const AXIS_H = 18;
const MONO = "'IBM Plex Mono',monospace";

const fmtPrice = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: v >= 1000 ? 0 : v >= 10 ? 2 : 5 });
const fmtTime = (ts, withHour) =>
  new Date(ts).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', ...(withHour ? { hour: '2-digit', minute: '2-digit' } : {}) });

// Bar a trade was opened or closed in: trades carry the close time of it.
const barTime = (closeTime) => closeTime - BAR_MS;
const indexAt = (candles, time) => {
  let lo = 0;
  let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid][0] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

function Marker({ x, y, up, color }) {
  const s = up ? 1 : -1; // tip touches the price: below for long, above for short
  return <path d={`M ${x} ${y + 3 * s} l -5 ${9 * s} h 10 z`} fill={color} stroke="var(--chart)" strokeWidth="1" />;
}

/**
 * Backtest candles ([time, open, high, low, close]) with its trades. Without a
 * selection the whole period as a line with all entries; with one, the candles
 * around that trade with entry, stop, target and exit.
 */
export default function BacktestChart({ candles, trades, selected, onSelect }) {
  const ref = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);

  const { w, h } = size;
  const trade = selected == null ? null : trades[selected];
  let body = null;
  if (w > AXIS_W + 40 && h > 60 && candles.length > 1) {
    const from = trade ? Math.max(0, indexAt(candles, barTime(trade.openedAt)) - 40) : 0;
    const to = trade ? Math.min(candles.length - 1, indexAt(candles, barTime(trade.closedAt)) + 20) : candles.length - 1;
    const shown = candles.slice(from, to + 1);
    const levels = trade ? [trade.sl, trade.tp, trade.entry, trade.exit] : [];
    let lo = Math.min(...levels, Infinity);
    let hi = Math.max(...levels, -Infinity);
    for (const c of shown) {
      if (c[3] < lo) lo = c[3];
      if (c[2] > hi) hi = c[2];
    }
    const pad = (hi - lo) * 0.06 || 1;
    lo -= pad;
    hi += pad;
    const plotW = w - AXIS_W;
    const plotH = h - AXIS_H;
    const step = plotW / shown.length;
    const X = (i) => (i - from + 0.5) * step;
    const Y = (v) => plotH - ((v - lo) / (hi - lo)) * plotH;
    const xOf = (closeTime) => X(indexAt(candles, barTime(closeTime)));
    const tickCount = w > 500 ? 6 : 3;
    const ticks = Array.from({ length: tickCount }, (_, i) => from + Math.round(((i + 0.5) / tickCount) * (shown.length - 1)));

    const grid = (
      <g fontFamily={MONO} fontSize="11" fill="var(--txt2)">
        {[0.1, 0.3, 0.5, 0.7, 0.9].map((f) => (
          <g key={f}>
            <line x1="0" x2={plotW} y1={plotH * f} y2={plotH * f} stroke="var(--grid)" />
            <text x={plotW + 5} y={plotH * f + 3}>{fmtPrice(hi - (hi - lo) * f)}</text>
          </g>
        ))}
        {ticks.map((i) => <text key={i} x={X(i)} y={h - 5} textAnchor="middle">{fmtTime(candles[i][0], !!trade)}</text>)}
        <line x1={plotW} x2={plotW} y1="0" y2={plotH} stroke="var(--line)" />
      </g>
    );

    if (trade) {
      const x1 = xOf(trade.openedAt);
      const x2 = Math.max(xOf(trade.closedAt), x1 + step);
      const bodyW = Math.max(1, Math.min(9, step * 0.66));
      const level = (v, color, label) => (
        <g key={label}>
          <line x1={x1} x2={x2} y1={Y(v)} y2={Y(v)} stroke={color} strokeWidth="1.3" strokeDasharray={label === 'Einstieg' ? undefined : '4 3'} />
          <text x={Math.max(4, x1 - 5)} y={Y(v) + 3} textAnchor={x1 > 70 ? 'end' : 'start'} fontSize="11" fontFamily={MONO} fill={color}>{label}</text>
        </g>
      );
      body = (
        <>
          {grid}
          {shown.map(([t, o, high, low, c], i) => (
            <g key={t} stroke={c >= o ? 'var(--up)' : 'var(--downedge)'} fill={c >= o ? 'var(--up)' : 'var(--down)'}>
              <line x1={X(from + i)} x2={X(from + i)} y1={Y(high)} y2={Y(low)} />
              <rect x={X(from + i) - bodyW / 2} width={bodyW} y={Y(Math.max(o, c))} height={Math.max(1, Math.abs(Y(o) - Y(c)))} />
            </g>
          ))}
          {level(trade.tp, 'var(--pos)', 'Ziel')}
          {level(trade.sl, 'var(--neg)', 'Stop')}
          {level(trade.entry, 'var(--txt)', 'Einstieg')}
          <Marker x={x1} y={Y(trade.entry)} up={trade.direction === 'long'} color="var(--txt)" />
          <circle cx={xOf(trade.closedAt)} cy={Y(trade.exit)} r="4.5" fill={trade.pnl > 0 ? 'var(--pos)' : 'var(--neg)'} stroke="var(--chart)" />
        </>
      );
    } else {
      const every = Math.max(1, Math.ceil(shown.length / plotW));
      const path = shown.filter((_, i) => i % every === 0).map((c, i) => `${i ? 'L' : 'M'} ${X(i * every).toFixed(1)} ${Y(c[4]).toFixed(1)}`).join(' ');
      body = (
        <>
          {grid}
          <path d={path} fill="none" stroke="var(--txt3)" strokeWidth="1" />
          {trades.map((t, i) => (
            <g key={t.openedAt} onClick={() => onSelect(i)} style={{ cursor: 'pointer' }}>
              <title>{`${t.direction === 'long' ? 'Long' : 'Short'} ${fmtTime(t.openedAt, true)}`}</title>
              <Marker x={xOf(t.openedAt)} y={Y(t.entry)} up={t.direction === 'long'} color={t.pnl > 0 ? 'var(--pos)' : 'var(--neg)'} />
            </g>
          ))}
        </>
      );
    }
  }
  return (
    <div ref={ref} style={{ width: '100%', height: '100%', overflow: 'hidden' }}>
      <svg width={w} height={h} role="img" aria-label="Backtest-Chart mit Einstiegen" style={{ display: 'block' }}>{body}</svg>
    </div>
  );
}
