import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cron } from '../dist/cron.js';
import { createAvian, openStore, openTriggers, serve } from '../dist/index.js';
import { done } from './kit.mjs';

const next = (c, from, tz) =>
  new Date(cron(c, tz).next(Date.parse(from))).toISOString();

test('cron schedules', () => {
  assert.equal(
    next('*/15 * * * *', '2027-01-01T10:07:30Z'),
    '2027-01-01T10:15:00.000Z',
  );
  assert.equal(
    next('0 9 * * mon-fri', '2027-01-01T10:00:00Z'),
    '2027-01-04T09:00:00.000Z',
  );
  assert.equal(
    next('0 0 29 2 *', '2027-01-01T00:00:00Z'),
    '2028-02-29T00:00:00.000Z',
  );
  assert.equal(
    next('0 9 * * *', '2027-01-01T00:00:00Z', 'America/Chicago'),
    '2027-01-01T15:00:00.000Z',
  );
  // Across the start of daylight saving time.
  assert.equal(
    next('30 0 * * 1', '2027-03-13T12:00:00Z', 'America/Chicago'),
    '2027-03-15T05:30:00.000Z',
  );
  assert.equal(
    next('0 12 * * 0', '2027-01-01T00:00:00Z'),
    next('0 12 * * 7', '2027-01-01T00:00:00Z'),
  );
  for (const c of ['* * *', '60 * * * *', '*/0 * * * *', 'a * * * *'])
    assert.throws(() => cron(c));
  assert.throws(() => cron('* * * * *', 'Mars/Base'));
});

function setup() {
  const store = openStore();
  const avian = createAvian({
    store,
    tools: { list: async () => [], call: async () => null },
    program: async (n) =>
      `export default async (input) => ${n === 'wait' ? "await tools.avian.ask({ question: '?' })" : 'input.text'}`,
  });
  avian.bots.put('echo', {});
  avian.bots.put('slow', { program: 'wait' });
  return { avian, store, triggers: openTriggers(store, avian) };
}

test('schedules fire once when due', async () => {
  const { avian, triggers } = setup();
  const t = triggers.put('daily', {
    bot: 'echo',
    cron: '0 9 * * *',
    input: 'Plan',
  });
  const due = Date.parse(t.next);
  await triggers.tick(due - 1);
  assert.equal((await avian.list()).length, 0);
  await triggers.tick(due + 3 * 86_400_000);
  await triggers.tick(due + 3 * 86_400_000);
  await avian.idle();
  const runs = await avian.list();
  assert.equal(runs.length, 1);
  assert.equal(done(runs[0]), 'Plan');
  assert.deepEqual(runs[0].meta.metadata.trigger, 'daily');
  assert.equal(triggers.get('daily').last.run, runs[0].id);
  assert.equal(triggers.put('daily', { ...t, paused: true }).next, undefined);
  assert.throws(() => triggers.put('x', { bot: 'nobody' }), { status: 400 });
  assert.throws(() => triggers.put('x', { bot: 'echo', cron: '0 0 31 2 *' }), {
    status: 400,
  });
});

test('a trigger waits for its previous run', async () => {
  const { avian, triggers } = setup();
  triggers.put('t', { bot: 'slow' });
  const r = await triggers.fire('t');
  await avian.idle();
  await assert.rejects(triggers.fire('t'), { status: 409 });
  assert.equal(triggers.get('t').last.run, r.id);
  avian.bots.remove('slow');
  await avian.cancel({ id: r.id });
  await assert.rejects(triggers.fire('t'), { status: 404 });
  assert.match(triggers.get('t').last.skipped, /No bot/u);
});

test('webhooks start runs without the API token', async (t) => {
  const { avian, triggers } = setup();
  const token = 'api-token-for-tests';
  const s = await serve(avian, { token, port: 0, triggers });
  t.after(() => s.close());
  const made = await (
    await fetch(`${s.url}/triggers/in`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ bot: 'echo', input: 'Look', overlap: true }),
    })
  ).json();
  const post = (path, key) =>
    fetch(s.url + path, {
      method: 'POST',
      body: '{"n":1}',
      headers: key ? { 'idempotency-key': key } : {},
    });
  const res = await post(made.hook, 'k1');
  assert.equal(res.status, 202);
  const { run } = await res.json();
  assert.equal((await (await post(made.hook, 'k1')).json()).run, run);
  await avian.idle();
  assert.equal(
    done(await avian.get({ id: run })),
    'Look\n\nData received:\n{"n":1}',
  );
  assert.equal(triggers.put('in', { bot: 'echo' }).hook, made.hook);
  assert.equal((await fetch(`${s.url}/triggers`)).status, 401);
  triggers.remove('in');
  assert.equal((await post(made.hook)).status, 404);
});
