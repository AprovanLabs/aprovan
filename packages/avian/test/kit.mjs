import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeModel } from '../dist/demo.js';
import { openAvian } from '../dist/index.js';

export { code } from '../dist/demo.js';

/** A home in a temporary directory with a scripted model. */
export async function kit(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'avian-'));
  const k = { dir, reply: () => 'Hello.' };
  k.model = await fakeModel((m, n) => k.reply(m, n));
  const open = () => openAvian({ dir, ...options });
  k.home = await open();
  k.reopen = async () => {
    await k.home.close();
    k.home = await open();
  };
  k.program = (name, body) => {
    writeFileSync(
      join(dir, 'files/programs', `${name}.ts`),
      `export default async function (input: any) { ${body} }`,
    );
    return { input: 'go', providerOptions: { program: name } };
  };
  k.run = (args) => k.home.avian.run(args);
  t.after(async () => {
    await k.home.close();
    await k.model.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await k.home.registry.connect({
    provider: 'openrouter',
    token: 'model-key-123',
    options: { baseUrl: k.model.url },
  });
  return k;
}

export const done = (r) => {
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error ?? r));
  return r.output ?? '';
};

export async function until(what, check) {
  for (let i = 0; i < 400; i++) {
    const v = await check();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** An MCP server whose tools are functions. */
export async function fakeMcp(t, token, tools) {
  const { createServer } = await import('node:http');
  const { listen, shut } = await import('../dist/demo.js');
  const m = { calls: [] };
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end('no');
      return;
    }
    const { id, method, params } = JSON.parse(text);
    let result;
    if (method === 'server/discover')
      result = { supportedVersions: ['2026-07-28'], capabilities: {} };
    else if (method === 'tools/list')
      result = {
        tools: Object.keys(tools).map((name) => ({
          name,
          description: `Does ${name}`,
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: /read|list|search|info/u.test(name) },
        })),
      };
    else {
      m.calls.push(params);
      const got = await tools[params.name](params.arguments ?? {});
      result = got?.isError
        ? got
        : {
            structuredContent: got,
            content: [{ type: 'text', text: JSON.stringify(got) }],
          };
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: { resultType: 'complete', ...result },
      }),
    );
  });
  m.origin = await listen(server);
  m.url = `${m.origin}/mcp`;
  t.after(() => shut(server));
  return m;
}
