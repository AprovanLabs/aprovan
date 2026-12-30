import {
  checkCounts,
  checkLimits,
  checkProgram,
  type Executor,
  type Limits,
  SandboxError,
} from './contract.js';

export interface ReplayLimits {
  /** Moves applied in one run. */
  chunk: number;
  /** Most moves one replay accepts. */
  maxMoves: number;
}

export const DEFAULT_REPLAY: Readonly<ReplayLimits> = Object.freeze({
  chunk: 500,
  maxMoves: 100_000,
});

export interface ReplayOptions<S> extends Partial<ReplayLimits> {
  /** Limits for each run of this replay. */
  limits?: Partial<Limits>;
  /** Checked before each chunk. Replay stops when it returns true. */
  until?: (state: S) => boolean;
  /**
   * Called after each chunk with the state and the number of moves applied.
   * Throw to abandon the replay, or wait to pace it.
   */
  onChunk?: (state: S, applied: number) => void | Promise<void>;
}

export interface Replayed<S> {
  state: S;
  /** How many moves were applied. */
  applied: number;
}

/**
 * One rules program bound to an executor. The type parameters describe what
 * the program should return. Check results that come from untrusted code.
 */
export interface Rules<S = unknown, M = unknown, Seed = unknown> {
  /** Resolves to `program(state, move, seed)`. */
  apply(state: S, move: M, seed?: Seed, limits?: Partial<Limits>): Promise<S>;
  /**
   * Applies moves in order, `chunk` at a time. Each chunk is one run in a
   * fresh engine instance, and state crosses between chunks as JSON. The same
   * inputs and `chunk` give the same result.
   */
  replay(
    state: S,
    moves: readonly M[],
    seed?: Seed,
    options?: ReplayOptions<S>,
  ): Promise<Replayed<S>>;
}

export interface RulesOptions {
  /** Limits for every run of these rules. */
  limits?: Partial<Limits>;
}

const merge = (a: Partial<Limits>, b?: Partial<Limits>) => {
  const all = { ...a, ...checkLimits(b) };
  return Object.keys(all).length ? all : undefined;
};

/** Binds a `(state, move, seed) => state` program to an executor. */
export function createRules<S = unknown, M = unknown, Seed = unknown>(
  executor: Executor,
  program: string,
  options: RulesOptions = {},
): Rules<S, M, Seed> {
  checkProgram(program);
  const base = checkLimits(options.limits);
  const fold = async (
    state: S,
    moves: readonly M[],
    seed: Seed | undefined,
    limits?: Partial<Limits>,
  ) => (await executor.fold(program, { state, moves, seed }, limits)) as S;

  return {
    apply: async (state, move, seed, limits) =>
      fold(state, [move], seed, merge(base, limits)),

    async replay(state, moves, seed, o = {}) {
      if (!Array.isArray(moves)) throw new TypeError('moves must be an array');
      const { chunk, maxMoves } = {
        ...DEFAULT_REPLAY,
        ...checkCounts<ReplayLimits>(
          DEFAULT_REPLAY,
          { chunk: o.chunk, maxMoves: o.maxMoves },
          'replay',
        ),
      };
      const limits = merge(base, o.limits);
      const total = moves.length;
      if (total > maxMoves)
        throw new SandboxError('size', 'The replay has too many moves');

      let applied = 0;
      while (applied < total && !o.until?.(state)) {
        const part = moves.slice(applied, applied + chunk);
        state = await fold(state, part, seed, limits);
        applied += part.length;
        await o.onChunk?.(state, applied);
      }
      return { state, applied };
    },
  };
}
