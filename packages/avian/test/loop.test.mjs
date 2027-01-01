import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costOf, createAvian, openSpend, openStore } from '../dist/index.js';
import { code, done, kit } from './kit.mjs';

const last = (k) => JSON.parse(k.model.seen.at(-1).messages.at(-1).content);

test('the loop runs TypeScript and reports logs and errors', async (t) => {
  const k = await kit(t);
  const script = [
    code(
      '// Add numbers\nconst n: number = 2;\nconsole.log("hi");\nreturn n * 2;',
    ),
    code('throw new Error("broke")'),
    code('return ('),
    'Finished.',
  ];
  k.reply = (_m, n) => script[n];
  const r = await k.run({ input: 'go', instructions: 'Be brief.' });
  assert.equal(done(r), 'Finished.');
  const first = k.model.seen[0];
  assert.equal(first.tools[0].function.name, 'run');
  assert.match(first.messages[0].content, /Be brief\.$/u);
  assert.equal(r.turns[0].text, 'Add numbers');
  const results = k.model.seen
    .at(-1)
    .messages.filter((m) => m.role === 'tool')
    .map((m) => JSON.parse(m.content));
  assert.deepEqual(results[0], { value: 4, logs: ['hi'] });
  assert.equal(results[1].error, 'broke');
  assert.match(results[2].error, /does not compile/u);
});

test('cut-off replies are retried and the last turn must answer', async (t) => {
  const k = await kit(t);
  k.reply = (_m, n) => (n === 0 ? { cut: true } : code('return 1'));
  await k.run({ input: 'go', limits: { maxTurns: 3 } });
  assert.equal(k.model.seen.length, 3);
  assert.ok(k.model.seen[1].max_tokens > k.model.seen[0].max_tokens);
  assert.match(k.model.seen[1].messages[0].content, /cut off/u);
});

test('the last turn asks for an answer', async (t) => {
  const k = await kit(t);
  k.reply = (_m, n) => (n === 0 ? code('return 1') : 'Out of turns.');
  assert.equal(
    done(await k.run({ input: 'go', limits: { maxTurns: 2 } })),
    'Out of turns.',
  );
  assert.equal(k.model.seen[1].tool_choice, 'none');
});

test('long context is trimmed around the request', async (t) => {
  const k = await kit(t);
  k.reply = (_m, n) => (n < 9 ? code('return "x".repeat(100000)') : 'Enough.');
  done(await k.run({ input: 'The request', session: 's' }));
  const sent = k.model.seen.at(-1).messages;
  assert.equal(sent[1].content, 'The request');
  assert.equal(sent[2].role, 'assistant');
  assert.ok(JSON.stringify(sent).length < 300_000);
  assert.match(sent.at(-1).content, /middle truncated/u);
  k.reply = () => 'Again.';
  done(await k.run({ input: 'Next', session: 's' }));
  assert.equal(k.model.seen.at(-1).messages[1].content, 'The request');
});

test('a question inside code resumes without repeating work', async (t) => {
  const k = await kit(t);
  k.reply = (m) =>
    m.at(-1).role === 'tool'
      ? m.at(-1).content
      : code(`await tools.keyvalue.set({ key: 'a', value: 1 });
              return await tools.avian.ask({ question: 'Which?' });`);
  const r = await k.run({ input: 'go' });
  assert.equal(r.status, 'awaiting_tools');
  await k.reopen();
  const after = await k.home.avian.submitToolResults({
    id: r.id,
    results: [{ id: r.pending[0].id, result: 'this' }],
  });
  assert.deepEqual(JSON.parse(done(after)), { value: 'this' });
  assert.equal(k.model.seen.length, 2);
  assert.deepEqual(last(k), { value: 'this' });
});

test('daily limits stop runs', async (t) => {
  const k = await kit(t, { spend: { calls: 2, price: 1000 } });
  k.reply = () => code('return 1');
  const r = await k.run({ input: 'go' });
  assert.equal(r.status, 'failed');
  assert.match(r.error.message, /limit of 2 model calls/u);
  assert.equal(k.model.seen.length, 2);
  assert.ok(Math.abs(r.usage.costUsd - 0.03) < 1e-9);
  k.home.spend.set({ calls: null, usd: 0.02 });
  assert.match((await k.run({ input: 'go' })).error.message, /budget/u);
  await k.reopen();
  assert.equal(k.home.spend.usage().limits.usd, 0.02);
  assert.throws(() => k.home.spend.set({ usd: -1 }), { status: 400 });
});

test('prices come from the reply, the table, or the fallback', () => {
  const usage = { prompt_tokens: 1e6, completion_tokens: 1e6 };
  assert.equal(costOf({ usage: { ...usage, cost: 0.5 } }, 9), 0.5);
  assert.equal(costOf({ model: 'x-ai/grok-4.7', usage }, 9), 8);
  assert.equal(costOf({ model: 'claude-sonnet-5.6', usage }, 9), 12);
  assert.equal(costOf({ model: 'other', usage }, 9), 18);
  assert.equal(openSpend(openStore()).usage().limits.calls, 400);
});

test('nested programs, slow code, and a responsive host', async () => {
  const programs = {
    outer: `const a = await tools.avian.run({ program: 'inner', input: 2 });
            const b = await tools.avian.run({ code: 'for (;;) {}', timeoutMs: 300 });
            await tools.avian.ask({ question: '?' });
            return [a, b.error];`,
    inner: 'return input * 3',
    deep: `return await tools.avian.run({ program: 'deep' })`,
  };
  const avian = createAvian({
    store: openStore(),
    tools: { list: async () => [], call: async () => null },
    program: async (n) =>
      `export default async function (input) { ${programs[n]} }`,
  });
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  const r = await avian.run({
    input: 'x',
    providerOptions: { program: 'outer' },
  });
  clearInterval(timer);
  assert.ok(ticks > 5, `host ticked ${ticks} times`);
  const after = await avian.submitToolResults({
    id: r.id,
    results: [{ id: r.pending[0].id, result: 1 }],
  });
  assert.deepEqual(JSON.parse(done(after)), [6, 'The code took too long']);
  const deep = await avian.run({
    input: 'x',
    providerOptions: { program: 'deep' },
  });
  assert.match(deep.error.message, /nested too deeply/u);
});
