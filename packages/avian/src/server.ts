// Avian over HTTP. `@utdk/agent/remote` serves the run routes, so any
// client of that contract can drive Avian.
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { Readable } from 'node:stream';
import {
  AgentError,
  isTerminal,
  type AgentRun,
  type AgentRunStatus,
} from '@utdk/agent';
import { createAgentHandler } from '@utdk/agent/remote';
import type { Args, Avian, Change } from './core.js';
import type { Spend } from './spend.js';
import type { Triggers } from './triggers.js';
import type { AddressInfo } from 'node:net';

const MAX_BODY = 8_000_000;
const MAX_STREAMS = 100;
const MAX_HOOK = 256_000;
const BEAT_MS = 20_000;

export interface Served {
  url: string;
  close(): Promise<void>;
}

const reply = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const refuse = (status: number, message: string): Response =>
  reply({ error: { message } }, status);
const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

async function read(req: IncomingMessage, max = MAX_BODY): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += (part as Buffer).length;
    if (size > max) throw new AgentError('The request is too large', 413);
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts);
}

async function json(req: Request): Promise<Args> {
  let v: unknown;
  try {
    v = JSON.parse((await req.text()) || '{}');
  } catch {
    throw new AgentError('Send JSON', 400);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new AgentError('Send a JSON object', 400);
  return v as Args;
}

/** Named things kept over HTTP. */
interface Collection {
  list(): unknown[];
  get(name: string): unknown;
  put(name: string, value: Args): unknown;
  remove(name: string): unknown;
}

async function collection(
  c: Collection,
  req: Request,
  name: string | undefined,
): Promise<Response> {
  const none = () => refuse(404, `No ${name}`);
  if (name === undefined)
    return req.method === 'GET'
      ? reply(c.list())
      : refuse(405, 'Method not allowed');
  if (req.method === 'GET') {
    const v = await c.get(name);
    return v ? reply(v) : none();
  }
  if (req.method === 'PUT') return reply(await c.put(name, await json(req)));
  if (req.method === 'DELETE')
    return (await c.remove(name)) ? reply({ removed: true }) : none();
  return refuse(405, 'Method not allowed');
}

/** What is served beside runs. */
export interface Extras {
  spend?: Spend;
  triggers?: Triggers;
}

/** Answers one request. Whoever calls it has authenticated the caller. */
export function handler(
  avian: Avian,
  more: Extras = {},
): (req: Request) => Promise<Response> {
  const agent = createAgentHandler(avian);
  let streams = 0;

  /** Server-sent events for one run, ending with the run. */
  const events = async (id: string, after: number): Promise<Response> => {
    if (streams >= MAX_STREAMS)
      throw new AgentError('Too many event streams are open', 429);
    const early: Change[] = [];
    let hear = (c: Change): void => void early.push(c);
    const unwatch = avian.watch(id, (c) => hear(c));
    const run = await avian.get({ id });
    if (!run) {
      unwatch();
      throw new AgentError('No such run', 404);
    }
    streams++;
    const text = new TextEncoder();
    let end = (): void => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(out) {
        let last = after;
        let open = true;
        const send = (s: string): void => {
          if (open) out.enqueue(text.encode(s));
        };
        const beat = setInterval(() => send(': beat\n\n'), BEAT_MS);
        end = () => {
          if (!open) return;
          open = false;
          streams--;
          clearInterval(beat);
          unwatch();
          try {
            out.close();
          } catch {
            // The reader left first.
          }
        };
        const state = ({ turns: _t, ...r }: AgentRun): void => {
          send(`event: run\ndata: ${JSON.stringify(r)}\n\n`);
          if (isTerminal(r.status)) end();
        };
        hear = (c) => {
          if ('run' in c) return state(c.run);
          if (c.turn.index <= last) return;
          last = c.turn.index;
          send(`id: ${last}\nevent: turn\ndata: ${JSON.stringify(c.turn)}\n\n`);
        };
        for (const turn of run.turns ?? []) hear({ turn });
        state(run);
        for (const c of early) hear(c);
      },
      cancel: () => end(),
    });
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      },
    });
  };

  return async (req) => {
    try {
      const { spend, triggers } = more;
      const url = new URL(req.url);
      const [, kind, name] =
        /^\/(bots|triggers)(?:\/([\w-]+))?$/u.exec(url.pathname) ?? [];
      if (kind === 'bots') return await collection(avian.bots, req, name);
      if (kind && triggers) return await collection(triggers, req, name);
      if (req.method === 'GET') {
        if (spend && url.pathname === '/usage') return reply(spend.usage());
        if (url.pathname === '/runs') {
          const status = url.searchParams.get('status') as AgentRunStatus;
          const limit = Number(url.searchParams.get('limit')) || 20;
          return reply(
            await avian.list({ limit, ...(status ? { status } : {}) }),
          );
        }
        const id = /^\/runs\/([\w-]+)\/events$/u.exec(url.pathname)?.[1];
        if (id) {
          const after = req.headers.get('last-event-id');
          return await events(id, after ? Number(after) : -1);
        }
      }
      return await agent(req);
    } catch (e) {
      const status = (e as { status?: unknown })?.status;
      if (typeof status === 'number' && status >= 400 && status < 600)
        return refuse(status, (e as Error).message);
      console.error('avian:', e instanceof Error ? e.message : e);
      return refuse(500, 'Avian failed');
    }
  };
}

async function write(res: ServerResponse, r: Response): Promise<void> {
  res.writeHead(r.status, Object.fromEntries(r.headers));
  if (!r.body) return void res.end();
  res.flushHeaders();
  const body = Readable.fromWeb(r.body as never);
  res.on('close', () => body.destroy());
  body.on('error', () => res.destroy());
  body.pipe(res);
}

/** Serves Avian to callers holding `token`. */
export async function serve(
  avian: Avian,
  o: Extras & { token: string; port?: number; host?: string },
): Promise<Served> {
  if (o.token.length < 16)
    throw new AgentError('The API token needs at least 16 characters', 400);
  const want = digest(`Bearer ${o.token}`);
  const answer = handler(avian, o);

  const route = async (req: IncomingMessage): Promise<Response> => {
    const url = new URL(req.url ?? '/', 'http://avian');
    const method = req.method ?? 'GET';
    if (method === 'GET' && url.pathname === '/health')
      return reply({ ok: true });
    const hook = /^\/hooks\/([\w-]{20,64})$/u.exec(url.pathname)?.[1];
    if (hook && o.triggers && method === 'POST') {
      const body = (await read(req, MAX_HOOK)).toString('utf8');
      const key = ['idempotency-key', 'x-github-delivery', 'webhook-id']
        .map((h) => req.headers[h])
        .find((v): v is string => typeof v === 'string' && v !== '');
      try {
        const run = await o.triggers.receive(hook, body, key);
        return reply({ run: run.id }, 202);
      } catch (e) {
        const status = (e as AgentError).status;
        return status >= 400 && status < 600
          ? refuse(status, (e as Error).message)
          : refuse(500, 'Avian failed');
      }
    }
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), want))
      return refuse(401, 'Send the API token as a Bearer token');
    const headers = new Headers();
    for (const k of ['content-type', 'last-event-id'])
      if (typeof req.headers[k] === 'string') headers.set(k, req.headers[k]);
    const body =
      method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await read(req);
    return answer(
      new Request(url, {
        method,
        headers,
        ...(body.length ? { body: new Uint8Array(body) } : {}),
      }),
    );
  };

  const server = createServer((req, res) => {
    route(req)
      .catch((e: { status?: number; message: string }) =>
        e.status === 413 ? refuse(413, e.message) : refuse(400, 'Bad request'),
      )
      .then((r) => write(res, r))
      .catch(() => res.destroy());
  });
  await new Promise<void>((done, no) => {
    server.once('error', no);
    server.listen(o.port ?? 4100, o.host ?? '127.0.0.1', done);
  });
  const { address, port } = server.address() as AddressInfo;
  return {
    url: `http://${address.includes(':') ? `[${address}]` : address}:${port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
