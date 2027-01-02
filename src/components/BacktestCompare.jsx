import { useCallback } from 'react';
import { fetchStrategyDetail } from '../api/client';
import { useFetch } from '../api/useFetch';
import { fmtInt, fmtPct, fmtR } from '../lib/statsFormat';
import StatusPanel from '../api/StatusPanel';

// First day the forward tests traded on their own (see
// worker/src/forward/runForwardTests.js). Earlier demo trades came from
// TradingView alerts and don't follow the backtest's rules.
const FORWARD_START = '2027-01-02';
const FORWARD_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

const berlinDay = (ts) => new Date(ts).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

function summarize(trades) {
  const wins = trades.filter((t) => t.pnl > 0).length;
  const losses = trades.filter((t) => t.pnl < 0).length;
  const totalR = trades.reduce((sum, t) => sum + t.r, 0);
  return {
    tradeCount: trades.length,
    winRate: wins + losses ? wins / (wins + losses) : null,
    pnlTotalR: trades.length ? totalR : null,
    avgR: trades.length ? totalR / trades.length : null,
  };
}

// The same strategy and market, backtest next to forward test, over the days
// both cover. Only closed trades count, by the day they were closed.
export default function BacktestCompare({ run }) {
  const { strategy_id: strategyId, symbol } = run.run;
  const from = run.window.start > FORWARD_START ? run.window.start : FORWARD_START;
  const to = run.window.end;
  const comparable = FORWARD_SYMBOLS.includes(symbol) && to >= from;

  const load = useCallback(
    () => (comparable ? fetchStrategyDetail(strategyId, { source: 'demo', range: 'custom', from, to }) : Promise.resolve(null)),
    [comparable, strategyId, from, to]
  );
  const forwardQ = useFetch(load, [load]);

  if (!comparable) {
    return (
      <div style={{ padding: '8px 9px', fontSize: 10, color: 'var(--txt2)' }}>
        {FORWARD_SYMBOLS.includes(symbol)
          ? 'Kein Vergleich möglich: Der Forward-Test läuft erst seit dem 02.01.2027.'
          : 'Kein Vergleich möglich: Den Forward-Test gibt es nur für BTC, ETH und SOL.'}
      </div>
    );
  }

  const closed = run.trades.filter((t) => t.reason !== 'period_end');
  // The run ends at a UTC day, the forward figures at a Berlin one.
  const sameDays = closed.filter((t) => berlinDay(t.closedAt) >= from && berlinDay(t.closedAt) <= to);
  const asset = forwardQ.data?.byAsset?.find((a) => a.symbol === symbol);
  const columns = [
    ['Backtest gesamt', summarize(closed)],
    ['Backtest gleiche Tage', summarize(sameDays)],
    ['Forward-Test', asset ? { ...asset, avgR: asset.avgRealizedRR } : { tradeCount: 0, winRate: null, pnlTotalR: null, avgR: null }],
  ];
  const rows = [
    ['Trades', (s) => fmtInt(s.tradeCount)],
    ['Trefferquote', (s) => fmtPct(s.winRate)],
    ['Ergebnis', (s) => fmtR(s.pnlTotalR)],
    ['Ø pro Trade', (s) => fmtR(s.avgR)],
  ];
  const fewTrades = columns[2][1].tradeCount < run.minMeaningfulTrades;
  const otherCosts = run.options.fee_pct !== 0.1 || run.options.slippage_pct > 0;
  const day = (d) => d.split('-').reverse().join('.');
  const grid = { display: 'grid', gridTemplateColumns: '1fr repeat(3, 76px)', gap: 4, padding: '4px 9px', borderBottom: '1px solid var(--line)' };

  return (
    <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 10 }}>
      <StatusPanel loading={forwardQ.loading} error={forwardQ.error} onRetry={forwardQ.reload} />
      {!forwardQ.loading && !forwardQ.error && (
        <>
          <div style={{ ...grid, color: 'var(--txt2)' }}>
            <div />
            {columns.map(([label]) => <div key={label} style={{ textAlign: 'right' }}>{label}</div>)}
          </div>
          {rows.map(([label, value]) => (
            <div key={label} style={grid}>
              <div style={{ color: 'var(--txt2)' }}>{label}</div>
              {columns.map(([c, s]) => <div key={c} style={{ textAlign: 'right' }}>{value(s)}</div>)}
            </div>
          ))}
          <div style={{ padding: '6px 9px', color: 'var(--txt2)', lineHeight: 1.5, borderBottom: '1px solid var(--line)' }}>
            Gleiche Tage: {day(from)} bis {day(to)}. Der Forward-Test hält zusätzlich das Tageslimit und höchstens 5 offene Positionen ein.
            {fewTrades && ` Unter ${run.minMeaningfulTrades} Forward-Trades sagt der Vergleich noch wenig aus.`}
            {otherCosts && ' Dieser Backtest rechnet mit anderen Kosten als der Forward-Test.'}
          </div>
        </>
      )}
    </div>
  );
}
