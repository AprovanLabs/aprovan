// node --test infra/aws/alerts/relay.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { handle } from './relay.cjs';

const hash = createHash('sha256').update('k').digest('hex');
const req = (kind, path = '/alert/k', extra = {}) => ({
  rawPath: path,
  requestContext: { http: { method: 'POST' } },
  body: JSON.stringify({
    alerts: [
      {
        status: 'firing',
        labels: { alertname: 'box-down', posthog_event_kind: kind },
        annotations: { summary: 'firing', description: '0 logs in 10m' },
        startsAt: '2027-01-01T00:00:00Z',
        generatorURL: 'https://us.posthog.com/project/1/logs',
        ...extra,
      },
    ],
  }),
});
async function run(e) {
  const sent = [];
  const r = await handle(e, hash, async (...m) => sent.push(m));
  return { ...r, sent };
}

test('emails firing and broken alerts', async () => {
  const r = await run(req('firing'));
  assert.equal(r.body, 'sent');
  assert.equal(r.sent[0][0], 'ALERT: box-down');
  assert.match(r.sent[0][1], /0 logs in 10m[\s\S]*us\.posthog\.com/);
  assert.match((await run(req('broken'))).sent[0][0], /^ALERT BROKEN/);
});

test('stays quiet on resolve, single errors, and checks', async () => {
  for (const k of ['resolved', 'errored'])
    assert.deepEqual((await run(req(k))).sent, []);
  const r = await run(req('firing', '/check/k'));
  assert.equal(r.body, 'checked');
  assert.deepEqual(r.sent, []);
});

test('refuses wrong keys and unknown payloads', async () => {
  for (const p of ['/alert/x', '/', '/other/k', '/alert/k/x'])
    assert.equal((await run(req('firing', p))).statusCode, 404);
  assert.equal((await run(req('toString'))).statusCode, 400);
  assert.equal((await run({ ...req('firing'), body: '{' })).statusCode, 400);
});

test('drops foreign links and reads base64 bodies', async () => {
  const e = req('firing', '/alert/k', { generatorURL: 'https://evil.test/' });
  e.body = Buffer.from(e.body).toString('base64');
  e.isBase64Encoded = true;
  assert.doesNotMatch((await run(e)).sent[0][1], /evil/);
});
