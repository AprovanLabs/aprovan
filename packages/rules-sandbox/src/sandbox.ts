import { loadWasm } from '#wasm';
import {
  EvalFlags,
  Intrinsics,
  JSException,
  type JSValueHandle,
  QuickJS,
} from 'quickjs-wasi';
import { affordable, BYTECODE, charge, prepare, withhold } from './bytecode.js';
import {
  type BytecodeCache,
  cacheKey,
  type Compiled,
  type CompileOptions,
  Store,
  storeOf,
} from './cache.js';
import {
  checkKeys,
  checkLimits,
  checkProgram,
  checkSizes,
  DEFAULT_LIMITS,
  deepError,
  ENGINE,
  type Executor,
  encodeArgs,
  encodeFold,
  type FailureKind,
  type Limits,
  MAX_MESSAGE,
  SandboxError,
  sandboxLimits,
  tooDeep,
} from './contract.js';
import { meter, REFILL, SLICE } from './meter.js';
import { sha256 } from './sha256.js';

export interface SandboxOptions {
  /** Limits for every run. A call may set its own. */
  limits?: Partial<Limits>;
  /**
   * The bytes of `quickjs-wasi/quickjs.wasm`, for hosts that bundle their
   * code. Defaults to loading that file. Any other engine is refused.
   */
  wasm?: ArrayBuffer | ArrayBufferView;
  /**
   * Reuses compiled programs across runs. Each run still gets a fresh engine
   * and is charged for parsing. Off by default.
   */
  bytecodeCache?: BytecodeCache;
}

const ENGINE_SHA256 =
  'c1241b248bfb581220b8876206020ca88a746cc64e705116bbdf5e4db800a689';

// Fuel for one run, in calls and loop iterations inside the engine. The allowance covers
// starting the engine and loading the program. Ordinary code runs out of ticks
// first; fuel stops builtins that do a lot of work without a tick.
const FUEL_BASE = 20_000_000;
const FUEL_PER_TICK = 250_000;
// `atob` and `btoa` bring `DOMException` with them. All three are deterministic.
const INTRINSICS =
  (Intrinsics.ALL &
    ~(
      Intrinsics.DATE |
      Intrinsics.PROMISE |
      Intrinsics.WEAK_REF |
      Intrinsics.PERFORMANCE
    )) >>>
  0;

// The engine's own clock and entropy are fixed too, so nothing below the
// JavaScript layer can vary between runs.
const wasi = (memory: WebAssembly.Memory, refill: () => boolean) => ({
  clock_time_get(id: number, _precision: bigint, ptr: number) {
    if (id === REFILL) return refill() ? 1 : 0;
    new DataView(memory.buffer).setBigUint64(ptr, 0n, true);
    return 0;
  },
  random_get(ptr: number, len: number) {
    new Uint8Array(memory.buffer, ptr, len).fill(0);
    return 0;
  },
  fd_write() {
    return 8; // EBADF
  },
});

// Runs before the program and keeps its own references, so the program
// cannot change how results and errors are encoded.
const prelude = (helpers: string, call: string, where = '') => `(() => {
  'use strict';
  const { parse, stringify } = JSON;
  const { apply } = Reflect;
  const str = String;
  const slice = Function.prototype.call.bind(String.prototype.slice);${helpers}
  Math.random = () => { throw new Error('Math.random is not available'); };
  String.prototype.localeCompare = function (o) {
    const a = str(this), b = str(o);
    return a < b ? -1 : a > b ? 1 : 0;
  };
  delete globalThis.SharedArrayBuffer;
  delete globalThis.queueMicrotask;
  return (fn, input, max) => {
    try {
      const json = stringify(${call});
      if (json === undefined) return 'vnull';
      return json.length > max ? 's' : 'v' + json;
    } catch (e) {
      let m = '';
      try { m = str(e !== null && typeof e === 'object' ? e.message : e); } catch {}
      return 'e' + ${where}slice(m, 0, ${MAX_MESSAGE});
    }
  };
})()`;

const RUN = prelude('', 'apply(fn, undefined, parse(input))');

// The argument list has no prototype, so the program can't intercept it.
const FOLD = prelude(
  `
  const bare = Object.setPrototypeOf;
  let at = '';
  const fold = (fn, input) => {
    const n = input.length;
    const args = bare([null, null, input[1]], null);
    let state = input[0];
    for (let i = 2; i < n; i++) {
      at = i - 2;
      args[0] = state;
      args[1] = input[i];
      state = apply(fn, undefined, args);
      if (state === undefined) state = null;
    }
    at = '';
    return state;
  };`,
  'fold(fn, parse(input))',
  "at + ':' + ",
);

function classify(message: string, fallback: FailureKind): SandboxError {
  if (message === 'out of memory') {
    return new SandboxError('memory', 'The program used too much memory');
  }
  if (message === 'Maximum call stack size exceeded') {
    return new SandboxError('memory', 'The program recursed too deeply');
  }
  return new SandboxError(
    fallback,
    message.slice(0, MAX_MESSAGE) || 'The program failed',
  );
}

async function compile(
  source: ArrayBuffer | ArrayBufferView,
): Promise<WebAssembly.Module> {
  if (
    !ArrayBuffer.isView(source) &&
    Object.prototype.toString.call(source) !== '[object ArrayBuffer]'
  )
    throw new TypeError('wasm must be the bytes of the engine');
  // A copy, so the bytes that were checked are the bytes that run.
  const bytes = new Uint8Array(
    ArrayBuffer.isView(source)
      ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
      : new Uint8Array(source),
  );
  if (sha256(bytes) !== ENGINE_SHA256)
    throw new Error(`These bytes are not the pinned engine ${ENGINE}`);
  return WebAssembly.compile(meter(bytes));
}

let shared: Promise<WebAssembly.Module> | undefined;
const loadShared = () =>
  (shared ??= loadWasm()
    .then(compile)
    .catch((e) => {
      shared = undefined;
      throw e;
    }));

/**
 * Loads the engine and returns an executor that runs programs in this thread.
 * A run blocks the thread until it ends, so servers and pages should host the
 * sandbox in a worker with `createWorker`.
 */
export async function createSandbox(
  options: SandboxOptions = {},
): Promise<Executor> {
  checkKeys<SandboxOptions>(
    options,
    { limits: true, wasm: true, bytecodeCache: true },
    'sandbox',
  );
  const base: Limits = { ...DEFAULT_LIMITS, ...checkLimits(options.limits) };
  const store =
    options.bytecodeCache === undefined
      ? undefined
      : storeOf(options.bytecodeCache);
  const wasm =
    options.wasm === undefined
      ? await loadShared()
      : await compile(options.wasm);

  const engine = (
    limits: Limits,
    refill: () => boolean,
    interruptHandler: () => boolean,
  ) =>
    QuickJS.create({
      wasm,
      wasi: (memory) => wasi(memory, refill),
      intrinsics: INTRINSICS,
      timezoneOffset: 0,
      memoryLimit: limits.memoryBytes,
      maxStackSize: limits.stackBytes,
      interruptHandler,
    });

  // The answer depends only on the program and its limits, never on what
  // the cache held before, so a miss and a hit run alike.
  async function compiled(
    store: Store,
    program: string,
    limits: Limits,
    budget: number,
  ): Promise<Compiled | undefined> {
    const o: CompileOptions = {
      engine: ENGINE,
      filename: 'program.js',
      evalFlags: EvalFlags.TYPE_GLOBAL,
      // Source and positions stay, so `toString` and stacks read the same.
      writeFlags: BYTECODE,
      intrinsics: INTRINSICS,
      memoryBytes: limits.memoryBytes,
      stackBytes: limits.stackBytes,
    };
    const key = await cacheKey(program, o);
    let entry = store.get(key);
    const known = entry?.compiled;
    if (!entry || (entry.over !== undefined && budget > entry.over)) {
      entry = await prepare(
        (fuel) => engine(limits, fuel.refill, () => false),
        (vm) => void vm.evalCode(RUN, 'prelude.js'),
        program,
        o,
        budget,
      );
      if (Store.size(key, entry) > store.maxBytes) entry = {};
      store.set(key, entry);
    }
    const c =
      entry.compiled && affordable(entry.compiled.parsed, budget)
        ? entry.compiled
        : undefined;
    if (c && known) store.hits++;
    else store.misses++;
    return c;
  }

  async function execute(
    driver: string,
    program: string,
    encode: () => string,
    own?: Partial<Limits>,
  ): Promise<unknown> {
    const limits = own === undefined ? base : { ...base, ...checkLimits(own) };
    checkProgram(program);
    checkSizes(limits, program);
    const input = encode();
    checkSizes(limits, program, input);

    let ticks = 0;
    // The engine starts with one slice.
    let slices =
      Math.ceil((FUEL_BASE + limits.ticks * FUEL_PER_TICK) / SLICE) - 1;
    const ready = store
      ? await compiled(store, program, limits, (slices + 1) * SLICE)
      : undefined;
    const spent = () => ticks > limits.ticks || slices < 0;
    const refill = () => --slices >= 0;
    let phase: FailureKind = 'program';
    const budget = () => new SandboxError('budget', 'The program ran too long');
    const vm = await engine(limits, refill, () => ++ticks > limits.ticks);
    try {
      const call = vm.evalCode(driver, 'prelude.js');
      let fn: JSValueHandle;
      if (ready) {
        if (!charge(vm, ready.fuel, refill)) throw budget();
        withhold(vm, limits.memoryBytes, ready.reserve);
        fn = vm.evalBytecode(ready.bytecode);
      } else fn = vm.evalCode(program, 'program.js');
      if (spent()) throw budget();
      if (!fn.isFunction) {
        throw new SandboxError(
          'program',
          'The program must evaluate to a function',
        );
      }
      if (fn.className === 'AsyncFunction') {
        throw new SandboxError('program', 'The program must be synchronous');
      }
      phase = 'thrown';
      const out = vm
        .callFunction(
          call,
          vm.getUndefined(),
          fn,
          vm.newString(input),
          vm.newNumber(limits.outputChars),
        )
        .toString();
      if (spent()) throw budget();
      if (out === 's')
        throw new SandboxError('size', 'The output is too large');
      if (out[0] === 'e') {
        if (driver !== FOLD) throw classify(out.slice(1), 'thrown');
        const cut = out.indexOf(':');
        const e = classify(out.slice(cut + 1), 'thrown');
        if (cut === 1) throw e;
        throw new SandboxError(e.kind, e.message, Number(out.slice(1, cut)));
      }
      const json = out.slice(1);
      if (tooDeep(json)) throw deepError('output');
      return JSON.parse(json);
    } catch (e) {
      if (e instanceof SandboxError) throw e;
      if (spent()) throw budget();
      if (e instanceof JSException) throw classify(String(e.message), phase);
      throw new SandboxError('engine', 'The engine failed');
    } finally {
      vm.dispose();
    }
  }

  const box: Executor = {
    run: (program, args, limits) =>
      execute(RUN, program, () => encodeArgs(args), limits),
    fold: (program, fold, limits) =>
      execute(FOLD, program, () => encodeFold(fold), limits),
  };
  sandboxLimits.set(box, base);
  return box;
}
