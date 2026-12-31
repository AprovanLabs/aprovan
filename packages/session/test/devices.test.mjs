import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { anyone, createDevices, memoryDevices } from '../dist/index.js';

const who = { sub: 'u1', email: 'me@x.com', groups: [] };
const redirect = 'http://127.0.0.1:50123/done';
const DAY = 86_400_000;

function setup(over = {}) {
  const t = { now: 1_000_000, store: memoryDevices() };
  t.make = (more = {}) =>
    createDevices({
      store: t.store,
      admit: anyone,
      prefix: 'dev_',
      now: () => t.now,
      ...over,
      ...more,
    });
  t.d = t.make();
  t.ask = (q = {}) => {
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      name: 'My Mac',
      challenge: createHash('sha256').update(verifier).digest('base64url'),
      state: 's'.repeat(20),
      redirect,
      ...q,
    });
    return { verifier, query, redirect: query.get('redirect') };
  };
  t.code = async (a) => {
    const to = new URL(await t.d.approve(t.d.request(a.query), who));
    assert.equal(to.searchParams.get('state'), a.query.get('state'));
    return {
      code: to.searchParams.get('code'),
      verifier: a.verifier,
      redirect: a.redirect,
    };
  };
  t.connect = async () => t.d.exchange(await t.code(t.ask()));
  return t;
}
const fails = (code) => (e) => e.code === code;

test('a device trades a code for a token kept only as a hash', async () => {
  const t = setup();
  const c = await t.code(t.ask());
  const { token, device } = await t.d.exchange(c);
  assert.match(token, /^dev_/u);
  assert.equal((await t.d.get(`Bearer ${token}`)).id, device.id);
  assert.equal(await t.d.get(token), null);
  assert.equal(await t.d.get(undefined), null);
  assert.ok(!JSON.stringify(t.store.list()).includes(token));
  await assert.rejects(t.d.exchange(c), fails('expired'));
  assert.equal((await t.d.list()).length, 1);
  assert.equal(await t.d.revoke(device.id), true);
  assert.equal(await t.d.get(`Bearer ${token}`), null);
  assert.equal(await t.d.revoke(device.id), false);
});

test('a code needs its verifier and redirect and expires', async () => {
  const t = setup();
  const c = await t.code(t.ask());
  await assert.rejects(
    t.d.exchange({ ...c, verifier: t.ask().verifier }),
    fails('expired'),
  );
  await assert.rejects(t.d.exchange(c), fails('expired'));
  await assert.rejects(
    t.d.exchange({ ...(await t.code(t.ask())), redirect: `${redirect}x` }),
    fails('expired'),
  );
  const late = await t.code(t.ask());
  t.now += 121_000;
  await assert.rejects(t.d.exchange(late), fails('expired'));
  await assert.rejects(t.d.exchange({}), fails('expired'));
});

test('only loopback and listed app addresses receive codes', async () => {
  const t = setup({ redirects: ['com.example.app:/auth'] });
  for (const bad of [
    'https://evil.com/x',
    'http://localhost:5000/x',
    'http://127.0.0.1.evil.com:5000/x',
    'http://127.0.0.1:5000@evil.com/x',
    'http://127.0.0.1:5000/x?y=1',
    'http://127.0.0.1:99999/x',
    'com.other.app:/auth',
    'javascript:alert(1)',
  ])
    assert.throws(
      () => t.d.request(t.ask({ redirect: bad }).query),
      fails('invalid'),
      bad,
    );
  assert.throws(() => t.make({ redirects: ['https://evil.com/x'] }));
  assert.throws(
    () => t.d.request(t.ask({ challenge: 'x' }).query),
    fails('invalid'),
  );
  assert.throws(
    () => t.d.request(t.ask({ name: ' ' }).query),
    fails('invalid'),
  );
  const a = t.ask({ redirect: 'com.example.app:/auth', name: 'A\u202e\nB' });
  const r = t.d.request(a.query);
  assert.equal(r.name, 'A B');
  assert.match(
    t.d.deny(r),
    /^com\.example\.app:\/auth\?error=access_denied&state=/u,
  );
  assert.throws(() => t.d.deny({ ...r, redirect: 'https://evil.com' }));
  await t.d.exchange(await t.code(a));
});

test('sessions last while used and end when idle, refused, or rescoped', async () => {
  let ok = true;
  const t = setup({ admit: () => ok, limit: 2 });
  const { token } = await t.connect();
  const h = `Bearer ${token}`;
  t.now += 20 * DAY;
  assert.ok(await t.d.get(h));
  t.now += 20 * DAY;
  assert.ok(await t.d.get(h));
  assert.equal(await t.make({ scope: 'other' }).get(h), null);
  t.now += 31 * DAY;
  assert.equal(await t.d.get(h), null);
  const second = await t.connect();
  await t.connect();
  await assert.rejects(t.connect(), fails('full'));
  ok = false;
  assert.equal(await t.d.get(`Bearer ${second.token}`), null);
  assert.deepEqual(await t.d.list(), []);
  await assert.rejects(t.connect(), fails('refused'));
});
