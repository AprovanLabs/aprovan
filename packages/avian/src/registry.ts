// Registry embedded in Avian. Models, services, MCP servers, and the local
// runtimes all sit behind its one Dispatcher, which decides access.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  wirePlatformOAuthAtStartup,
  type OutboundOptions,
} from '@aprovan/registry-server';
import {
  openConnections,
  type Access,
  type Caller,
  type ChargeHook,
  type Connection,
  type TenantConnections,
} from '@aprovan/registry-server/connections';
import { AgentError } from '@utdk/agent';
import { listChatProviders } from '@utdk/llm/providers';
import { localRuntimes } from './local.js';
import type { Args, Tools } from './core.js';
import type { Store } from './store.js';
import type { ToolDescriptor } from '@utdk/protocol';

export type { Access, Connection };

export interface ConnectInput {
  provider: string;
  token?: string;
  fields?: Record<string, string>;
  hostParams?: Record<string, string>;
  access?: Access;
  /** Bind through an interface. Model providers bind to `llm`. */
  interface?: string;
  name?: string;
  options?: Args;
}

export interface ServerInput {
  name: string;
  url: string;
  token?: string;
  access?: Access;
}

export interface Registry {
  tools: Tools;
  /** The connections API, for hosts that manage grants themselves. */
  connections: TenantConnections;
  list(): Promise<Connection[]>;
  /** Adds a connection, replacing one of the same name. */
  connect(input: ConnectInput): Promise<Connection>;
  connectServer(input: ServerInput): Promise<Connection>;
  disconnect(ref: string): Promise<Connection>;
  /** Ends what one run held. */
  release(run: string): Promise<void>;
  close(): Promise<void>;
}

/** Model providers Registry can bind to `llm`. */
export const modelProviders = (): string[] =>
  listChatProviders()
    .filter((p) => !p.credentialless && !p.availabilityProbe)
    .map((p) => p.id);

/** Reads a secret kept in `file`, making one the first time. */
export function secretIn(file: string): string {
  if (!existsSync(file))
    writeFileSync(file, randomBytes(32).toString('base64url'), {
      mode: 0o600,
      flag: 'wx',
    });
  return readFileSync(file, 'utf8').trim();
}

const caller = (run: string): Caller => ({ id: `run:${run}`, member: true });

export async function openRegistry(o: {
  dir: string;
  store: Store;
  outbound?: OutboundOptions;
  charge?: ChargeHook;
}): Promise<Registry> {
  // Registry reads its encryption key from the environment, once per process.
  if (!process.env.CREDENTIALS_KMS_KEY_ID)
    process.env.CREDENTIALS_CIPHER_SECRET ||= secretIn(join(o.dir, 'secret'));
  // Avian brings no shared OAuth apps, so their absence needs no notice.
  await wirePlatformOAuthAtStartup({ log: () => undefined });

  const local = localRuntimes({ files: join(o.dir, 'files'), store: o.store });
  const registry = await openConnections({
    dir: join(o.dir, 'registry'),
    hostImplementations: local.implementations,
    host: {
      name: 'Avian',
      // The operator of this install is the one connecting services.
      offers: () => true,
      policy: () => ({
        limits: { rps: 20, burst: 100, budget: 50_000 },
        maxConnections: 200,
        maxResultBytes: 2_000_000,
        editableLimits: true,
        servers: true,
        advanced: true,
      }),
      ...(o.charge ? { charge: o.charge } : {}),
      message: (reason, { namespace }) =>
        reason === 'not_connected' && namespace === 'llm'
          ? `No model is connected. Run: AVIAN_KEY=... avian connect ${modelProviders()[0]}`
          : undefined,
    },
    ...(o.outbound ? { outbound: o.outbound } : {}),
  });
  const t = registry.tenant('avian');
  const builtIn = new Set<string>();
  for (const h of local.implementations)
    builtIn.add(
      (
        await t.bind({
          interface: h.interface,
          provider: h.provider,
          limits: { rps: 200, burst: 1000, budget: 1_000_000 },
        })
      ).id,
    );

  const find = async (ref: string): Promise<Connection> => {
    const all = await t.list();
    const hits = all.filter(
      (c) =>
        c.id === ref ||
        c.namespace === ref ||
        c.provider === ref ||
        `${c.namespace}:${c.name}` === ref ||
        c.namespace === `mcp/${ref}`,
    );
    if (hits.length > 1)
      throw new AgentError(
        `${ref} names several connections: ${hits.map((c) => `${c.namespace}:${c.name}`).join(', ')}`,
        409,
      );
    if (!hits[0]) throw new AgentError(`No connection ${ref}`, 404);
    return hits[0];
  };

  return {
    connections: t,
    tools: {
      list: async (run) => {
        const who = caller(run);
        const { connections } = await t.reachable(who);
        const out: ToolDescriptor[] = [];
        for (const ns of new Set(connections.map((c) => c.namespace)))
          out.push(...(await t.tools(ns, who).catch(() => [])));
        return out;
      },
      call: async (ns, op, args, c) =>
        (
          await t.call(caller(c.run), ns, op, args, {
            signal: c.signal,
            idempotencyKey: c.key,
            ...(c.profile ? { profile: c.profile } : {}),
          })
        ).data,
    },
    list: () => t.list(),
    connect: async (input) => {
      const model = modelProviders().includes(input.provider);
      const via = input.interface ?? (model ? 'llm' : undefined);
      const name = input.name ?? 'default';
      const old = (await t.list()).find(
        (c) => c.namespace === (via ?? input.provider) && c.name === name,
      );
      if (old && builtIn.has(old.id))
        throw new AgentError(
          `${old.namespace} is built in. Give this connection another name.`,
          409,
        );
      const add = {
        ...input,
        name,
        access: input.access ?? (via === 'llm' ? 'all' : 'read'),
        ...(via ? { interface: via } : {}),
      };
      if (!old) return t.add(add);
      // Check the replacement before giving up what works.
      const probe = await t.add({ ...add, name: `probe-${Date.now()}` });
      await t.remove(probe.id);
      await t.remove(old.id);
      return t.add(add);
    },
    connectServer: async (input) => {
      const made = await t.servers.add({ access: 'read', ...input });
      if ('url' in made) throw new AgentError('This server needs a token', 400);
      return made;
    },
    disconnect: async (ref) => {
      const c = await find(ref);
      if (builtIn.has(c.id))
        throw new AgentError(`${c.namespace} is built in`, 409);
      await t.remove(c.id);
      return c;
    },
    release: (run) => local.release(caller(run).id),
    close: async () => {
      local.close();
      await registry.close();
    },
  };
}
