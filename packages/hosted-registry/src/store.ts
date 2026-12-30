// Accounts, sessions, MCP tokens, and daily usage. Credentials and grants
// live in Registry's own database.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Identity, SessionStore } from '@aprovan/session';

export const tenantOf = (sub: string): string => `user:${sub}`;
const hash = (s: string): string =>
  createHash('sha256').update(s).digest('hex');
const today = (now = Date.now()): string =>
  new Date(now).toISOString().slice(0, 10);

export interface Account {
  sub: string;
  email: string;
  created: number;
  seen: number;
  disabled: boolean;
  requested?: number;
  note?: string;
}

export interface Token {
  id: string;
  sub: string;
  name: string;
  created: number;
  expires: number;
  used?: number;
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const account = (r: Row): Account => ({
  sub: r.sub,
  email: r.email,
  created: r.created,
  seen: r.seen,
  disabled: Boolean(r.disabled),
  ...(r.requested ? { requested: r.requested, note: r.note ?? '' } : {}),
});
const token = (r: Row): Token => ({
  id: r.id,
  sub: r.sub,
  name: r.name,
  created: r.created,
  expires: r.expires,
  ...(r.used ? { used: r.used } : {}),
});

export class Store {
  private db: DatabaseSync;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, 'host.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS accounts (sub TEXT PRIMARY KEY, email TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, requested INTEGER, note TEXT);
      CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, sub TEXT NOT NULL, until INTEGER NOT NULL, identity TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tokens (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, sub TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER);
      CREATE INDEX IF NOT EXISTS tokens_sub ON tokens(sub);
      CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, tenant TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY (day, tenant));
    `);
  }

  private one(sql: string, ...a: (string | number)[]): Row | undefined {
    return this.db.prepare(sql).get(...a) as Row | undefined;
  }
  private all(sql: string, ...a: (string | number)[]): Row[] {
    return this.db.prepare(sql).all(...a) as Row[];
  }
  private run(sql: string, ...a: (string | number | null)[]): number {
    return Number(this.db.prepare(sql).run(...a).changes);
  }

  readonly sessions: SessionStore = {
    get: (key) => {
      const r = this.one('SELECT * FROM sessions WHERE key = ?', key);
      return r && { until: r.until, identity: JSON.parse(r.identity) };
    },
    put: (key, s) => {
      this.seen(s.identity);
      this.run('DELETE FROM sessions WHERE until < ?', Date.now());
      // At most ten browsers per account.
      this.run(
        'DELETE FROM sessions WHERE sub = ? AND key NOT IN (SELECT key FROM sessions WHERE sub = ? ORDER BY until DESC LIMIT 9)',
        s.identity.sub,
        s.identity.sub,
      );
      this.run(
        'INSERT INTO sessions VALUES (?, ?, ?, ?)',
        key,
        s.identity.sub,
        s.until,
        JSON.stringify(s.identity),
      );
    },
    delete: (key) => void this.run('DELETE FROM sessions WHERE key = ?', key),
  };

  private seen(who: Identity): void {
    const now = Date.now();
    this.run(
      'INSERT INTO accounts (sub, email, created, seen) VALUES (?, ?, ?, ?) ON CONFLICT(sub) DO UPDATE SET email = excluded.email, seen = excluded.seen',
      who.sub,
      who.email,
      now,
      now,
    );
  }

  account(sub: string): Account | undefined {
    const r = this.one('SELECT * FROM accounts WHERE sub = ?', sub);
    return r && account(r);
  }
  accounts(): Account[] {
    return this.all('SELECT * FROM accounts ORDER BY created').map(account);
  }
  find(who: string): Account | undefined {
    const r = this.one(
      'SELECT * FROM accounts WHERE sub = ? OR email = ?',
      who,
      who.toLowerCase(),
    );
    return r && account(r);
  }
  disabled(sub: string): boolean {
    return Boolean(
      this.one('SELECT disabled FROM accounts WHERE sub = ?', sub)?.disabled,
    );
  }
  disable(sub: string, off: boolean): void {
    this.run(
      'UPDATE accounts SET disabled = ? WHERE sub = ?',
      off ? 1 : 0,
      sub,
    );
    if (off) {
      this.run('DELETE FROM sessions WHERE sub = ?', sub);
      this.run('DELETE FROM tokens WHERE sub = ?', sub);
    }
  }
  request(sub: string, note: string): void {
    this.run(
      'UPDATE accounts SET requested = COALESCE(requested, ?), note = ? WHERE sub = ?',
      Date.now(),
      note,
      sub,
    );
  }
  forget(sub: string): void {
    this.run('DELETE FROM sessions WHERE sub = ?', sub);
    this.run('DELETE FROM tokens WHERE sub = ?', sub);
    this.run('DELETE FROM accounts WHERE sub = ? AND disabled = 0', sub);
    // Today's usage stays, so deleting data doesn't reset the quota.
  }

  tokens(sub: string): Token[] {
    return this.all(
      'SELECT * FROM tokens WHERE sub = ? AND expires > ? ORDER BY created',
      sub,
      Date.now(),
    ).map(token);
  }
  mint(
    sub: string,
    name: string,
    life: number,
  ): { token: Token; secret: string } {
    const secret = `apr_${randomBytes(32).toString('base64url')}`;
    const now = Date.now();
    const t: Token = {
      id: randomBytes(12).toString('base64url'),
      sub,
      name,
      created: now,
      expires: now + life,
    };
    this.run(
      'INSERT INTO tokens (id, hash, sub, name, created, expires) VALUES (?, ?, ?, ?, ?, ?)',
      t.id,
      hash(secret),
      sub,
      name,
      t.created,
      t.expires,
    );
    return { token: t, secret };
  }
  holder(secret: string): Token | undefined {
    const now = Date.now();
    const r = this.one(
      'SELECT * FROM tokens WHERE hash = ? AND expires > ?',
      hash(secret),
      now,
    );
    if (!r || this.disabled(r.sub)) return undefined;
    if (!r.used || now - r.used > 60_000)
      this.run('UPDATE tokens SET used = ? WHERE id = ?', now, r.id);
    return token(r);
  }
  revoke(sub: string, id: string): boolean {
    return this.run('DELETE FROM tokens WHERE sub = ? AND id = ?', sub, id) > 0;
  }
  expiredTokens(): Token[] {
    return this.all('SELECT * FROM tokens WHERE expires <= ?', Date.now()).map(
      token,
    );
  }

  used(tenant: string): number {
    return (
      this.one(
        'SELECT calls FROM usage WHERE day = ? AND tenant = ?',
        today(),
        tenant,
      )?.calls ?? 0
    );
  }
  usedByAll(): number {
    return this.one(
      'SELECT COALESCE(SUM(calls), 0) AS n FROM usage WHERE day = ?',
      today(),
    )!.n;
  }
  count(tenant: string): void {
    this.run(
      'INSERT INTO usage VALUES (?, ?, 1) ON CONFLICT(day, tenant) DO UPDATE SET calls = calls + 1',
      today(),
      tenant,
    );
  }
  prune(): void {
    this.run(
      'DELETE FROM usage WHERE day < ?',
      today(Date.now() - 30 * 86_400_000),
    );
    this.run('DELETE FROM sessions WHERE until < ?', Date.now());
  }
  close(): void {
    this.db.close();
  }
}
