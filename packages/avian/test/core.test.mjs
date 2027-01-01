import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentConformance } from '@utdk/agent/conformance';
import { clientCall } from '@utdk/protocol/conformance';
import { createAvian, openStore } from '../dist/core.js';
import { done, until } from './kit.mjs';

const tool = (operation, effect) => ({
  namespace: 'svc',
  operation,
  summary: `${operation} things`,
  effect,
  inputSchema: { type: 'object', properties: {} },
});

/** A core over in-memory tools. */
function core(programs, o = {}) {
  const calls = [];
  const store = o.store ?? openStore();
  const tools = {
    list: async () => [tool('read', 'observation'), tool('send', 'action')],
    call: async (ns, op, args, c) => {
      calls.push({ ns, op, args, c });
      if (o.call) return o.call(op, args, c);
      return { op, n: calls.length };
    },
  };
  const avian = createAvian({
    store,
    tools,
    program: async (name) =>
      programs[name] &&
      `export default async function (input: any) { ${programs[name]} }`,
    ...o.avian,
  });
  const run = (program, more) =>
    avian.run({ input: 'go', providerOptions: { program }, ...more });
  return { avian, store, calls, run };
}

test('passes the agent conformance suite', async () => {
  const { avian } = core({
    default: `return input.text.includes('conformance.echo')
      ? await tools.conformance.echo({ text: 'hi' })
      : 'Hello ' + input.text;`,
  });
  const cases = agentConformance(() => ({ call: clientCall(avian) }), {
    capabilities: avian.capabilities,
    model: 'm',
    pollMs: 10,
  });
  for (const c of cases) await c.run();
});

test('a question pauses the run and a new core resumes it', async () => {
  const programs = {
    p: `const a = await tools.svc.send({});
        const roll = Math.random() + Date.now();
        const said = await tools.avian.ask({ question: 'Which?', options: ['x'] });
        return { a, roll, said };`,
  };
  const one = core(programs);
  const r = await one.run('p');
  assert.equal(r.status, 'awaiting_tools');
  assert.deepEqual(r.pending[0].arguments, {
    question: 'Which?',
    options: ['x'],
  });
  await one.avian.close();

  const two = core(programs, { store: one.store });
  await assert.rejects(
    two.avian.submitToolResults({ id: r.id, results: [{ id: '9' }] }),
    { status: 409 },
  );
  const after = await two.avian.submitToolResults({
    id: r.id,
    results: [{ id: r.pending[0].id, result: 'x' }],
  });
  const got = JSON.parse(done(after));
  assert.equal(got.said, 'x');
  assert.equal(got.a.n, 1);
  assert.equal(two.calls.length, 0);
  assert.equal(after.usage.toolCalls, 2);
});

test('closing leaves runs to recover, and unsafe calls are not repeated', async () => {
  const programs = {
    p: `await tools.svc.read({});
        try { return await tools.svc.send({}); }
        catch (e) { return e.code + ': ' + e.message; }`,
    q: `return await tools.svc.read({});`,
  };
  const hang = (op, _a, c) =>
    new Promise((_, no) =>
      c.signal.addEventListener('abort', () => no(new Error('x'))),
    );
  const one = core(programs, {
    call: (op, a, c) => (op === 'send' ? hang(op, a, c) : { op }),
  });
  const going = one.run('p');
  await until('send', () => one.calls.length === 2);
  await one.avian.close();
  const { id } = await going;

  const two = core(programs, { store: one.store });
  assert.deepEqual(two.avian.recover(), [id]);
  await two.avian.idle();
  assert.match(done(await two.avian.get({ id })), /unknown/u);
  assert.equal(two.calls.length, 0);

  const three = core(programs, { call: hang });
  const reading = three.run('q');
  await until('read', () => three.calls.length === 1);
  await three.avian.close();
  const four = core(programs, { store: three.store });
  four.avian.recover();
  await four.avian.idle();
  done(await four.avian.get({ id: (await reading).id }));
  assert.equal(four.calls[0].c.key, three.calls[0].c.key);
});

test('limits stop runs', async () => {
  const k = core({
    loop: `for (;;) await tools.svc.read({});`,
    spin: `for (;;) {}`,
  });
  assert.equal(
    (await k.run('spin', { limits: { wallClockMs: 100 } })).stopReason,
    'wall_clock',
  );
  assert.equal(
    (await k.run('loop', { limits: { maxToolCalls: 3 } })).stopReason,
    'max_tool_calls',
  );
  assert.equal(k.calls.length, 3);
});

test('model calls count toward turn and token limits', async () => {
  const store = openStore();
  const seen = [];
  const avian = createAvian({
    store,
    tools: {
      list: async () => [
        { ...tool('createChatCompletion', 'action'), namespace: 'llm' },
      ],
      call: async (_n, _o, args) => {
        seen.push(args);
        return {
          choices: [{ message: { content: 'hi' } }],
          usage: { prompt_tokens: 6, completion_tokens: 4 },
        };
      },
    },
    program: async () =>
      `export default async () => { for (;;) { try { await tools.llm.createChatCompletion({}); } catch {} } }`,
  });
  const a = await avian.run({
    input: 'x',
    model: 'm1',
    limits: { maxTurns: 2 },
  });
  assert.equal(a.stopReason, 'max_turns');
  assert.equal(a.usage.totalTokens, 20);
  assert.equal(seen[0].model, 'm1');
  const b = await avian.run({ input: 'x', limits: { maxTokens: 15 } });
  assert.equal(b.stopReason, 'max_tokens');
  assert.equal(b.usage.turns, 2);
});

test('runs queue and can be cancelled', async () => {
  const k = core(
    {
      p: `return await tools.svc.read({});`,
      ask: `return await tools.avian.ask({ question: '?' })`,
    },
    {
      avian: { concurrency: 1 },
      call: (_o, _a, c) =>
        new Promise((_, no) =>
          c.signal.addEventListener('abort', () => no(new Error('x'))),
        ),
    },
  );
  const first = k.run('p');
  await until('first', () => k.calls.length === 1);
  const second = k.run('p');
  const [queued] = await until('queued', async () => {
    const q = await k.avian.list({ status: 'queued' });
    return q.length && q;
  });
  assert.deepEqual(await k.avian.cancel({ id: queued.id }), {
    cancelled: true,
  });
  assert.equal((await second).status, 'cancelled');
  assert.deepEqual(await k.avian.cancel({ id: k.calls[0].c.run }), {
    cancelled: true,
  });
  assert.equal((await first).status, 'cancelled');
  const asked = await k.run('ask');
  assert.deepEqual(await k.avian.cancel({ id: asked.id }), { cancelled: true });
  assert.deepEqual(await k.avian.cancel({ id: asked.id }), {
    cancelled: false,
  });
});

test('finds and describes tools, and reports bad programs', async () => {
  const k = core({
    p: `const [hit] = await tools.avian.find({ q: 'send' });
        const d = await tools.avian.describe({ call: hit.call });
        console.log('found');
        return [hit.call, d.effect];`,
    bad: `throw new Error('nope')`,
    syntax: `)(`,
  });
  const r = await k.run('p', { metadata: { a: 'b' } });
  assert.deepEqual(JSON.parse(done(r)), ['tools.svc.send', 'action']);
  assert.deepEqual(r.meta.logs, ['log: found']);
  assert.deepEqual(r.meta.metadata, { a: 'b' });
  assert.equal((await k.run('bad')).error.message, 'nope');
  await assert.rejects(k.run('syntax'), { status: 400 });
  await assert.rejects(k.run('none'), { status: 404 });
  await assert.rejects(k.run('../x'), { status: 400 });
  assert.equal(k.avian.prune(1), 0);
  assert.equal(k.avian.prune(-1), 2);
  assert.deepEqual(await k.avian.list(), []);
});
