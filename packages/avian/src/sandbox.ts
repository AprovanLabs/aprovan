// Compiles programs and runs them in Registry's QuickJS sandbox.
import { Worker } from 'node:worker_threads';
import { ServiceError, toToolError } from '@aprovan/registry-server';
import { AgentError } from '@utdk/agent';
import { transform } from 'esbuild';
import type { ToolError } from '@utdk/protocol';

export const MAX_PROGRAM_CHARS = 500_000;

/** One execution of a compiled program. */
export interface Execution {
  source: string;
  name: string;
  input: unknown;
  namespaces: string[];
  dispatch(
    namespace: string,
    operation: string,
    args: unknown[],
    profile?: string,
  ): Promise<unknown>;
  log(level: string, text: string): void;
  signal: AbortSignal;
  timeoutMs: number;
}

/** Runs a program. Rejects with status 504 when time runs out. */
export type Sandbox = (run: Execution) => Promise<unknown>;

/** A failed call, carried into the program with its code and status. */
export const refusal = (error: ToolError): Error =>
  ServiceError.fromToolError(error);

/** Lowers one TypeScript or JavaScript module to what the sandbox runs. */
export async function compile(source: string): Promise<string> {
  if (source.length > MAX_PROGRAM_CHARS)
    throw new AgentError('The program is too large', 413);
  let code: string;
  try {
    ({ code } = await transform(source, {
      loader: 'ts',
      format: 'cjs',
      target: 'es2020',
      logLevel: 'silent',
    }));
  } catch (e) {
    throw new AgentError(
      `The program does not compile: ${(e as Error).message}`,
      400,
    );
  }
  if (/\brequire\(["']/u.test(code))
    throw new AgentError('A program is one file and imports nothing', 400);
  return `const __avian = { exports: {} };
((module, exports) => {
${code}
})(__avian, __avian.exports);
if (typeof __avian.exports.default !== 'function')
  throw new Error('A program exports a function as its default');
globalThis.__workflowMain = __avian.exports.default;`;
}

/** Lowers the body of an async TypeScript function to JavaScript. */
export async function compileBody(source: string): Promise<string> {
  if (source.length > MAX_PROGRAM_CHARS)
    throw new AgentError('The code is too large', 413);
  try {
    const { code } = await transform(
      `globalThis.__workflowMain = async function (input) {
${source}
};`,
      { loader: 'ts', target: 'es2020', logLevel: 'silent' },
    );
    return code;
  } catch (e) {
    throw new AgentError(
      `The code does not compile: ${(e as Error).message}`,
      400,
    );
  }
}

/**
 * Fixes the clock and chance, so a replay takes the path the first run took.
 * `tools.avian.now()` reads the real time.
 */
export const steady = (at: number): string => `{
  let seed = ${at % 4294967296} >>> 0;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const Real = Date;
  const Fixed = function (...a) {
    if (!new.target) return new Real(${at}).toString();
    return new Real(...(a.length ? a : [${at}]));
  };
  Fixed.prototype = Real.prototype;
  Fixed.now = () => ${at};
  Fixed.parse = Real.parse;
  Fixed.UTC = Real.UTC;
  globalThis.Date = Fixed;
}
`;

type Start = Pick<
  Execution,
  'source' | 'name' | 'input' | 'namespaces' | 'timeoutMs'
>;
export type ToWorker =
  | ({ t: 'start'; id: number } & Start)
  | { t: 'stop'; id: number }
  | { t: 'answer'; call: number; data?: unknown; error?: ToolError };
export type FromWorker =
  | {
      t: 'call';
      id: number;
      call: number;
      ns: string;
      op: string;
      args: unknown[];
      profile?: string;
    }
  | { t: 'log'; id: number; level: string; text: string }
  | {
      t: 'done';
      id: number;
      data?: unknown;
      error?: { message: string; status?: number };
    };

const IDLE_MS = 30_000;

/**
 * Registry's sandbox in a worker thread, so busy programs don't hold up the
 * server. The thread starts on demand and ends after sitting idle.
 */
export function inWorker(slots: number): Sandbox {
  type Going = {
    run: Execution;
    end(m: Extract<FromWorker, { t: 'done' }>): void;
  };
  const going = new Map<number, Going>();
  let worker: Worker | undefined;
  let idle: NodeJS.Timeout | undefined;
  let next = 0;

  const rest = (): void => {
    if (going.size || !worker) return;
    worker.unref();
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (going.size) return;
      void worker?.terminate();
      worker = undefined;
    }, IDLE_MS).unref();
  };

  const start = (): Worker => {
    const w = new Worker(new URL('./sandbox-worker.js', import.meta.url), {
      workerData: { slots },
      // Programs need nothing from the environment.
      env: {},
      execArgv: ['--no-warnings'],
    });
    const post = (m: ToWorker): void => w.postMessage(m);
    w.on('message', (m: FromWorker) => {
      const g = going.get(m.id);
      if (!g) return;
      if (m.t === 'log') g.run.log(m.level, m.text);
      else if (m.t === 'done') g.end(m);
      else
        g.run.dispatch(m.ns, m.op, m.args, m.profile).then(
          (data) => post({ t: 'answer', call: m.call, data }),
          (e) => post({ t: 'answer', call: m.call, error: toToolError(e) }),
        );
    });
    const lost = (why: string): void => {
      if (worker !== w) return;
      worker = undefined;
      for (const [id, g] of going)
        g.end({
          t: 'done',
          id,
          error: { message: `The sandbox stopped: ${why}` },
        });
    };
    w.on('error', (e: Error) => lost(e.message));
    w.on('exit', (c) => lost(`exit ${c}`));
    return w;
  };

  return (run) =>
    new Promise((done, no) => {
      clearTimeout(idle);
      const w = (worker ??= start());
      w.ref();
      const id = next++;
      const stop = (): void => w.postMessage({ t: 'stop', id });
      going.set(id, {
        run,
        end: (m) => {
          going.delete(id);
          run.signal.removeEventListener('abort', stop);
          rest();
          if (m.error) no(Object.assign(new Error(m.error.message), m.error));
          else done(m.data);
        },
      });
      const { source, name, input, namespaces, timeoutMs } = run;
      w.postMessage({
        t: 'start',
        id,
        source,
        name,
        input,
        namespaces,
        timeoutMs,
      });
      if (run.signal.aborted) stop();
      else run.signal.addEventListener('abort', stop, { once: true });
    });
}
