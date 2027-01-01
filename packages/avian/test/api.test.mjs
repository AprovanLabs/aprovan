import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { agentConformance } from '@utdk/agent/conformance';
import { createRemoteAgentClient } from '@utdk/agent/remote';
import { clientCall } from '@utdk/protocol/conformance';
import { serve } from '../dist/index.js';
import { code, done, fakeMcp, kit, until } from './kit.mjs';

const token = 'api-token-for-tests';
const headers = { authorization: `Bearer ${token}` };

async function api(t) {
  const mcp = await fakeMcp(t, 'lent-secret-token', {
    read: () => ({ hello: 'world' }),
    echo: () => ({ said: 'lent-secret-token' }),
  });
  const k = await kit(t, { privateOrigins: [mcp.origin] });
  const server = await serve(k.home.avian, { token, port: 0 });
  t.after(() => server.close());
  k.mcp = mcp;
  k.lent = [{ name: 'lent', url: mcp.url, token: 'lent-secret-token' }];
  k.client = await createRemoteAgentClient({ baseUrl: server.url, headers });
  k.fetch = (path, more = {}) =>
    fetch(server.url + path, {
      ...more,
      headers: { ...headers, ...more.headers },
    });
  return k;
}

test('the HTTP API passes remote-driver conformance', async (t) => {
  const k = await api(t);
  k.reply = (m) =>
    m.length === 2 && m[1].content.includes('conformance.echo')
      ? code(`return await tools.conformance.echo({ text: 'hi' })`)
      : 'Hello.';
  assert.equal(k.client.capabilities.locality, 'remote');
  assert.equal(k.client.capabilities.mcp, true);
  const cases = agentConformance(() => ({ call: clientCall(k.client) }), {
    capabilities: k.client.capabilities,
    model: 'm',
    mcp: k.lent,
    pollMs: 10,
  });
  assert.ok(cases.length >= 7);
  for (const c of cases) await c.run();
  await until('release', () => k.home.registry.holding().length === 0);
});

test('refuses callers without the token', async (t) => {
  const k = await api(t);
  assert.equal(
    (await k.fetch('/health', { headers: { authorization: '' } })).status,
    200,
  );
  const r = await k.fetch('/runs', { headers: { authorization: 'Bearer x' } });
  assert.equal(r.status, 401);
  assert.deepEqual(await (await k.fetch('/runs')).json(), []);
  assert.equal((await k.fetch('/runs/nope/events')).status, 404);
  assert.equal(
    (await k.fetch('/runs', { method: 'POST', body: '{' })).status,
    400,
  );
});

test('lent access belongs to one run and ends with it', async (t) => {
  const k = await api(t);
  const args = k.program(
    'p',
    `const a = await tools.mcp.lent.read({});
     const b = await tools.mcp.lent.echo({});
     await tools.avian.ask({ question: 'Go on?' });
     return [a, b, await tools.mcp.lent.read({})];`,
  );
  const one = await k.client.run({ ...args, mcp: k.lent, idempotencyKey: 'k' });
  assert.equal(one.status, 'awaiting_tools', JSON.stringify(one));
  const two = await k.client.run({ ...args, mcp: k.lent });
  assert.equal(two.status, 'awaiting_tools');
  const other = await k.client.run(args);
  assert.equal(other.status, 'failed');
  assert.ok(!(await k.home.registry.list()).some((c) => c.kind === 'mcp'));
  assert.equal(
    (await k.client.run({ ...args, idempotencyKey: 'k' })).id,
    one.id,
  );

  // Lent access survives a restart.
  await k.reopen();
  const after = await k.home.avian.submitToolResults({
    id: one.id,
    results: [{ id: one.pending[0].id, result: 'yes' }],
  });
  const got = JSON.parse(done(after));
  assert.deepEqual(got[2], { hello: 'world' });
  assert.ok(!after.output.includes('lent-secret-token'));
  await k.home.avian.cancel({ id: two.id });
  await until('release', () => k.home.registry.holding().length === 0);
  assert.ok(
    !readFileSync(join(k.dir, 'avian.db')).includes('lent-secret-token'),
  );

  await assert.rejects(
    k.run({ ...args, mcp: [{ ...k.lent[0], token: 'wrong-token-1' }] }),
    (e) => e.status === 400 && !e.message.includes('wrong-token-1'),
  );
  await assert.rejects(
    k.run({ ...args, mcp: [{ ...k.lent[0], expiresAt: '2000-01-01' }] }),
    { status: 400 },
  );
  assert.deepEqual(k.home.registry.holding(), []);
});

test('other private addresses stay closed', async (t) => {
  const k = await api(t);
  for (const url of ['http://127.0.0.1:9/mcp', 'https://10.0.0.1/mcp'])
    await assert.rejects(
      k.client.run({ input: 'x', mcp: [{ name: 'a', url }] }),
      {
        status: 400,
      },
    );
});

test('events follow a run to its end', async (t) => {
  const k = await api(t);
  const run = await k.client.run(
    k.program(
      'p',
      `await tools.keyvalue.get({ key: 'a' });
       return await tools.avian.ask({ question: '?' });`,
    ),
  );
  const res = await k.fetch(`/runs/${run.id}/events`);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const text = res.text();
  await k.client.submitToolResults({
    id: run.id,
    results: [{ id: run.pending[0].id, result: 'fine' }],
  });
  const seen = (await text)
    .split('\n\n')
    .filter(Boolean)
    .map((e) => JSON.parse(e.split('data: ')[1]));
  assert.equal(seen[0].toolCalls[0].name, 'keyvalue.get');
  assert.equal(seen[1].status, 'awaiting_tools');
  assert.equal(seen.at(-1).output, 'fine');
  const later = await (
    await k.fetch(`/runs/${run.id}/events`, {
      headers: { 'last-event-id': '0' },
    })
  ).text();
  assert.ok(!later.includes('keyvalue.get'));
  assert.match(later, /avian.ask/u);
  assert.match(later, /succeeded/u);
});

test('commands reach a running server', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avian-'));
  const bin = fileURLToPath(new URL('../bin/avian.mjs', import.meta.url));
  const env = { PATH: process.env.PATH, HOME: dir, AVIAN_HOME: dir };
  const child = spawn(process.execPath, [bin, 'serve', '--port', '0'], { env });
  const exited = new Promise((r) => child.on('exit', r));
  t.after(async () => {
    child.kill('SIGTERM');
    await exited;
    rmSync(dir, { recursive: true, force: true });
  });
  let said = '';
  child.stdout.on('data', (d) => (said += d));
  const url = await until(
    'server',
    () => /(http:\/\/[\d.:]+)\./u.exec(said)?.[1],
  );
  const cli = (...a) =>
    promisify(execFile)(process.execPath, [bin, ...a], { env });
  assert.match((await cli('programs')).stdout, /default/u);
  await assert.rejects(cli('nope'), { code: 2 });
  const r = await fetch(`${url}/capabilities`, {
    headers: {
      authorization: `Bearer ${readFileSync(join(dir, 'token'), 'utf8')}`,
    },
  });
  assert.equal(r.status, 200);
  child.kill('SIGTERM');
  assert.equal(await exited, 0);
  assert.ok(!readdirSync(dir).includes('cli.sock'));
});
