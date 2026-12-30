import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

// schema.sql runs before the workflow's ALTER TABLE step. An index there on a
// column that only the later step adds breaks every deploy on the live D1.
describe('schema.sql vs. worker-deploy.yml', () => {
  it('never indexes a column that only a later migration adds', () => {
    const workflow = read('../../.github/workflows/worker-deploy.yml');
    const migrated = [...workflow.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/g)].map((m) => `${m[1]}.${m[2]}`);
    expect(migrated).toContain('trades.position_group_id');

    const indexed = [...read('../schema.sql').matchAll(/CREATE INDEX IF NOT EXISTS \w+ ON (\w+)\(([^)]+)\)/g)]
      .flatMap((m) => m[2].split(',').map((c) => `${m[1]}.${c.trim()}`));
    expect(indexed.filter((c) => migrated.includes(c))).toEqual([]);
  });
});
