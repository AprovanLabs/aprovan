import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { checkHostAdapter } from '@aprovan/registry-server/connections';
import { group } from '@aprovan/session';
import { hostAdapter, LIMITS, Quota } from '../dist/policy.js';
import { start } from '../dist/server.js';
import { Store } from '../dist/store.js';
import { fakeIssuer, fakeUpstream } from './issuer.mjs';

process.env.CREDENTIALS_CIPHER_SECRET = 'c'.repeat(32);
const origin = 'https://host.example.com';
const site = 'https://example.com';
const idp = fakeIssuer();
const cleanup = [];
let upstream;
let app;
let field;

const person = (sub, ...more) => ({
  sub,
  email: `${sub}@example.com`,
  groups: ['invited', ...more],
});

async function serve(over = {}) {
  const dir = over.dir ?? mkdtempSync(join(tmpdir(), 'hosted-'));
  if (!over.dir) cleanup.push(() => rmSync(dir, { recursive: true }));
  const { server, close } = await start({
    dir,
    origin,
    site: `${site}/registry/`,
    issuer: idp.issuer,
    clientId: idp.clientId,
    fetch: idp.fetch,
    admit: group('invited'),
    workspace: { url: 'https://work.example.com', group: 'workspace' },
    baseUrls: { github: upstream.url },
    ...over,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let open = true;
  const stop = async () => {
    if (open) await close();
    open = false;
  };
  cleanup.push(stop);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ask = async (path, { body, headers = {}, method } = {}) => {
    const res = await fetch(base + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      redirect: 'manual',
      headers: {
        ...(body === undefined
          ? {}
          : { 'content-type': 'application/json', origin }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, text, json };
  };
  const cookie = (res) => res.headers.getSetCookie()[0].split(';')[0];
  const begin = async (who, path = '/auth/login') => {
    const first = await ask(path);
    return ask(idp.approve(first.headers.get('location'), who), {
      headers: { cookie: cookie(first) },
    });
  };
  const signIn = async (who) => {
    const done = await begin(who);
    assert.equal(done.status, 302, done.text);
    const c = cookie(done);
    return (path, o = {}) =>
      ask(path, { ...o, headers: { cookie: c, ...o.headers } });
  };
  return { dir, ask, begin, signIn, stop };
}

const connect = async (me, more = {}) => {
  const r = await me('/api/connections', {
    body: {
      provider: 'github',
      fields: { [field]: 'secret-token-1' },
      ...more,
    },
  });
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const call = (me, op = 'users.getAuthenticated', body = { args: {} }) =>
  me(`/tools/github/${op}`, { body, headers: { origin: site } });
const mcp = (a, secret, tool = 'github.users.getAuthenticated') =>
  a.ask('/mcp', {
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'call_tool',
        arguments: { tool_name: tool, arguments: {} },
      },
    },
    headers: { authorization: `Bearer ${secret}` },
  });

before(async () => {
  upstream = await fakeUpstream();
  app = await serve();
  const me = await app.signIn(person('setup'));
  const catalog = (await me('/api/catalog')).json;
  field = catalog.find((k) => k.id === 'github').fields[0].id;
  assert.ok(
    !catalog.some((k) => k.id === 'postgres' || k.methods.includes('oauth')),
  );
});
after(async () => {
  for (const f of cleanup.reverse()) await f();
  upstream.close();
});

test('the host adapter conforms', async () => {
  const store = new Store(app.dir);
  assert.deepEqual(
    await checkHostAdapter(hostAdapter(new Quota(store), {})),
    [],
  );
  store.close();
});

test('signs in admitted accounts only', async () => {
  const out = await app.ask('/session', { headers: { origin: site } });
  assert.deepEqual(out.json, {
    signedIn: false,
    signInUrl: `${origin}/auth/login`,
  });
  assert.equal(out.headers.get('access-control-allow-origin'), site);
  assert.equal((await app.ask('/connections')).status, 401);
  assert.equal((await app.ask('/account')).status, 302);

  const no = await app.begin({ sub: 'x', email: 'x@example.com', groups: [] });
  assert.equal(no.status, 403);
  assert.match(no.text, /invite-only/);

  const back = `${site}/registry/github`;
  const yes = await app.begin(
    person('a'),
    `/auth/login?return=${encodeURIComponent(back)}`,
  );
  assert.equal(yes.headers.get('location'), back);

  const me = await app.signIn(person('a'));
  const page = await me('/account');
  assert.equal(page.status, 200);
  assert.match(
    page.headers.get('content-security-policy'),
    /frame-ancestors 'none'/,
  );
  assert.equal((await me('/assets/app.js')).status, 200);
  const s = (await me('/session')).json;
  assert.equal(s.user.name, 'a@example.com');
  assert.deepEqual(s.links, [
    { label: 'Request Workspace access', href: `${origin}/account#workspace` },
  ]);

  const w = await app.signIn(person('w', 'workspace'));
  assert.equal(
    (await w('/session')).json.links[0].href,
    'https://work.example.com',
  );

  const bye = await me('/auth/logout', { body: {}, headers: { origin: site } });
  assert.match(bye.json.next, /logout/);
  assert.equal((await me('/api/account')).status, 401);
});

test('keeps other origins and tenants out', async () => {
  const me = await app.signIn(person('b'));
  assert.equal(
    (await me('/session', { headers: { origin: 'https://evil.example' } }))
      .status,
    403,
  );
  assert.equal(
    (await me('/api/account', { headers: { origin: site } })).status,
    403,
  );
  assert.equal(
    (await me('/api/account', { headers: { 'sec-fetch-site': 'same-site' } }))
      .status,
    403,
  );
  assert.equal(
    (
      await me('/api/delete', {
        body: { confirm: 'delete' },
        headers: { origin: site },
      })
    ).status,
    403,
  );
  assert.equal(
    (await me('/connections', { headers: { 'x-registry-tenant': 'user:a' } }))
      .status,
    403,
  );
  assert.equal(
    (
      await call(me, 'users.getAuthenticated', {
        args: {},
        options: { baseUrl: 'http://x' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await me('/tools/github/x', {
        body: { args: {} },
        headers: { 'content-type': 'text/plain' },
      })
    ).status,
    415,
  );
  assert.equal((await me('/credentials')).status, 404);
  assert.equal((await me('/mcp', { body: {} })).status, 401);
});

test('connects, calls, and isolates accounts', async () => {
  const me = await app.signIn(person('c'));
  const other = await app.signIn(person('d'));
  assert.equal((await call(me)).json.error.code, 'not_connected');
  const c = await connect(me);
  assert.equal(c.access, 'read');
  assert.deepEqual((await me('/connections')).json.connections, [
    {
      provider: 'github',
      namespace: 'github',
      name: 'default',
      access: 'read',
    },
  ]);
  const r = await call(me);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.echo, 'Bearer [redacted]');
  assert.equal(
    (
      await call(me, 'issues.create', {
        args: { owner: 'o', repo: 'r', title: 't' },
      })
    ).status,
    403,
  );
  assert.ok(
    (await me(`/api/connections/${c.id}/calls`)).json.some(
      (k) => k.status === 200,
    ),
  );

  const t = (
    await me('/api/tokens', {
      body: { name: 'laptop', grants: { [c.id]: 'all' } },
    })
  ).json;
  const account = (await me('/api/account')).json;
  assert.equal(account.usage.calls, 1);
  assert.deepEqual(account.tokens[0].grants, { [c.id]: 'read' });
  assert.match((await mcp(app, t.secret)).text, /octo/);

  assert.deepEqual((await other('/api/account')).json.connections, []);
  assert.equal((await call(other)).status, 412);
  assert.equal((await other(`/api/connections/${c.id}/calls`)).status, 404);
  assert.equal(
    (await other(`/api/connections/${c.id}/remove`, { body: {} })).status,
    404,
  );
  assert.equal(
    (
      await other(`/api/connections/${c.id}/access`, {
        body: { access: 'all' },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await other('/api/tokens', {
        body: { name: 'x', grants: { [c.id]: 'read' } },
      })
    ).status,
    400,
  );
  assert.equal(
    (await other(`/api/tokens/${t.id}/revoke`, { body: {} })).status,
    404,
  );

  await me(`/api/connections/${c.id}/access`, { body: { access: 'all' } });
  const wide = (
    await me('/api/tokens', {
      body: { name: 'wide', grants: { [c.id]: 'all' } },
    })
  ).json;
  await me(`/api/connections/${c.id}/access`, { body: { access: 'read' } });
  assert.equal(
    (await me('/api/account')).json.tokens.find((k) => k.id === wide.id).grants[
      c.id
    ],
    'read',
  );

  await me(`/api/tokens/${t.id}/revoke`, { body: {} });
  assert.equal((await mcp(app, t.secret)).status, 401);

  await me('/api/workspace', { body: { note: 'please' } });
  assert.ok((await me('/api/account')).json.workspace.requested);

  assert.equal((await me('/api/delete', { body: {} })).status, 400);
  assert.equal(
    (await me('/api/delete', { body: { confirm: 'delete' } })).status,
    200,
  );
  assert.equal((await mcp(app, wide.secret)).status, 401);
  const again = (await (await app.signIn(person('c')))('/api/account')).json;
  assert.deepEqual(again.connections, []);
  assert.equal(again.workspace.requested, null);
  assert.equal(again.usage.calls, 2);
});

test('enforces limits and survives a restart', async () => {
  const a = await serve({
    limits: { callsPerDay: 1, connections: 1, tokens: 1 },
  });
  const me = await a.signIn(person('e'));
  const c = await connect(me);
  assert.equal(
    (
      await me('/api/connections', {
        body: { provider: 'github', fields: { [field]: 'another-token' } },
      })
    ).status,
    409,
  );
  assert.equal((await call(me)).status, 200);
  const over = await call(me);
  assert.equal(over.status, 429);
  assert.match(over.json.error.message, /today's 1 calls/);
  const body = { name: 'one', grants: { [c.id]: 'read' } };
  const t = (await me('/api/tokens', { body })).json;
  assert.equal((await me('/api/tokens', { body })).status, 409);
  await a.stop();

  const b = await serve({ dir: a.dir });
  assert.match((await mcp(b, t.secret)).text, /octo/);
  const store = new Store(a.dir);
  store.disable('e', true);
  store.close();
  assert.equal((await mcp(b, t.secret)).status, 401);
  assert.equal((await b.begin(person('e'))).status, 403);
});

test('limits bursts and concurrency', async () => {
  const store = new Store(app.dir);
  const q = new Quota(store, { ...LIMITS, burst: 1, concurrent: 1 });
  q.charge('t');
  assert.throws(() => q.charge('t'), /Too many/);
  let release;
  const held = q.run('t', () => new Promise((r) => (release = r)));
  await assert.rejects(
    q.run('t', async () => {}),
    /at once/,
  );
  release();
  await held;
  await q.run('t', async () => {});
  store.close();
});

test('connects through a configured OAuth app', async () => {
  const a = await serve({
    oauthApps: { github: { clientId: 'app', clientSecret: 'app-secret' } },
    outbound: {
      fetch: async () =>
        Response.json({ access_token: 'oauth-access-1', token_type: 'bearer' }),
    },
  });
  const me = await a.signIn(person('f'));
  assert.equal(
    (await me('/api/catalog')).json.find((k) => k.id === 'github').methods[0],
    'oauth',
  );
  const begin = async () => {
    const { url } = (
      await me('/api/oauth', {
        body: { provider: 'github', back: `${site}/registry/x` },
      })
    ).json;
    return `/connect/callback?code=c&state=${new URL(url).searchParams.get('state')}`;
  };
  const other = await a.signIn(person('g'));
  assert.equal((await other(await begin())).status, 400);
  const done = await me(await begin());
  assert.equal(done.headers.get('location'), `${site}/registry/x`);
  assert.equal((await call(me)).status, 200);
});
