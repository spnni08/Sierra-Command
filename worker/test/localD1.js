// The D1 calls this worker uses, on Node's built-in SQLite with the real
// schema.sql — for code whose SQL is worth running instead of faking.
import { readFileSync } from 'node:fs';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite'); // vite can't resolve this one as an import

export function createLocalD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const prepare = (sql, args = []) => ({
    bind: (...a) => prepare(sql, a),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => sqlite.prepare(sql).run(...args),
  });
  return {
    prepare: (sql) => prepare(sql),
    batch: (statements) => Promise.all(statements.map((s) => s.run())),
  };
}
