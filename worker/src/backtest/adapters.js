// Per-strategy "indicator adapters": given a candle series and an index,
// build the `signal` object shape that strategy.evaluate() expects (the
// same shape a real webhook payload carries — see routes/webhook.js).
//
// Strategies WITHOUT an adapter (engine.js reports "no_indicator_adapter"):
//   - ict_mtf_discretionary: AI-derived factors can't be replayed on candles.
//   - orderflow_setup1: needs tick data; backtested offline instead (see
//     scripts/orderflow/ and docs/orderflow-setup1.md).
import { buildCryptoIctSmc } from './ictSmcAdapter.js';
import { buildIctSweepMss } from './ictSweepMssAdapter.js';

// Bars a strategy needs before its first signal can be trusted.
export const ADAPTER_WARMUP_BARS = {
  // crypto_ict_smc: swing confirmation needs swingRight(5) trailing bars, ATR(14)
  // needs ~3x its period (Wilder smoothing, see indicators.js's atr()) before its
  // first finite value — buffered above that minimum.
  crypto_ict_smc: 45,
  crypto_ict_smc_sl: 45,
  // ict_sweep_mss: swing confirmation needs swingRight(3, default) trailing
  // bars plus ATR(14) warmup — 45 mirrors crypto_ict_smc's own margin (its
  // swingRight is 5, wider than this strategy's default of 3, so 45 is even
  // more generous headroom here).
  ict_sweep_mss: 45,
  ict_sweep_mss_sl: 45,
};

// Strategies the backtest refuses outside these asset classes.
const ADAPTER_ASSET_CLASSES = {
  crypto_ict_smc: ['crypto'],
  crypto_ict_smc_sl: ['crypto'],
};

/** null when the strategy may run on `assetClass`, else { error, message }. */
export function checkAdapterConstraint(strategyId, assetClass) {
  const allowed = ADAPTER_ASSET_CLASSES[strategyId];
  if (!allowed || allowed.includes(assetClass)) return null;
  return { error: 'unsupported_asset_class', message: 'Diese Strategie gibt es nur für Krypto (BTC, ETH, SOL).' };
}

export const ADAPTERS = {
  crypto_ict_smc: buildCryptoIctSmc,
  crypto_ict_smc_sl: buildCryptoIctSmc,
  ict_sweep_mss: buildIctSweepMss,
  ict_sweep_mss_sl: buildIctSweepMss,
};

// Where an adapter differs from the strategy's TradingView script. Shown with
// every run. Backtest and forward test share the adapter, so these points
// apply to both alike.
const NO_SMT = 'Die SMT-Bestätigung des TradingView-Skripts fehlt, weil sie einen zweiten Markt braucht. Die Einstiege sind dadurch strenger.';
const ATR_TRAIL = 'Der Stop wird mit dem ATR nachgezogen, nicht am letzten Swing-Punkt.';
const HTF_BIAS = 'Der Trendfilter aus der höheren Zeiteinheit ist ausgeschaltet, wie in den Standardwerten.';
export const PARTIAL_ADAPTERS = {
  crypto_ict_smc: NO_SMT,
  crypto_ict_smc_sl: `${NO_SMT} ${ATR_TRAIL}`,
  ict_sweep_mss: HTF_BIAS,
  ict_sweep_mss_sl: HTF_BIAS,
};

export function getAdapter(strategyId) {
  return ADAPTERS[strategyId] ?? null;
}

/**
 * 'none' (no adapter -> no_indicator_adapter), 'partial' (runs, but with a
 * documented simplification — see PARTIAL_ADAPTERS) or 'full'. Single
 * source of truth for the status the UI mirrors (src/lib/backtestAdapters.js,
 * kept in sync by test/adapter-status-ui.test.js).
 */
export function getAdapterStatus(strategyId) {
  if (!ADAPTERS[strategyId]) return 'none';
  return PARTIAL_ADAPTERS[strategyId] ? 'partial' : 'full';
}
