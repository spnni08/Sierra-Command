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

// Per-strategy warmup override for engine.js's default WARMUP_BARS=200,
// which the short real-candle series from CoinGecko's /ohlc could never
// clear. Buffered above each strategy's actual minimum.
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

// Informational only (see candles.js's OHLC_DAYS_BUCKETS/pickOhlcDaysBucket
// for the actual mechanism this describes) — not enforced by the engine or
// read by the frontend.
export const ADAPTER_METADATA = {
  crypto_ict_smc: { maxWindowDays: 30, note: 'real 15m exchange candles; locked above 30 days, where CoinGecko /ohlc only has 4-day bars (see ADAPTER_CONSTRAINTS).' },
  crypto_ict_smc_sl: { maxWindowDays: 30, note: 'locked above 30 days (see crypto_ict_smc). Trailing exit is the generic ATR trail, not the swing-point anchor.' },
  ict_sweep_mss: { maxWindowDays: 365, note: 'real 15m candles: exchange data for crypto up to 30 days (longer windows: CoinGecko 4-day bars), Twelve Data for EURUSD/SPX500/NAS100.' },
  ict_sweep_mss_sl: { maxWindowDays: 365, note: 'real 15m candles: exchange data for crypto up to 30 days (longer windows: CoinGecko 4-day bars), Twelve Data for EURUSD/SPX500/NAS100.' },
};

// Hard limits for strategies whose rules only make sense on certain candle
// resolutions / asset classes. engine.js refuses a run outside them instead
// of producing numbers that look real but test a different strategy (no
// interpolation, no resampling to fake a finer series).
//   timeframes: candle intervals fetchHistoricalCandles may return
//     ('15m' exchange candles; '30m' | '4h' | '4d' for CoinGecko /ohlc — see candles.js).
//   assetClasses: assetClassFor() values the strategy may run on.
const ICT_SMC_CONSTRAINT = {
  assetClasses: ['crypto'],
  timeframes: ['15m', '30m', '4h'],
  reason:
    'ICT/SMC swing structure (5-left/5-right fractals, 20-bar retest window) is an intraday concept. Real 15m candles are only loaded for windows up to 30 days; every longer window (31-365 days) comes from CoinGecko as 4-DAY bars, where one swing spans 44 days and ATR(14) needs 56 days — that would test a different strategy, so those windows are locked. Pick a window of 30 days or less.',
};
export const ADAPTER_CONSTRAINTS = {
  crypto_ict_smc: ICT_SMC_CONSTRAINT,
  crypto_ict_smc_sl: ICT_SMC_CONSTRAINT,
};

/**
 * Returns null when (assetClass, timeframe) is allowed for the strategy,
 * else { error, message } for engine.js to return. `timeframe` may be null
 * when not yet known (pre-fetch check on asset class only).
 */
export function checkAdapterConstraint(strategyId, assetClass, timeframe) {
  const c = ADAPTER_CONSTRAINTS[strategyId];
  if (!c) return null;
  if (c.assetClasses && !c.assetClasses.includes(assetClass)) {
    return {
      error: 'unsupported_asset_class',
      message: `${strategyId} is only backtestable on ${c.assetClasses.join('/')} symbols — the Pine strategy is crypto-only and this worker has no ICT-faithful forex/index feed for it.`,
    };
  }
  if (timeframe && c.timeframes && !c.timeframes.includes(timeframe)) {
    return { error: 'resolution_too_coarse', message: `Candle resolution ${timeframe} is not allowed: ${c.reason}`, timeframe };
  }
  return null;
}

export const ADAPTERS = {
  crypto_ict_smc: buildCryptoIctSmc,
  crypto_ict_smc_sl: buildCryptoIctSmc,
  ict_sweep_mss: buildIctSweepMss,
  ict_sweep_mss_sl: buildIctSweepMss,
};

// Strategies whose adapter above is a documented simplification rather than
// a faithful reproduction of the Pine-side trigger — surfaced in the
// backtest response (see engine.js) so results aren't mistaken for
// full-fidelity ones.
const ICT_SMC_CAVEAT =
  'Entry rules ported 1:1 from crypto_ict_smc.pine (swing 5/5, BOS/CHoCH on close, FVG >=0.3xATR, order block 1.5xATR, 20-bar BOS->zone retest, >=2 confirmations). Simplifications: (1) the SMT-divergence confirmation needs a second aligned symbol and is not available, so every entry needs BOS/CHoCH AND an order-block hit — stricter than live, expect fewer trades; (2) runs on the live timeframe 15m (Coinbase BTC/ETH/SOL vs. USD, windows up to 30 days); only if that source fails does it fall back to coarser CoinGecko 4h bars, see the candle size of the run; (3) crypto symbols only. Liquidity sweep / equilibrium / HTF zone type are payload telemetry in Pine and not entry gates, so they are not part of the backtest. ATR uses this engine\'s Wilder seed (one bar later than TradingView\'s) and pivot ties are strict (equal highs/lows are no swing).';
const ICT_SMC_SL_CAVEAT =
  ICT_SMC_CAVEAT +
  ' TRAILING SL NOT FAITHFUL: the strategy declares a swing-point anchor (last HL/LH), but the engine\'s trailing mode only ratchets a generic ATR(14)x1.5 stop from the close and never reads the anchor — so this (SL) variant tests the entry rules with a different exit than the one intended. Do not read its result as the final ICT/SMC (SL) performance.';
const ICT_SWEEP_MSS_CAVEAT =
  'Crypto runs on real 15m candles (Coinbase, vs. USD) for windows up to 30 days; only if that source fails does it fall back to CoinGecko\'s coarser 4h bars, see the candle size of the run. Longer windows use 4-day bars and say little about this 15m strategy. EURUSD, SPX500 and NAS100 run on Twelve Data 15m candles. The optional HTF bias filter (default OFF) is a same-series in-memory resample, not a second live 4h feed — see ictSweepMssAdapter.js\'s computeHtfBiasAt.';
export const PARTIAL_ADAPTERS = {
  crypto_ict_smc: ICT_SMC_CAVEAT,
  crypto_ict_smc_sl: ICT_SMC_SL_CAVEAT,
  ict_sweep_mss: ICT_SWEEP_MSS_CAVEAT,
  ict_sweep_mss_sl: ICT_SWEEP_MSS_CAVEAT,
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
