// Talks to Zolvery's Aurora DSQL cluster and S3 bucket with nothing but Node.
// storage.sh runs it here, and host.sh runs it inside a Zolvery image.
//   node dsql.mjs sql HOST USER          Run one statement per stdin line, print rows
//   node dsql.mjs grant HOST ARN ROLE SCHEMA...   As admin, give ARN a role and schemas
//   node dsql.mjs count HOST USER [SCHEMA]        Print how many tables exist
//   node dsql.mjs clear HOST USER [SCHEMA]        Drop tables, views, and sequences
//   node dsql.mjs empty REGION BUCKET [PREFIX]    Delete objects
//   node dsql.mjs objects REGION BUCKET [PREFIX]  Print how many objects exist (at most 1)
// Credentials come from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and
// AWS_SESSION_TOKEN. DSQL_TOKEN may hold a ready DSQL token instead.
import { createHash, createHmac } from 'node:crypto';
import { request } from 'node:https';
import { connect as tcp } from 'node:net';
import { connect as tls } from 'node:tls';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const query = (q) => Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join('&');

function signer(service, region) {
  const { AWS_ACCESS_KEY_ID: id, AWS_SECRET_ACCESS_KEY: secret, AWS_SESSION_TOKEN: session } = process.env;
  if (!id || !secret) throw new Error('no AWS credentials');
  const time = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const day = time.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const key = [day, region, service, 'aws4_request'].reduce(hmac, `AWS4${secret}`);
  const sign = (canonical) => hmac(key, `AWS4-HMAC-SHA256\n${time}\n${scope}\n${sha(canonical)}`).toString('hex');
  return { id, session, time, scope, sign };
}

function dsqlToken(host, user) {
  if (process.env.DSQL_TOKEN) return process.env.DSQL_TOKEN;
  const region = host.match(/\.dsql\.([a-z0-9-]+)\.on\.aws$/)?.[1];
  if (!region) throw new Error(`${host} is not a DSQL endpoint`);
  const s = signer('dsql', region);
  const q = {
    Action: user === 'admin' ? 'DbConnectAdmin' : 'DbConnect',
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${s.id}/${s.scope}`,
    'X-Amz-Date': s.time,
    'X-Amz-Expires': '900',
    'X-Amz-SignedHeaders': 'host',
    ...(s.session && { 'X-Amz-Security-Token': s.session }),
  };
  const sig = s.sign(`GET\n/\n${query(q)}\nhost:${host}\n\nhost\n${sha('')}`);
  return `${host}/?${query(q)}&X-Amz-Signature=${sig}`;
}

function s3(region, bucket, method, key = '', q = {}) {
  const host = `${bucket}.s3.${region}.amazonaws.com`;
  const s = signer('s3', region);
  const path = `/${key.split('/').map(enc).join('/')}`;
  const headers = {
    host,
    'x-amz-content-sha256': sha(''),
    'x-amz-date': s.time,
    ...(s.session && { 'x-amz-security-token': s.session }),
  };
  const names = Object.keys(headers).sort();
  const sig = s.sign(
    [method, path, query(q), names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), sha('')].join('\n'),
  );
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${s.id}/${s.scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`;
  return new Promise((resolve, reject) => {
    const req = request({ host, method, path: `${path}?${query(q)}`, headers, family: 4, timeout: 60_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () =>
        res.statusCode < 300
          ? resolve(body)
          : reject(new Error(`S3 ${method} failed (${res.statusCode} ${body.match(/<Code>(.*?)<\/Code>/)?.[1] ?? ''})`)),
      );
    });
    req.on('timeout', () => req.destroy(new Error('S3 timed out')));
    req.on('error', reject);
    req.end();
  });
}

const unxml = (s) =>
  s.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (_, e) =>
    e[0] === '#' ? String.fromCharCode(e.slice(1)) : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e],
  );
async function list(region, bucket, prefix, max) {
  const body = await s3(region, bucket, 'GET', '', { 'list-type': '2', 'max-keys': String(max), prefix });
  return [...body.matchAll(/<Key>(.*?)<\/Key>/gs)].map((m) => unxml(m[1]));
}

const int = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const text = (s) => Buffer.from(`${s}\0`);
const message = (type, body = Buffer.alloc(0)) =>
  Buffer.concat([Buffer.from(type), int(body.length + 4), body]);

function open(host) {
  return new Promise((resolve, reject) => {
    const raw = tcp({ host, port: 5432, family: 4 });
    raw.setTimeout(120_000, () => raw.destroy(new Error('DSQL timed out')));
    raw.once('error', reject);
    raw.once('connect', () => raw.write(Buffer.concat([int(8), int(80877103)])));
    raw.once('data', (answer) => {
      if (answer.toString() !== 'S') return reject(new Error('DSQL refused TLS'));
      const socket = tls({ socket: raw, servername: host });
      socket.once('secureConnect', () => resolve(socket));
      socket.once('error', reject);
    });
  });
}

function failure(body) {
  const fields = {};
  for (const f of body.toString().split('\0')) if (f) fields[f[0]] = f.slice(1);
  return Object.assign(new Error(`${fields.M} (${fields.C})`), { code: fields.C });
}

function row(body) {
  const out = [];
  let at = 2;
  for (let i = 0; i < body.readInt16BE(0); i++) {
    const n = body.readInt32BE(at);
    at += 4;
    out.push(n < 0 ? '' : body.toString('utf8', at, at + n));
    if (n > 0) at += n;
  }
  return out.join('\t');
}

// DSQL takes the token as a cleartext password inside TLS.
async function connect(host, user) {
  const token = dsqlToken(host, user);
  const socket = await open(host);
  let buffered = Buffer.alloc(0);
  const queue = [];
  let wake = () => {};
  let ended;
  const push = (m) => {
    queue.push(m);
    wake();
  };
  socket.on('data', (d) => {
    buffered = Buffer.concat([buffered, d]);
    while (buffered.length >= 5 && buffered.length >= 1 + buffered.readInt32BE(1)) {
      const end = 1 + buffered.readInt32BE(1);
      push({ type: String.fromCharCode(buffered[0]), body: buffered.subarray(5, end) });
      buffered = buffered.subarray(end);
    }
  });
  socket.on('error', (e) => {
    ended = e;
    wake();
  });
  socket.on('close', () => {
    ended ??= new Error('DSQL closed the connection');
    wake();
  });
  let error;
  const next = async () => {
    while (!queue.length) {
      if (ended) throw error ?? ended;
      await new Promise((r) => {
        wake = r;
      });
    }
    return queue.shift();
  };
  const ready = async () => {
    const rows = [];
    error = undefined;
    for (;;) {
      const { type, body } = await next();
      if (type === 'R') {
        const kind = body.readInt32BE(0);
        if (kind === 3) socket.write(message('p', text(token)));
        else if (kind !== 0) throw new Error(`Unexpected authentication method ${kind}`);
      } else if (type === 'D') rows.push(row(body));
      else if (type === 'E') error = failure(body);
      else if (type === 'Z') {
        if (error) throw error;
        return rows;
      }
    }
  };

  const start = Buffer.concat([int(196608), text('user'), text(user), text('database'), text('postgres'), text('')]);
  socket.write(Buffer.concat([int(start.length + 4), start]));
  await ready();
  const run = async (sql) => {
    // Concurrent schema changes conflict now and then. Each statement stands alone.
    for (let attempt = 1; ; attempt++) {
      socket.write(message('Q', text(sql)));
      try {
        return await ready();
      } catch (e) {
        if (e.code !== '40001' || attempt >= 5) throw new Error(`${e.message} in: ${sql}`);
        await new Promise((r) => setTimeout(r, 200 * attempt));
      }
    }
  };
  return { run, close: () => socket.end(message('X')) };
}

const name = (n) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(n ?? '')) throw new Error(`bad name: ${n}`);
  return n;
};
const ident = (n) => `"${n.replaceAll('"', '""')}"`;
const lit = (n) => `'${n.replaceAll("'", "''")}'`;

/** Objects in one schema, or in every schema a person made. */
async function relations(db, schema) {
  const where = schema
    ? `n.nspname = ${lit(name(schema))}`
    : `n.nspname NOT IN ('pg_catalog', 'pg_toast', 'sys', 'information_schema')`;
  const rows = await db.run(
    `SELECT n.nspname, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace ` +
      `WHERE ${where} AND c.relkind IN ('r', 'p', 'v', 'm', 'S') ORDER BY c.relkind DESC, c.relname`,
  );
  return rows.map((r) => r.split('\t'));
}

async function main([cmd, a, b, ...rest]) {
  if (cmd === 'objects') return console.log((await list(a, b, rest[0] ?? '', 1)).length);
  if (cmd === 'empty') {
    let n = 0;
    for (;;) {
      const keys = await list(a, b, rest[0] ?? '', 1000);
      if (!keys.length) break;
      for (let i = 0; i < keys.length; i += 16)
        await Promise.all(keys.slice(i, i + 16).map((k) => s3(a, b, 'DELETE', k)));
      n += keys.length;
    }
    return console.log(n);
  }
  if (!['sql', 'grant', 'count', 'clear'].includes(cmd) || !a || !b) throw new Error('usage: see the top of dsql.mjs');
  let input = '';
  if (cmd === 'sql') for await (const chunk of process.stdin) input += chunk;
  const db = await connect(a, cmd === 'grant' ? 'admin' : b);
  try {
    if (cmd === 'sql') {
      for (const sql of input.split('\n').map((l) => l.trim()).filter(Boolean))
        for (const r of await db.run(sql)) console.log(r);
    } else if (cmd === 'grant') {
      const [role, ...schemas] = rest.map(name);
      if (!/^arn:aws:iam::\d{12}:(user|role)\/[\w+=,.@/-]+$/.test(b)) throw new Error('bad ARN');
      if (!(await db.run(`SELECT 1 FROM pg_roles WHERE rolname = '${role}'`)).length)
        await db.run(`CREATE ROLE ${role} WITH LOGIN`);
      if (!(await db.run(`SELECT 1 FROM sys.iam_pg_role_mappings WHERE arn = '${b}' AND pg_role_name = '${role}'`)).length)
        await db.run(`AWS IAM GRANT ${role} TO '${b}'`);
      for (const schema of schemas) {
        if (!(await db.run(`SELECT 1 FROM pg_namespace WHERE nspname = '${schema}'`)).length)
          await db.run(`CREATE SCHEMA ${schema}`);
        await db.run(`GRANT USAGE, CREATE ON SCHEMA ${schema} TO ${role}`);
      }
    } else if (cmd === 'count') {
      console.log((await relations(db, rest[0])).length);
    } else {
      const kind = { r: 'TABLE', p: 'TABLE', v: 'VIEW', m: 'MATERIALIZED VIEW', S: 'SEQUENCE' };
      let n = 0;
      // Dropping a table also drops what depends on it, so look again each round.
      for (let left = await relations(db, rest[0]); left.length; left = await relations(db, rest[0])) {
        const [schema, rel, k] = left[0];
        await db.run(`DROP ${kind[k]} IF EXISTS ${ident(schema)}.${ident(rel)} CASCADE`);
        n++;
      }
      console.log(n);
    }
  } finally {
    db.close();
  }
}

main(process.argv.slice(2)).then(
  () => process.exit(0),
  (e) => {
    console.error(`dsql: ${e.message}`);
    process.exit(1);
  },
);
