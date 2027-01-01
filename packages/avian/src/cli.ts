// Avian on the command line.
import { AsyncLocalStorage } from 'node:async_hooks';
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { demoReply, fakeModel } from './demo.js';
import {
  modelProviders,
  openAvian,
  secretIn,
  serve,
  SIGN_IN_RETURN,
  type Access,
  type Args,
  type Bot,
  type Connection,
  type Home,
  type Trigger,
} from './index.js';
import type { AgentRun } from '@utdk/agent';

const HELP = `Avian, a programmable agent loop on Registry

  avian connect <provider> [--model m] [--base-url u] [--access all] [--name n]
      Connect a model (${modelProviders().join(', ')}) or a service.
      The key comes from AVIAN_KEY, or standard input with --key-stdin.
  avian connect <name> --mcp <url> [--access all]
      Connect an MCP server. Without a key, sign in through a browser.
  avian connections                 List connections
  avian disconnect <connection>
  avian run "<task>" [--bot b] [--program p] [--session s] [--model m] [--turns n]
  avian bots [<name>]               List bots, or show one
  avian bots set <name> [--program p] [--instructions text|@file] [--model m]
      [--uses a,b|all] [--title t] [--about text]
  avian bots remove <name>
  avian triggers [<name>]           List triggers, or show one
  avian triggers set <name> --bot b [--cron "0 9 * * 1-5"] [--zone Europe/Paris]
      [--input text] [--session s] [--overlap]
      Without --cron the trigger is a webhook.
  avian triggers pause|resume|fire|remove <name>
  avian runs [<id>]                 List runs, or show one
  avian answer <id> "<text>"        Answer a run's question
  avian cancel <id>
  avian programs                    List programs
  avian usage [--usd n|off] [--calls n|off]
      Show today's model spending, or change the daily limits
  avian serve [--port 4100] [--host 127.0.0.1]
      Serve the HTTP API. The token comes from AVIAN_TOKEN or <home>/token.
  avian demo                        Try it offline with a scripted model

--json prints full records. Data lives in $AVIAN_HOME or ~/.avian.
Programs are <home>/files/programs/<name>.ts. While avian serve runs, other
commands on this machine go through it.`;

/** Where a command's output goes. */
interface Io {
  out: string;
  err: string;
  code: number;
  key?: string;
  signIn?: string;
}
const io = new AsyncLocalStorage<Io>();

const out = (v: unknown): void => {
  const s = `${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`;
  const to = io.getStore();
  if (to) to.out += s;
  else process.stdout.write(s);
};
const complain = (s: string): void => {
  const to = io.getStore();
  if (to) to.err += `${s}\n`;
  else process.stderr.write(`${s}\n`);
};

class Usage extends Error {}
/** A connection that waits for a person to sign in. */
class SignIn extends Error {
  constructor(readonly url: string) {
    super('Sign in first');
  }
}

/** Shows where to sign in and waits for the address the browser lands on. */
async function signIn(url: string): Promise<string> {
  const back = new URL(SIGN_IN_RETURN);
  process.stderr.write(
    `Open this address to sign in:\n\n${url}\n\nIf the page you land on doesn't load, paste its address here.\n`,
  );
  const server = createServer();
  const lines = createInterface({ input: process.stdin });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<string>((done, no) => {
      timer = setTimeout(() => no(new Error('The sign-in timed out')), 600_000);
      server.on('request', (req, res) => {
        const at = new URL(req.url ?? '/', back);
        if (at.pathname !== back.pathname) return void res.writeHead(404).end();
        res.end('You can close this page and return to Avian.');
        done(at.href);
      });
      server.on('error', () => undefined);
      server.listen(Number(back.port), back.hostname);
      lines.on('line', (l) => l.trim() && done(l.trim()));
    });
  } finally {
    clearTimeout(timer);
    lines.close();
    server.close();
    server.closeIdleConnections();
  }
}
const need = (v: string | undefined, what: string): string => {
  if (!v) throw new Usage(`${what} is missing. See avian help.`);
  return v;
};

async function readKey(stdin?: boolean): Promise<string | undefined> {
  const from = io.getStore();
  if (from) return from.key;
  if (!stdin) return process.env.AVIAN_KEY?.trim() || undefined;
  let text = '';
  for await (const c of process.stdin) text += c;
  return text.trim() || undefined;
}

const line = (c: Connection): string =>
  `${c.name === 'default' ? c.namespace : `${c.namespace}:${c.name}`}\t${c.server?.host ?? c.provider}\t${c.access}`;

function show(r: AgentRun | undefined, json: boolean): void {
  if (!r) throw new Error('No such run');
  if (r.status === 'failed') {
    const to = io.getStore();
    if (to) to.code = 1;
    else process.exitCode = 1;
  }
  if (json) return out(r);
  if (r.status === 'succeeded') return out(r.output ?? '');
  if (r.status === 'awaiting_tools') {
    const q = (r.pending?.[0]?.arguments ?? {}) as Args;
    out(`${q.question}${q.detail ? `\n${q.detail}` : ''}`);
    if (q.options) out(q.options.map((x: string) => `- ${x}`).join('\n'));
    return out(`\nAnswer with: avian answer ${r.id} "<answer>"`);
  }
  if (r.meta?.wakeAt)
    return out(
      `Run ${r.id} sleeps until ${r.meta.wakeAt} and continues while avian serve runs.`,
    );
  complain(`Run ${r.id} ${r.status}${r.error ? `: ${r.error.message}` : ''}`);
}

const flags = {
  model: { type: 'string' },
  'base-url': { type: 'string' },
  access: { type: 'string' },
  name: { type: 'string' },
  as: { type: 'string' },
  mcp: { type: 'string' },
  program: { type: 'string' },
  session: { type: 'string' },
  turns: { type: 'string' },
  bot: { type: 'string' },
  cron: { type: 'string' },
  zone: { type: 'string' },
  input: { type: 'string' },
  overlap: { type: 'boolean' },
  instructions: { type: 'string' },
  uses: { type: 'string' },
  title: { type: 'string' },
  about: { type: 'string' },
  usd: { type: 'string' },
  calls: { type: 'string' },
  port: { type: 'string' },
  host: { type: 'string' },
  'key-stdin': { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;
type Flags = ReturnType<typeof parse>['values'];
const parse = (argv: string[]) =>
  parseArgs({ args: argv, allowPositionals: true, options: flags });

/** Runs in the foreground. Ctrl-C cancels the run. */
async function attend(
  home: Home,
  work: () => Promise<AgentRun>,
): Promise<AgentRun> {
  if (io.getStore()) return work();
  const before = new Set(
    (await home.avian.list({ limit: 200 })).map((r) => r.id),
  );
  const stop = async (): Promise<void> => {
    for (const r of await home.avian.list({ limit: 200 }))
      if (!before.has(r.id) || r.status === 'running')
        await home.avian.cancel({ id: r.id });
  };
  process.once('SIGINT', stop);
  try {
    return await work();
  } finally {
    process.off('SIGINT', stop);
  }
}

const amount = (v: string | undefined): number | null | undefined =>
  v === undefined || v === '' ? undefined : v === 'off' ? null : Number(v);

async function command(
  home: Home,
  cmd: string,
  [one, ...rest]: string[],
  f: Flags,
): Promise<void> {
  const { avian, registry } = home;
  const json = Boolean(f.json);
  const two = rest.join(' ');
  if (f.access && f.access !== 'read' && f.access !== 'all')
    throw new Usage('--access is read or all');
  const access = f.access ? { access: f.access as Access } : {};
  switch (cmd) {
    case 'connect': {
      const provider = need(one, 'A provider');
      const key = await readKey(f['key-stdin']);
      const token = key ? { token: key } : {};
      const options = {
        ...(f.model ? { model: f.model } : {}),
        ...(f['base-url'] ? { baseUrl: f['base-url'] } : {}),
      };
      const c = f.mcp
        ? await registry.connectServer({
            name: provider,
            url: f.mcp,
            ...token,
            ...access,
          })
        : await registry.connect({
            provider,
            ...token,
            ...access,
            ...(f.name ? { name: f.name } : {}),
            ...(f.as ? { interface: f.as } : {}),
            ...(Object.keys(options).length ? { options } : {}),
          });
      if ('signIn' in c) throw new SignIn(c.signIn);
      return out(json ? c : `Connected ${line(c).replace(/\t/gu, ' ')}`);
    }
    case 'finish-sign-in': {
      const c = await registry.finishSignIn(need(one, 'An address'));
      return out(json ? c : `Connected ${line(c).replace(/\t/gu, ' ')}`);
    }
    case 'triggers': {
      const { triggers } = home;
      const [name] = rest;
      const shown = (t: Trigger): string =>
        `${t.name}\t${t.bot}\t${t.paused ? 'paused' : (t.hook ?? `${t.cron}${t.zone ? ` ${t.zone}` : ''}, next ${t.next}`)}${t.last?.skipped ? `\tskipped: ${t.last.skipped}` : ''}`;
      if (!one) {
        const all = triggers.list();
        if (json) return out(all);
        return out(
          all.length
            ? all.map(shown).join('\n')
            : 'No triggers yet. Add one with: avian triggers set <name> --bot <bot>',
        );
      }
      if (!['set', 'pause', 'resume', 'fire', 'remove'].includes(one)) {
        const t = triggers.get(one);
        if (!t) throw new Error(`No trigger ${one}`);
        return out(t);
      }
      const id = need(name, 'A trigger name');
      const old = triggers.get(id);
      if (one === 'set') {
        const next: Args = { ...old };
        for (const k of [
          'bot',
          'cron',
          'zone',
          'input',
          'session',
          'overlap',
        ] as const)
          if (f[k] !== undefined) next[k] = f[k];
        const t = triggers.put(id, next);
        return out(json ? t : shown(t));
      }
      if (!old) throw new Error(`No trigger ${id}`);
      if (one === 'remove') {
        triggers.remove(id);
        return out(`Removed ${id}`);
      }
      if (one === 'fire') {
        const r = await triggers.fire(id);
        if (io.getStore()) return out(json ? r : `Started ${r.id}`);
        await avian.idle();
        return show(await avian.get({ id: r.id }), json);
      }
      const t = triggers.put(id, { ...old, paused: one === 'pause' });
      return out(json ? t : shown(t));
    }
    case 'bots': {
      const { bots } = avian;
      const [name] = rest;
      if (one === 'remove') {
        if (!bots.remove(need(name, 'A bot name')))
          throw new Error(`No bot ${name}`);
        return out(`Removed ${name}`);
      }
      if (one === 'set') {
        const id = need(name, 'A bot name');
        const next: Args = { ...bots.get(id) };
        for (const k of [
          'program',
          'instructions',
          'model',
          'title',
          'about',
        ] as const)
          if (f[k] !== undefined) next[k] = f[k];
        if (f.uses === 'all') delete next.uses;
        else if (f.uses !== undefined) {
          next.uses = f.uses
            .split(',')
            .map((u) => u.trim())
            .filter(Boolean);
          for (const u of next.uses) await registry.find(u);
        }
        if (next.program && !home.programs().includes(next.program))
          throw new Error(`No program ${next.program}`);
        const bot = bots.put(id, next as Partial<Bot>);
        return out(json ? bot : `Saved ${id}`);
      }
      if (one) {
        const bot = bots.get(one);
        if (!bot) throw new Error(`No bot ${one}`);
        return out(bot);
      }
      const all = bots.list();
      if (json) return out(all);
      return out(
        all.length
          ? all
              .map(
                (b) => `${b.name}\t${b.program}\t${b.about ?? b.title ?? ''}`,
              )
              .join('\n')
          : 'No bots yet. Add one with: avian bots set <name>',
      );
    }
    case 'connections': {
      const all = await registry.list();
      return out(json ? all : all.map(line).join('\n'));
    }
    case 'disconnect': {
      const c = await registry.disconnect(need(one, 'A connection'));
      return out(`Disconnected ${c.namespace}`);
    }
    case 'usage': {
      const usd = amount(f.usd);
      const calls = amount(f.calls);
      const u =
        usd === undefined && calls === undefined
          ? home.spend.usage()
          : home.spend.set({
              ...(usd !== undefined ? { usd } : {}),
              ...(calls !== undefined ? { calls } : {}),
            });
      const of = (v: number | null, unit = '') =>
        v === null ? '' : ` of ${unit}${v}`;
      return out(
        json
          ? u
          : `${u.day} (UTC): $${u.usd.toFixed(u.usd && u.usd < 0.1 ? 4 : 2)}${of(u.limits.usd, '$')}, ${u.calls}${of(u.limits.calls)} model calls`,
      );
    }
    case 'programs':
      return out(json ? home.programs() : home.programs().join('\n'));
    case 'run': {
      const input = need([one, ...rest].join(' ').trim(), 'A task');
      const program = f.program && basename(f.program).replace(/\.ts$/u, '');
      const turns = f.turns ? Number(f.turns) : undefined;
      if (turns !== undefined && !(turns > 0))
        throw new Usage('--turns is a positive number');
      return show(
        await attend(home, () =>
          avian.run({
            input,
            ...(f.model ? { model: f.model } : {}),
            ...(f.session ? { session: f.session } : {}),
            ...(turns ? { limits: { maxTurns: turns } } : {}),
            ...(program || f.bot
              ? {
                  providerOptions: {
                    ...(program ? { program } : {}),
                    ...(f.bot ? { bot: f.bot } : {}),
                  },
                }
              : {}),
          }),
        ),
        json,
      );
    }
    case 'runs': {
      if (one) {
        const r = await avian.get({ id: one });
        if (!r) throw new Error('No such run');
        return out(r);
      }
      const all = await avian.list();
      if (json) return out(all);
      return out(
        all.length
          ? all
              .map(
                (r) =>
                  `${r.id}  ${r.startedAt.slice(0, 16)}  ${r.status.padEnd(14)}  ${r.meta?.bot ?? r.meta?.program}  ${(r.error?.message ?? r.output ?? '').replace(/\s+/gu, ' ').slice(0, 60)}`,
              )
              .join('\n')
          : 'No runs yet.',
      );
    }
    case 'answer': {
      const r = await avian.get({ id: need(one, 'A run id') });
      if (!r) throw new Error('No such run');
      need(two, 'An answer');
      return show(
        await attend(home, () =>
          avian.submitToolResults({
            id: r.id,
            results: [{ id: r.pending?.[0]?.id ?? '', result: two }],
          }),
        ),
        json,
      );
    }
    case 'cancel': {
      const r = await avian.cancel({ id: need(one, 'A run id') });
      return out(json ? r : r.cancelled ? 'Cancelled' : 'Nothing to cancel');
    }
    default:
      throw new Usage(`Unknown command ${cmd}. See avian help.`);
  }
}

async function demo(json: boolean): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'avian-demo-'));
  const model = await fakeModel(demoReply);
  try {
    const home = await openAvian({ dir });
    try {
      await home.registry.connect({
        provider: 'openrouter',
        token: 'demo-key',
        options: { baseUrl: model.url },
      });
      show(
        await home.avian.run({ input: 'Note that launch moves to Saturday' }),
        json,
      );
    } finally {
      await home.close();
    }
  } finally {
    await model.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const socketIn = (dir: string): string => join(dir, 'cli.sock');
const failed = (e: unknown): [string, number] => [
  e instanceof Error ? e.message : String(e),
  e instanceof Usage ? 2 : 1,
];

/** Sends a command to the server using this home, if there is one. */
function forward(dir: string, sent: unknown): Promise<Io | undefined> {
  return new Promise((done, no) => {
    const req = request(
      { socketPath: socketIn(dir), method: 'POST', path: '/' },
      async (res) => {
        let text = '';
        res.setEncoding('utf8');
        for await (const c of res) text += c;
        done(JSON.parse(text));
      },
    );
    req.on('error', (e: NodeJS.ErrnoException) =>
      ['ENOENT', 'ECONNREFUSED', 'ENOTSOCK', 'EINVAL', 'ENAMETOOLONG'].includes(
        e.code ?? '',
      )
        ? done(undefined)
        : no(e),
    );
    req.end(JSON.stringify(sent));
  });
}

async function host(home: Home, f: Flags): Promise<void> {
  const port = Number(f.port ?? process.env.AVIAN_PORT ?? 4100);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Usage('--port is a port number');
  const file = join(home.dir, 'token');
  const given = process.env.AVIAN_TOKEN?.trim();
  const server = await serve(home.avian, {
    spend: home.spend,
    triggers: home.triggers,
    token: given || secretIn(file),
    port,
    host: f.host ?? process.env.AVIAN_HOST ?? '127.0.0.1',
  });

  // Commands typed on this machine, reachable only by this user.
  const path = socketIn(home.dir);
  rmSync(path, { force: true });
  const control = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const { argv, key } = JSON.parse(text) as { argv: string[]; key?: string };
    const got: Io = { out: '', err: '', code: 0, ...(key ? { key } : {}) };
    await io.run(got, async () => {
      try {
        const { positionals, values } = parse(argv);
        const [cmd, ...args] = positionals;
        await command(home, cmd ?? '', args, values);
      } catch (e) {
        if (e instanceof SignIn) {
          got.signIn = e.url;
          return;
        }
        const [message, code] = failed(e);
        got.err += `${message}\n`;
        got.code = code;
      }
    });
    const { key: _k, ...sent } = got;
    res.end(JSON.stringify(sent));
  });
  // Socket paths are short. Without one the API still serves.
  const local = await new Promise<boolean>((done) => {
    control.once('error', () => done(false));
    control.listen(path, () => done(true));
  });
  if (local) chmodSync(path, 0o600);
  else complain(`Other commands can't reach this server through ${path}`);

  const resumed = home.avian.recover().length;
  home.triggers.start();
  out(
    `Avian is serving ${server.url}. Token: ${given ? '$AVIAN_TOKEN' : file}.${resumed ? ` Resumed ${resumed} runs.` : ''}`,
  );
  await new Promise((done) => {
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
  home.triggers.stop();
  control.close();
  control.closeAllConnections();
  rmSync(path, { force: true });
  await home.avian.close();
  await server.close();
}

/** Reads `--instructions @file` where the file is. */
const inline = (argv: string[]): string[] =>
  argv.map((a, i) =>
    argv[i - 1] === '--instructions' && a.startsWith('@')
      ? readFileSync(a.slice(1), 'utf8')
      : a,
  );

export async function main(given: string[]): Promise<void> {
  try {
    const argv = inline(given);
    let parsed: ReturnType<typeof parse>;
    try {
      parsed = parse(argv);
    } catch (e) {
      throw new Usage((e as Error).message);
    }
    const [cmd, ...args] = parsed.positionals;
    if (!cmd || cmd === 'help' || parsed.values.help) return out(HELP);
    if (cmd === 'demo') return await demo(Boolean(parsed.values.json));
    const dir = resolve(process.env.AVIAN_HOME || join(homedir(), '.avian'));
    if (cmd !== 'serve') {
      const key =
        cmd === 'connect'
          ? await readKey(parsed.values['key-stdin'])
          : undefined;
      const got = await forward(dir, { argv, key });
      if (got?.signIn) {
        const back = await signIn(got.signIn);
        Object.assign(
          got,
          await forward(dir, {
            argv: [
              'finish-sign-in',
              back,
              ...(parsed.values.json ? ['--json'] : []),
            ],
          }),
        );
      }
      if (got) {
        process.stdout.write(got.out);
        process.stderr.write(got.err);
        process.exitCode = got.code;
        return;
      }
      // Standard input can be read once.
      if (key) {
        process.env.AVIAN_KEY = key;
        parsed.values['key-stdin'] = false;
      }
    }
    const env = process.env;
    const usd = amount(env.AVIAN_BUDGET_USD);
    const calls = amount(env.AVIAN_MAX_CALLS);
    const price = amount(env.AVIAN_PRICE_PER_MTOK);
    const concurrency = Number(env.AVIAN_CONCURRENCY) || undefined;
    const home = await openAvian({
      dir,
      ...(concurrency ? { concurrency } : {}),
      spend: {
        ...(usd !== undefined ? { usd } : {}),
        ...(calls !== undefined ? { calls } : {}),
        ...(price ? { price } : {}),
      },
      privateOrigins: (process.env.AVIAN_PRIVATE_ORIGINS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    });
    try {
      if (cmd === 'serve') await host(home, parsed.values);
      else
        await command(home, cmd, args, parsed.values).catch(async (e) => {
          if (!(e instanceof SignIn)) throw e;
          await command(
            home,
            'finish-sign-in',
            [await signIn(e.url)],
            parsed.values,
          );
        });
    } finally {
      await home.close();
    }
  } catch (e) {
    const [message, code] = failed(e);
    complain(message);
    process.exitCode = code;
  }
}
