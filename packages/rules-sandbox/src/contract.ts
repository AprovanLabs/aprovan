/**
 * Identifies the engine and how it is metered. Results are reproducible only
 * under the same identifier.
 */
export const ENGINE = 'quickjs-wasi@3.12.0';

/** A value that survives the JSON boundary unchanged. */
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

/** Limits on one run. Each is a positive integer. */
export interface Limits {
  /**
   * Deterministic work budget for one run, counted in interpreter interrupt
   * checks. One check is roughly 10,000 operations. It also sets how much work
   * builtins may do between checks.
   */
  ticks: number;
  /** Memory the engine may allocate, at most 2 GiB - 1. */
  memoryBytes: number;
  /** Stack the engine may use, at most 512 KiB. */
  stackBytes: number;
  /** Largest accepted program, in characters. */
  programChars: number;
  /** Largest accepted input, in characters of JSON. */
  inputChars: number;
  /** Largest accepted output, in characters of JSON. */
  outputChars: number;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  ticks: 2000,
  memoryBytes: 32 * 1024 * 1024,
  stackBytes: 256 * 1024,
  programChars: 4 * 1024 * 1024,
  inputChars: 2 * 1024 * 1024,
  outputChars: 2 * 1024 * 1024,
});

/**
 * `budget`, `memory`, and `size`: a limit was hit. `program`: the program is
 * malformed or failed to load. `thrown`: the function threw. `engine`: the
 * engine or its worker failed or overran its wall-clock limit. `busy`: a
 * worker's queue is full or closed, so the run never started.
 */
export type FailureKind =
  | 'budget'
  | 'memory'
  | 'size'
  | 'program'
  | 'thrown'
  | 'engine'
  | 'busy';

const KINDS: readonly string[] = [
  'budget',
  'memory',
  'size',
  'program',
  'thrown',
  'engine',
  'busy',
];

export class SandboxError extends Error {
  readonly kind: FailureKind;
  constructor(kind: FailureKind, message: string) {
    super(message);
    this.name = 'SandboxError';
    this.kind = kind;
  }
}

/** Whether `error` is a `SandboxError`, even one from another copy of this package. */
export function isSandboxError(error: unknown): error is SandboxError {
  if (error instanceof SandboxError) return true;
  const e = error as Partial<SandboxError> | null;
  return (
    typeof e === 'object' &&
    e !== null &&
    e.name === 'SandboxError' &&
    KINDS.includes(e.kind as string)
  );
}

/** A sequence of moves to apply in one run. */
export interface Fold {
  state: unknown;
  moves: readonly unknown[];
  seed?: unknown;
}

/**
 * Anything that runs programs: a sandbox in this thread, a supervised worker,
 * or a wrapper around either. A program is a classic script whose completion
 * value is a synchronous function. Each call gets a fresh engine instance with
 * no clock, randomness, or I/O, and rejects with a `SandboxError`.
 */
export interface Executor {
  /** Calls `program(...args)` and resolves to its JSON result. */
  run(
    program: string,
    args: readonly unknown[],
    limits?: Partial<Limits>,
  ): Promise<unknown>;
  /**
   * Calls `state = program(state, move, seed)` for each move, all in one
   * engine instance and under one set of limits, and resolves to the last state.
   */
  fold(program: string, fold: Fold, limits?: Partial<Limits>): Promise<unknown>;
}

export const MAX_MESSAGE = 500;

const CEILINGS: Partial<Limits> = {
  // The engine takes its memory limit as a 32-bit integer.
  memoryBytes: 2 ** 31 - 1,
  stackBytes: 512 * 1024,
};

/** @internal Checks a record of positive integers against known keys. */
export function checkCounts<T extends object>(
  known: T,
  given: Partial<T> | undefined,
  what: string,
  ceilings: Partial<T> = {},
  floor: Partial<T> = {},
): Partial<T> {
  const out: Record<string, number> = {};
  if (given === undefined) return out as Partial<T>;
  if (typeof given !== 'object' || given === null)
    throw new TypeError(`${what} must be an object`);
  for (const [key, value] of Object.entries(given)) {
    if (!Object.hasOwn(known, key))
      throw new TypeError(`Unknown ${what} option "${key}"`);
    if (value === undefined) continue;
    const min = (floor as Record<string, number>)[key] ?? 1;
    const max =
      (ceilings as Record<string, number>)[key] ?? Number.MAX_SAFE_INTEGER;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    )
      throw new RangeError(
        `${key} must be an integer from ${min} to ${max}, got ${String(value)}`,
      );
    out[key] = value;
  }
  return out as Partial<T>;
}

/** @internal */
export const checkLimits = (limits?: Partial<Limits>): Partial<Limits> =>
  checkCounts<Limits>(DEFAULT_LIMITS, limits, 'limits', CEILINGS);

/** @internal */
export function checkProgram(program: unknown): asserts program is string {
  if (typeof program !== 'string')
    throw new TypeError('The program must be a string');
}

/** @internal */
export function encodeArgs(args: readonly unknown[]): string {
  if (!Array.isArray(args)) throw new TypeError('Arguments must be an array');
  return JSON.stringify(args);
}

/** @internal */
export function encodeFold(fold: Fold): string {
  if (typeof fold !== 'object' || fold === null || !Array.isArray(fold.moves))
    throw new TypeError('A fold needs an array of moves');
  return JSON.stringify([fold.state ?? null, fold.moves, fold.seed ?? null]);
}
