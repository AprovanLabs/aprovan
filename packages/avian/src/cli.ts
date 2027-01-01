// Avian on the command line.
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { demoReply, fakeModel } from './demo.js';
import {
  modelProviders,
  openAvian,
  type Access,
  type Args,
  type Connection,
  type Home,
} from './index.js';
import type { AgentRun } from '@utdk/agent';

const HELP = `Avian, a programmable agent loop on Registry

  avian connect <provider> [--model m] [--base-url u] [--access all] [--name n]
      Connect a model (${modelProviders().join(', ')}) or a service.
      The key comes from AVIAN_KEY, or standard input with --key-stdin.
  avian connect <name> --mcp <url> [--access all]
      Connect an MCP server.
  avian connections                 List connections
  avian disconnect <connection>
  avian run "<task>" [--program p] [--session s] [--model m] [--turns n]
  avian runs [<id>]                 List runs, or show one
  avian answer <id> "<text>"        Answer a run's question
  avian cancel <id>
  avian programs                    List programs
  avian demo                        Try it offline with a scripted model

--json prints full records. Data lives in $AVIAN_HOME or ~/.avian.
Programs are <home>/files/programs/<name>.ts.`;

const out = (v: unknown): void =>
  void process.stdout.write(
    `${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`,
  );

class Usage extends Error {}
const need = (v: string | undefined, what: string): string => {
  if (!v) throw new Usage(`${what} is missing. See avian help.`);
  return v;
};

async function readKey(stdin?: boolean): Promise<string | undefined> {
  if (!stdin) return process.env.AVIAN_KEY?.trim() || undefined;
  let text = '';
  for await (const c of process.stdin) text += c;
  return text.trim() || undefined;
}

const line = (c: Connection): string =>
  `${c.name === 'default' ? c.namespace : `${c.namespace}:${c.name}`}\t${c.server?.host ?? c.provider}\t${c.access}`;

function show(r: AgentRun | undefined, json: boolean): void {
  if (!r) throw new Error('No such run');
  if (r.status === 'failed') process.exitCode = 1;
  if (json) return out(r);
  if (r.status === 'succeeded') return out(r.output ?? '');
  if (r.status === 'awaiting_tools') {
    const q = (r.pending?.[0]?.arguments ?? {}) as Args;
    out(`${q.question}${q.detail ? `\n${q.detail}` : ''}`);
    if (q.options) out(q.options.map((x: string) => `- ${x}`).join('\n'));
    return out(`\nAnswer with: avian answer ${r.id} "<answer>"`);
  }
  process.stderr.write(
    `Run ${r.id} ${r.status}${r.error ? `: ${r.error.message}` : ''}\n`,
  );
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
      return out(json ? c : `Connected ${line(c).replace(/\t/gu, ' ')}`);
    }
    case 'connections': {
      const all = await registry.list();
      return out(json ? all : all.map(line).join('\n'));
    }
    case 'disconnect': {
      const c = await registry.disconnect(need(one, 'A connection'));
      return out(`Disconnected ${c.namespace}`);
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
            ...(program ? { providerOptions: { program } } : {}),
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
                  `${r.id}  ${r.startedAt.slice(0, 16)}  ${r.status.padEnd(14)}  ${r.meta?.program}  ${(r.error?.message ?? r.output ?? '').replace(/\s+/gu, ' ').slice(0, 60)}`,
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

export async function main(argv: string[]): Promise<void> {
  try {
    let parsed: ReturnType<typeof parse>;
    try {
      parsed = parse(argv);
    } catch (e) {
      throw new Usage((e as Error).message);
    }
    const [cmd, ...args] = parsed.positionals;
    if (!cmd || cmd === 'help' || parsed.values.help) return out(HELP);
    if (cmd === 'demo') return await demo(Boolean(parsed.values.json));
    const home = await openAvian({
      dir: resolve(process.env.AVIAN_HOME || join(homedir(), '.avian')),
    });
    try {
      await command(home, cmd, args, parsed.values);
    } finally {
      await home.close();
    }
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = e instanceof Usage ? 2 : 1;
  }
}
