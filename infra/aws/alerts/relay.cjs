// Emails PostHog log alerts through SNS. alerts.sh puts this file in the stack.
const { createHash, timingSafeEqual } = require('node:crypto');

const SENT = { firing: 'ALERT', broken: 'ALERT BROKEN' };
const QUIET = new Set(['resolved', 'errored']);
const sha = (s) => createHash('sha256').update(s).digest();
const line = (v, max) =>
  String(v ?? '')
    .replace(/[^\x20-\x7e]+/g, ' ')
    .trim()
    .slice(0, max);
const reply = (statusCode, body) => ({ statusCode, body });

/** Turns a webhook request into an email, or says why there is none. */
function read(event, keyHash) {
  const [, mode, key = '', ...rest] = (event.rawPath ?? '').split('/');
  if (
    event.requestContext?.http?.method !== 'POST' ||
    rest.length ||
    !['alert', 'check'].includes(mode) ||
    !timingSafeEqual(sha(key), Buffer.from(keyHash, 'hex'))
  )
    return { status: 404 };
  let a;
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString()
      : event.body;
    a = JSON.parse(raw).alerts[0];
    if (!a.labels.alertname) throw new Error();
  } catch {
    return { status: 400 };
  }
  const kind = a.labels.posthog_event_kind ?? a.status;
  if (QUIET.has(kind)) return { status: 200, kind };
  if (!Object.hasOwn(SENT, kind)) return { status: 400 };
  const n = a.annotations ?? {};
  const link = String(a.generatorURL ?? '');
  const text = [
    line(n.summary, 300),
    line(n.description, 1000),
    line(n.error, 500),
    kind === 'broken' ? 'PostHog stopped checking this alert. Reset it.' : '',
    a.startsAt ? `Since ${line(a.startsAt, 40)}` : '',
    /^https:\/\/us\.posthog\.com\/[\w\-./?=&%#]*$/.test(link) ? link : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    status: 200,
    kind,
    check: mode === 'check',
    subject: line(`${SENT[kind]}: ${a.labels.alertname}`, 99),
    text: text || 'No details.',
  };
}

async function handle(event, keyHash, publish) {
  const m = read(event, keyHash);
  if (m.status !== 200) return reply(m.status, 'refused');
  if (!m.subject) return reply(200, 'ignored');
  // Names and kinds only, so a check can be confirmed in the logs.
  console.log(JSON.stringify({ alert: m.subject, sent: !m.check }));
  if (!m.check) await publish(m.subject, m.text);
  return reply(200, m.check ? 'checked' : 'sent');
}

async function handler(event) {
  return handle(event, process.env.KEY_HASH, async (Subject, Message) => {
    const { SNSClient, PublishCommand } = await import('@aws-sdk/client-sns');
    await new SNSClient({}).send(
      new PublishCommand({ TopicArn: process.env.TOPIC, Subject, Message }),
    );
  });
}

module.exports = { read, handle, handler };
