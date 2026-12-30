import { beforeAll, describe, expect, it } from 'vitest';
import { createRules, createSandbox, type Executor } from '../src/index.js';

let box: Executor;
beforeAll(async () => {
  box = await createSandbox({ limits: { ticks: 100 } });
});

const counter = '(s, m, seed) => ({ n: s.n + m * seed })';
type S = { n: number };

describe('rules', () => {
  it('applies one move', async () => {
    const rules = createRules<S, number, number>(box, counter);
    expect(await rules.apply({ n: 1 }, 2, 10)).toEqual({ n: 21 });
  });

  it('passes a missing seed as null and returns null for undefined', async () => {
    expect(
      await createRules(box, '(s, m, seed) => [s, m, seed]').apply(1, 2),
    ).toEqual([1, 2, null]);
    expect(await createRules(box, '() => {}').apply(1, 2)).toBeNull();
  });

  it('replays moves in chunks to the same state', async () => {
    const rules = createRules<S, number, number>(box, counter);
    const moves = Array.from({ length: 25 }, (_, i) => i);
    let one: S = { n: 0 };
    for (const m of moves) one = await rules.apply(one, m, 3);
    const seen: number[] = [];
    const out = await rules.replay({ n: 0 }, moves, 3, {
      chunk: 10,
      onChunk: (_, applied) => void seen.push(applied),
    });
    expect(out).toEqual({ state: one, applied: 25 });
    expect(seen).toEqual([10, 20, 25]);
    expect(await rules.replay({ n: 5 }, [], 3)).toEqual({
      state: { n: 5 },
      applied: 0,
    });
  });

  it('stops early and abandons on a thrown error', async () => {
    const rules = createRules<S, number, number>(box, counter);
    const moves = [1, 1, 1, 1, 1, 1];
    expect(
      await rules.replay({ n: 0 }, moves, 1, {
        chunk: 2,
        until: (s) => s.n >= 3,
      }),
    ).toEqual({ state: { n: 4 }, applied: 4 });
    await expect(
      rules.replay({ n: 0 }, moves, 1, {
        chunk: 2,
        onChunk: () => {
          throw new Error('enough');
        },
      }),
    ).rejects.toThrow('enough');
  });

  it('bounds a replay', async () => {
    const rules = createRules<S, number, number>(box, counter);
    await expect(
      rules.replay({ n: 0 }, [1, 2, 3], 1, { maxMoves: 2 }),
    ).rejects.toMatchObject({ kind: 'size' });
    await expect(rules.replay({ n: 0 }, [1], 1, { chunk: 0 })).rejects.toThrow(
      RangeError,
    );
    const spin = createRules(box, '(s) => { for (;;) {} }', {
      limits: { ticks: 5 },
    });
    await expect(spin.replay(0, [1])).rejects.toMatchObject({ kind: 'budget' });
    const grow = createRules<string, number>(box, '(s) => s + "x".repeat(100)');
    await expect(
      grow.replay('', [1, 2, 3], 0, { limits: { outputChars: 200 } }),
    ).rejects.toMatchObject({ kind: 'size' });
  });

  it('reports a failing move', async () => {
    const rules = createRules<number, number>(
      box,
      '(s, m) => { if (m < 0) throw new Error("negative"); return s + m; }',
    );
    await expect(rules.replay(0, [1, -1])).rejects.toMatchObject({
      kind: 'thrown',
      message: 'negative',
      moveIndex: 1,
    });
    await expect(
      rules.replay(0, [1, 2, 3, 4, -1, 5], null, { chunk: 3 }),
    ).rejects.toMatchObject({ moveIndex: 4 });
    const colon = createRules(box, '() => { throw new Error("9:x"); }');
    await expect(colon.replay(0, [1])).rejects.toMatchObject({
      message: '9:x',
      moveIndex: 0,
    });
    for (const p of ['(', '() => ({ toJSON() { throw new Error("x"); } })']) {
      const e = await createRules(box, p)
        .replay(0, [1])
        .catch((e) => e);
      expect(e.name).toBe('SandboxError');
      expect(e.moveIndex).toBeUndefined();
    }
  });

  it('copies the state when no move is applied', async () => {
    const rules = createRules<S, number, number>(box, counter);
    const state = { n: 1 };
    for (const out of [
      await rules.replay(state, []),
      await rules.replay(state, [1], 1, { until: () => true }),
    ]) {
      expect(out.state).toEqual(state);
      expect(out.state).not.toBe(state);
    }
  });

  it('refuses unknown options', async () => {
    expect(() => createRules(box, counter, { limit: {} } as any)).toThrow(
      TypeError,
    );
    const rules = createRules(box, counter);
    for (const bad of [{ chunks: 2 }, { until: 1 }, { onChunk: 'x' }])
      await expect(rules.replay(0, [], 1, bad as any)).rejects.toThrow(
        TypeError,
      );
  });

  it('keeps folding intact when the program tampers with builtins', async () => {
    const rules = createRules<number, number>(
      box,
      `Array.prototype[Symbol.iterator] = function* () { yield 99; yield [99]; yield 99; };
       Array.prototype.map = () => [];
       JSON.stringify = () => '0';
       Reflect.apply = () => 0;
       (s, m) => s + m`,
    );
    expect((await rules.replay(1, [2, 3])).state).toBe(6);
  });
});
