// Backtest adapter status per strategy id, mirrored by hand from
// worker/src/backtest/adapters.js (there is no API endpoint exposing it).
// worker/test/adapter-status-ui.test.js fails when this drifts from the
// worker's ADAPTERS / getAdapterStatus(), so edit both together.
//   'full'    — adapter reproduces the strategy's rules
//   'partial' — runs, but with a documented simplification (the run
//               response's partialAdapter text says which)
// Strategies absent here have no adapter (worker: no_indicator_adapter).
export const BACKTEST_ADAPTER_STATUS = {
  crypto_ict_smc: 'partial', // 4h at best (not the live 15m), no SMT leg, windows > 30 days locked
  crypto_ict_smc_sl: 'partial', // + generic ATR trailing exit instead of the swing-point anchor
  ict_sweep_mss: 'partial',
  ict_sweep_mss_sl: 'partial',
};
