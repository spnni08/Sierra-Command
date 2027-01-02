// Can the result of a backtest be trusted? Works on the run the worker
// returned, so it costs the worker nothing.
const SECTIONS = 4;
const RESAMPLES = 2000;

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);

// mulberry32. Fixed seed: the same run always shows the same range.
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 95% range of the average: redraw the trades with replacement, many times. */
export function meanRange(values) {
  if (values.length < 2) return null;
  const rnd = random(42);
  const means = Array.from({ length: RESAMPLES }, () => {
    let total = 0;
    for (let i = 0; i < values.length; i++) total += values[Math.floor(rnd() * values.length)];
    return total / values.length;
  }).sort((a, b) => a - b);
  return [means[Math.floor(RESAMPLES * 0.025)], means[Math.ceil(RESAMPLES * 0.975) - 1]];
}

function verdict({ count, min, gross, net, positiveSections }) {
  if (count < min) return 'too_few';
  if (net.range[0] > 0) return positiveSections > SECTIONS / 2 ? 'edge' : 'edge_uneven';
  if (net.range[1] >= 0) return 'unproven';
  return gross.range[0] > 0 ? 'costs_eat_edge' : 'loss';
}

/** `run`: the result of POST /backtest/run (worker/src/backtest/engine.js). */
export function checkBacktestRun({ trades, candles, options, minMeaningfulTrades }) {
  const riskUsd = (options.capital * options.risk_pct) / 100;
  const summarize = (rs) => ({ avgR: mean(rs), range: meanRange(rs) });
  const gross = summarize(trades.map((t) => t.r + t.costs / riskUsd));
  const net = summarize(trades.map((t) => t.r));

  const first = candles[0];
  const last = candles.at(-1);
  const width = (last[0] - first[0]) / SECTIONS;
  const sections = Array.from({ length: SECTIONS }, (_, i) => ({ start: first[0] + i * width, end: first[0] + (i + 1) * width, rs: [] }));
  for (const t of trades) {
    const i = Math.floor((t.openedAt - first[0]) / width);
    sections[Math.max(0, Math.min(SECTIONS - 1, i))].rs.push(t.r);
  }
  const positiveSections = sections.filter((s) => sum(s.rs) > 0).length;

  // Bought at the first candle's open, sold at the last close, at the rate the
  // trades paid on average per side: fee, slippage and the market's spread.
  const turnover = sum(trades.map((t) => (t.entry + t.exit) * t.volume));
  const perSide = turnover > 0 ? sum(trades.map((t) => t.costs)) / turnover : (options.fee_pct + options.slippage_pct) / 100;
  return {
    verdict: verdict({ count: trades.length, min: minMeaningfulTrades, gross, net, positiveSections }),
    gross,
    net,
    sections: sections.map(({ start, end, rs }) => ({ start, end, tradeCount: rs.length, totalR: rs.length ? sum(rs) : null })),
    positiveSections,
    strategyReturn: sum(trades.map((t) => t.pnl)) / options.capital,
    holdReturn: (last[4] * (1 - perSide)) / (first[1] * (1 + perSide)) - 1,
  };
}
