// Prepares bytecode for the cache and measures what parsing cost, so that a
// run from bytecode is charged as if it had parsed its program.

import { EvalFlags, type QuickJS } from 'quickjs-wasi';
import type { CompileOptions, Entry } from './cache.js';
import { FUEL, SLICE } from './meter.js';

/** `JS_WRITE_OBJ_BYTECODE` and `JS_READ_OBJ_BYTECODE` in quickjs.h. */
export const BYTECODE = 1;
const TAG_FUNCTION_BYTECODE = -2n;

// The pinned engine exports these beside the ones quickjs-wasi declares. On
// wasm32 a JSValue is one 64-bit integer.
interface Engine {
  memory: WebAssembly.Memory;
  [FUEL]: WebAssembly.Global;
  wasm_malloc(size: number): number;
  wasm_free(ptr: number): void;
  qjs_get_context_ptr(): number;
  qjs_set_memory_limit(limit: number): void;
  qjs_get_allocated_size(): number;
  JS_WriteObject(ctx: number, size: number, obj: bigint, flags: number): number;
  JS_ReadObject(ctx: number, buf: number, len: number, flags: number): bigint;
}

const engineOf = (vm: QuickJS) => vm._getExports() as unknown as Engine;

/** Tracks the fuel one engine instance spends. */
export class Fuel {
  private granted = SLICE;
  private left: number;
  private engine?: Engine;
  exhausted = false;

  constructor(slices: number) {
    this.left = slices;
  }

  readonly refill = (): boolean => {
    if (--this.left < 0) {
      this.exhausted = true;
      return false;
    }
    this.granted += SLICE;
    return true;
  };

  attach(vm: QuickJS): void {
    this.engine = engineOf(vm);
  }

  get spent(): number {
    return this.granted - this.engine![FUEL].value;
  }

  /** Replaces what remains with about `fuel` more. */
  allow(fuel: number): void {
    this.left = Math.ceil(fuel / SLICE);
  }
}

/** Takes `fuel` from a run's budget. False when the budget runs out. */
export function charge(
  vm: QuickJS,
  fuel: number,
  refill: () => boolean,
): boolean {
  const left = engineOf(vm)[FUEL];
  let now: number = left.value - fuel;
  while (now < 0) {
    if (!refill()) return false;
    now += SLICE;
  }
  left.value = now;
  return true;
}

/** Withholds `bytes` of an engine's memory limit. */
export function withhold(vm: QuickJS, limit: number, bytes: number): void {
  if (bytes > 0) engineOf(vm).qjs_set_memory_limit(limit - bytes);
}

// Fuel an engine may overrun between checks, with ample room to spare.
const MARGIN = SLICE;

/**
 * Whether a run with `budget` fuel may use bytecode whose parsing took
 * `parsed`. It depends on nothing the cache remembers.
 */
export const affordable = (parsed: number, budget: number): boolean =>
  parsed <= budget - MARGIN;

export type Start = (fuel: Fuel) => Promise<QuickJS>;

/**
 * Compiles `program` in engines of its own, under the limits a run would
 * have, without running any of it. `prelude` puts each engine in the state a
 * run's engine is in before it loads the program.
 */
export async function prepare(
  start: Start,
  prelude: (vm: QuickJS) => void,
  program: string,
  o: CompileOptions,
  budget: number,
): Promise<Entry> {
  // `budget` covers every parse that `affordable` accepts.
  const fuel = new Fuel(budget / SLICE - 1);
  const vm = await start(fuel);
  fuel.attach(vm);
  let bytecode: Uint8Array;
  let parsed = -1;
  let cost: number;
  let held: number;
  try {
    prelude(vm);
    const e = engineOf(vm);
    const before = fuel.spent;
    const handle = vm.evalCode(
      program,
      o.filename,
      o.evalFlags | EvalFlags.COMPILE_ONLY,
    );
    parsed = fuel.spent;
    cost = parsed - before;
    held = e.qjs_get_allocated_size() >>> 0;

    // From here on the allowance follows from the program alone.
    fuel.allow(cost + SLICE);
    const ctx = e.qjs_get_context_ptr();
    const view = () => new DataView(e.memory.buffer);
    const fn = view().getBigInt64(vm.exportHandle(handle), true);
    const sizePtr = e.wasm_malloc(4);
    if (!sizePtr) return {};
    const buf = e.JS_WriteObject(ctx, sizePtr, fn, o.writeFlags);
    if (!buf) return {};
    const size = view().getUint32(sizePtr, true);
    bytecode = new Uint8Array(e.memory.buffer, buf, size).slice();
  } catch {
    return fuel.exhausted && parsed < 0 ? { over: budget } : {};
  } finally {
    vm.dispose();
  }

  // Load it once to learn what loading costs and that it fits.
  const load = async (reserve: number) => {
    const f = new Fuel(Math.ceil((parsed + SLICE) / SLICE));
    const probe = await start(f);
    f.attach(probe);
    try {
      prelude(probe);
      withhold(probe, o.memoryBytes, reserve);
      const e = engineOf(probe);
      const before = f.spent;
      const buf = e.wasm_malloc(bytecode.length);
      if (!buf) return undefined;
      new Uint8Array(e.memory.buffer, buf, bytecode.length).set(bytecode);
      const fn = e.JS_ReadObject(
        e.qjs_get_context_ptr(),
        buf,
        bytecode.length,
        BYTECODE,
      );
      if (fn >> 32n !== TAG_FUNCTION_BYTECODE) return undefined;
      return {
        cost: f.spent - before,
        held: e.qjs_get_allocated_size() >>> 0,
      };
    } catch {
      return undefined;
    } finally {
      probe.dispose();
    }
  };

  const loaded = await load(0);
  if (!loaded) return {};
  // Parsing leaves the allocator more fragmented than loading does.
  let reserve = Math.max(0, held - loaded.held);
  if (reserve > 0) {
    // Below this the engine changes how it enforces the limit.
    if (o.memoryBytes - reserve < 1 << 20) reserve = 0;
    else if (
      loaded.held + reserve > o.memoryBytes / 4 &&
      !(await load(reserve))
    )
      return {};
  }
  return {
    compiled: {
      bytecode,
      parsed,
      fuel: Math.max(0, cost - loaded.cost),
      reserve,
    },
  };
}
