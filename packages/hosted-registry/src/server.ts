// The hosted Registry service. It signs people in, gives each account its
// own tenant, and leaves every call decision to Registry's Dispatcher.
import { readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';
import {
  ConnectionError,
  openConnections,
  type Access,
  type Apps,
  type Caller,
  type TenantConnections,
} from '@aprovan/registry-server/connections';
import {
  createSession,
  type Admit,
  type Identity,
  type Step,
} from '@aprovan/session';
import { hostAdapter, LIMITS, Quota, Refusal, type Limits } from './policy.js';
import { Store, tenantOf } from './store.js';

type Args = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Config {
  dir: string;
  origin: string;
  /** The catalog allowed to call the host contract, such as https://example.com/registry/. */
  site: string;
  issuer: string;
  clientId: string;
  admit: Admit;
  /** Members of this group see a link to Workspace. */
  workspace?: { url: string; group: string };
  oauthApps?: Apps;
  limits?: Partial<Limits>;
  /** Test seams. */
  fetch?: typeof fetch;
  baseUrls?: Record<string, string>;
  outbound?: Parameters<typeof openConnections>[0]['outbound'];
}

const ASSETS: Record<string, string> = {
  '/assets/app.js': 'text/javascript; charset=utf-8',
  '/assets/app.css': 'text/css; charset=utf-8',
  '/assets/icon.svg': 'image/svg+xml',
};
const asset = (name: string): string =>
  readFileSync(new URL(`./web/${name}`, import.meta.url), 'utf8');
const esc = (s: string): string =>
  s.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);
const isObj = (v: unknown): v is Args =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';
const bad = (m: string) => new Refusal(400, 'invalid_argument', m);
const forbidden = (m = 'Forbidden origin') =>
  new Refusal(403, 'permission_denied', m);
const signInFirst = () => new Refusal(401, 'unauthenticated', 'Sign in first');

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export async function start(
  c: Config,
): Promise<{ server: Server; close(): Promise<void> }> {
  const limits = { ...LIMITS, ...c.limits };
  const siteOrigin = new URL(c.site).origin;
  const store = new Store(c.dir);
  const quota = new Quota(store, limits);
  const apps = c.oauthApps ?? {};
  const registry = await openConnections({
    dir: join(c.dir, 'registry'),
    host: hostAdapter(quota, apps),
    maxResponseBytes: limits.responseBytes,
    ...(Object.keys(apps).length
      ? { callbackUrl: `${c.origin}/connect/callback` }
      : {}),
    ...(c.baseUrls ? { baseUrls: c.baseUrls } : {}),
    ...(c.outbound ? { outbound: c.outbound } : {}),
  });
  const session = createSession({
    issuer: c.issuer,
    clientId: c.clientId,
    origin: c.origin,
    cookie: 'registry',
    store: store.sessions,
    admit: async (who) => !store.disabled(who.sub) && (await c.admit(who)),
    home: '/account',
    returns: [siteOrigin],
    signedOut: `${c.origin}/auth/signed-out`,
    ...(c.fetch ? { fetch: c.fetch } : {}),
    onError: (e) => console.error(`sign-in: ${e.message}`),
  });

  const shell = asset('index.html').replaceAll('{{site}}', esc(c.site));
  const files = new Map(Object.keys(ASSETS).map((p) => [p, asset(p.slice(8))]));
  const notice = (
    title: string,
    text: string,
    action: string,
    href: string,
  ): string =>
    shell
      .replace(
        '<!--main-->',
        `<section class="notice"><h1>${esc(title)}</h1><p>${esc(text)}</p><a class="button primary" href="${esc(href)}">${esc(action)}</a></section>`,
      )
      .replace(/<script[^>]*><\/script>/u, '');

  const hasWorkspace = (who: Identity): boolean =>
    Boolean(c.workspace && who.groups.includes(c.workspace.group));
  const member = (who: Identity): Caller => ({
    id: `user:${who.sub}`,
    member: true,
  });
  const client = (id: string): string => `client:${id}`;

  const sweep = async (): Promise<void> => {
    store.prune();
    for (const t of store.expiredTokens()) {
      await registry.tenant(tenantOf(t.sub)).revoke(client(t.id));
      store.revoke(t.sub, t.id);
    }
    await registry.prune(limits.historyDays);
  };
  const timer = setInterval(
    () => void sweep().catch((e) => console.error(`sweep: ${e.message}`)),
    3_600_000,
  );
  timer.unref();

  const read = async (req: IncomingMessage): Promise<Args> => {
    if (!/^application\/json\b/iu.test(req.headers['content-type'] ?? ''))
      throw new Refusal(415, 'invalid_argument', 'Send application/json');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > limits.bodyBytes)
        throw new Refusal(413, 'invalid_argument', 'That request is too large');
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    } catch {
      throw bad('Invalid JSON');
    }
    if (!isObj(body)) throw bad('Expected a JSON object');
    return body;
  };

  const grantsOf = async (
    t: TenantConnections,
    v: unknown,
  ): Promise<Record<string, Access>> => {
    if (!isObj(v)) throw bad('Choose what this token may use');
    const held = new Map((await t.list()).map((k) => [k.id, k.access]));
    const out: Record<string, Access> = {};
    for (const [id, access] of Object.entries(v)) {
      if (!held.has(id)) throw bad('No such connection');
      if (access !== 'read' && access !== 'all')
        throw bad('Access must be read or all');
      // A token never gets more than the connection allows.
      out[id] = held.get(id) === 'all' ? access : 'read';
    }
    return out;
  };

  let catalog: unknown;
  async function manage(
    who: Identity,
    sid: string,
    method: string,
    path: string,
    body: Args,
  ): Promise<unknown> {
    const tenant = tenantOf(who.sub);
    const t = registry.tenant(tenant);
    const [area, id = '', verb = ''] = path.split('/');
    const route = `${method} ${area}${id ? '/:' : ''}${verb ? `/${verb}` : ''}`;
    const tokens = async () =>
      Promise.all(
        store.tokens(who.sub).map(async ({ sub: _, ...k }) => ({
          ...k,
          grants: await t.grants(client(k.id)),
        })),
      );
    switch (route) {
      case 'GET account': {
        const a = store.account(who.sub);
        return {
          email: who.email,
          connections: await t.list(),
          tokens: await tokens(),
          usage: {
            calls: store.used(tenant),
            perDay: limits.callsPerDay,
            connections: limits.connections,
            tokens: limits.tokens,
          },
          mcp: `${c.origin}/mcp`,
          workspace: hasWorkspace(who)
            ? { url: c.workspace!.url }
            : { requested: a?.requested ?? null },
        };
      }
      case 'GET catalog':
        // Every account sees the same services.
        return (catalog ??= (await t.catalog()).map(({ oauth, ...k }) => ({
          ...k,
          summary:
            k.summary.length > 240
              ? `${k.summary.slice(0, 239).trimEnd()}…`
              : k.summary,
          methods: oauth?.configured ? k.methods : ['key'],
          ...(oauth?.configured ? { oauth } : {}),
        })));
      case 'POST connections':
        return t.add({
          provider: str(body.provider, 200),
          access: body.access,
          label: str(body.label, 80),
          form: { fields: body.fields ?? {}, settings: body.settings ?? {} },
        });
      case 'POST connections/:/access': {
        const access = body.access;
        if (access !== 'read' && access !== 'all')
          throw bad('Access must be read or all');
        const out = await t.update(id, { access });
        if (access === 'read')
          for (const g of await t.allGrants())
            if (g.id === id && g.access === 'all')
              await t.grant(id, g.caller, 'read');
        return out;
      }
      case 'POST connections/:/remove':
        await t.remove(id);
        return { ok: true };
      case 'GET connections/:/calls':
        return t.calls(id);
      case 'POST oauth':
        return t.startOAuth({
          ...(body.id
            ? { id: str(body.id, 100) }
            : { provider: str(body.provider, 200) }),
          access: body.access,
          label: str(body.label, 80),
          settings: body.settings ?? {},
          binding: sid,
          back: back(body.back),
        });
      case 'POST tokens': {
        const name = str(body.name, 60);
        if (!name) throw bad('Give the token a name');
        const grants = await grantsOf(t, body.grants);
        if (!Object.keys(grants).length)
          throw bad('Choose at least one connection');
        if (store.tokens(who.sub).length >= limits.tokens)
          throw new Refusal(
            409,
            'conflict',
            `You can keep up to ${limits.tokens} tokens. Revoke one first.`,
          );
        const { token, secret } = store.mint(who.sub, name, limits.tokenLife);
        try {
          await t.setGrants(client(token.id), grants);
        } catch (e) {
          store.revoke(who.sub, token.id);
          throw e;
        }
        return { id: token.id, secret };
      }
      case 'POST tokens/:/revoke':
        if (!store.revoke(who.sub, id))
          throw new Refusal(404, 'not_found', 'No such token');
        await t.revoke(client(id));
        return { ok: true };
      case 'POST workspace':
        store.request(who.sub, str(body.note, 500));
        return { requested: store.account(who.sub)?.requested };
      case 'POST delete':
        if (body.confirm !== 'delete') throw bad('Confirm deleting your data');
        await t.forget();
        store.forget(who.sub);
        return { ok: true };
    }
    throw new Refusal(404, 'not_found', 'Not found');
  }

  /** A return address on the catalog, or nothing. */
  const back = (v: unknown): string => {
    try {
      const u = new URL(String(v));
      return u.origin === siteOrigin && !u.username
        ? u.href.slice(0, 1000)
        : '';
    } catch {
      return '';
    }
  };

  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', c.origin);
    const path = url.pathname;
    const origin = req.headers.origin;
    const send = (
      status: number,
      body: string,
      headers: Record<string, string | string[]> = {},
    ): void => {
      res.writeHead(status, { ...SECURITY, ...headers });
      res.end(method === 'HEAD' ? undefined : body);
    };
    const json = (
      status: number,
      body: unknown,
      headers: Record<string, string | string[]> = {},
    ): void =>
      send(status, JSON.stringify(body), {
        'content-type': 'application/json',
        ...headers,
      });
    const html = (
      status: number,
      body: string,
      headers: Record<string, string | string[]> = {},
    ): void =>
      send(status, body, {
        'content-type': 'text/html; charset=utf-8',
        ...headers,
      });
    const go = (location: string, cookies: string[] = []): void =>
      send(302, '', {
        location,
        ...(cookies.length ? { 'set-cookie': cookies } : {}),
      });
    const step = (s: Step): void => {
      if (s.location) return go(s.location, s.cookies);
      const h = { 'set-cookie': s.cookies };
      if (s.failure === 'refused' || s.failure === 'unverified')
        return html(
          403,
          notice(
            'No access yet',
            `${s.identity?.email || 'This account'} doesn't have access. Hosted Registry is invite-only for now.`,
            'Use another account',
            s.retry ?? '/auth/login',
          ),
          h,
        );
      if (s.failure === 'unavailable')
        return html(
          502,
          notice(
            "Sign-in isn't answering",
            'Try again in a moment.',
            'Try again',
            '/auth/login',
          ),
          h,
        );
      return html(
        400,
        notice(
          "Sign-in didn't finish",
          'Start signing in again.',
          'Sign in',
          '/auth/login',
        ),
        h,
      );
    };
    const sreq = { url: path + url.search, cookie: req.headers.cookie };
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) gone.abort();
    });

    const contract =
      path === '/session' ||
      path === '/connections' ||
      path === '/auth/logout' ||
      path.startsWith('/tools/');
    try {
      if (path === '/healthz') return json(200, { ok: true });

      if (path === '/mcp') {
        // Outside clients. Only a token opens this, never a session.
        if (origin && origin !== c.origin) throw forbidden();
        const secret = /^Bearer (apr_[\w-]{20,100})$/u.exec(
          req.headers.authorization ?? '',
        )?.[1];
        const holder = secret ? store.holder(secret) : undefined;
        if (!holder) {
          res.setHeader('www-authenticate', 'Bearer realm="mcp"');
          throw new Refusal(
            401,
            'unauthenticated',
            'A valid token is required',
          );
        }
        if (method !== 'POST') {
          res.setHeader('allow', 'POST');
          throw new Refusal(405, 'invalid_argument', 'Method not allowed');
        }
        const body = await read(req);
        const tenant = tenantOf(holder.sub);
        const version = req.headers['mcp-protocol-version'];
        const out = await quota.run(tenant, () =>
          registry
            .tenant(tenant)
            .mcp({ id: client(holder.id), source: { type: 'mcp' } }, body, {
              ...(typeof version === 'string' ? { version } : {}),
              signal: gone.signal,
            }),
        );
        return send(
          out.status,
          out.body,
          out.body ? { 'content-type': 'application/json' } : {},
        );
      }

      if (contract) {
        res.setHeader('vary', 'Origin');
        if (origin && origin !== c.origin && origin !== siteOrigin)
          throw forbidden();
        if (origin === siteOrigin && origin !== c.origin) {
          res.setHeader('access-control-allow-origin', origin);
          res.setHeader('access-control-allow-credentials', 'true');
          res.setHeader('access-control-expose-headers', 'Retry-After');
        }
        if (method === 'OPTIONS')
          return send(204, '', {
            'access-control-allow-methods': 'GET, POST',
            'access-control-allow-headers': 'content-type',
            'access-control-max-age': '600',
          });
        if (method === 'POST' && !origin) throw forbidden();
        if (req.headers['x-registry-tenant'] !== undefined)
          throw forbidden('This service chooses the tenant');
        const who = await session.get(sreq);

        if (path === '/session' && method === 'GET')
          return json(
            200,
            who
              ? {
                  signedIn: true,
                  user: { name: who.email },
                  signOutUrl: `${c.origin}/auth/logout`,
                  accountUrl: `${c.origin}/account`,
                  connectUrl: `${c.origin}/account/connect`,
                  links: !c.workspace
                    ? []
                    : hasWorkspace(who)
                      ? [{ label: 'Open Workspace', href: c.workspace.url }]
                      : [
                          {
                            label: 'Request Workspace access',
                            href: `${c.origin}/account#workspace`,
                          },
                        ],
                }
              : { signedIn: false, signInUrl: `${c.origin}/auth/login` },
          );
        if (path === '/auth/logout' && method === 'POST') {
          await read(req);
          const out = await session.end(sreq);
          return json(200, { next: out.next }, { 'set-cookie': out.cookie });
        }
        if (!who) throw signInFirst();
        const tenant = tenantOf(who.sub);
        const t = registry.tenant(tenant);
        if (path === '/connections' && method === 'GET')
          return json(200, {
            connections: (await t.list()).map(
              ({ provider, namespace, name, access }) => ({
                provider,
                namespace,
                name,
                access,
              }),
            ),
          });
        const call = /^\/tools\/([^/]+)\/([^/]+)$/u.exec(path);
        if (call && method === 'POST') {
          const body = await read(req);
          const extra = Object.keys(body).find(
            (k) => k !== 'args' && k !== 'profile',
          );
          if (extra)
            throw bad(
              `${extra.slice(0, 40)} is not supported here. Send args and an optional profile.`,
            );
          if (!isObj(body.args)) throw bad('args must be an object');
          let ns: string, op: string;
          try {
            [ns, op] = [
              decodeURIComponent(call[1]!),
              decodeURIComponent(call[2]!),
            ];
          } catch {
            throw bad('Bad tool path');
          }
          let profile = str(body.profile, 100);
          // Without a name, use the connection there is.
          if (!profile) {
            const mine = (await t.list()).filter((k) => k.namespace === ns);
            profile =
              (mine.find((k) => k.name === 'default') ?? mine[0])?.name ?? '';
          }
          const r = await quota.run(tenant, () =>
            t.call(member(who), ns.slice(0, 200), op.slice(0, 300), body.args, {
              ...(profile ? { profile } : {}),
              signal: gone.signal,
            }),
          );
          return json(200, {
            data: r.data ?? null,
            meta: {
              requestId: r.requestId,
              durationMs: r.durationMs,
              ...(r.pagination ? { pagination: r.pagination } : {}),
            },
          });
        }
        throw new Refusal(404, 'not_found', 'Not found');
      }

      if (path.startsWith('/api/')) {
        // Management answers only this origin's own pages.
        const site = req.headers['sec-fetch-site'];
        if (
          (origin && origin !== c.origin) ||
          (site && site !== 'same-origin' && site !== 'none')
        )
          throw forbidden();
        if (method === 'POST' && origin !== c.origin) throw forbidden();
        const who = await session.get(sreq);
        if (!who) throw signInFirst();
        const body = method === 'POST' ? await read(req) : {};
        const out = await manage(
          who,
          session.id(sreq),
          method,
          path.slice(5),
          body,
        );
        if (path === '/api/delete') {
          const ended = await session.end(sreq);
          return json(
            200,
            { ok: true, next: ended.next },
            { 'set-cookie': ended.cookie },
          );
        }
        return json(200, out ?? null);
      }

      if (method !== 'GET' && method !== 'HEAD')
        throw new Refusal(405, 'invalid_argument', 'Method not allowed');
      const file = files.get(path);
      if (file !== undefined)
        return send(200, file, {
          'content-type': ASSETS[path]!,
          'cache-control': 'public, max-age=300',
        });
      if (path === '/') return go('/account');
      if (path === '/auth/signed-out') return go(c.site);
      const s = await session.handle(sreq);
      if (s) return step(s);
      if (path === '/account' || path === '/account/connect') {
        if (!(await session.get(sreq)))
          return step(await session.begin(path + url.search));
        return html(200, shell);
      }
      if (path === '/connect/callback') {
        const who = await session.get(sreq);
        if (!who)
          return html(
            401,
            notice(
              'Sign in first',
              'Sign in, then connect the service again.',
              'Sign in',
              '/auth/login',
            ),
          );
        const q = Object.fromEntries(url.searchParams);
        try {
          const done = await registry.tenant(tenantOf(who.sub)).finishOAuth({
            binding: session.id(sreq),
            state: q.state ?? '',
            code: q.code,
            error: q.error,
            errorDescription: q.error_description,
            iss: q.iss,
          });
          return go(back(done.back) || '/account');
        } catch (e) {
          return html(
            400,
            notice(
              "Couldn't connect",
              e instanceof ConnectionError ? e.message : 'Try again.',
              'Back to account',
              '/account',
            ),
          );
        }
      }
      return html(
        404,
        notice(
          'Page not found',
          'There is nothing at this address.',
          'Go to your account',
          '/account',
        ),
      );
    } catch (e) {
      if (res.headersSent) return void res.end();
      if (e instanceof ConnectionError) {
        const error = e.toToolError();
        return json(
          error.status,
          { error },
          error.retryAfterMs
            ? { 'retry-after': String(Math.ceil(error.retryAfterMs / 1000)) }
            : {},
        );
      }
      if (e instanceof Refusal)
        return json(e.status, {
          error: { code: e.code, message: e.message, status: e.status },
        });
      console.error(
        `error on ${method} ${path.split('/').slice(0, 3).join('/')}: ${(e as Error)?.name}`,
      );
      return json(500, {
        error: {
          code: 'internal',
          message: 'Something went wrong',
          status: 500,
        },
      });
    }
  }

  const server = createServer(
    (req, res) => void handle(req, res).catch(() => res.destroy()),
  );
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.maxConnections = 200;
  return {
    server,
    async close() {
      clearInterval(timer);
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await registry.close();
      store.close();
    },
  };
}
