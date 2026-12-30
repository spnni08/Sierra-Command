import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleApiRoute } from '../src/routes/api.js';
import { STRATEGY_REGISTRY } from '../src/strategies/index.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

function seededIds(table) {
  const start = schema.indexOf(`INSERT OR IGNORE INTO ${table} (`);
  const block = schema.slice(start, schema.indexOf(');\n', start));
  return [...block.matchAll(/^  \('(\w+)',/gm)].map((m) => m[1]).sort();
}

function dbReturning(results) {
  return { prepare: () => ({ bind() { return this; }, all: async () => ({ results }) }) };
}

async function list(path, results) {
  const url = new URL(`https://worker.test/api${path}`);
  const res = await handleApiRoute(new Request(url), url, { DB: dbReturning(results) });
  return (await res.json()).data;
}

describe('strategy set', () => {
  it('schema.sql seeds exactly the registered strategies', () => {
    const registered = Object.keys(STRATEGY_REGISTRY).sort();
    expect(seededIds('strategies')).toEqual(registered);
    expect(seededIds('strategy_settings')).toEqual(registered);
  });

  it('hides rows of removed strategies that stay in D1 for the trade history', async () => {
    const strategies = await list('/strategies', [{ id: 'crypto_baseline' }, { id: 'sc_keylevel_sweep' }, { id: 'crypto_ict_smc' }]);
    expect(strategies.map((s) => s.id)).toEqual(['crypto_ict_smc']);

    const runs = await list('/backtest-runs', [{ strategy_id: 'crypto_baseline' }, { strategy_id: 'ict_sweep_mss' }]);
    expect(runs.map((r) => r.strategy_id)).toEqual(['ict_sweep_mss']);
  });
});
