import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { rulesConformance } from '@utdk/rules/conformance';
import { demoReply, fakeModel } from '../dist/demo.js';
import { openAvian } from '../dist/index.js';
import { code, done, kit } from './kit.mjs';

test('the default loop uses files, rules, and the shell', async (t) => {
  const k = await kit(t);
  k.reply = demoReply;
  const out = done(await k.run({ input: 'Note it', session: 's' }));
  assert.match(out, /"words":4,"shouted":"LAUNCH MOVES TO SATURDAY\."/u);
  assert.equal(k.model.seen[0].auth, 'Bearer model-key-123');
  assert.match(k.model.seen[1].messages.at(-1).content, /tools\.vfs\.write/u);
  k.reply = () => 'Again.';
  await k.reopen();
  done(await k.run({ input: 'More', session: 's', model: 'other' }));
  const last = k.model.seen.at(-1);
  assert.equal(last.model, 'other');
  assert.equal(last.messages[1].content, 'Note it');
});

test('Registry grants decide what a program may call', async (t) => {
  const k = await kit(t);
  await k.home.registry.connect({ provider: 'github', token: 'unused-key' });
  const got = JSON.parse(
    done(
      await k.run(
        k.program(
          'probe',
          `const tried = async (f) => { try { await f(); return 'ran'; } catch (e) { return e.code; } };
           return {
             write: await tried(() => tools.github.issues.create({ owner: 'a', repo: 'b', title: 'c' })),
             none: await tried(() => tools.avian.call({ call: 'agent.run' })),
             escape: typeof process + typeof fetch + typeof require,
           };`,
        ),
      ),
    ),
  );
  assert.equal(got.write, 'permission_denied');
  assert.equal(got.none, 'not_found');
  assert.equal(got.escape, 'undefinedundefinedundefined');
});

test('rules pass their conformance suite', async (t) => {
  const k = await kit(t);
  const call = (op, args) =>
    k.home.registry.tools.call('rules', op, args, {
      run: 'r',
      key: 'k',
      signal: new AbortController().signal,
    });
  for (const c of rulesConformance(() => ({ call }))) await c.run();
});

test('shells belong to one run', async (t) => {
  const k = await kit(t);
  const id = done(
    await k.run(k.program('a', 'return (await tools.sandbox.create({})).id')),
  );
  const r = await k.run(
    k.program(
      'b',
      `return (await tools.sandbox.list({})).length + ' ' + await tools.sandbox.get({ id: '${id}' }).catch((e) => e.status)`,
    ),
  );
  assert.equal(done(r), '0 404');
});

test('a run can rewrite its loop, and the rewrite survives a restart', async (t) => {
  const k = await kit(t);
  const next = `export default async () => 'rewritten';`;
  k.reply = (_m, n) =>
    n === 0
      ? code(
          `await tools.vfs.write({ path: 'programs/default.ts', content: ${JSON.stringify(next)} });`,
        )
      : 'Rewrote it.';
  assert.equal(done(await k.run({ input: 'x' })), 'Rewrote it.');
  await k.reopen();
  assert.equal(done(await k.run({ input: 'x' })), 'rewritten');
  rmSync(join(k.dir, 'files/programs/default.ts'));
  await k.reopen();
  assert.match(
    readFileSync(join(k.dir, 'files/programs/default.ts'), 'utf8'),
    /Avian/u,
  );
});

test('connections can be replaced and removed', async (t) => {
  const k = await kit(t);
  const { registry } = k.home;
  await assert.rejects(registry.connect({ provider: 'xai' }));
  await registry.connect({
    provider: 'xai',
    token: 'second-key',
    options: { baseUrl: k.model.url },
  });
  done(await k.run({ input: 'x' }));
  assert.equal(k.model.seen[0].auth, 'Bearer second-key');
  await assert.rejects(registry.disconnect('vfs'), { status: 409 });
  await registry.disconnect('llm');
  assert.match(
    (await k.run({ input: 'x' })).error.message,
    /No model is connected/u,
  );
  await assert.rejects(openAvian({ dir: k.dir }), { status: 409 });
});

test('the command line connects, runs, and answers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avian-cli-'));
  const model = await fakeModel(() => 'From the model');
  t.after(async () => {
    await model.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bin = fileURLToPath(new URL('../bin/avian.mjs', import.meta.url));
  const cli = async (...args) =>
    (
      await promisify(execFile)(process.execPath, [bin, ...args], {
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          AVIAN_HOME: dir,
          AVIAN_KEY: 'cli-key-123',
        },
      })
    ).stdout.trim();
  assert.match(
    await cli('connect', 'openrouter', '--base-url', model.url),
    /Connected llm/u,
  );
  assert.match(await cli('connections'), /llm\topenrouter\tall/u);
  assert.equal(await cli('run', 'Say', 'hi'), 'From the model');
  writeFileSync(
    join(dir, 'files/programs/ask.ts'),
    `export default async () => 'hi ' + (await tools.avian.ask({ question: 'Name?' }));`,
  );
  const asked = JSON.parse(await cli('run', 'x', '--program', 'ask', '--json'));
  assert.equal(await cli('answer', asked.id, 'Ada'), 'hi Ada');
  assert.equal(JSON.parse(await cli('runs', '--json')).length, 2);
  await assert.rejects(cli('nope'), { code: 2 });
});
