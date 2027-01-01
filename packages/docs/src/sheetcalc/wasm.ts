// Starts the formula engine with a ceiling on its memory.
import { initSync } from '@ironcalc/wasm-xlsx';
import { DocError } from '../json.js';

/** A compiled `WebAssembly.Module`. */
export interface WasmModule {
  readonly [Symbol.toStringTag]: string;
}
/** The bytes of `ironcalc.wasm`, or a module from `compileCalc`. */
export type WasmSource = ArrayBuffer | ArrayBufferView | WasmModule;

interface Wasm {
  Module: new (b: Uint8Array) => WasmModule;
  compile(b: Uint8Array): Promise<WasmModule>;
  RuntimeError: new () => Error;
}
const W = (): Wasm => (globalThis as unknown as { WebAssembly: Wasm }).WebAssembly;

export const DEFAULT_MEMORY = 256;

function bytesOf(b: ArrayBuffer | ArrayBufferView): Uint8Array {
  return ArrayBuffer.isView(b) ? new Uint8Array(b.buffer as ArrayBuffer, b.byteOffset, b.byteLength) : new Uint8Array(b);
}

const leb = (n: number): number[] => {
  const out: number[] = [];
  do {
    const x = n & 127;
    n = Math.floor(n / 128);
    out.push(n ? x | 128 : x);
  } while (n);
  return out;
};

/** A copy of a wasm binary whose memory can't grow past `megabytes`. */
export function capMemory(wasm: ArrayBuffer | ArrayBufferView, megabytes: number): Uint8Array {
  const b = bytesOf(wasm);
  const bad = (): never => {
    throw new DocError('invalid', "That isn't the formula engine's wasm");
  };
  if (b[0] !== 0 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) bad();
  let p = 8;
  const read = (): number => {
    let [r, s, x] = [0, 1, 0];
    do {
      if (p >= b.length) bad();
      x = b[p++]!;
      r += (x & 127) * s;
      s *= 128;
    } while (x & 128);
    return r;
  };
  while (p < b.length) {
    const start = p;
    const id = b[p++];
    const len = read();
    const end = p + len;
    if (id === 5) {
      const count = read();
      const flag = b[p++];
      if (count !== 1 || flag === undefined || flag > 1) bad();
      const min = read();
      const had = flag === 1 ? read() : Infinity;
      const max = Math.max(min, Math.min(had, Math.floor(megabytes * 16), 65536));
      const body = [1, 1, ...leb(min), ...leb(max)];
      const mid = [5, ...leb(body.length), ...body];
      const out = new Uint8Array(start + mid.length + b.length - end);
      out.set(b.subarray(0, start));
      out.set(mid, start);
      out.set(b.subarray(end), start + mid.length);
      return out;
    }
    p = end;
  }
  return bad();
}

const isBytes = (w: WasmSource): w is ArrayBuffer | ArrayBufferView =>
  ArrayBuffer.isView(w) || Object.prototype.toString.call(w) === '[object ArrayBuffer]';

/** Compiles the engine once, capped, to hand to several workers. */
export const compileCalc = (wasm: ArrayBuffer | ArrayBufferView, megabytes = DEFAULT_MEMORY): Promise<WasmModule> =>
  W().compile(capMemory(wasm, megabytes));

let memory: { buffer: ArrayBuffer } | undefined;
let broken = false;

export interface CalcOptions {
  /** Most memory the engine may use, in megabytes. Applies to bytes. */
  memory?: number;
}

/** Starts the engine in this thread. Must finish before anything else here. */
export async function initCalc(wasm: WasmSource, o: CalcOptions = {}): Promise<void> {
  if (memory) return;
  const mod = isBytes(wasm) ? await compileCalc(wasm, o.memory) : wasm;
  if (memory) return;
  memory = (initSync({ module: mod as never }) as unknown as { memory: { buffer: ArrayBuffer } }).memory;
}

export function ready(): void {
  if (!memory) throw new DocError('unavailable', 'Call initCalc first');
  if (broken) throw new CalcCrash();
}

/** The engine stopped and this thread can't use it again. */
export class CalcCrash extends Error {
  constructor() {
    super('This calculation needs too much memory');
    this.name = 'CalcCrash';
  }
}

/** Rethrows anything that left the engine unusable. */
export function survive(e: unknown): void {
  if (e instanceof CalcCrash) throw e;
  if (e instanceof W().RuntimeError || e instanceof RangeError || /unreachable|out of bounds|recursive use of an object|memory access/u.test(String(e))) {
    broken = true;
    throw new CalcCrash();
  }
}

export const isBroken = (): boolean => broken;
