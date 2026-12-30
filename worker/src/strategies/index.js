// Strategy registry: maps every strategy id in use to its module. Each module
// reports AND-style factor telemetry — see shared.js for the evaluation
// helper and buildExit() for the fixed-vs-trailing exit bracket.
//
// The ten non-ICT WAVESCOUT strategies were removed on 2026-12-30. Their rows
// stay in D1's `strategies` table wherever old signals/trades point at them,
// so the trade history keeps its strategy names; the API only lists ids that
// are registered here (see isRegisteredStrategy below).
//
// A "(SL)" variant is NOT a separate signal detector: it reuses the base
// module's `evaluate()` (same entry logic) and only swaps the exit config
// from a fixed %SL/R-TP bracket to a trailing stop anchored per
// module.trailingStop.anchor (see buildExit in shared.js).
import { buildExit } from './shared.js';

import * as cryptoIctSmc from './cryptoIctSmc.js';
import * as ictSweepMss from './ictSweepMss.js';
import * as scKeylevelSweep from './scKeylevelSweep.js';
import * as ictMtfDiscretionary from './ictMtfDiscretionary.js';
import * as orderflowSetup1 from './orderflowSetup1.js';

// Strategies that get the generic fixed + "_sl" trailing pair.
export const BASE_STRATEGIES = [cryptoIctSmc];

/**
 * Builds the paired entries: `<key>` (fixed exit) and `<key>_sl`
 * (trailing exit, same evaluate()). Keys match the `strategies.id` values
 * seeded in worker/schema.sql.
 */
function buildRegistry() {
  const registry = {};
  for (const mod of BASE_STRATEGIES) {
    registry[mod.key] = {
      key: mod.key,
      label: mod.label,
      assetClass: mod.assetClass,
      cooldownMinutes: mod.cooldownMinutes ?? null,
      disableShorts: mod.disableShorts ?? false,
      evaluate: mod.evaluate,
      exit: buildExit(mod.exit, mod.trailingStop, 'fixed'),
    };
    registry[`${mod.key}_sl`] = {
      key: `${mod.key}_sl`,
      label: `${mod.label} (SL)`,
      assetClass: mod.assetClass,
      cooldownMinutes: mod.cooldownMinutes ?? null,
      disableShorts: mod.disableShorts ?? false,
      evaluate: mod.evaluate,
      exit: buildExit(mod.exit, mod.trailingStop, 'trailing'),
    };
  }
  return registry;
}

export const STRATEGY_REGISTRY = buildRegistry();

// ict_sweep_mss / ict_sweep_mss_sl — this doesn't fit buildRegistry()'s generic base+"_sl" fixed-%-vs-
// ATR-trailing pairing: both variants need structure-derived absolute
// entry/SL/TP levels straight off the adapter's signal (sweep-low-based SL,
// next-untouched-swing-high TP — not a %/ATR multiple), via engine.js's
// exit.mode:'levels'. The _sl variant layers breakeven-at-1R +
// trail-under-new-confirmed-swing-point management on top of those same
// initial levels (exit.mode:'levels_trailing') rather than swapping to a
// generic ATR trail — see ictSweepMssAdapter.js's trailAnchorAt and
// engine.js's exit.mode:'levels_trailing' block.
STRATEGY_REGISTRY.ict_sweep_mss = {
  key: 'ict_sweep_mss',
  label: ictSweepMss.label,
  assetClass: ictSweepMss.assetClass,
  cooldownMinutes: null,
  disableShorts: false,
  evaluate: ictSweepMss.evaluate,
  exit: { mode: 'levels' },
};
STRATEGY_REGISTRY.ict_sweep_mss_sl = {
  key: 'ict_sweep_mss_sl',
  label: `${ictSweepMss.label} (SL)`,
  assetClass: ictSweepMss.assetClass,
  cooldownMinutes: null,
  disableShorts: false,
  evaluate: ictSweepMss.evaluate,
  exit: { mode: 'levels_trailing' },
};

// sc_keylevel_sweep — session-key-level sweep -> CHoCH -> confluence-zone
// entry, exit.mode:'levels' like ict_sweep_mss (structure-derived SL/TP off
// the signal — see routes/webhook.js's computeBracket()), but with no
// "(SL)" trailing twin: the strategy's own spec (scKeylevelSweep.js) only
// describes a single fixed SL/TP scheme, not a trailing-management scheme,
// so only the base key is registered here.
STRATEGY_REGISTRY.sc_keylevel_sweep = {
  key: 'sc_keylevel_sweep',
  label: scKeylevelSweep.label,
  assetClass: scKeylevelSweep.assetClass,
  cooldownMinutes: null,
  disableShorts: false,
  evaluate: scKeylevelSweep.evaluate,
  exit: scKeylevelSweep.exit,
};

// ict_mtf_discretionary — AI-driven ICT Multi-Timeframe discretionary strategy.
// No "(SL)" trailing variant: exit is gegen_bos_ms_15m (counter-structure signal),
// not a fixed bracket or trailing stop. SL is AI-derived (behind FVG zone).
// Registered directly (not via buildRegistry) because it has a unique AI-pipeline
// flow distinct from every other strategy here — see routes/webhook.js's
// handleIctMtfDiscretionary and ai/ictMtfPipeline.js.
STRATEGY_REGISTRY.ict_mtf_discretionary = {
  key: ictMtfDiscretionary.key,
  label: ictMtfDiscretionary.label,
  assetClass: ictMtfDiscretionary.assetClass,
  cooldownMinutes: null,
  disableShorts: false,
  evaluate: ictMtfDiscretionary.evaluate,
  exit: ictMtfDiscretionary.exit,
};

// orderflow_setup1: Stop und Ziel kommen wie bei sc_keylevel_sweep als feste
// Kurse aus dem Signal, deshalb ohne "(SL)"-Zwilling.
STRATEGY_REGISTRY.orderflow_setup1 = {
  key: orderflowSetup1.key,
  label: orderflowSetup1.label,
  assetClass: orderflowSetup1.assetClass,
  cooldownMinutes: null,
  disableShorts: false,
  evaluate: orderflowSetup1.evaluate,
  exit: orderflowSetup1.exit,
};

export function getStrategy(strategyKey) {
  return STRATEGY_REGISTRY[strategyKey] ?? null;
}

/**
 * False for rows that only exist in D1 for the trade history of a removed
 * strategy — list endpoints use this so those never show up as selectable.
 */
export function isRegisteredStrategy(strategyKey) {
  return Object.hasOwn(STRATEGY_REGISTRY, strategyKey);
}

/**
 * Evaluates a raw signal payload against a registered strategy (base or
 * "(SL)" variant) and returns the informational {legacyPassed, matched,
 * failed, missing} factor telemetry plus the resolved exit config for that
 * variant — see strategies/shared.js's header comment: this no longer gates
 * whether a trade opens (routes/webhook.js's checkStructuralValidity +
 * risk/riskEngine.js do that now), only records what Pine's own factors
 * would have said under the pre-2026-09-25 hard-AND model.
 */
export function evaluateSignal(strategyKey, signal) {
  const strategy = getStrategy(strategyKey);
  if (!strategy) {
    return { legacyPassed: false, matched: [], failed: [], missing: [], error: 'unknown_strategy', strategyKey };
  }
  const result = strategy.evaluate(signal);
  return { ...result, strategyKey, exit: strategy.exit };
}
