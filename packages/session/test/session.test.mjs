import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import {
  anyOf,
  anyone,
  createSession,
  emails,
  group,
  memoryStore,
  subjects,
} from '../dist/index.js';

const issuer = 'https://id.example.com/pool';
const origin = 'https://app.example.com';
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims, alg = 'RS256') => {
  const data = `${enc({ alg, kid: '1' })}.${enc(claims)}`;
  return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
};

function setup(over = {}) {
  const p = { who: {}, asked: new URLSearchParams(), down: false };
  const fetch = async (u, i) => {
    if (p.down) throw new Error('down');
    if (u.endsWith('openid-configuration'))
      return Response.json({
        issuer,
        authorization_endpoint: 'https://team.auth.x.amazoncognito.com/auth',
        token_endpoint: 'https://id.example.com/token',
        jwks_uri: 'https://id.example.com/keys',
        end_session_endpoint: 'https://team.auth.x.amazoncognito.com/logout',
      });
    if (u.endsWith('/keys'))
      return Response.json({
        keys: [{ ...publicKey.export({ format: 'jwk' }), kid: '1' }],
      });
    const body = new URLSearchParams(String(i?.body));
    const proof = createHash('sha256')
      .update(body.get('code_verifier') ?? '')
      .digest('base64url');
    if (body.get('code') !== 'good' || proof !== p.asked.get('code_challenge'))
      return new Response('', { status: 400 });
    return Response.json({
      id_token: jwt(
        {
          iss: issuer,
          aud: 'client',
          sub: 'u1',
          exp: Date.now() / 1000 + 60,
          nonce: p.asked.get('nonce'),
          token_use: 'id',
          email: 'Me@X.com',
          email_verified: true,
          ...p.who,
        },
        p.alg,
      ),
    });
  };
  const options = {
    issuer,
    clientId: 'client',
    origin,
    cookie: 'app',
    store: memoryStore(),
    admit: anyone,
    fetch,
    ...over,
  };
  const s = createSession(options);
  const signIn = async (who = {}, q = {}, back) => {
    p.who = who;
    const start = await s.handle({
      url: `/auth/login${back ? `?return=${encodeURIComponent(back)}` : ''}`,
    });
    assert.equal(start.status, 302);
    p.asked = new URL(start.location).searchParams;
    const query = new URLSearchParams({
      code: 'good',
      state: p.asked.get('state'),
      ...q,
    });
    return s.handle({
      url: `/auth/callback?${query}`,
      cookie: start.cookies[0].split(';')[0],
    });
  };
  return { p, s, signIn, options };
}
const jar = (step) => ({ cookie: `other=1; ${step.cookies[0].split(';')[0]}` });

test('signs in, keeps the session, and signs out', async () => {
  const { s, signIn } = setup();
  assert.equal(await s.handle({ url: '/elsewhere' }), undefined);
  assert.equal(await s.get({}), null);
  const done = await signIn({ 'cognito:groups': ['team', 3] });
  assert.equal(done.location, '/');
  assert.match(
    done.cookies[0],
    /^__Host-app=.*HttpOnly; Secure; SameSite=Lax/u,
  );
  const me = jar(done);
  assert.deepEqual(await s.get(me), {
    sub: 'u1',
    email: 'me@x.com',
    groups: ['team'],
  });
  assert.ok(s.id(me) && !me.cookie.includes(s.id(me)));
  const out = await s.end(me);
  assert.equal(
    new URL(out.next).searchParams.get('logout_uri'),
    `${origin}/auth/signed-out`,
  );
  assert.equal(await s.get(me), null);
});

test('refuses bad flows and tokens', async () => {
  const { p, s, signIn } = setup();
  assert.equal(
    (await s.handle({ url: '/auth/callback?code=good' })).failure,
    'expired',
  );
  assert.equal((await signIn({}, { state: 'x' })).failure, 'expired');
  assert.equal((await signIn({}, { code: 'bad' })).failure, 'failed');
  for (const who of [
    { nonce: 'x' },
    { aud: 'x' },
    { iss: 'https://evil.example' },
    { exp: 1 },
    { token_use: 'access' },
    { sub: undefined },
  ])
    assert.equal((await signIn(who)).failure, 'failed', JSON.stringify(who));
  for (const who of [
    { email_verified: false },
    { email_verified: undefined },
    { email: undefined },
  ])
    assert.equal((await signIn(who)).failure, 'unverified');
  p.alg = 'HS256';
  assert.equal((await signIn()).failure, 'failed');
});

test('admits only whom the rule admits, on every request', async () => {
  let open = true;
  const rule = anyOf(group('team'), subjects(['u9']), emails(['A@x.com']));
  const { s, signIn } = setup({ admit: async (w) => open && rule(w) });
  const no = await signIn();
  assert.equal(no.status, 403);
  assert.equal(no.failure, 'refused');
  assert.equal(no.identity.email, 'me@x.com');
  assert.match(no.retry, /logout/u);
  assert.equal((await signIn({ sub: 'u9' })).status, 302);
  assert.equal((await signIn({ email: 'a@x.com' })).status, 302);
  const me = jar(await signIn({ groups: ['team'] }));
  assert.ok(await s.get(me));
  open = false;
  assert.equal(await s.get(me), null);
});

test('sessions end with their lifetime and scope', async () => {
  const { signIn, options } = setup({ scope: 'a' });
  const me = jar(await signIn());
  assert.ok(await createSession(options).get(me));
  assert.equal(await createSession({ ...options, scope: 'b' }).get(me), null);
  const short = setup({ lifetime: -1 });
  assert.equal(await short.s.get(jar(await short.signIn())), null);
});

test('returns only to allowed places', async () => {
  const { signIn } = setup({
    home: '/home',
    returns: ['https://www.example.com'],
  });
  const to = async (back) => (await signIn({}, {}, back)).location;
  assert.equal(await to('/a?b=1#c'), '/a?b=1#c');
  assert.equal(
    await to('https://www.example.com/x'),
    'https://www.example.com/x',
  );
  for (const bad of [
    'https://evil.example/',
    '//evil.example',
    '/\\evil.example',
    '/.//evil.example',
    'javascript:alert(1)',
    'https://u@www.example.com/',
    'relative',
  ])
    assert.equal(await to(bad), '/home', bad);
});

test('reports an unreachable provider and needs its settings', async () => {
  const { p, s, options } = setup();
  p.down = true;
  assert.equal((await s.begin()).failure, 'unavailable');
  p.down = false;
  assert.equal((await s.begin()).status, 302);
  assert.throws(
    () => createSession({ ...options, admit: undefined }),
    /admit/u,
  );
  assert.throws(
    () => createSession({ ...options, issuer: 'http://x' }),
    /https/u,
  );
  assert.throws(
    () => createSession({ ...options, origin: 'http://x.com' }),
    /https/u,
  );
  assert.throws(() => subjects([]));
  assert.throws(() => group(''));
});
