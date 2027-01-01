// Compiles programs and runs them in Registry's QuickJS sandbox.
import {
  configureSandbox,
  runScriptInSandbox,
  ServiceError,
} from '@aprovan/registry-server';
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

/** Registry's sandbox on this thread. */
export function inProcess(concurrency: number): Sandbox {
  configureSandbox({ concurrency });
  return (run) =>
    runScriptInSandbox({
      source: run.source,
      filename: `${run.name}.js`,
      input: run.input,
      namespaces: run.namespaces,
      dispatch: (ns, op, args, profile) => run.dispatch(ns, op, args, profile),
      signal: run.signal,
      log: (level, parts) => run.log(level, parts.join(' ')),
      timeoutMs: run.timeoutMs,
    });
}
