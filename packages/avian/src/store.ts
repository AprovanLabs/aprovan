// Avian's own records: runs, journals, and settings. Programs can't reach
// them except through the `keyvalue` binding.
import { DatabaseSync } from 'node:sqlite';

/** JSON values grouped by scope. */
export interface Store {
  get<T>(scope: string, key: string): T | undefined;
  put(scope: string, key: string, value: unknown): void;
  drop(scope: string, key: string): boolean;
  /** Keys in ascending order. */
  keys(scope: string, prefix?: string): string[];
  /** Applies every change in `work`, or none. */
  together<T>(work: () => T): T;
  close(): void;
}

/** Opens a store in one SQLite file, or in memory without a file. */
export function openStore(file = ':memory:'): Store {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS kv (
      scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY (scope, key)
    ) WITHOUT ROWID;`);
  const get = db.prepare('SELECT value FROM kv WHERE scope=? AND key=?');
  const put = db.prepare('INSERT OR REPLACE INTO kv VALUES (?,?,?)');
  const drop = db.prepare('DELETE FROM kv WHERE scope=? AND key=?');
  const keys = db.prepare(
    'SELECT key FROM kv WHERE scope=? AND key>=? AND substr(key,1,?)=? ORDER BY key',
  );
  let depth = 0;
  let open = true;
  return {
    get: <T>(scope: string, key: string) => {
      const row = get.get(scope, key) as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as T) : undefined;
    },
    put: (scope, key, value) =>
      void put.run(scope, key, JSON.stringify(value ?? null)),
    drop: (scope, key) => Number(drop.run(scope, key).changes) > 0,
    keys: (scope, prefix = '') =>
      (
        keys.all(scope, prefix, [...prefix].length, prefix) as {
          key: string;
        }[]
      ).map((r) => r.key),
    together: <T>(work: () => T): T => {
      if (depth) return work();
      db.exec('BEGIN IMMEDIATE');
      depth++;
      try {
        const out = work();
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        depth--;
      }
    },
    close: () => {
      if (open) db.close();
      open = false;
    },
  };
}
