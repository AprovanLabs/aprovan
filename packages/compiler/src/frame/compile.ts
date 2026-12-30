/** Compiles untrusted source for an isolated frame. It never runs it. */

import { createHash } from "node:crypto";
import { REACT_RUNTIME } from "./react-runtime.generated.js";

/** Modules the built-in runtime provides. */
export const REACT_IMPORTS: readonly string[] = Object.freeze(["react", "react/jsx-runtime", "react-dom"]);

/** A React runtime for `frameDocument`. Later runtime scripts may extend it. */
export const reactRuntime = (): string => REACT_RUNTIME;

/** The part of esbuild the compiler uses. Pass native `esbuild` or leave it to `esbuild-wasm`. */
export interface Bundler {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  build(options: any): Promise<{ outputFiles?: { text: string }[] }>;
  stop(): void | Promise<void>;
}

export interface FrameCompilerOptions {
  /** Modules the source may import. Defaults to `REACT_IMPORTS`. */
  imports?: readonly string[];
  esbuild?: Bundler;
  /** Largest source in bytes. Default 128 KiB. */
  maxBytes?: number;
  /** Results kept in memory. Default 40. */
  cacheSize?: number;
  /** Compiles that may wait. Default 32. */
  queue?: number;
  /** Longest one compile may take. Default 10 seconds. */
  timeoutMs?: number;
  /** Idle time before esbuild's process ends. Default 20 seconds. */
  idleMs?: number;
}

export interface CompiledFrame {
  /** A CommonJS body for `frameDocument`. */
  code: string;
  /** Hash of the source. */
  hash: string;
  /** Names the source exports. */
  exports: string[];
  /** Modules the code requires. */
  imports: string[];
}

export interface CompileProblem {
  message: string;
  line?: number;
  column?: number;
  /** The refused module, when `kind` is `import`. */
  import?: string;
}

export type CompileErrorKind = "size" | "import" | "syntax" | "busy" | "timeout";

export class FrameCompileError extends Error {
  override readonly name = "FrameCompileError";
  constructor(
    readonly kind: CompileErrorKind,
    readonly problems: CompileProblem[],
  ) {
    super(problems.map((p) => (p.line ? `Line ${p.line}: ${p.message}` : p.message)).join("\n"));
  }
}

export interface FrameCompiler {
  /** Compiles one TSX, JSX, TS, or JS module. Rejects with `FrameCompileError`. */
  compile(source: string): Promise<CompiledFrame>;
  /** Ends esbuild's process once queued work is done. */
  stop(): Promise<void>;
}

const fail = (kind: CompileErrorKind, message: string) => new FrameCompileError(kind, [{ message }]);

// One compile at a time in this process, because compilers share esbuild.
let line: Promise<unknown> = Promise.resolve();
let waiting = 0;
let resting: NodeJS.Timeout | undefined;
const used = new Set<Bundler>();

async function halt(): Promise<void> {
  const all = [...used];
  used.clear();
  await Promise.all(all.map(async (b) => b.stop()));
}

function queued<T>(work: () => Promise<T>, idleMs: number): Promise<T> {
  clearTimeout(resting);
  waiting++;
  const out = line.then(work);
  line = out
    .catch(() => undefined)
    .then(() => {
      if (--waiting > 0 || !used.size) return;
      resting = setTimeout(() => {
        line = line.then(halt).catch(() => undefined);
      }, idleMs);
      resting.unref();
    });
  return out;
}

let wasm: Promise<Bundler> | undefined;
const bundled = (): Promise<Bundler> =>
  (wasm ??= import("esbuild-wasm").then((m) => ((m as { default?: Bundler }).default ?? m) as Bundler));

function exportsOf(code: string): string[] {
  const table = /__export\(\w+, \{([^}]*)\}\)/.exec(code)?.[1] ?? "";
  return [...table.matchAll(/(?:^|,)\s*(?:"([^"]*)"|([\w$]+)):/g)].map((m) => (m[1] ?? m[2])!);
}

interface EsbuildMessage {
  text: string;
  detail?: unknown;
  location?: { line: number; column: number } | null;
}

export function createFrameCompiler(o: FrameCompilerOptions = {}): FrameCompiler {
  const allowed = new Set(o.imports ?? REACT_IMPORTS);
  const { maxBytes = 128 * 1024, cacheSize = 40, queue = 32, timeoutMs = 10_000, idleMs = 20_000 } = o;
  const cache = new Map<string, Promise<CompiledFrame>>();

  async function transform(source: string, hash: string): Promise<CompiledFrame> {
    const esbuild = o.esbuild ?? (await bundled());
    used.add(esbuild);
    const imports = new Set<string>();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => {
      timer = setTimeout(() => {
        no(fail("timeout", "Compiling took too long"));
        void halt().catch(() => undefined);
      }, timeoutMs);
    });
    try {
      const out = await Promise.race([
        late,
        esbuild.build({
          stdin: { contents: source, loader: "tsx", sourcefile: "widget.tsx" },
          bundle: true,
          write: false,
          format: "cjs",
          platform: "browser",
          target: "es2020",
          jsx: "automatic",
          charset: "utf8",
          logLevel: "silent",
          supported: { "dynamic-import": false },
          plugins: [
            {
              name: "only-runtime",
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              setup(b: any) {
                // Nothing resolves from disk or the network.
                b.onResolve({ filter: /.*/ }, (a: { path: string }) => {
                  if (!allowed.has(a.path)) {
                    return {
                      errors: [
                        {
                          text: `Cannot import "${a.path}". Available: ${[...allowed].join(", ") || "nothing"}.`,
                          detail: { import: a.path },
                        },
                      ],
                    };
                  }
                  imports.add(a.path);
                  return { path: a.path, external: true };
                });
              },
            },
          ],
        }),
      ]);
      const code = out.outputFiles![0]!.text;
      return { code, hash, exports: exportsOf(code), imports: [...imports] };
    } catch (e) {
      const errors = (e as { errors?: EsbuildMessage[] }).errors;
      if (!errors?.length) throw e;
      const problems = errors.map((m): CompileProblem => {
        const refused = (m.detail as { import?: string } | undefined)?.import;
        return {
          message: m.text,
          ...(m.location ? { line: m.location.line, column: m.location.column } : {}),
          ...(refused === undefined ? {} : { import: refused }),
        };
      });
      throw new FrameCompileError(problems.some((p) => p.import !== undefined) ? "import" : "syntax", problems);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    compile(source) {
      const hash = createHash("sha256").update(source).digest("hex").slice(0, 32);
      let hit = cache.get(hash);
      if (!hit) {
        if (Buffer.byteLength(source) > maxBytes) {
          return Promise.reject(fail("size", `Source is larger than ${maxBytes} bytes`));
        }
        if (waiting >= queue) return Promise.reject(fail("busy", "The compiler is busy"));
        const made = queued(() => transform(source, hash), idleMs);
        made.catch((e) => {
          const lasting = e instanceof FrameCompileError && (e.kind === "import" || e.kind === "syntax");
          if (!lasting && cache.get(hash) === made) cache.delete(hash);
        });
        hit = made;
      }
      cache.delete(hash);
      cache.set(hash, hit);
      while (cache.size > cacheSize) cache.delete(cache.keys().next().value!);
      return hit;
    },
    stop() {
      clearTimeout(resting);
      const out = line.then(halt);
      line = out.catch(() => undefined);
      return out;
    },
  };
}
