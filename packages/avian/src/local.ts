// Aprovan's local runtimes, offered to Registry as host implementations:
// files, storage, a light shell, and deterministic rules.
import { mkdirSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import {
  createBashkitClient,
  createLocalDirectoryBackend,
  createNativeKeyValue,
  createNativeVfs,
  dispatchNativeOp,
  type NativeKeyValueBackend,
} from '@aprovan/native';
import {
  connectWorker,
  createWorker,
  ENGINE,
  isSandboxError,
} from '@aprovan/rules-sandbox/host';
import { RulesError, validateRulesArgs, type RulesRunArgs } from '@utdk/rules';
import type { HostImplementation } from '@aprovan/registry-server/connections';
import type { Store } from './store.js';

const failure = (message: string, status: number): Error =>
  Object.assign(new Error(message), { status });

type Entry = { value: unknown; updatedAt: string; expiresAt?: string };

/** Program storage in the same file, under a scope of its own. */
function keyValues(store: Store): NativeKeyValueBackend {
  const read = (key: string): Entry | undefined => {
    const e = store.get<Entry>('kv', key);
    if (e?.expiresAt && Date.parse(e.expiresAt) <= Date.now()) {
      store.drop('kv', key);
      return undefined;
    }
    return e;
  };
  return {
    supportsTtl: true,
    get: async (key) => read(key),
    set: async (key, value, ttl) => {
      const at = Date.now();
      const entry: Entry = {
        value,
        updatedAt: new Date(at).toISOString(),
        ...(ttl ? { expiresAt: new Date(at + ttl * 1000).toISOString() } : {}),
      };
      store.put('kv', key, entry);
      return entry;
    },
    delete: async (key) => read(key) !== undefined && store.drop('kv', key),
    list: async ({ prefix = '', cursor, limit }) => {
      const keys: { key: string; updatedAt: string; expiresAt?: string }[] = [];
      for (const key of store.keys('kv', prefix)) {
        if (cursor !== undefined && key <= cursor) continue;
        const e = read(key);
        if (!e) continue;
        if (keys.length === limit) return { keys, cursor: keys.at(-1)!.key };
        const { value: _v, ...rest } = e;
        keys.push({ key, ...rest });
      }
      return { keys };
    },
  };
}

const MAX_SHELLS = 8;

/** Shell sessions that belong to one run and end with it. */
function shells() {
  const client = createBashkitClient();
  const owners = new Map<string, string>();
  const end = async (id: string): Promise<void> => {
    owners.delete(id);
    await (await client).destroy({ id }).catch(() => undefined);
  };
  return {
    call: async (who: string, op: string, args: Record<string, unknown>) => {
      const c = (await client) as unknown as Record<
        string,
        (a: unknown) => Promise<any>
      >;
      const mine = [...owners].filter(([, w]) => w === who).map(([id]) => id);
      if (op === 'create') {
        if (mine.length >= MAX_SHELLS) await end(mine[0]!);
        const made = await c.create!(args);
        owners.set(made.id, who);
        return made;
      }
      if (op === 'list')
        return ((await c.list!({})) as { id: string }[]).filter((s) =>
          mine.includes(s.id),
        );
      if (!Object.hasOwn(c, op) || typeof c[op] !== 'function')
        throw failure(`sandbox has no ${op}`, 404);
      const id = String(args.id ?? '');
      if (owners.get(id) !== who)
        throw failure(
          'No such sandbox in this run. Sandboxes end with their run and when Avian restarts, so create another.',
          404,
        );
      if (op === 'destroy') owners.delete(id);
      return (await c[op]!(args)) ?? null;
    },
    release: async (who: string) => {
      for (const [id, w] of owners) if (w === who) await end(id);
    },
  };
}

export function localRuntimes(o: { files: string; store: Store }): {
  implementations: HostImplementation[];
  release(caller: string): Promise<void>;
  close(): void;
} {
  mkdirSync(o.files, { recursive: true });
  const native = {
    keyvalue: createNativeKeyValue({ backend: keyValues(o.store) }),
    vfs: createNativeVfs({
      backend: createLocalDirectoryBackend({ root: o.files }),
    }),
  };
  const shell = shells();
  const rules = createWorker(() =>
    connectWorker(
      new Worker(new URL('./rules-worker.js', import.meta.url), {
        resourceLimits: { maxOldGenerationSizeMb: 128 },
      }),
    ),
  );
  return {
    implementations: [
      ...(['keyvalue', 'vfs'] as const).map(
        (id): HostImplementation => ({
          interface: id,
          provider: 'aprovan',
          call: async (_c, op, args) =>
            (await dispatchNativeOp(id, op, args, native)) ?? null,
        }),
      ),
      {
        interface: 'sandbox',
        provider: 'bashkit',
        call: (c, op, args) => shell.call(c.userId, op, args),
      },
      {
        interface: 'rules',
        provider: 'aprovan',
        call: async (_c, op, args) => {
          if (op !== 'run') throw new RulesError(`rules has no ${op}`, 404);
          const a = args as unknown as RulesRunArgs;
          validateRulesArgs(a);
          try {
            const result = await rules.run(a.program, a.args ?? []);
            return { result: result ?? null, engine: ENGINE };
          } catch (e) {
            if (!isSandboxError(e)) throw e;
            const status =
              e.kind === 'busy' ? 503 : e.kind === 'engine' ? 500 : 422;
            throw new RulesError(`${e.kind}: ${e.message}`, status);
          }
        },
      },
    ],
    release: shell.release,
    close: () => rules.close(),
  };
}
