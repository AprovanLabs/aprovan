/**
 * Identifies the engine and the revision of how this package meters and
 * limits it. Results are reproducible only under the same identifier.
 */
export const ENGINE = 'quickjs-wasi@3.12.0+r1';

/**
 * Deepest nesting of arrays and objects in any one input or output value.
 * Deeper values fail with `size`.
 */
export const MAX_DEPTH = 256;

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
  /** Stack the engine may use, at most 128 KiB. */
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
  stackBytes: 128 * 1024,
  programChars: 4 * 1024 * 1024,
  inputChars: 2 * 1024 * 1024,
  outputChars: 2 * 1024 * 1024,
});

/**
 * `budget`, `memory`, and `size`: a limit was hit. `program`: the program is
 * malformed or failed to load. `thrown`: the function threw. `engine`: the
 * engine or its worker failed or overran its wall-clock limit. `busy`: a
 * worker's queue is full or closed, so the run never started. A program can
 * imitate `memory` by throwing an error with the engine's wording.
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
  /**
   * Index of the move that threw in a fold or replay. Absent when the failure
   * can't be tied to one move, as with `budget` and most `memory` failures.
   */
  readonly moveIndex?: number;
  constructor(kind: FailureKind, message: string, moveIndex?: number) {
    super(message);
    this.name = 'SandboxError';
    this.kind = kind;
    if (moveIndex !== undefined) this.moveIndex = moveIndex;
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
  // Metering enlarges host stack frames. Above this, a browser worker can run
  // out of its own stack before the engine does.
  stackBytes: 128 * 1024,
};

/** @internal Refuses keys an options object doesn't take. */
export function checkKeys<T extends object>(
  given: T,
  keys: Record<keyof T, true>,
  what: string,
): T {
  if (typeof given !== 'object' || given === null)
    throw new TypeError(`${what} must be an object`);
  for (const key of Object.keys(given))
    if (!Object.hasOwn(keys, key))
      throw new TypeError(`Unknown ${what} option "${key}"`);
  return given;
}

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

/** @internal Refuses a program or encoded input over the limits given. */
export function checkSizes(
  limits: Partial<Limits>,
  program: string,
  input = '',
): void {
  if (program.length > (limits.programChars ?? Infinity))
    throw new SandboxError('size', 'The program is too large');
  if (input.length > (limits.inputChars ?? Infinity))
    throw new SandboxError('size', 'The input is too large');
}

/** @internal Limits each sandbox in this thread applies by default. */
export const sandboxLimits = new WeakMap<Executor, Limits>();

/** @internal Whether any value in `json` nests deeper than `max`. */
export function tooDeep(json: string, max = MAX_DEPTH): boolean {
  if (json.length <= max * 2) return false;
  let depth = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    if (c === 34) {
      // Skip the string.
      for (i++; i < json.length; i++) {
        const d = json.charCodeAt(i);
        if (d === 92) i++;
        else if (d === 34) break;
      }
    } else if (c === 91 || c === 123) {
      if (++depth > max) return true;
    } else if (c === 93 || c === 125) depth--;
  }
  return false;
}

/** @internal */
export const deepError = (what: string) =>
  new SandboxError('size', `The ${what} is nested too deeply`);

function encode(value: unknown, max: number): string {
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch (e) {
    // The host ran out of stack first.
    if (e instanceof RangeError || (e as Error)?.name === 'InternalError')
      throw deepError('input');
    throw e;
  }
  if (tooDeep(json, max)) throw deepError('input');
  return json;
}

/** @internal A detached JSON copy of one value. */
export const copyJson = (value: unknown): unknown =>
  JSON.parse(encode([value ?? null], MAX_DEPTH + 1))[0];

/** @internal */
export function encodeArgs(args: readonly unknown[]): string {
  if (!Array.isArray(args)) throw new TypeError('Arguments must be an array');
  return encode(args, MAX_DEPTH + 1);
}

/** @internal */
export function encodeFold(fold: Fold): string {
  if (typeof fold !== 'object' || fold === null || !Array.isArray(fold.moves))
    throw new TypeError('A fold needs an array of moves');
  checkKeys<Fold>(fold, { state: true, moves: true, seed: true }, 'fold');
  // One flat list, so every value sits at the same depth.
  return encode(
    [fold.state ?? null, fold.seed ?? null].concat(fold.moves),
    MAX_DEPTH + 1,
  );
}

/** @internal */
export function decodeFold(json: string): Fold {
  const [state, seed, ...moves] = JSON.parse(json);
  return { state, moves, seed };
}
