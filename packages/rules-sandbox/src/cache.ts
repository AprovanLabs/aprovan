// Compiled programs kept between runs. Only this package puts bytecode in or
// takes it out: the engine trusts bytecode blindly, so bytes from anywhere
// else could corrupt it.

import { contentKey } from '#wasm';
import { checkKeys } from './contract.js';

export interface BytecodeCacheOptions {
  /** Most bytes the cache may hold. A positive integer. */
  maxBytes: number;
}

export interface BytecodeCacheStats {
  /** Programs held. */
  entries: number;
  /** Bytes held, never more than `maxBytes`. */
  bytes: number;
  /** Runs that reused compiled bytecode. */
  hits: number;
  /** Runs that found no bytecode to reuse. */
  misses: number;
  /** Programs dropped to make room. */
  evictions: number;
}

/**
 * Holds compiled programs so that later runs skip parsing them. Pass it to
 * `createSandbox`. It lives in this thread's memory, drops the least recently
 * used programs when full, and offers no way to read or supply bytecode.
 */
export interface BytecodeCache {
  stats(): BytecodeCacheStats;
  /** Drops every program held. Counters keep their totals. */
  clear(): void;
}

/** @internal Everything besides the source that shapes compiled bytecode. */
export interface CompileOptions {
  engine: string;
  filename: string;
  evalFlags: number;
  writeFlags: number;
  intrinsics: number;
  /** Whether a program compiles at all depends on these two limits. */
  memoryBytes: number;
  stackBytes: number;
}

/** @internal */
export interface Compiled {
  bytecode: Uint8Array;
  /** Fuel the engine had spent once the program was parsed. */
  parsed: number;
  /** Fuel to charge a run, so loading costs what parsing would have. */
  fuel: number;
  /** Bytes to withhold, so the heap has the room parsing would have left. */
  reserve: number;
}

/**
 * @internal What preparing a program found. Without `compiled` the program
 * runs from source. `over` means parsing outran that much fuel, so a larger
 * budget may still succeed.
 */
export interface Entry {
  compiled?: Compiled;
  over?: number;
}

// Rough cost of the bookkeeping around one entry.
const OVERHEAD = 256;

/** @internal */
export async function cacheKey(
  program: string,
  o: CompileOptions,
): Promise<string> {
  const options = JSON.stringify([
    o.engine,
    o.filename,
    o.evalFlags,
    o.writeFlags,
    o.intrinsics,
    o.memoryBytes,
    o.stackBytes,
  ]);
  return options + (await contentKey(program));
}

/** @internal */
export class Store {
  // Oldest use first.
  private readonly held = new Map<string, { entry: Entry; size: number }>();
  private bytes = 0;
  private entries = 0;
  hits = 0;
  misses = 0;
  private evictions = 0;

  constructor(readonly maxBytes: number) {}

  static size(key: string, entry: Entry): number {
    return OVERHEAD + key.length * 2 + (entry.compiled?.bytecode.length ?? 0);
  }

  get(key: string): Entry | undefined {
    const hit = this.held.get(key);
    if (!hit) return undefined;
    this.held.delete(key);
    this.held.set(key, hit);
    return hit.entry;
  }

  set(key: string, entry: Entry): void {
    this.drop(key, false);
    const size = Store.size(key, entry);
    if (size > this.maxBytes) return;
    for (const old of this.held.keys()) {
      if (this.bytes + size <= this.maxBytes) break;
      this.drop(old);
    }
    this.held.set(key, { entry, size });
    this.bytes += size;
    if (entry.compiled) this.entries++;
  }

  private drop(key: string, evict = true): void {
    const old = this.held.get(key);
    if (!old) return;
    this.held.delete(key);
    this.bytes -= old.size;
    if (old.entry.compiled) {
      this.entries--;
      if (evict) this.evictions++;
    }
  }

  stats(): BytecodeCacheStats {
    return {
      entries: this.entries,
      bytes: this.bytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  clear(): void {
    this.held.clear();
    this.bytes = 0;
    this.entries = 0;
  }
}

const stores = new WeakMap<BytecodeCache, Store>();

/** @internal Refuses anything `createBytecodeCache` didn't make. */
export function storeOf(cache: BytecodeCache): Store {
  const store = stores.get(cache);
  if (!store)
    throw new TypeError('bytecodeCache must come from createBytecodeCache');
  return store;
}

/** Creates an empty cache of compiled programs, bounded by `maxBytes`. */
export function createBytecodeCache(
  options: BytecodeCacheOptions,
): BytecodeCache {
  checkKeys<BytecodeCacheOptions>(options, { maxBytes: true }, 'cache');
  const { maxBytes } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError(
      `maxBytes must be a positive integer, got ${String(maxBytes)}`,
    );
  const store = new Store(maxBytes);
  const cache: BytecodeCache = Object.freeze({
    stats: () => store.stats(),
    clear: () => store.clear(),
  });
  stores.set(cache, store);
  return cache;
}
