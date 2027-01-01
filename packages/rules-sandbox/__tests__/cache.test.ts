import { MessageChannel } from 'node:worker_threads';
import { beforeAll, describe, expect, it } from 'vitest';
import { cacheKey, type CompileOptions } from '../src/cache.js';
import {
  type BytecodeCache,
  connectWorker,
  createBytecodeCache,
  createRules,
  createSandbox,
  createWorker,
  type Executor,
  type Limits,
  serveWorker,
} from '../src/index.js';
import { contentKey as webKey } from '../src/wasm.web.js';

const limits = { ticks: 50, memoryBytes: 8 * 1024 * 1024 };
let plain: Executor;
beforeAll(async () => {
  plain = await createSandbox({ limits });
});

async function cached(maxBytes = 16 * 1024 * 1024) {
  const cache = createBytecodeCache({ maxBytes });
  const box = await createSandbox({ limits, bytecodeCache: cache });
  return { cache, box };
}

const outcome = (p: Promise<unknown>) =>
  p.then(
    (value) => ({ value }),
    (e) => ({ kind: e.kind, message: e.message, moveIndex: e.moveIndex }),
  );

/** A bundle of some size that ends in `tail`. */
function bundle(n: number, tail: string, tag = 'f') {
  let s = 'var app = (() => {\n';
  for (let i = 0; i < n; i++)
    s += `function ${tag}${i}(a, b) { const o = { k${i}: a, y: b + ${i} }; return o.y > a ? [o.y, 's${i}'] : o; }\n`;
  return `${s}return { first: ${tag}0, last: ${tag}${n - 1} };\n})();\n${tail}`;
}

/** The largest n for which the program succeeds. */
async function cutoff(
  box: Executor,
  program: string,
  hi: number,
  l?: Partial<Limits>,
) {
  let lo = 0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((await outcome(box.run(program, [mid], l))).kind === undefined)
      lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const FUEL = '(n) => { const a = []; a.length = n; a.reverse(); return 1; }';
const LOOP =
  '(n) => { let s = 0; for (let i = 0; i < n; i++) s += i; return s; }';
const HEAP =
  '(n) => { const a = []; for (let i = 0; i < n; i++) a.push({ i, s: "v" + i }); return 1; }';
const DEEP = '(n) => { const f = (k) => (k ? f(k - 1) + 1 : 0); return f(n); }';

describe('bytecode cache', () => {
  it('compiles once and reuses the result', async () => {
    const { cache, box } = await cached();
    expect(cache.stats()).toEqual({
      entries: 0,
      bytes: 0,
      hits: 0,
      misses: 0,
      evictions: 0,
    });
    expect(await box.run('(a) => a + 1', [1])).toBe(2);
    const { bytes } = cache.stats();
    expect(bytes).toBeGreaterThan(0);
    // An equal string built separately is the same program.
    expect(await box.run(['(a) =>', 'a + 1'].join(' '), [2])).toBe(3);
    expect(await box.run('(a) => a + 2', [2])).toBe(4);
    expect(cache.stats()).toMatchObject({ entries: 2, hits: 1, misses: 2 });
    cache.clear();
    expect(cache.stats()).toMatchObject({ entries: 0, bytes: 0, hits: 1 });
    expect(await box.run('(a) => a + 1', [1])).toBe(2);
    expect(cache.stats()).toMatchObject({ entries: 1, bytes, misses: 3 });
  });

  it('tells apart programs that differ only in a lone surrogate', async () => {
    const { cache, box } = await cached();
    const p = (c: string) => `() => "${c}".charCodeAt(0)`;
    expect(await box.run(p('\ud800'), [])).toBe(0xd800);
    expect(await box.run(p('\ud801'), [])).toBe(0xd801);
    expect(await box.run(p('�'), [])).toBe(0xfffd);
    expect(cache.stats().entries).toBe(3);
    expect(await webKey('\ud800')).not.toBe(await webKey('\ud801'));
    expect(await webKey('abc')).toBe(await webKey('abc'));
  });

  it('keys on every compile option', async () => {
    const o: CompileOptions = {
      engine: 'e',
      filename: 'program.js',
      evalFlags: 0,
      writeFlags: 1,
      intrinsics: 7,
      memoryBytes: 100,
      stackBytes: 100,
    };
    const key = await cacheKey('() => 1', o);
    expect(await cacheKey('() => 1', { ...o })).toBe(key);
    expect(await cacheKey('() => 2', o)).not.toBe(key);
    for (const [k, v] of Object.entries(o)) {
      const other = typeof v === 'number' ? v + 1 : `${v}x`;
      expect(await cacheKey('() => 1', { ...o, [k]: other })).not.toBe(key);
    }
  });

  it('handles concurrent first runs', async () => {
    const { cache, box } = await cached();
    const all = await Promise.all(
      [1, 2, 3].map((n) => box.run('(n) => n', [n])),
    );
    expect(all).toEqual([1, 2, 3]);
    expect(cache.stats()).toMatchObject({ entries: 1, evictions: 0 });
  });

  it('can be shared by sandboxes in one thread', async () => {
    const { cache, box } = await cached();
    const other = await createSandbox({ limits, bytecodeCache: cache });
    await box.run('() => 1', []);
    expect(await other.run('() => 1', [])).toBe(1);
    expect(cache.stats().hits).toBe(1);
  });
});

describe('isolation with a bytecode cache', () => {
  it('keeps nothing between runs', async () => {
    const { cache, box } = await cached();
    const p = `
      var n = 0;
      let m = 0;
      const seen = [];
      const re = /a/g;
      const tag = (s) => s;
      const t = tag\`x\${1}\`;
      class C { static count = 0; }
      function f(dirty) {
        const before = [n, m, seen.length, re.lastIndex, C.count, t.mark ?? 0,
          globalThis.leak ?? 0, [].leak ?? 0, f.calls ?? 0, typeof JSON.stringify];
        if (dirty) {
          n++; m++; seen.push(1); re.exec('aaa'); C.count++;
          try { t.mark = 1; } catch {}
          globalThis.leak = 1; Array.prototype.leak = 1; f.calls = 1;
          JSON.stringify = () => '"hacked"';
        }
        return before;
      }
      f`;
    const clean = [0, 0, 0, 0, 0, 0, 0, 0, 0, 'function'];
    for (const dirty of [true, true, false])
      expect(await box.run(p, [dirty])).toEqual(clean);
    expect(cache.stats()).toMatchObject({ entries: 1, hits: 2 });
  });

  it('recovers after a failed run', async () => {
    const { box } = await cached();
    const p =
      '(x) => { if (x === 1) for (;;) {} if (x === 2) throw new Error("no"); return x; }';
    expect((await outcome(box.run(p, [1]))).kind).toBe('budget');
    expect((await outcome(box.run(p, [2]))).kind).toBe('thrown');
    expect(await box.run(p, [3])).toBe(3);
  });

  it('accepts only caches it made and exposes no bytecode', async () => {
    const { cache, box } = await cached();
    await box.run('() => 1', []);
    expect(Object.keys(cache).sort()).toEqual(['clear', 'stats']);
    expect(Object.isFrozen(cache)).toBe(true);
    expect(JSON.stringify(cache)).toBe('{}');
    const forged = { stats: cache.stats, clear: cache.clear } as BytecodeCache;
    for (const bad of [forged, new Map(), {}, null, 1024])
      await expect(
        createSandbox({ bytecodeCache: bad as any }),
      ).rejects.toThrow(TypeError);
  });

  it('still hides the clock and randomness', async () => {
    const { box } = await cached();
    for (let i = 0; i < 2; i++) {
      expect(await box.run('() => [typeof Date, typeof Promise]', [])).toEqual([
        'undefined',
        'undefined',
      ]);
      expect((await outcome(box.run('() => Math.random()', []))).kind).toBe(
        'thrown',
      );
    }
  });
});

describe('eviction', () => {
  const programs = [0, 1, 2, 3].map((i) => bundle(20, `() => ${i}`));
  let one = 0;
  beforeAll(async () => {
    const { cache, box } = await cached();
    await box.run(programs[0], []);
    one = cache.stats().bytes;
  });

  it('drops the least recently used program', async () => {
    const { cache, box } = await cached(one * 2 + 100);
    const hits = async (i: number) => {
      const before = cache.stats().hits;
      expect(await box.run(programs[i], [])).toBe(i);
      return cache.stats().hits - before;
    };
    expect(await hits(0)).toBe(0);
    expect(await hits(1)).toBe(0);
    expect(await hits(0)).toBe(1);
    expect(await hits(2)).toBe(0);
    expect(cache.stats()).toMatchObject({ entries: 2, evictions: 1 });
    expect(await hits(0)).toBe(1);
    expect(await hits(2)).toBe(1);
    expect(await hits(1)).toBe(0);
  });

  it('never holds more than maxBytes', async () => {
    const max = one * 3;
    const { cache, box } = await cached(max);
    for (let i = 0; i < 24; i++) {
      await box.run(bundle(5 + ((i * 7) % 30), `() => ${i}`), []);
      await outcome(box.run(`( ${i}`, []));
      expect(cache.stats().bytes).toBeLessThanOrEqual(max);
    }
    expect(cache.stats().evictions).toBeGreaterThan(0);
  });

  it('runs programs too large to hold without caching them', async () => {
    const { cache, box } = await cached(one - 1);
    expect(await box.run(programs[0], [])).toBe(0);
    expect(await box.run(programs[0], [])).toBe(0);
    expect(cache.stats()).toMatchObject({ entries: 0, hits: 0, misses: 2 });
    const tiny = await cached(1);
    expect(await tiny.box.run('() => 5', [])).toBe(5);
    expect(tiny.cache.stats()).toMatchObject({ entries: 0, bytes: 0 });
  });

  it('requires a valid bound', () => {
    for (const maxBytes of [undefined, 0, -1, 1.5, Number.NaN, Infinity, '10'])
      expect(() => createBytecodeCache({ maxBytes } as any)).toThrow(
        RangeError,
      );
    expect(() => createBytecodeCache(undefined as any)).toThrow(TypeError);
    expect(() => createBytecodeCache({ maxBytes: 10, max: 1 } as any)).toThrow(
      /Unknown cache option/,
    );
  });
});

describe('limits with a bytecode cache', () => {
  it('enforces every limit on a miss and on a hit', async () => {
    const { box } = await cached();
    const cases: [string, unknown[], string, Partial<Limits>?][] = [
      ['() => { for (;;) {} }', [], 'budget'],
      ['for (;;) {}', [], 'budget'],
      [FUEL, [1e9], 'budget'],
      [HEAP, [1e7], 'memory', { ticks: 2000 }],
      [DEEP, [5000], 'memory'],
      ['() => "x".repeat(2000)', [], 'size', { outputChars: 1000 }],
      ['() => 1', ['x'.repeat(2000)], 'size', { inputChars: 1000 }],
      ['() => 1', [], 'size', { programChars: 3 }],
    ];
    for (const [p, args, kind, l] of cases)
      for (let i = 0; i < 2; i++)
        expect((await outcome(box.run(p, args, l))).kind).toBe(kind);
    // A cached program is still refused under a smaller size limit.
    await box.run('() => 1', []);
    expect(
      (await outcome(box.run('() => 1', [], { programChars: 3 }))).kind,
    ).toBe('size');
  });

  it('hits each limit at the same point on a miss and on a hit', async () => {
    const { cache, box } = await cached();
    const l = { ticks: 5, memoryBytes: 2 * 1024 * 1024 };
    for (const [tail, hi] of [
      [FUEL, 2e6],
      [LOOP, 1e5],
      [HEAP, 5e4],
      [DEEP, 1000],
    ] as const) {
      const p = bundle(100, tail);
      const most = await cutoff(box, p, hi, l);
      cache.clear();
      await box.run(p, [most], l);
      cache.clear();
      await expect(box.run(p, [most + 1], l)).rejects.toThrow();
      await box.run(p, [most], l);
      await expect(box.run(p, [most + 1], l)).rejects.toThrow();
    }
  });

  it('stays close to the limits of an uncached run', async () => {
    const { box } = await cached();
    const l = { ticks: 5, memoryBytes: 2 * 1024 * 1024 };
    for (const [tail, hi, slack] of [
      [FUEL, 2e6, 0.005],
      [LOOP, 1e5, 0],
      [HEAP, 5e4, 0.02],
      [DEEP, 1000, 0],
    ] as const) {
      const p = bundle(100, tail);
      const want = await cutoff(plain, p, hi, l);
      const d = Math.ceil(want * slack);
      await box.run(p, [want - d], l);
      await expect(box.run(p, [want + d + 1], l)).rejects.toThrow();
    }
  });

  it('charges for parsing whether or not the program is cached', async () => {
    let p = '';
    for (let i = 0; i < 6000; i++) p += `var v${i}=${i};`;
    p += '() => 1';
    const small = { ticks: 1 };
    const large = { ticks: 500 };
    expect((await outcome(plain.run(p, [], small))).kind).toBe('budget');
    for (const order of [
      [small, large, small, large],
      [large, small, small, large],
    ]) {
      const { cache, box } = await cached();
      for (const l of order)
        expect(await outcome(box.run(p, [], l))).toEqual(
          await outcome(plain.run(p, [], l)),
        );
      expect(cache.stats()).toMatchObject({ entries: 1, hits: 1 });
    }
  });

  it('refuses what would not compile under tighter limits', async () => {
    const { cache, box } = await cached();
    const deep = `() => ${'['.repeat(60)}1${']'.repeat(60)}.length`;
    const wide = bundle(400, '() => 1');
    for (const [p, l] of [
      [deep, { stackBytes: 16 * 1024 }],
      [wide, { memoryBytes: 400 * 1024 }],
    ] as const) {
      expect(await box.run(p, [])).toBe(1);
      const want = await outcome(plain.run(p, [], l));
      expect(want.kind).toBe('memory');
      expect(await outcome(box.run(p, [], l))).toEqual(want);
      expect(await box.run(p, [])).toBe(1);
    }
    expect(cache.stats().hits).toBe(2);
  });
});

describe('results with a bytecode cache', () => {
  it('match uncached results', async () => {
    const { cache, box } = await cached();
    const programs = [
      bundle(50, '() => [app.first(1, 2), app.last(100, 2)]'),
      'function named(a, b = 2) { /* keep */ return a + b; }\n() => [named.toString(), named.name, named.length, String(() => 1)]',
      '() => { function inner() { return new Error("x").stack; }\n return inner(); }',
      '"use strict"; var g = 1; let h = 2; const k = 3; function z() { return this; } () => [g, h, k, z() === undefined, this === globalThis]',
      'class A { #p = 4; static s = 5; get p() { return this.#p; } m() { return super.toString(); } }\nclass B extends A { m() { return super.m() + this.p; } }\n() => [new B().m(), A.s, String(B)]',
      'function* gen() { yield 1; yield* [2, 3]; } () => [...gen()]',
      'const t = (s, ...v) => [s.raw, v]; () => [t`a\\n${1}b`, /(a)(?<n>b)/d.exec("xab").indices.groups, 2n ** 70n + "", -0, 1.5e300]',
      '() => [eval("1+1"), new Function("a", "return a*2")(4), "héllo \\u{1F600}", { a: [1, { b: null }] }]',
      'var o = { f() { return arguments.length; } }; lbl: for (;;) { break lbl; } () => o.f(1, 2)',
      '#!/bin/sh\n() => 1',
      '() => { try { null.x; } catch (e) { return [e.name, e.message, e.lineNumber]; } }',
    ];
    for (const p of programs) {
      const want = await outcome(plain.run(p, []));
      expect(want).toHaveProperty('value');
      expect(await outcome(box.run(p, []))).toEqual(want);
      expect(await outcome(box.run(p, []))).toEqual(want);
    }
    expect(cache.stats()).toMatchObject({
      entries: programs.length,
      hits: programs.length,
    });
  });

  it('fail like uncached runs for bad programs', async () => {
    const { box } = await cached();
    for (const p of [
      '(',
      '',
      '42',
      'let a; let a;',
      'import x from "y"',
      'async () => 1',
      'throw new Error("load")',
      'throw { get message() { throw 1 } }',
      '() => { throw new Error("nope") }',
      '() => JSON.parse("[")',
      'var Math = 1; let Math;',
    ])
      for (let i = 0; i < 2; i++)
        expect(await outcome(box.run(p, []))).toEqual(
          await outcome(plain.run(p, [])),
        );
  });

  it('fold and replay alike', async () => {
    const { cache, box } = await cached();
    const p =
      '(s, m, seed) => { if (m < 0) throw new Error("neg"); return s + m * seed; }';
    for (const fold of [
      { state: 0, moves: [1, 2, 3], seed: 2 },
      { state: 0, moves: [1, -2, 3], seed: 2 },
      { state: 7, moves: [] },
    ]) {
      const want = await outcome(plain.fold(p, fold));
      expect(await outcome(box.fold(p, fold))).toEqual(want);
      expect(await outcome(box.fold(p, fold))).toEqual(want);
    }
    expect(await box.run(p, [1, 2, 3])).toBe(7);
    expect(
      await createRules(box, p).replay(0, [1, 2, 3, 4, 5], 1, { chunk: 2 }),
    ).toEqual({ state: 15, applied: 5 });
    expect(cache.stats()).toMatchObject({ entries: 1, misses: 1 });
  });

  it('work inside a worker', async () => {
    const cache = createBytecodeCache({ maxBytes: 1 << 20 });
    const worker = createWorker(() => {
      const { port1, port2 } = new MessageChannel();
      serveWorker(port2, createSandbox({ bytecodeCache: cache }));
      port2.unref();
      return connectWorker(port1);
    });
    expect(await worker.run('(a) => a', [1])).toBe(1);
    expect(await worker.run('(a) => a', [2])).toBe(2);
    expect(cache.stats().hits).toBe(1);
    worker.close();
  });
});
