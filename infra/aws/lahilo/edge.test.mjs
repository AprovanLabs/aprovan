// node --test infra/aws/lahilo/edge.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./edge.js', import.meta.url), 'utf8');
const handler = vm.runInNewContext(`${source}\nhandler`);
const get = (uri) => JSON.parse(JSON.stringify(handler({ request: { method: 'GET', uri, headers: {} } })));

test('serves the app at the root and files as they are', () => {
  assert.equal(get('/').uri, '/index.html');
  for (const p of ['/index.html', '/version.json', '/assets/a-1.js', '/content/index.json', '/privacy.html'])
    assert.equal(get(p).uri, p);
});

test('serves the privacy policy at its current and earlier paths', () => {
  for (const p of ['/privacy', '/privacy/', '/account/privacy-policy', '/account/request-android-account-deletion'])
    assert.equal(get(p).uri, '/privacy.html');
});

test('reports AI off and has no other API', () => {
  const r = get('/api/ai/status');
  assert.equal(r.statusCode, 200);
  assert.deepEqual(JSON.parse(r.body.data), { mode: 'off', needsCode: false, remaining: 0, imports: false });
  for (const p of ['/api', '/api/ai', '/api/health']) assert.equal(get(p).statusCode, 404);
});

test('has no app-link files', () => {
  for (const p of ['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json'])
    assert.equal(get(p).statusCode, 404);
});

test('sends old links home', () => {
  for (const p of ['/reader/public:demo:the_odyssey', '/orgs/x/', '/tutorials/reader']) {
    const r = get(p);
    assert.equal(r.statusCode, 302);
    assert.equal(r.headers.location.value, '/');
  }
});
