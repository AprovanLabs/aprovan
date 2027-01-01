// Registry embedded in Avian. Models, services, MCP servers, and the local
// runtimes all sit behind its one Dispatcher, which decides access.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  wirePlatformOAuthAtStartup,
  type OutboundFetch,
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
import { AgentError, type AgentMcpServer } from '@utdk/agent';
import { listChatProviders } from '@utdk/llm/providers';
import { localRuntimes } from './local.js';
import { Spent, type Args, type Tools } from './core.js';
import type { Spend } from './spend.js';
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
  /** Connects an MCP server, or returns where a person signs in to it. */
  connectServer(input: ServerInput): Promise<Connection | { signIn: string }>;
  /** Finishes a sign-in with the address the browser was sent to. */
  finishSignIn(returned: string): Promise<Connection>;
  disconnect(ref: string): Promise<Connection>;
  /** Ends what one run held. */
  release(run: string): Promise<void>;
  /** The connection a name stands for. */
  find(ref: string): Promise<Connection>;
  /** Runs still holding lent access. */
  holding(): string[];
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

/** Where browsers return after signing in to an MCP server. */
export const SIGN_IN_RETURN = 'http://127.0.0.1:4101/callback';

const caller = (run: string): Caller => ({ id: `run:${run}`, member: true });

/** The name Registry accepts for a lent server. */
const serverName = (name: string): string => {
  const clean = name.replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  return /^[a-z]/u.test(clean) ? clean : `s-${clean}`;
};

/**
 * Registry's guarded transport, opened up for the exact origins the operator
 * named. Every other address must still be public https.
 */
export async function outboundFor(
  origins: string[],
): Promise<OutboundOptions | undefined> {
  if (!origins.length) return undefined;
  const allowed = new Set(
    origins.map((raw) => {
      let url: URL | undefined;
      try {
        url = new URL(raw);
      } catch {
        // Reported below.
      }
      if (!url || !/^https?:$/u.test(url.protocol))
        throw new AgentError(`${raw} is not an http or https address`, 400);
      return url.origin;
    }),
  );
  // Registry doesn't export its guard. The build is pinned, and tests cover it.
  const guard = new URL(
    './net/outbound.js',
    import.meta.resolve('@aprovan/registry-server'),
  );
  const { guardedFetch } = (await import(guard.href)) as {
    guardedFetch: OutboundFetch;
  };
  return {
    fetch: async (url, init = {}) => {
      const to = new URL(url);
      if (!allowed.has(to.origin)) return guardedFetch(url, init);
      return fetch(to, {
        method: init.method ?? 'GET',
        redirect: 'manual',
        ...(init.headers ? { headers: init.headers } : {}),
        ...(init.body !== undefined ? { body: init.body } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
      });
    },
  };
}

export async function openRegistry(o: {
  dir: string;
  store: Store;
  outbound?: OutboundOptions;
  spend?: Spend;
}): Promise<Registry> {
  const models = new Set(modelProviders());
  const paid = (ns: string, provider: string, op: string): boolean =>
    (ns === 'llm' || models.has(provider)) && op !== 'listModels';
  const { spend } = o;
  const charge: ChargeHook = (c) => {
    if (!paid(c.namespace, c.provider, c.operation)) return;
    spend!.charge();
  };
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
      ...(spend ? { charge } : {}),
      message: (reason, { namespace }) =>
        reason === 'not_connected' && namespace === 'llm'
          ? `No model is connected. Run: AVIAN_KEY=... avian connect ${modelProviders()[0]}`
          : undefined,
    },
    ...(o.outbound ? { outbound: o.outbound } : {}),
    callbackUrl: SIGN_IN_RETURN,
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

  // Servers lent to one run live in a tenant of their own, so concurrent
  // runs can use the same name and no other run reaches them.
  type Lent = Record<string, { expiresAt?: number }>;
  const lentTo = (run: string): Lent | undefined =>
    o.store.get<Lent>('lent', run);
  const lender = (run: string): TenantConnections =>
    registry.tenant(`run-${run}`);
  const narrowed = new Set<string>();
  const binding = randomBytes(24).toString('base64url');
  const release = async (run: string): Promise<void> => {
    narrowed.delete(run);
    if (o.store.get('narrowed', run)) {
      await t.revoke(caller(run).id);
      o.store.drop('narrowed', run);
    }
    await local.release(caller(run).id);
    if (!lentTo(run)) return;
    await lender(run).forget();
    o.store.drop('lent', run);
  };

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

  /**
   * Who a run calls as. A narrowed run holds grants of its own, one per
   * connection, because several connections share a provider.
   */
  const who = async (run: string, uses?: string[]): Promise<Caller> => {
    if (!uses) return caller(run);
    const { id } = caller(run);
    if (!narrowed.has(run)) {
      const grants: Record<string, Access> = {};
      for (const c of await t.list())
        if (c.namespace === 'llm') grants[c.id] = c.access;
      for (const ref of uses) {
        // A connection removed since the bot was set up drops out.
        const c = await find(ref).catch(() => undefined);
        if (c) grants[c.id] = c.access;
      }
      o.store.put('narrowed', run, true);
      await t.setGrants(id, grants);
      narrowed.add(run);
    }
    return { id, member: false };
  };

  return {
    connections: t,
    find,
    tools: {
      lend: async (run, servers: AgentMcpServer[]) => {
        const lent: Lent = {};
        o.store.put('lent', run, lent);
        try {
          for (const s of servers) {
            const name = serverName(s.name);
            const expiresAt =
              s.expiresAt === undefined ? undefined : Date.parse(s.expiresAt);
            if (expiresAt !== undefined && !(expiresAt > Date.now()))
              throw new AgentError(
                `Access to mcp server ${s.name} has expired`,
                400,
              );
            try {
              const made = await lender(run).servers.add({
                name,
                url: s.url,
                access: 'all',
                ...(s.token ? { token: s.token } : {}),
              });
              if ('url' in made) throw new AgentError('It needs a token', 400);
              // What the server calls read-only may be repeated after a crash.
              const reads = (await lender(run).servers.tools(made.id))
                .filter((x) => x.suggested)
                .map((x) => x.operation);
              if (reads.length)
                await lender(run).servers.change(made.id, { readOnly: reads });
            } catch (e) {
              const err = e as Error & { status?: number };
              const why = s.token
                ? err.message.replaceAll(s.token, '[hidden]')
                : err.message;
              throw new AgentError(
                `mcp server ${s.name}: ${why}`,
                err.status && err.status < 500 ? err.status : 502,
              );
            }
            lent[`mcp/${name}`] = expiresAt === undefined ? {} : { expiresAt };
          }
          o.store.put('lent', run, lent);
        } catch (e) {
          await release(run);
          throw e;
        }
      },
      list: async (run, uses) => {
        const me = await who(run, uses);
        const lent = Object.keys(lentTo(run) ?? {});
        const { connections } = await t.reachable(me);
        const out: ToolDescriptor[] = [];
        for (const ns of new Set(connections.map((c) => c.namespace)))
          if (!lent.includes(ns))
            out.push(...(await t.tools(ns, me).catch(() => [])));
        for (const ns of lent)
          out.push(...(await lender(run).tools(ns, caller(run))));
        return out;
      },
      call: async (ns, op, args, c) => {
        const lent = ns.startsWith('mcp/') ? lentTo(c.run)?.[ns] : undefined;
        if (lent?.expiresAt !== undefined && lent.expiresAt <= Date.now())
          throw new AgentError(`Access to ${ns} has expired`, 403);
        const chat = ns === 'llm' && op === 'createChatCompletion';
        let sent = args;
        if (chat && args.max_tokens) {
          const all = (await t.list()).filter((x) => x.namespace === 'llm');
          const via = all.find((x) => x.name === (c.profile ?? 'default'));
          // OpenAI's current models refuse the older name.
          if (via?.provider === 'openai') {
            const { max_tokens, ...rest } = args;
            sent = { ...rest, max_completion_tokens: max_tokens };
          }
        }
        let data: unknown;
        try {
          ({ data } = await (lent ? lender(c.run) : t).call(
            lent ? caller(c.run) : await who(c.run, c.uses),
            ns,
            op,
            sent,
            {
              signal: c.signal,
              idempotencyKey: c.key,
              ...(c.profile ? { profile: c.profile } : {}),
            },
          ));
        } catch (e) {
          const no = spend?.refusal();
          if (no && (e as Error).message?.includes(no)) throw new Spent(no);
          throw e;
        }
        if (spend && paid(ns, ns, op) && data && typeof data === 'object') {
          const usd = spend.record(data as Args, String(args.model ?? ''));
          if (chat && usd)
            return { ...data, usage: { ...(data as Args).usage, cost: usd } };
        }
        return data;
      },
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
      const made = await t.servers.add({
        access: 'read',
        ...input,
        ...(input.token ? {} : { binding }),
      });
      return 'url' in made ? { signIn: made.url } : made;
    },
    finishSignIn: async (returned) => {
      let q: URLSearchParams;
      try {
        q = new URL(returned.trim()).searchParams;
      } catch {
        throw new AgentError('That is not the address you were sent to', 400);
      }
      const get = (k: string, as = k) => (q.get(k) ? { [as]: q.get(k)! } : {});
      return (
        await t.finishOAuth({
          binding,
          state: q.get('state') ?? '',
          ...get('code'),
          ...get('error'),
          ...get('error_description', 'errorDescription'),
          ...get('iss'),
        })
      ).connection;
    },
    disconnect: async (ref) => {
      const c = await find(ref);
      if (builtIn.has(c.id))
        throw new AgentError(`${c.namespace} is built in`, 409);
      await t.remove(c.id);
      return c;
    },
    release,
    holding: () => [
      ...new Set([...o.store.keys('lent'), ...o.store.keys('narrowed')]),
    ],
    close: async () => {
      local.close();
      await registry.close();
    },
  };
}
