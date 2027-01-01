// Avian assembled in one directory: the core, an embedded Registry, and
// local storage.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { AgentError, isTerminal } from '@utdk/agent';
import { createAvian, PROGRAM_NAME, type Avian } from './core.js';
import { openRegistry, outboundFor, type Registry } from './registry.js';
import { openSpend, type Spend, type SpendLimits } from './spend.js';
import { openStore, type Store } from './store.js';
import { openTriggers, type Triggers } from './triggers.js';
import type { OutboundOptions } from '@aprovan/registry-server';

export * from './core.js';
export * from './registry.js';
export * from './server.js';
export * from './spend.js';
export * from './triggers.js';

export interface Home {
  dir: string;
  avian: Avian;
  registry: Registry;
  spend: Spend;
  triggers: Triggers;
  store: Store;
  /** Names of the programs that can run. */
  programs(): string[];
  close(): Promise<void>;
}

export interface HomeOptions {
  dir: string;
  concurrency?: number;
  /** Days finished runs are kept. Default 30. */
  keepDays?: number;
  /** Private origins MCP servers may be reached at, such as http://workspace:8080. */
  privateOrigins?: string[];
  /** Daily limits on model calls. */
  spend?: SpendLimits;
  outbound?: OutboundOptions;
}

const SHIPPED = fileURLToPath(new URL('../programs', import.meta.url));
const hash = (s: string): string =>
  createHash('sha256').update(s).digest('hex');
const names = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.ts'))
        .map((f) => f.slice(0, -3))
        .filter((n) => PROGRAM_NAME.test(n))
    : [];

/** Holds the directory for this process until released. */
function hold(dir: string): () => void {
  const db = new DatabaseSync(join(dir, 'lock.db'));
  try {
    db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;');
  } catch {
    db.close();
    throw new AgentError(`Another Avian process is using ${dir}`, 409);
  }
  let open = true;
  return () => {
    if (open) db.close();
    open = false;
  };
}

/** Copies shipped programs in, and updates copies nobody changed. */
function seed(dir: string, store: Store): void {
  mkdirSync(dir, { recursive: true });
  for (const name of names(SHIPPED)) {
    const next = readFileSync(join(SHIPPED, `${name}.ts`), 'utf8');
    const file = join(dir, `${name}.ts`);
    const was = store.get<string>('seeded', name);
    const now = existsSync(file) ? hash(readFileSync(file, 'utf8')) : undefined;
    if (now !== undefined && (now !== was || now === hash(next))) continue;
    writeFileSync(file, next);
    store.put('seeded', name, hash(next));
  }
}

export async function openAvian(o: HomeOptions): Promise<Home> {
  const dir = resolve(o.dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const unlock = hold(dir);
  const store = openStore(join(dir, 'avian.db'));
  try {
    const programs = join(dir, 'files', 'programs');
    seed(programs, store);
    const outbound = o.outbound ?? (await outboundFor(o.privateOrigins ?? []));
    const spend = openSpend(store, o.spend);
    const registry = await openRegistry({
      dir,
      store,
      spend,
      ...(outbound ? { outbound } : {}),
    });
    const avian = createAvian({
      store,
      tools: registry.tools,
      always: ['llm'],
      byServer: true,
      ...(o.concurrency ? { concurrency: o.concurrency } : {}),
      program: async (name) => {
        for (const from of [programs, SHIPPED]) {
          const file = join(from, `${name}.ts`);
          if (existsSync(file)) return readFileSync(file, 'utf8');
        }
        return undefined;
      },
      ended: (run) => registry.release(run.id),
    });
    avian.prune(o.keepDays ?? 30);
    // A crash can leave lent access behind.
    for (const id of registry.holding()) {
      const run = await avian.get({ id });
      if (!run || isTerminal(run.status)) await registry.release(id);
    }
    const triggers = openTriggers(store, avian);
    return {
      dir,
      triggers,
      avian,
      registry,
      spend,
      store,
      programs: () =>
        [...new Set([...names(SHIPPED), ...names(programs)])].sort(),
      close: async () => {
        triggers.stop();
        await avian.close();
        await registry.close();
        store.close();
        unlock();
      },
    };
  } catch (e) {
    store.close();
    unlock();
    throw e;
  }
}
