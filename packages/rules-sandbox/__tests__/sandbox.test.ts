import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { MAX_STACK_SIZE } from 'quickjs-wasi';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createSandbox,
  DEFAULT_LIMITS,
  ENGINE,
  type Executor,
  isSandboxError,
  MAX_DEPTH,
  type SandboxError,
} from '../src/index.js';
import { sha256 } from '../src/sha256.js';

let box: Executor;
const wasm = () =>
  readFileSync(
    createRequire(import.meta.url).resolve('quickjs-wasi/quickjs.wasm'),
  );
beforeAll(async () => {
  box = await createSandbox({
    limits: {
      ticks: 50,
      memoryBytes: 8 * 1024 * 1024,
      inputChars: 1000,
      outputChars: 1000,
    },
  });
});

const kind = (program: string, ...args: unknown[]) =>
  box.run(program, args).then(
    () => 'ok',
    (e: SandboxError) => e.kind ?? String(e),
  );

describe('sandbox', () => {
  it('applies a function to JSON arguments', async () => {
    expect(await box.run('(s, m) => ({ n: s.n + m })', [{ n: 1 }, 2])).toEqual({
      n: 3,
    });
    expect(await box.run('var x = 2; () => x', [])).toBe(2);
    expect(await box.run('() => {}', [])).toBeNull();
  });

  it('keeps nothing between runs', async () => {
    const p =
      'var n = 0; () => (globalThis.seen = (globalThis.seen || 0) + 1, ++n + globalThis.seen)';
    expect(await box.run(p, [])).toBe(2);
    expect(await box.run(p, [])).toBe(2);
  });

  it('hides the clock, randomness, and the host', async () => {
    const hidden = [
      'Date',
      'performance',
      'WeakRef',
      'process',
      'require',
      'fetch',
      'setTimeout',
    ];
    expect(
      await box.run(`() => [${hidden.map((h) => `typeof ${h}`).join()}]`, []),
    ).toEqual(hidden.map(() => 'undefined'));
    expect(await kind('() => Math.random()')).toBe('thrown');
  });

  it('enforces limits', async () => {
    expect(
      await kind('() => { for (;;) { try { for (;;) {} } catch {} } }'),
    ).toBe('budget');
    expect(await kind('for (;;) {}')).toBe('budget');
    expect(await kind('() => /^(a+)+$/.test("a".repeat(40) + "b")')).toBe(
      'budget',
    );
    expect(
      await kind(
        '() => { const a = []; for (;;) a.push(new Array(10000).fill(1)); }',
      ),
    ).toBe('memory');
    expect(await kind('(function f() { return f() + 1; })')).toBe('memory');
    expect(await kind('() => "x".repeat(2000)')).toBe('size');
    expect(await kind('() => 1', 'x'.repeat(2000))).toBe('size');
  });

  it('stops builtins that run long without an interrupt check', async () => {
    const sparse = 'const a = []; a.length = 2 ** 32 - 2;';
    const shared = 'let a = []; for (let i = 0; i < 40; i++) a = [a, a];';
    const text = 'const s = "a".repeat(1e6), t = "a".repeat(1e5) + "b";';
    for (const body of [
      `${sparse} a.reverse();`,
      `${sparse} try { a.copyWithin(0, 1); } catch {}`,
      `${sparse} a.values().drop(2 ** 32).next();`,
      `${sparse} new Set([1, 2]).intersection({ size: 1, has: () => false, keys: () => a.values() });`,
      `${shared} a.flat(Infinity);`,
      'Array.prototype.flat.call({ length: 2 ** 53 - 2 });',
      `${text} s.indexOf(t);`,
      `${text} s.split(t);`,
      'const a = new Array(1e5).fill(7); for (;;) a.join("");',
      'const a = (1n << 20000n) + 1n; for (;;) String(a);',
    ]) {
      expect(await kind(`() => { ${body} }`)).toBe('budget');
    }
    expect(await kind(`${sparse} a.reverse(); () => 1`)).toBe('budget');
    expect(
      await kind(
        `throw { get message() { ${sparse} a.reverse(); return 1; } }`,
      ),
    ).toBe('budget');
    expect(await box.run('() => [3, 1, 2].sort().indexOf(3)', [])).toBe(2);
  });

  it('spends the same fuel every time', async () => {
    const p = '(n) => { const a = []; a.length = n; a.reverse(); return 1; }';
    const outcome = (n: number) =>
      box.run(p, [n], { ticks: 5 }).then(
        () => 'ok',
        (e: SandboxError) => e.kind,
      );
    expect(await outcome(1000)).toBe('ok');
    expect(await outcome(1e9)).toBe('budget');
    expect(await outcome(767_647)).toBe('ok');
    expect(await outcome(767_647)).toBe('ok');
    expect(await outcome(767_648)).toBe('budget');
  });

  it('spends the same budget every time', async () => {
    const p =
      '(n) => { let s = 0; for (let i = 0; i < n; i++) s += i; return s; }';
    const outcome = (n: number) =>
      box.run(p, [n], { ticks: 5 }).then(
        () => true,
        () => false,
      );
    for (const n of [10_000, 30_000, 40_000, 50_000, 100_000]) {
      expect(await outcome(n)).toBe(await outcome(n));
    }
  });

  it('reports bad programs', async () => {
    expect(await kind('(')).toBe('program');
    expect(await kind('42')).toBe('program');
    expect(await kind('async () => 1')).toBe('program');
    await expect(
      box.run('() => { throw new Error("nope") }', []),
    ).rejects.toThrow('nope');
    expect(await kind('throw { get message() { throw 1 } }')).toBe('program');
    expect(await kind('throw { get message() { for (;;) {} } }')).toBe(
      'budget',
    );
    expect(await kind('() => { throw { get message() { throw 1 } } }')).toBe(
      'thrown',
    );
    expect(await kind('() => JSON.parse("[")')).toBe('thrown');
  });

  it('cannot be fooled by replacing JSON', async () => {
    expect(
      await box.run('() => { JSON.stringify = () => "1"; return 2; }', []),
    ).toBe(2);
  });

  it('pins exact cutoffs to the engine revision', async () => {
    // When a cutoff moves, raise the revision in ENGINE and record the new
    // numbers here.
    const pinned = {
      engine: 'quickjs-wasi@3.12.0+r1',
      stackBytes: 128 * 1024,
      depth: 256,
      cutoffs: [
        [
          '(n) => { const a = []; a.length = n; a.reverse(); return 1; }',
          767_647,
          'budget',
        ],
        [
          '(n) => { let s = 0; for (let i = 0; i < n; i++) s += i; return s; }',
          24_991,
          'budget',
        ],
        [
          '(n) => { const f = (k) => (k ? f(k - 1) + 1 : 0); return f(n); }',
          507,
          'memory',
        ],
      ] as const,
    };
    expect(ENGINE).toBe(pinned.engine);
    expect(DEFAULT_LIMITS.stackBytes).toBe(pinned.stackBytes);
    expect(MAX_DEPTH).toBe(pinned.depth);
    for (const [program, most, over] of pinned.cutoffs) {
      await box.run(program, [most], { ticks: 5 });
      await expect(
        box.run(program, [most + 1], { ticks: 5 }),
      ).rejects.toMatchObject({ kind: over });
    }
  });

  it('keeps the stack within what browser workers allow', async () => {
    expect(DEFAULT_LIMITS.stackBytes).toBeLessThanOrEqual(MAX_STACK_SIZE);
    await expect(
      createSandbox({ limits: { stackBytes: 128 * 1024 + 1 } }),
    ).rejects.toThrow(RangeError);
  });

  it('refuses unknown options', async () => {
    await expect(createSandbox({ limit: {} } as any)).rejects.toThrow(
      /Unknown sandbox option "limit"/,
    );
    await expect(
      box.fold('(s) => s', { state: 0, moves: [], sed: 1 } as any),
    ).rejects.toThrow(/Unknown fold option/);
  });

  it('bounds nesting depth in both directions', async () => {
    const roomy = await createSandbox();
    const nest = (n: number) => {
      let v: unknown = 0;
      for (let i = 0; i < n; i++) v = i % 2 ? [v] : { v };
      return v;
    };
    const size = { kind: 'size' };
    const make =
      '(n) => { let v = 0; for (let i = 0; i < n; i++) v = [v]; return v; }';
    expect(await roomy.run(make, [MAX_DEPTH])).toHaveLength(1);
    for (const n of [MAX_DEPTH + 1, 1000])
      await expect(roomy.run(make, [n])).rejects.toMatchObject(size);
    // Past what the engine itself can encode, the failure is still a limit.
    await expect(roomy.run(make, [3000])).rejects.toMatchObject({
      kind: 'memory',
    });

    const fits = nest(MAX_DEPTH);
    const over = nest(MAX_DEPTH + 1);
    expect(await roomy.run('(v) => v', [fits])).toEqual(fits);
    for (const v of [over, nest(100_000)])
      await expect(roomy.run('() => 1', [v])).rejects.toMatchObject(size);
    const text = '[{"\\'.repeat(400) + '[{'.repeat(400);
    expect(await roomy.run('(v) => v', [text])).toBe(text);

    expect(
      await roomy.fold('(s, m) => m', { state: fits, moves: [fits] }),
    ).toEqual(fits);
    for (const fold of [
      { state: over, moves: [] },
      { state: 0, moves: [over] },
      { state: 0, moves: [], seed: over },
    ])
      await expect(roomy.fold('(s) => s', fold)).rejects.toMatchObject(size);
    await expect(
      roomy.fold('(s) => [s]', { state: fits, moves: [1] }),
    ).rejects.toMatchObject(size);
  });

  it('refuses limits that would switch a cap off', async () => {
    for (const bad of [
      { memoryBytes: 0 },
      { memoryBytes: 2 ** 32 },
      { ticks: Number.NaN },
      { ticks: Number.POSITIVE_INFINITY },
      { outputChars: -1 },
      { stackBytes: MAX_STACK_SIZE + 1 },
      { tick: 5 },
    ]) {
      await expect(createSandbox({ limits: bad })).rejects.toThrow();
      await expect(box.run('() => 1', [], bad)).rejects.toThrow();
    }
    expect(await box.run('() => 1', [], { ticks: undefined })).toBe(1);
  });

  it('runs only the pinned engine', async () => {
    const own = await createSandbox({ wasm: wasm() });
    expect(await own.run('() => 7', [])).toBe(7);
    const other = new Uint8Array(wasm());
    other[other.length - 1] ^= 1;
    await expect(createSandbox({ wasm: other })).rejects.toThrow(
      /pinned engine/,
    );
    const compiled = await WebAssembly.compile(wasm());
    await expect(createSandbox({ wasm: compiled as any })).rejects.toThrow(
      TypeError,
    );
  });

  it('hashes like the platform', () => {
    for (const n of [0, 3, 55, 56, 64, 1000]) {
      const b = new Uint8Array(n).map((_, i) => i * 31);
      expect(sha256(b)).toBe(createHash('sha256').update(b).digest('hex'));
    }
  });

  it('recognizes its errors across copies', async () => {
    const e = await box.run('(', []).catch((x) => x);
    expect(isSandboxError(e)).toBe(true);
    expect(isSandboxError({ name: 'SandboxError', kind: 'busy' })).toBe(true);
    expect(isSandboxError(new Error('x'))).toBe(false);
  });
});
