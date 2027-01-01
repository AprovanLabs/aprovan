import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAvian, handler, openStore } from '../dist/index.js';
import { code, done, fakeMcp, kit, until } from './kit.mjs';

function core(programs, o = {}) {
  const store = o.store ?? openStore();
  const calls = [];
  const avian = createAvian({
    store,
    tools: {
      list: async (_run, uses) =>
        ['svc', 'llm']
          .filter((n) => !uses || uses.includes(n))
          .map((namespace) => ({
            namespace,
            operation: namespace === 'llm' ? 'createChatCompletion' : 'get',
            summary: 'x',
            effect: 'observation',
            inputSchema: { type: 'object' },
          })),
      call: async (ns, op, args, c) => {
        calls.push({ ns, op, args, c });
        return o.call ? o.call(calls.length, args) : {};
      },
    },
    program: async (n) =>
      programs[n] && `export default async function (input) { ${programs[n]} }`,
  });
  const run = (program, more) =>
    avian.run({ input: 'go', providerOptions: { program }, ...more });
  return { avian, store, calls, run };
}

test('bots supply a program, instructions, model, and access', async () => {
  const k = core({
    p: `await tools.llm.createChatCompletion({}).catch(() => 0);
        return [input.bot, input.instructions, input.namespaces];`,
  });
  k.avian.bots.put('ann', {
    program: 'p',
    instructions: 'Be kind.',
    model: 'm1',
    uses: ['llm'],
  });
  const r = await k.avian.run({
    input: 'x',
    instructions: 'Hurry.',
    providerOptions: { bot: 'ann' },
  });
  assert.deepEqual(JSON.parse(done(r)), ['ann', 'Be kind.\n\nHurry.', ['llm']]);
  assert.equal(k.calls[0].args.model, 'm1');
  assert.deepEqual(k.calls[0].c.uses, ['llm']);
  await assert.rejects(
    k.avian.run({ input: 'x', providerOptions: { bot: 'bob' } }),
    { status: 404 },
  );
});

test('bots are managed over HTTP', async () => {
  const h = handler(core({}).avian);
  const at = (method, path, body) =>
    h(
      new Request(`http://a${path}`, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  assert.equal((await at('PUT', '/bots/ann', { about: 'Plans' })).status, 200);
  assert.deepEqual(await (await at('GET', '/bots')).json(), [
    { name: 'ann', program: 'default', about: 'Plans' },
  ]);
  assert.equal((await at('PUT', '/bots/Bad', {})).status, 400);
  assert.equal((await at('PUT', '/bots/ann', { uses: 'x' })).status, 400);
  assert.equal((await at('DELETE', '/bots/ann')).status, 200);
  assert.equal((await at('GET', '/bots/ann')).status, 404);
});

test('a bot reaches only the connections it names', async (t) => {
  const k = await kit(t);
  k.program(
    'p',
    `const no = await tools.avian.call({ call: 'vfs.list', args: {} }).catch((e) => e.code);
     return [input.namespaces.sort(), no];`,
  );
  k.home.avian.bots.put('ann', { program: 'p', uses: ['keyvalue'] });
  const r = await k.run({ input: 'x', providerOptions: { bot: 'ann' } });
  assert.deepEqual(JSON.parse(done(r)), [['keyvalue', 'llm'], 'not_found']);
  await until('release', () => k.home.registry.holding().length === 0);
  assert.deepEqual(await k.home.registry.connections.allGrants(), []);
});

test('sleeps survive a restart and can be cancelled', async () => {
  const programs = {
    p: `await tools.svc.get({});
        await tools.avian.sleep({ for: 20 });
        await tools.avian.sleep({ for: '2.2s' });
        return 'awake';`,
    long: `return await tools.avian.sleep({ for: '3d' })`,
    bad: `return await tools.avian.sleep({ for: 'soon' })`,
  };
  const one = core(programs);
  const r = await one.run('p');
  assert.equal(r.status, 'queued');
  assert.ok(r.meta.wakeAt);
  await one.avian.close();
  const two = core(programs, { store: one.store });
  assert.deepEqual(two.avian.recover(), [r.id]);
  const after = await until('wake', async () => {
    const x = await two.avian.get({ id: r.id });
    return x.status === 'succeeded' && x;
  });
  assert.equal(after.output, 'awake');
  assert.equal(after.meta.wakeAt, undefined);
  assert.equal(two.calls.length, 0);

  const l = await two.run('long');
  assert.deepEqual(await two.avian.cancel({ id: l.id }), { cancelled: true });
  assert.match((await two.run('bad')).error.message, /duration/u);
});

test('retried calls back off, durably when the wait is long', async () => {
  const programs = {
    p: `return await tools.avian.call({ call: 'svc.get', retry: { attempts: 3, delay: 10 } })`,
    slow: `return await tools.avian.call({ call: 'svc.get', retry: { attempts: 2, delay: 2100 } })`,
  };
  const boom = (status) => Object.assign(new Error('boom'), { status });
  const k = core(programs, {
    call: (n) => {
      if (n < 3) throw boom(503);
      return 'ok';
    },
  });
  assert.equal(done(await k.run('p')), 'ok');
  assert.equal(k.calls.length, 3);

  const never = core(programs, {
    call: () => {
      throw boom(400);
    },
  });
  assert.equal((await never.run('p')).error.message, 'boom');
  assert.equal(never.calls.length, 1);

  const slow = core(programs, {
    call: () => {
      throw boom(503);
    },
  });
  const r = await slow.run('slow');
  assert.equal(r.status, 'queued');
  const end = await until('retry', async () => {
    const x = await slow.avian.get({ id: r.id });
    return x.status === 'failed' && x;
  });
  assert.equal(end.error.message, 'boom');
  assert.equal(slow.calls.length, 2);
});

/** A Workspace holding one task. */
async function workspace(t) {
  const w = {
    reports: [],
    task: {
      id: 't1',
      path: 'tasks/t1',
      title: 'Move the launch',
      place: 'launch.md',
      status: 'active',
      assigned: true,
      messages: [
        {
          kind: 'user',
          state: 'pending',
          from: 'person',
          body: { text: 'Move it' },
        },
      ],
    },
  };
  const no = (text) => ({ isError: true, content: [{ type: 'text', text }] });
  w.mcp = await fakeMcp(t, 'wsrun_secret_token', {
    workspace_list: () => ({ entries: [w.task] }),
    workspace_read: ({ path }) =>
      path === 'tasks/t1'
        ? w.task
        : path === 'skills/aprovan-workspace'
          ? { text: 'Guide: use workspace_read.' }
          : { path, text: 'Launch is Friday.' },
    workspace_write: ({ patch }) => {
      const news = w.task.messages.some((m) => m.state === 'pending');
      if (news && (patch.status === 'done' || patch.ask))
        return no('A new message arrived for this task.');
      w.reports.push(patch);
      for (const m of w.task.messages)
        m.state = patch.status === 'active' ? 'active' : 'handled';
      if (patch.ask) w.task.status = 'review';
      else if (patch.status) w.task.status = patch.status;
      return w.task;
    },
    registry_call: () => ({ ok: true }),
  });
  w.k = await kit(t, { privateOrigins: [w.mcp.origin] });
  w.launch = () =>
    w.k.run({
      input: 'A task is waiting for you: tasks/t1',
      session: 'workspace/t1',
      metadata: { task: 't1' },
      mcp: [{ name: 'workspace', url: w.mcp.url, token: 'wsrun_secret_token' }],
    });
  return w;
}

test('the workspace program asks on the task and continues later', async (t) => {
  const w = await workspace(t);
  w.k.reply = (_m, n) =>
    n === 0
      ? code(
          `return await tools.mcp.workspace.workspace_read({ path: 'files/launch.md' })`,
        )
      : code(`await tools.avian.ask({ question: 'Which day?', options: ['Sat', 'Sun'] });
              throw new Error('unreachable');`);
  const r = await w.launch();
  assert.equal(r.meta.program, 'workspace');
  assert.equal(done(r), 'Asked: Which day?');
  assert.deepEqual(w.reports.at(-1), {
    ask: { question: 'Which day?', options: ['Sat', 'Sun'] },
  });
  const [system, user] = w.k.model.seen[0].messages;
  assert.match(system.content, /Guide: use workspace_read/u);
  assert.match(system.content, /registry_search/u);
  assert.match(user.content, /About: files\/launch.md\n\nMove it/u);

  w.task.status = 'active';
  w.task.messages.push({
    kind: 'answer',
    state: 'pending',
    from: 'person',
    body: { question: 'Which day?', answer: 'Sat' },
  });
  w.k.reply = () => 'Moved to Saturday.';
  assert.equal(done(await w.launch()), 'Moved to Saturday.');
  const sent = w.k.model.seen.at(-1).messages;
  assert.match(sent[1].content, /Move it/u);
  assert.match(sent.at(-1).content, /answered: Sat/u);
  assert.deepEqual(w.reports.at(-1), {
    status: 'done',
    result: 'Moved to Saturday.',
  });
  assert.match(done(await w.launch()), /no longer mine/u);
});

test('the workspace program picks up news and reports failures', async (t) => {
  const w = await workspace(t);
  w.k.reply = (_m, n) => {
    if (n === 0)
      w.task.messages.push({
        kind: 'user',
        state: 'pending',
        from: 'person',
        body: 'Also tell Sam',
      });
    return `Reply ${n}`;
  };
  assert.equal(done(await w.launch()), 'Reply 1');
  assert.equal(w.k.model.seen[1].messages.at(-1).content, 'Also tell Sam');

  w.task.status = 'active';
  w.k.reply = () => ({ cut: true });
  assert.equal((await w.launch()).status, 'failed');
  assert.match(w.reports.at(-1).error, /too long/u);
});
