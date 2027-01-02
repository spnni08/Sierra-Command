import { createContext, useCallback, useContext, useMemo } from 'react';
import { fetchRiskSettings, fetchTrades } from '../api/client';
import { useFetch } from '../api/useFetch';
import { useLiveTradePnl } from '../api/useLiveTradePnl';
import { fmtUsd, livePriceWarning } from '../lib/pnlFormat';
import { openRisk } from '../lib/openRisk';

const AccountContext = createContext(null);

const fmt = (v, dec) => v.toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });

// Demo account, floating result and open risk, loaded once for the footer and
// the dashboard. There is no real account balance: the demo account is the
// fixed amount position sizes are computed on, it does not grow with results.
export function AccountProvider({ children }) {
  const loadOpen = useCallback(() => fetchTrades('open'), []);
  const openQ = useFetch(loadOpen, [loadOpen], { pollMs: 20_000 });
  const riskQ = useFetch(fetchRiskSettings, [], { pollMs: 60_000 });
  const trades = useMemo(() => (Array.isArray(openQ.data) ? openQ.data : []), [openQ.data]);
  const live = [...useLiveTradePnl(trades).values()];

  // Shown instead of a value that is not there (yet).
  const missing = (q) => (q.error ? 'nicht abrufbar' : 'lädt…');
  // After a failed refresh the old data would look current.
  const loaded = openQ.data && !openQ.error;
  const limits = riskQ.data;
  const risk = openRisk(trades);
  const known = live.filter((p) => p.pnl !== null);
  const floating = known.reduce((sum, p) => sum + p.pnl, 0);

  const value = {
    limits,
    demoAccount: limits?.demoAccountUsd ? `${fmt(limits.demoAccountUsd, 0)} $` : missing(riskQ),
    openCount: loaded ? trades.length : null,
    positions: !loaded ? missing(openQ)
      : limits ? `${risk.positions} von max. ${limits.maxOpenPositions}` : String(risk.positions),
    floating: !loaded ? { text: missing(openQ) }
      : trades.length === 0 ? { text: 'keine offenen Trades' }
      : known.length === 0 ? { text: live.some((p) => p.loading) ? 'lädt…' : 'kein Kurs' }
      : { text: fmtUsd(floating), color: floating < 0 ? 'var(--neg)' : floating > 0 ? 'var(--pos)' : undefined, warning: livePriceWarning(live) },
    // Percent of the demo account, like every limit in Auto-Trade.
    openRisk: !loaded ? missing(openQ)
      : !limits?.demoAccountUsd ? missing(riskQ)
      : `${fmt((risk.usd / limits.demoAccountUsd) * 100, 2)} %`,
    openRiskNote: !loaded ? ''
      : trades.length === 0 ? 'Keine offenen Trades'
      : `${fmt(risk.usd, 2)} $ Verlust, wenn alle Stops greifen${risk.withoutStop ? `, ohne ${risk.withoutStop} Trade${risk.withoutStop === 1 ? '' : 's'} ohne Stop` : ''}`,
  };

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount() {
  return useContext(AccountContext);
}
