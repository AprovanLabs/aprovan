// The Avian core. A run executes one program and journals every call it
// makes. A run that waits, or whose process stopped, continues by replaying
// that journal.
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { toToolError } from '@aprovan/registry-server';
import {
  AgentError,
  assertRunSupported,
  clampOutput,
  inputMessages,
  isTerminal,
  maxTurns,
  NO_AGENT_CAPABILITIES,
  runTimeout,
  validateRunArgs,
  type AgentCapabilities,
  type AgentDriver,
  type AgentMcpServer,
  type AgentRun,
  type AgentRunArgs,
  type AgentRunStatus,
  type AgentStopReason,
  type AgentToolDescriptor,
  type AgentToolResult,
  type AgentTurn,
} from '@utdk/agent';
import { compactSchema, searchTools } from '@utdk/mcp-core';
import {
  deriveGlobalAlias,
  deriveToolsPath,
  errorCodeForStatus,
  summarize,
  toolError,
  type ToolDescriptor,
  type ToolError,
} from '@utdk/protocol';
import { NAME, openBots, type Bot, type Bots } from './bots.js';
import {
  compile,
  compileBody,
  inWorker,
  refusal,
  steady,
  type Sandbox,
} from './sandbox.js';
import type { Store } from './store.js';
import {
  gap,
  INLINE_MS,
  passing,
  retryOf,
  wakeAt,
  type Retry,
} from './wait.js';

export { openStore, type Store } from './store.js';
export type { Bot, Bots } from './bots.js';
export { compile, type Execution, type Sandbox } from './sandbox.js';

export type Args = Record<string, any>;

export interface CallOptions {
  /** The run making the call. */
  run: string;
  /** A further connection in the same namespace. */
  profile?: string;
  /** The same for every attempt of one step. */
  key: string;
  signal: AbortSignal;
  /** The only connections this run may use. Absent means all. */
  uses?: string[];
}

/** Everything a program can reach. Whoever implements it decides access. */
export interface Tools {
  list(run: string, uses?: string[]): Promise<ToolDescriptor[]>;
  call(
    namespace: string,
    operation: string,
    args: Args,
    options: CallOptions,
  ): Promise<unknown>;
  /**
   * Keeps MCP servers lent to one run. `list` and `call` then reach them for
   * that run alone. Without this, runs refuse `mcp`.
   */
  lend?(run: string, servers: AgentMcpServer[]): Promise<void>;
}

/** Thrown by `Tools.call` to end the run, as when a budget is spent. */
export class Spent extends AgentError {
  constructor(message: string) {
    super(message, 402);
  }
}

export interface AvianOptions {
  store: Store;
  tools: Tools;
  /** Source of a named program, in TypeScript or JavaScript. */
  program(name: string): Promise<string | undefined>;
  /** Runs executing at once. Default 4. */
  concurrency?: number;
  /** Most runs waiting to execute. Default 100. */
  queue?: number;
  sandbox?: Sandbox;
  /** Namespaces programs can always address, so a missing one explains itself. */
  always?: string[];
  /**
   * Whether a run that names no program or bot takes the program named
   * after an MCP server lent to it.
   */
  byServer?: boolean;
  /** Called once a run has ended. */
  ended?(run: AgentRun): void | Promise<void>;
}

export interface Avian extends AgentDriver {
  bots: Bots;
  /** Newest first, without turns. */
  list(o?: { limit?: number; status?: AgentRunStatus }): Promise<AgentRun[]>;
  submitToolResults(a: {
    id: string;
    results: AgentToolResult[];
  }): Promise<AgentRun>;
  /** Hears each change of one run until the returned function is called. */
  watch(id: string, hear: (change: Change) => void): () => void;
  /** Continues runs a stopped process left. Returns their ids at once. */
  recover(): string[];
  /** Resolves when nothing is executing or queued. */
  idle(): Promise<void>;
  /** Forgets finished runs older than this. */
  prune(days: number): number;
  /** Stops executing. Unfinished runs continue on the next `recover`. */
  close(): Promise<void>;
}

/** A new turn, or the run in a new state. */
export type Change = { turn: AgentTurn } | { run: AgentRun };

export const CAPABILITIES: AgentCapabilities = {
  ...NO_AGENT_CAPABILITIES,
  locality: 'in-gateway',
  toolTransport: 'yield',
  background: true,
  idempotent: true,
  inlineFiles: true,
  resumable: true,
  cancellable: true,
  modelSelectable: true,
};

export const PROGRAM_NAME = NAME;
const CHAT = 'llm.createChatCompletion';
const MAX_STEPS = 5000;
const MAX_TURNS_SHOWN = 200;
const MAX_TURN_TEXT = 2000;
const MAX_LOGS = 100;
const MAX_RESTARTS = 5;
const MAX_DEPTH = 3;
const QUIET = new Set(['avian.now', 'avian.run', 'avian.sleep']);
const MAX_CODE_LOGS = 8000;
const IDEMPOTENT = /^idempotency[-_]?key$/iu;
// Writes whose repetition changes nothing.
const REPEATABLE = new Set([
  CHAT,
  'keyvalue.set',
  'keyvalue.delete',
  'vfs.write',
  'vfs.delete',
]);

interface Step {
  call: string;
  /** The tool behind `avian.call`. */
  via?: string;
  at: string;
  ms?: number;
  data?: unknown;
  error?: ToolError;
  /** The call began and its outcome is unknown. */
  open?: boolean;
  /** For `avian.run`, the step after those its code made. */
  end?: number;
  /** When a wait ends. */
  until?: number;
  /** Failed attempts of a retried call. */
  tried?: number;
}

interface Saved {
  run: AgentRun;
  args: AgentRunArgs;
  program: string;
  source: string;
  /** Fixed at the first start, so a replay sees the same tools. */
  namespaces?: string[];
  /** Time spent executing. */
  spent: number;
  restarts: number;
  key?: string;
  background?: boolean;
  /** The step a paused run waits on. */
  waits?: Pick<Step, 'call' | 'via'>;
  /** When a sleeping run continues. */
  wake?: number;
  uses?: string[];
}

type Halt =
  | { why: 'wait'; at: number; name: string; args: Args; step: Step }
  | { why: 'sleep'; until: number }
  | { why: 'limit'; reason: AgentStopReason; message: string }
  | { why: 'cancel' | 'close' };

interface Live {
  saved: Saved;
  stop: AbortController;
  halt?: Halt;
  done: Promise<void>;
  release: () => void;
  started: boolean;
}

const isObj = (v: unknown): v is Args =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const now = (): string => new Date().toISOString();
const said = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).slice(0, 2000);
const fail = (message: string, status = 400): ToolError =>
  toolError(errorCodeForStatus(status), message, { status });
const slot = (n: number): string => String(n).padStart(6, '0');
const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

/** Sorts by time and can't be guessed. */
const newId = (): string =>
  `${Date.now().toString(36).padStart(9, '0')}${randomBytes(8).toString('hex')}`;

/** What a model's reply says, for people following the run. */
function replyText(data: unknown): string {
  const m = isObj(data) ? data.choices?.[0]?.message : undefined;
  if (!isObj(m)) return '';
  if (typeof m.content === 'string' && m.content) return m.content;
  if (!Array.isArray(m.tool_calls)) return '';
  return m.tool_calls
    .map((c: Args) => {
      // Code a model writes opens with a comment saying what it does.
      try {
        const code = JSON.parse(c.function.arguments).code;
        const said = /^\s*\/\/+\s*#?\s*(.+)/u.exec(String(code))?.[1];
        if (said) return said.trim();
      } catch {
        // Named below.
      }
      return String(c?.function?.name ?? '');
    })
    .join(', ');
}

/** Usage and turns, derived from the journal. */
class Tally {
  usage = { turns: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0 };
  cost = 0;
  turns: AgentTurn[] = [];
  steps = 0;

  add(s: Step): void {
    const index = this.steps++;
    const call = s.via ?? s.call;
    if (QUIET.has(call)) return;
    let turn: AgentTurn;
    if (call === CHAT) {
      const u = isObj(s.data) && isObj(s.data.usage) ? s.data.usage : {};
      const usage = {
        inputTokens: count(u.prompt_tokens),
        outputTokens: count(u.completion_tokens),
      };
      const cost = count(u.cost);
      this.cost += cost;
      this.usage.turns++;
      this.usage.inputTokens += usage.inputTokens;
      this.usage.outputTokens += usage.outputTokens;
      turn = {
        index,
        at: s.at,
        kind: 'assistant',
        text: (s.error?.message ?? replyText(s.data)).slice(0, MAX_TURN_TEXT),
        usage: { ...usage, ...(cost ? { costUsd: cost } : {}) },
      };
    } else {
      this.usage.toolCalls++;
      turn = {
        index,
        at: s.at,
        kind: 'tool',
        toolCalls: [
          {
            id: String(index),
            name: call,
            ...(s.error ? { error: s.error.message } : {}),
            ...(s.ms !== undefined ? { durationMs: s.ms } : {}),
          },
        ],
      };
    }
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS_SHOWN) this.turns.shift();
  }

  get tokens(): number {
    return this.usage.inputTokens + this.usage.outputTokens;
  }

  show(): Pick<AgentRun, 'usage' | 'turns'> {
    return {
      usage: {
        ...this.usage,
        totalTokens: this.tokens,
        ...(this.cost ? { costUsd: this.cost } : {}),
      },
      turns: [...this.turns],
    };
  }
}

const MAX_GIVEN = 100;
const GIVEN = /^[A-Za-z][\w-]*(\.[\w-]+)+$/u;

/** Tools the caller runs itself, as `namespace.operation`. */
function given(tools: AgentToolDescriptor[] = []): ToolDescriptor[] {
  if (!Array.isArray(tools) || tools.length > MAX_GIVEN)
    throw new AgentError(`tools is a list of at most ${MAX_GIVEN}`, 400);
  return tools.map((t) => {
    if (!isObj(t) || typeof t.name !== 'string' || !GIVEN.test(t.name))
      throw new AgentError(
        'Each tool needs a name like service.operation',
        400,
      );
    const [namespace, ...op] = t.name.split('.');
    if (namespace === 'avian' || namespace === 'llm')
      throw new AgentError(`The ${namespace} namespace is taken`, 400);
    const description = String(t.description ?? t.name).slice(0, 4000);
    return {
      namespace: namespace!,
      operation: op.join('.'),
      summary: summarize(description),
      description,
      effect: 'action',
      inputSchema: isObj(t.inputSchema) ? t.inputSchema : { type: 'object' },
    };
  });
}

/** Where a call comes from inside a run. */
interface Frame {
  depth: number;
  over?: AbortSignal;
  /** Ends the frame that takes questions back. */
  handBack?(question: Args): void;
}

/** Finds tools by the names programs use. */
function directory(namespaces: string[], known: ToolDescriptor[]) {
  const names: [string, string][] = namespaces
    .flatMap((ns) =>
      [...new Set([ns, deriveToolsPath(ns), deriveGlobalAlias(ns)])].map(
        (n): [string, string] => [n, ns],
      ),
    )
    .sort((a, b) => b[0].length - a[0].length);
  const byName = new Map(
    known.map((t) => [`${t.namespace}.${t.operation}`, t]),
  );
  return {
    path: (t: ToolDescriptor) =>
      `tools.${deriveToolsPath(t.namespace)}.${t.operation}`,
    get: (ns: string, op: string) => byName.get(`${ns}.${op}`),
    split(given: unknown): [string, string] {
      const p = String(given ?? '').replace(/^tools\./u, '');
      const hit = names.find(([n]) => p.startsWith(`${n}.`));
      if (!hit) throw new AgentError(`No tool ${p.slice(0, 200)}`, 404);
      return [hit[1], p.slice(hit[0].length + 1)];
    },
  };
}

export function createAvian(o: AvianOptions): Avian {
  const { store, tools } = o;
  const concurrency = o.concurrency ?? 4;
  const sandbox = o.sandbox ?? inWorker(concurrency * (MAX_DEPTH + 1));
  const live = new Map<string, Live>();
  const waiting: Live[] = [];
  const capabilities = { ...CAPABILITIES, mcp: Boolean(tools.lend) };
  const starting = new Map<string, Promise<string>>();
  const watchers = new Map<string, Set<(c: Change) => void>>();
  const timers = new Map<string, NodeJS.Timeout>();
  const bots = openBots(store);
  let closed = false;

  const tell = (id: string, c: () => Change): void => {
    for (const hear of watchers.get(id) ?? []) hear(c());
  };

  const load = (id: unknown): Saved | undefined =>
    typeof id === 'string' ? store.get<Saved>('runs', id) : undefined;
  const save = (s: Saved): void => {
    store.together(() => {
      store.put('runs', s.run.id, s);
      if (isTerminal(s.run.status)) store.drop('open', s.run.id);
      else store.put('open', s.run.id, s.run.status);
    });
    tell(s.run.id, () => ({ run: view(s) }));
  };
  const journal = (id: string): Step[] =>
    store
      .keys(`journal/${id}`)
      .map((k) => store.get<Step>(`journal/${id}`, k)!);
  const record = (id: string, n: number, s: Step): void =>
    store.put(`journal/${id}`, slot(n), s);
  const tallyOf = (id: string): Tally => {
    const t = new Tally();
    for (const s of journal(id)) if (!s.open) t.add(s);
    return t;
  };
  const view = (s: Saved): AgentRun => ({
    ...s.run,
    ...tallyOf(s.run.id).show(),
  });

  const finish = (
    s: Saved,
    status: AgentRunStatus,
    stopReason: AgentStopReason,
    more: Partial<AgentRun> = {},
  ): void => {
    const { pending: _p, ...run } = s.run;
    delete s.waits;
    awake(s);
    s.run = {
      ...run,
      ...more,
      status,
      stopReason,
      finishedAt: now(),
      durationMs: Date.now() - Date.parse(run.startedAt),
    };
    save(s);
    if (o.ended)
      void Promise.resolve()
        .then(() => o.ended!(s.run))
        .catch((e) => console.error(`avian: after run ${s.run.id}:`, said(e)));
  };

  function awake(s: Saved): void {
    clearTimeout(timers.get(s.run.id));
    timers.delete(s.run.id);
    if (s.wake === undefined) return;
    delete s.wake;
    const { wakeAt: _w, ...meta } = s.run.meta ?? {};
    s.run = { ...s.run, meta };
  }

  const alarm = (id: string, until: number): void => {
    clearTimeout(timers.get(id));
    const left = until - Date.now();
    const timer = setTimeout(
      () => {
        timers.delete(id);
        if (closed) return;
        if (Date.now() < until) return alarm(id, until);
        const s = load(id);
        if (!s || s.wake === undefined || live.has(id)) return;
        awake(s);
        save(s);
        go(s);
      },
      Math.max(0, Math.min(left, 2 ** 31 - 1)),
    );
    timers.set(id, timer.unref());
  };

  const halt = (l: Live, why: Halt): void => {
    l.halt ??= why;
    l.stop.abort();
  };

  async function execute(l: Live): Promise<void> {
    const s = l.saved;
    const { args } = s;
    const id = s.run.id;
    const signal = l.stop.signal;
    const began = Date.now();
    const budget = runTimeout(args) - s.spent;
    const past = journal(id);
    const tally = new Tally();
    let at = 0;
    let logs = 0;
    let replaying = past.length > 0;

    const stop = (why: Halt): never => {
      halt(l, why);
      throw refusal(fail('Stopped', 499));
    };
    const limit = (reason: AgentStopReason, message: string): never =>
      stop({ why: 'limit', reason, message });
    const answer = (step: Step): unknown => {
      if (step.error) throw refusal(step.error);
      return step.data ?? null;
    };

    try {
      if (budget <= 0) limit('wall_clock', 'The run took too long');
      const theirs = given(args.tools);
      const lent = new Set(theirs.map((t) => t.namespace));
      const known = [
        ...(await tools.list(id, s.uses)).filter((t) => !lent.has(t.namespace)),
        ...theirs,
      ];
      if (!s.namespaces) {
        s.namespaces = [
          ...new Set([...(o.always ?? []), ...known.map((t) => t.namespace)]),
        ].filter((ns) => ns !== 'avian');
        save(s);
      }
      const spaces = s.namespaces;
      const dir = directory(spaces, known);

      const seed = Date.parse(s.run.startedAt);
      const keepLog = (level: string, text: string): void => {
        if (replaying || logs++ >= MAX_LOGS) return;
        const meta = s.run.meta!;
        const kept = (meta.logs as string[] | undefined) ?? [];
        if (kept.length < MAX_LOGS)
          meta.logs = [...kept, `${level}: ${text.slice(0, 1000)}`];
      };

      /**
       * Runs code or another program inside this run. Its calls join this
       * journal, and a finished one replays as a single step.
       */
      const within = async (
        n: number,
        step: Step,
        a: Args,
        outer: Frame,
      ): Promise<unknown> => {
        const over = new AbortController();
        let asked: Args | undefined;
        const handBack =
          a.returnAsk === true
            ? (q: Args) => {
                asked = q;
                over.abort();
              }
            : outer.handBack;
        const inner: Frame = {
          depth: outer.depth + 1,
          over: over.signal,
          ...(handBack ? { handBack } : {}),
        };
        let outcome: Partial<Step>;
        try {
          if (outer.depth >= MAX_DEPTH)
            throw new AgentError('Code is nested too deeply', 400);
          if (typeof a.code === 'string') {
            const source = await compileBody(a.code);
            record(id, n, { ...step, open: true });
            const left = budget - (Date.now() - began);
            const own = count(a.timeoutMs);
            const lines: string[] = [];
            let size = 0;
            let result: Args;
            try {
              const value = await sandbox({
                source: steady(seed + n + 1) + source,
                name: 'code',
                input: a.input ?? null,
                namespaces: ['avian', ...spaces],
                dispatch: dispatcher(inner),
                signal: AbortSignal.any([signal, over.signal]),
                timeoutMs: Math.max(1, own ? Math.min(own, left) : left),
                log: (level, text) => {
                  keepLog(level, text);
                  if (size > MAX_CODE_LOGS) return;
                  size += text.length;
                  lines.push(text.slice(0, MAX_CODE_LOGS));
                },
              });
              result = { value: value ?? null };
            } catch (e) {
              const late = (e as { status?: number })?.status === 504;
              if (asked) result = { asked };
              else {
                if (late && !(own && own < left)) throw e;
                result = {
                  error: late ? 'The code took too long' : said(e),
                };
              }
            }
            outcome = {
              data: { ...result, ...(lines.length ? { logs: lines } : {}) },
            };
          } else {
            if (typeof a.program !== 'string' || !PROGRAM_NAME.test(a.program))
              throw new AgentError('run needs { code } or { program }', 400);
            const text = await o.program(a.program);
            if (text === undefined)
              throw new AgentError(`No program ${a.program}`, 404);
            const source = await compile(text);
            record(id, n, { ...step, open: true });
            const data = await sandbox({
              source: steady(seed + n + 1) + source,
              name: a.program,
              input: a.input ?? null,
              namespaces: ['avian', ...spaces],
              dispatch: dispatcher(inner),
              signal: AbortSignal.any([signal, over.signal]),
              timeoutMs: Math.max(1, budget - (Date.now() - began)),
              log: keepLog,
            }).catch((e) => {
              if (!asked) throw e;
              return null;
            });
            outcome = {
              data:
                a.returnAsk !== true
                  ? (data ?? null)
                  : asked
                    ? { asked }
                    : { value: data ?? null },
            };
          }
        } catch (e) {
          if ((e as { status?: number })?.status === 504 && !l.halt)
            limit('wall_clock', 'The run took too long');
          outcome = { error: toToolError(e) };
        } finally {
          over.abort();
        }
        if (signal.aborted || outer.over?.aborted)
          throw refusal(fail('Stopped', 499));
        const done = { ...step, ...outcome, end: at };
        record(id, n, done);
        tally.add(done);
        return answer(done);
      };

      const dispatcher =
        (frame: Frame) =>
        async (
          ns: string,
          op: string,
          given: unknown[],
          profile?: string,
        ): Promise<unknown> => {
          const { over } = frame;
          if (signal.aborted || over?.aborted)
            throw refusal(fail('Stopped', 499));
          const call = `${ns}.${op}`;
          const n = at++;
          const before = past[n];
          if (before && before.call !== call)
            limit(
              'error',
              `The program took another path on replay: expected ${before.call}, got ${call}`,
            );
          if (before && !before.open) {
            tally.add(before);
            for (; at < (before.end ?? 0); at++) tally.add(past[at]!);
            return answer(before);
          }
          if (!(before && call === 'avian.run')) replaying = false;
          if (n >= MAX_STEPS)
            limit('max_tool_calls', `A run makes at most ${MAX_STEPS} calls`);

          const a = isObj(given[0]) ? given[0] : {};
          const step: Step = { call, at: now() };
          if (call === 'avian.run') return within(n, step, a, frame);
          const mine = over ? AbortSignal.any([signal, over]) : signal;
          /** Waits here briefly, or parks the run. */
          const wait = async (until: number, tried?: number): Promise<void> => {
            const left = until - Date.now();
            if (left <= 0) return;
            if (left > INLINE_MS) {
              record(id, n, {
                ...step,
                open: true,
                until,
                ...(tried ? { tried } : {}),
              });
              stop({ why: 'sleep', until });
            }
            await pause(left, undefined, { signal: mine }).catch(() => {
              throw refusal(fail('Stopped', 499));
            });
          };
          const keep = (more: Partial<Step>): unknown => {
            if (over?.aborted && !signal.aborted)
              throw refusal(fail('Stopped', 499));
            const done = { ...step, ...more };
            record(id, n, done);
            const last = tally.turns.at(-1);
            tally.add(done);
            const turn = tally.turns.at(-1);
            if (turn && turn !== last) tell(id, () => ({ turn }));
            return answer(done);
          };

          // Which tool this step reaches, if any.
          let target: [string, string] | undefined;
          let input = a;
          let retry: Retry | undefined;
          if (ns !== 'avian') target = [ns, op];
          else if (op === 'call') {
            try {
              target = dir.split(a.call);
              if (a.retry !== undefined) retry = retryOf(a.retry);
            } catch (e) {
              return keep({ error: toToolError(e) });
            }
            input = isObj(a.args) ? a.args : {};
            step.via = target.join('.');
          }
          const name = step.via ?? call;

          if (call === 'avian.ask') {
            if (typeof a.question !== 'string' || !a.question.trim())
              return keep({ error: fail('ask needs { question }') });
            const question = {
              question: a.question.slice(0, 4000),
              ...(typeof a.detail === 'string'
                ? { detail: a.detail.slice(0, 8000) }
                : {}),
              ...(Array.isArray(a.options)
                ? { options: a.options.slice(0, 20).map(String) }
                : {}),
              ...(typeof a.ref === 'string'
                ? { ref: a.ref.slice(0, 1000) }
                : {}),
            };
            if (frame.handBack) {
              frame.handBack(question);
              throw refusal(fail('Stopped', 499));
            }
            stop({ why: 'wait', at: n, name: 'ask', step, args: question });
          }
          if (call === 'avian.sleep') {
            let until: number;
            try {
              until = before?.until ?? wakeAt(a, Date.now());
            } catch (e) {
              return keep({ error: toToolError(e) });
            }
            await wait(until);
            return keep({ data: Date.now() });
          }
          if (name === CHAT) {
            if (tally.usage.turns >= maxTurns(args))
              limit('max_turns', `The run used all ${maxTurns(args)} turns`);
            const most = count(args.limits?.maxTokens);
            if (most && tally.tokens >= most)
              limit('max_tokens', `The run used all ${most} tokens`);
            if (args.model && !input.model)
              input = { ...input, model: args.model };
          } else if (target) {
            const most = count(args.limits?.maxToolCalls);
            if (most && tally.usage.toolCalls >= most)
              limit('max_tool_calls', `The run used all ${most} tool calls`);
          }
          if (target && lent.has(target[0])) {
            if (!dir.get(...target))
              return keep({ error: fail(`No tool ${name}`, 404) });
            stop({ why: 'wait', at: n, name, args: input, step });
          }

          const t = target && dir.get(...target);
          const props = t?.inputSchema?.properties;
          const safe =
            !target ||
            t?.effect === 'observation' ||
            (REPEATABLE.has(name) && input.ifMatch === undefined) ||
            (isObj(props) &&
              Object.keys(props).some((k) => IDEMPOTENT.test(k)));
          if (before?.open && before.until === undefined && !safe)
            return keep({
              error: toolError(
                'unavailable',
                `Avian stopped during ${name}, so whether it happened is unknown. Check before trying again.`,
              ),
            });
          let tried = before?.tried ?? 0;
          if (before?.until !== undefined) await wait(before.until, tried);

          const started = Date.now();
          let outcome: Partial<Step>;
          for (;;) {
            if (!safe) record(id, n, { ...step, open: true, tried });
            try {
              let data: unknown;
              if (target)
                data = await tools.call(target[0], target[1], input, {
                  run: id,
                  key: `${id}-${n}`,
                  signal: mine,
                  ...(s.uses ? { uses: s.uses } : {}),
                  ...(profile && ns !== 'avian' ? { profile } : {}),
                });
              else if (op === 'now') data = Date.now();
              else if (op === 'find') {
                const most = Math.min(count(a.limit) || 10, 50);
                const q = String(a.q ?? '');
                const only = typeof a.namespace === 'string' ? a.namespace : '';
                const space = only
                  ? (spaces.find(
                      (x) => x === only || deriveToolsPath(x) === only,
                    ) ?? only)
                  : undefined;
                const hits = q.trim()
                  ? searchTools(known, q, space, most)
                  : known
                      .filter((k) => !space || k.namespace === space)
                      .slice(0, most);
                data = hits.map((k) => ({
                  call: dir.path(k),
                  summary: k.summary,
                  effect: k.effect,
                }));
              } else if (op === 'describe') {
                const k = dir.get(...dir.split(a.call));
                if (!k) throw new AgentError(`No tool ${String(a.call)}`, 404);
                data = {
                  call: dir.path(k),
                  summary: (k.description ?? k.summary).slice(0, 2000),
                  effect: k.effect,
                  input: compactSchema(k.inputSchema),
                };
              } else throw new AgentError(`No ${call}`, 404);
              outcome = { data: JSON.parse(JSON.stringify(data ?? null)) };
            } catch (e) {
              if (e instanceof Spent) limit('error', e.message);
              outcome = { error: toToolError(e) };
            }
            // An interrupted call stays open for the next attempt to settle.
            if (signal.aborted && (outcome.error || l.halt?.why !== 'close'))
              throw refusal(fail('Stopped', 499));
            if (
              !retry ||
              !outcome.error ||
              ++tried >= retry.attempts ||
              !passing(outcome.error)
            )
              break;
            await wait(
              Date.now() +
                Math.max(gap(retry, tried), count(outcome.error.retryAfterMs)),
              tried,
            );
          }
          return keep({ ...outcome, ms: Date.now() - started });
        };

      const out = await sandbox({
        source: steady(seed) + s.source,
        name: s.program,
        input: {
          id,
          text: inputMessages(args)
            .filter((m) => m.role === 'user')
            .map((m) => m.content)
            .join('\n\n'),
          messages: inputMessages(args),
          instructions: args.instructions ?? '',
          session: args.session ?? null,
          metadata: args.metadata ?? {},
          files: args.files ?? [],
          namespaces: spaces.map(deriveToolsPath),
          maxTurns: maxTurns(args),
          bot: s.run.meta?.bot ?? null,
        },
        namespaces: ['avian', ...spaces],
        dispatch: dispatcher({ depth: 0 }),
        signal,
        timeoutMs: Math.max(1, budget),
        log: keepLog,
      });
      s.spent += Date.now() - began;
      if (!l.halt) {
        const { text, truncated } = clampOutput(
          typeof out === 'string' ? out : JSON.stringify(out ?? null),
          args.limits,
        );
        return finish(s, 'succeeded', 'completed', {
          output: text,
          ...(truncated ? { truncated } : {}),
        });
      }
    } catch (e) {
      s.spent += Date.now() - began;
      if (!l.halt) {
        const late = (e as { status?: number })?.status === 504;
        return finish(s, 'failed', late ? 'wall_clock' : 'error', {
          error: { message: late ? 'The run took too long' : said(e) },
        });
      }
    }
    const h = l.halt!;
    if (h.why === 'wait') {
      s.run = {
        ...s.run,
        status: 'awaiting_tools',
        pending: [{ id: String(h.at), name: h.name, arguments: h.args }],
      };
      s.waits = {
        call: h.step.call,
        ...(h.step.via ? { via: h.step.via } : {}),
      };
      save(s);
    } else if (h.why === 'sleep') {
      s.wake = h.until;
      s.run = {
        ...s.run,
        status: 'queued',
        meta: { ...s.run.meta, wakeAt: new Date(h.until).toISOString() },
      };
      save(s);
      // The timer fires after this execution has let go of the run.
      alarm(id, Math.max(h.until, Date.now() + 1));
    } else if (h.why === 'limit')
      finish(s, 'failed', h.reason, { error: { message: h.message } });
    else if (h.why === 'cancel') finish(s, 'cancelled', 'cancelled');
    else {
      s.run = { ...s.run, status: 'queued' };
      save(s);
    }
  }

  const pump = (): void => {
    let busy = live.size - waiting.length;
    while (busy < concurrency && waiting.length && !closed) {
      const l = waiting.shift()!;
      busy++;
      l.started = true;
      l.saved.run = { ...l.saved.run, status: 'running' };
      save(l.saved);
      void execute(l)
        .catch((e) => console.error(`avian: run ${l.saved.run.id}:`, said(e)))
        .finally(() => {
          live.delete(l.saved.run.id);
          l.release();
          pump();
        });
    }
  };

  const go = (saved: Saved): Live => {
    let release!: () => void;
    const done = new Promise<void>((r) => (release = r));
    const l: Live = {
      saved,
      stop: new AbortController(),
      done,
      release,
      started: false,
    };
    live.set(saved.run.id, l);
    waiting.push(l);
    pump();
    return l;
  };

  const settle = async (l: Live): Promise<AgentRun> => {
    await l.done;
    return view(load(l.saved.run.id)!);
  };

  const answerFor = (s: Saved): Promise<AgentRun> => {
    const l = live.get(s.run.id);
    return l && !s.background ? settle(l) : Promise.resolve(view(s));
  };

  const begin = async (args: AgentRunArgs, key?: string): Promise<Saved> => {
    if (closed) throw new AgentError('Avian is shutting down', 503);
    for (const k of ['model', 'session'] as const)
      if (
        args[k] !== undefined &&
        (typeof args[k] !== 'string' || args[k].length > 200)
      )
        throw new AgentError(
          `${k} must be text of at most 200 characters`,
          400,
        );
    for (const k of ['limits', 'metadata', 'providerOptions'] as const)
      if (args[k] !== undefined && !isObj(args[k]))
        throw new AgentError(`${k} must be an object`, 400);
    const named = args.providerOptions?.bot;
    let bot: Bot | undefined;
    if (named !== undefined) {
      bot = bots.get(named as string);
      if (!bot)
        throw new AgentError(`No bot ${String(named).slice(0, 60)}`, 404);
    }
    let program = args.providerOptions?.program ?? bot?.program;
    if (program === undefined && o.byServer)
      for (const m of args.mcp ?? [])
        if (PROGRAM_NAME.test(m.name) && (await o.program(m.name))) {
          program = m.name;
          break;
        }
    program ??= 'default';
    if (typeof program !== 'string' || !PROGRAM_NAME.test(program))
      throw new AgentError('That is not a program name', 400);
    const text = await o.program(program);
    if (text === undefined) throw new AgentError(`No program ${program}`, 404);
    const source = await compile(text);
    if (closed) throw new AgentError('Avian is shutting down', 503);
    if (waiting.length >= (o.queue ?? 100))
      throw new AgentError('Too many runs are waiting', 429);
    const id = newId();
    const theirs = given(args.tools);
    if (theirs.length) {
      const taken = new Set(
        [
          ...(o.always ?? []),
          ...(await tools.list(id, bot?.uses)).map((t) => t.namespace),
        ].map(deriveGlobalAlias),
      );
      const clash = theirs.find((t) =>
        taken.has(deriveGlobalAlias(t.namespace)),
      );
      if (clash)
        throw new AgentError(`The ${clash.namespace} namespace is taken`, 400);
    }
    if (args.mcp?.length) await tools.lend!(id, args.mcp);
    // Only what Avian uses is kept. Lent tokens stay with the tools.
    const { input, limits, session, metadata, files } = args;
    const model = args.model ?? bot?.model;
    const instructions =
      [bot?.instructions, args.instructions].filter(Boolean).join('\n\n') ||
      undefined;
    const s: Saved = {
      run: {
        id,
        status: 'queued',
        startedAt: now(),
        meta: {
          program,
          ...(bot ? { bot: bot.name } : {}),
          ...(session ? { session } : {}),
          ...(metadata ? { metadata } : {}),
        },
      },
      args: {
        input,
        instructions,
        model,
        limits,
        session,
        metadata,
        files,
        tools: args.tools,
      },
      program,
      source,
      spent: 0,
      restarts: 0,
      ...(key ? { key } : {}),
      ...(bot?.uses ? { uses: bot.uses } : {}),
      ...(args.background ? { background: true } : {}),
    };
    store.together(() => {
      if (key) store.put('keys', key, id);
      save(s);
    });
    go(s);
    return s;
  };

  return {
    capabilities,
    bots,
    run: async (args) => {
      if (!isObj(args)) throw new AgentError('run requires { input }', 400);
      validateRunArgs(args);
      assertRunSupported(capabilities, 'avian', args);
      if (args.idempotencyKey === undefined)
        return answerFor(await begin(args));
      const key = createHash('sha256')
        .update(args.idempotencyKey)
        .digest('hex');
      const held = store.get<string>('keys', key) ?? starting.get(key);
      if (held) {
        const s = load(await held);
        if (s) return answerFor(s);
      }
      const made = begin(args, key);
      const id = made.then((s) => s.run.id);
      id.catch(() => undefined);
      starting.set(key, id);
      try {
        return await made.then(answerFor);
      } finally {
        starting.delete(key);
      }
    },
    watch: (id, hear) => {
      const set = watchers.get(id) ?? new Set();
      watchers.set(id, set.add(hear));
      return () => {
        set.delete(hear);
        if (!set.size) watchers.delete(id);
      };
    },
    get: async ({ id }) => {
      const s = load(id);
      return s && view(s);
    },
    list: async ({ limit = 20, status } = {}) => {
      const out: AgentRun[] = [];
      const most = Math.min(Math.max(1, Math.floor(limit) || 20), 200);
      for (const id of store.keys('runs').reverse()) {
        const { run } = load(id)!;
        if (status && run.status !== status) continue;
        const { logs: _l, ...meta } = run.meta ?? {};
        const { output, ...rest } = run;
        out.push({
          ...rest,
          ...(output !== undefined ? { output: output.slice(0, 500) } : {}),
          meta,
        });
        if (out.length >= most) break;
      }
      return out;
    },
    cancel: async ({ id }) => {
      const l = live.get(id);
      if (l) {
        if (!l.started) {
          waiting.splice(waiting.indexOf(l), 1);
          live.delete(id);
          finish(l.saved, 'cancelled', 'cancelled');
          l.release();
          return { cancelled: true };
        }
        halt(l, { why: 'cancel' });
        await l.done;
        return { cancelled: load(id)!.run.status === 'cancelled' };
      }
      const s = load(id);
      if (!s || isTerminal(s.run.status)) return { cancelled: false };
      finish(s, 'cancelled', 'cancelled');
      return { cancelled: true };
    },
    submitToolResults: async ({ id, results }) => {
      if (closed) throw new AgentError('Avian is shutting down', 503);
      const s = load(id);
      if (!s) throw new AgentError('No such run', 404);
      const want = s.run.pending?.[0];
      const got = Array.isArray(results)
        ? results.find((r) => r?.id === want?.id)
        : undefined;
      if (s.run.status !== 'awaiting_tools' || !want || !got)
        throw new AgentError('This run is not waiting for that answer', 409);
      const { pending: _p, ...run } = s.run;
      const step = s.waits ?? { call: 'avian.ask' };
      delete s.waits;
      s.run = { ...run, status: 'queued' };
      store.together(() => {
        record(id, Number(want.id), {
          ...step,
          at: now(),
          ...(got.error
            ? { error: fail(String(got.error).slice(0, 2000), 409) }
            : { data: got.result ?? null }),
        });
        save(s);
      });
      go(s);
      return answerFor(s);
    },
    recover: () => {
      const left: string[] = [];
      for (const id of store.keys('open')) {
        const s = load(id);
        if (!s || live.has(id)) continue;
        if (s.run.status !== 'running' && s.run.status !== 'queued') continue;
        if (s.wake !== undefined) {
          if (s.wake > Date.now()) {
            alarm(id, s.wake);
            left.push(id);
            continue;
          }
          awake(s);
          save(s);
        }
        if (s.run.status === 'running' && ++s.restarts > MAX_RESTARTS) {
          finish(s, 'failed', 'error', {
            error: { message: 'Avian kept stopping during this run' },
          });
          continue;
        }
        go(s);
        left.push(id);
      }
      return left;
    },
    idle: async () => {
      while (live.size)
        await Promise.all([...live.values()].map((l) => l.done));
    },
    prune: (days) => {
      const cutoff = Date.now() - days * 86_400_000;
      let n = 0;
      for (const id of store.keys('runs')) {
        if (parseInt(id.slice(0, 9), 36) >= cutoff) break;
        if (store.get('open', id)) continue;
        store.together(() => {
          const key = load(id)?.key;
          if (key) store.drop('keys', key);
          for (const k of store.keys(`journal/${id}`))
            store.drop(`journal/${id}`, k);
          store.drop('runs', id);
        });
        n++;
      }
      return n;
    },
    close: async () => {
      closed = true;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      for (const l of waiting.splice(0)) {
        live.delete(l.saved.run.id);
        l.release();
      }
      for (const l of live.values()) halt(l, { why: 'close' });
      await Promise.all([...live.values()].map((l) => l.done));
    },
  };
}
