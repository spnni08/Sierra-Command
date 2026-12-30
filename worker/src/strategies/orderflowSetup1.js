// orderflow_setup1: Umkehr an robuster S&R-Zone mit Delta-Wechsel und Schluss
// über dem eigenen VPOC. Die vollständigen Regeln samt Startwerten stehen in
// backtest/orderflow/setup1.js, das Backtest-Ergebnis in docs/orderflow-setup1.md.
//
// Wie sc_keylevel_sweep ist diese Datei nur der Vertrag für den Webhook: Zone,
// Delta und VPOC berechnet der Absender, hier werden seine Ergebnisse als
// Faktoren protokolliert. Es gibt noch keinen Absender. Der Worker selbst kann
// kein Live-Delta holen, weil Binance Cloudflare-IPs blockiert.
//
// Der eingebaute Backtest (POST /backtest/run) meldet no_indicator_adapter:
// Delta und VPOC brauchen Trade-Daten, CoinGecko liefert nur Kurse. Getestet
// wird deshalb offline mit scripts/orderflow/.
import { evaluateFactors, isLong, isShort } from './shared.js';

export const key = 'orderflow_setup1';
export const label = 'Orderflow Setup 1';
export const assetClass = 'crypto';
export const requiredBacktestTimeframe = '5m';
export const exit = { mode: 'levels' };

const factors = [
  { name: 'zone_touched', fields: ['zone_touched'], check: (s) => !!s.zone_touched },
  { name: 'reversal_candle', fields: ['reversal_candle'], check: (s) => !!s.reversal_candle },
  { name: 'delta_flip', fields: ['delta_flip'], check: (s) => !!s.delta_flip },
  { name: 'close_beyond_vpoc', fields: ['close_beyond_vpoc'], check: (s) => !!s.close_beyond_vpoc },
  { name: 'direction_present', check: (s) => isLong(s) || isShort(s) },
];

export function evaluate(signal) {
  return evaluateFactors(signal, factors);
}
