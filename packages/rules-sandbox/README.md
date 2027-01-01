# @aprovan/rules-sandbox

Runs untrusted JavaScript rules deterministically, within fixed instruction, memory, and output limits. The same engine runs in Node and in browsers, so a server can replay what a client computed and get the same answer.

```ts
import { createRules, createSandbox } from '@aprovan/rules-sandbox';

const sandbox = await createSandbox({ limits: { ticks: 500 } });
const rules = createRules<{ total: number }, number, number>(
  sandbox,
  '(state, move, seed) => ({ total: state.total + move * seed })',
);

await rules.apply({ total: 0 }, 2, 10); // { total: 20 }
await rules.replay({ total: 0 }, [1, 2, 3], 10); // { state: { total: 60 }, applied: 3 }
```

## Install

Releases are attached to GitHub as tarballs. Pin one exact version:

```sh
npm install @aprovan/rules-sandbox@https://github.com/AprovanLabs/aprovan/releases/download/rules-sandbox-v0.2.0/aprovan-rules-sandbox-0.2.0.tgz
```

Once the package is on npm, the same tarball installs as `@aprovan/rules-sandbox@0.2.0`. Some package managers, such as pnpm 9, record no hash for a tarball URL, so never replace a published release asset. The package is an ES module and needs Node 20.19 or later.

## Programs

A program is a classic script whose completion value is a synchronous function. Arguments and results cross the boundary as JSON, and `undefined` comes back as `null`. To ship several modules, bundle them into one script that ends with the function:

```js
var app = (() => { /* bundle */ return { step }; })();
app.step;
```

## API

### Rules

`createRules(executor, program, { limits })` binds a `(state, move, seed) => state` program to an executor.

- `apply(state, move, seed?, limits?)` resolves to the next state.
- `replay(state, moves, seed?, options?)` applies moves in order and resolves to `{ state, applied }`.

| Replay option | Default | Meaning |
| --- | --- | --- |
| `chunk` | 500 | Moves applied in one run. Each chunk has its own limits. |
| `maxMoves` | 100000 | Longer replays fail with `size`. |
| `limits` | | Limits for each chunk. |
| `until(state)` | | Checked before each chunk. Stops the replay when true. |
| `onChunk(state, applied)` | | Called after each chunk. Throw to abandon, or wait to pace. |

Every move in a replay receives the same `seed`. A program that draws random numbers should keep a cursor in its state. Within a chunk, state stays in memory. Between chunks it passes through JSON and the next chunk starts in a fresh engine, so keep `chunk` fixed when results must match.

A replay can differ from repeated `apply` calls when a program keeps state outside its return value, such as a module variable, or returns values JSON changes, such as `NaN` or `undefined` fields. Keep all state in the return value and make it plain JSON. Use `chunk: 1` to match `apply`.

Limits apply per chunk, so a replay can spend up to `ceil(moves / chunk)` budgets. Bound the total with `maxMoves`, `chunk`, and `limits.ticks`, or throw from `onChunk` once a replay has taken too long.

The type parameters describe the expected result. Validate results from untrusted programs.

### Executors

An `Executor` is anything that runs programs. `createSandbox` and `createWorker` both return one, and you can wrap one to log, meter, or fix limits.

- `run(program, args, limits?)` calls `program(...args)`. Use it for programs with another signature.
- `fold(program, { state, moves, seed }, limits?)` applies every move in one run. `createRules` is built on it.

### Bytecode cache

Every run parses its program, which for a large bundle can take most of the run's time. A host that runs the same programs often can keep their compiled bytecode:

```ts
import { createBytecodeCache, createSandbox } from '@aprovan/rules-sandbox';

const bytecodeCache = createBytecodeCache({ maxBytes: 16 * 1024 * 1024 });
const sandbox = await createSandbox({ bytecodeCache });
```

The cache is off unless you pass one. It holds at most `maxBytes` and drops the least recently used programs first. Each entry is keyed on the program's exact text, the compile options, and the `memoryBytes` and `stackBytes` it was compiled under. Runs with different `ticks` share an entry.

- `stats()` reports `{ entries, bytes, hits, misses, evictions }`.
- `clear()` drops every program held.

Only bytecode compiled by this package in the same thread is ever loaded. There is no way to read bytecode out or put it in, and `createSandbox` refuses any cache that `createBytecodeCache` didn't make in that thread. Sandboxes in one thread may share a cache. For a worker, create the cache beside `createSandbox` inside the worker. It is lost whenever the worker stops, including after `idleMs`.

Each run still gets a fresh engine and runs the whole program. The bytecode keeps the source and positions, so `Function.prototype.toString` and stack traces read as before.

Whether a result came from the cache never changes the outcome. The first run of a program compiles it in a separate engine and then runs the bytecode exactly as later runs do. A program that fails to compile, or is too large for `maxBytes`, runs from source as it would without a cache.

Every cached run is charged the fuel that parsing its program took, and gives up the memory that parsing would have left occupied. Interrupt checks and the stack limit fall at the same point as without a cache. Fuel and memory limits usually fall within a fraction of a percent of it. In rare programs fuel differs by more. If one of the engine allocator's pools happens to be exactly full, a tight loop of small allocations, such as splitting a long string with a regular expression, keeps creating and freeing a pool and spends extra fuel. This depends on the layout of the heap, which loading bytecode changes. It added 5 to 10 million units, 1 to 2% of the default budget, to loading 2 of 208 Zolvery games.

`ENGINE` stays the same, because runs without a cache are unchanged. If two hosts must agree on a run that ends right at a fuel or memory limit, give both a cache large enough for the program, or give neither one.

On 23 Zolvery games of about 120 KiB each, a cached run took 6 ms where an uncached one took 19 ms, the first run took 27 ms, and each entry held about 380 KiB. In Node the bytecode sits outside the V8 heap, so a worker's `maxOldGenerationSizeMb` doesn't count it.

### Workers

A run blocks its thread until it ends. Servers and pages should host the sandbox in a worker.

```ts
// worker.ts
import { parentPort } from 'node:worker_threads';
import { createSandbox, serveWorker } from '@aprovan/rules-sandbox';

serveWorker(parentPort!, createSandbox({ limits: { memoryBytes: 24 << 20 } }));
```

```ts
// host.ts
import { Worker } from 'node:worker_threads';
import { connectWorker, createRules, createWorker } from '@aprovan/rules-sandbox/host';

const worker = createWorker(
  () =>
    connectWorker(
      new Worker(new URL('./worker.js', import.meta.url), {
        resourceLimits: { maxOldGenerationSizeMb: 128 },
      }),
    ),
  { timeoutMs: 5000, queue: 64 },
);
const rules = createRules(worker, program);
```

On Node, set `resourceLimits` so the worker's own heap is capped too. Leave its `stackSizeMb` at 1 or more. In a browser, pass `self` to `serveWorker` and a web `Worker` to `connectWorker`. The `/host` entry has everything except `createSandbox` and `createBytecodeCache`, and doesn't load the engine.

`createWorker` runs one call at a time on a single worker. It starts the worker on demand and replaces one that fails or overruns.

| Option | Default | Meaning |
| --- | --- | --- |
| `timeoutMs` | 5000 | Wall-clock limit on one run, after which the worker is killed. |
| `startMs` | 10000 | Wall-clock limit on starting a worker. |
| `queue` | 64 | Calls that may wait. |
| `waitMs` | 5000 | Longest a call waits. |
| `idleMs` | 60000 | An unused worker stops after this long. |

On a slow or CPU-capped host, `timeoutMs` can pass before a full budget is spent, and the run then fails with `engine` where other hosts report `budget`. Raise `timeoutMs` or lower `ticks` there.

Calls over the `programChars` or `inputChars` they carry are refused before they queue. So are calls over the limits of the sandbox in the worker, once a worker has started and when `serveWorker` was given that sandbox directly.

`stats()` reports `{ waiting, busy, alive }` and `close()` shuts the worker down. Scheduling across tenants belongs in the host, in front of this queue.

### Errors

Failures reject with a `SandboxError`. `isSandboxError(e)` also recognizes errors from another copy of the package.

| `kind` | Cause |
| --- | --- |
| `budget` | The program used up its work budget. |
| `memory` | The program used too much memory or stack. |
| `size` | The program, input, output, or replay was too large, or a value was nested too deeply. |
| `program` | The program is malformed, failed to load, or isn't a synchronous function. |
| `thrown` | The function threw. |
| `engine` | The engine or worker failed, or the worker overran `timeoutMs`. |
| `busy` | The queue was full or closed, or the call waited too long. The run never started. |

When a move throws during `fold` or `replay`, `moveIndex` holds its index in `moves`. It is absent when no single move is to blame, as with `budget`, `size`, and most `memory` failures.

`engine` and `busy` depend on the host. The others are reproducible. A program can imitate `memory` by throwing an error with the engine's wording, so treat that kind as a failure and draw no further conclusions from it. Messages of `program` and `thrown` can contain text chosen by the program, so don't show them to other users unfiltered. Unknown options, invalid limits, and inputs that JSON can't encode throw a `TypeError` or `RangeError`.

## Guarantees

- Each run gets a fresh engine instance. Nothing a program does survives between runs. The optional bytecode cache keeps only compiled source.
- The program has no I/O, clock, or randomness. `Date`, `Promise`, `WeakRef`, `performance`, and `SharedArrayBuffer` are absent, and `Math.random` throws. Pass any seed or time as an argument.
- The same program, arguments, and limits give the same result or the same failure under the same `ENGINE`. Store `ENGINE` beside anything you may replay later. It names the engine build and this package's revision of its metering and limits, as in `quickjs-wasi@3.12.0+r1`. With a bytecode cache, see the note on limits above.

The engine is pinned to one exact build, and `createSandbox` refuses any other binary. Results are guaranteed between two runs in this sandbox. Native JavaScript engines can differ in `Math` functions such as `sin` and `pow`.

## Limits

Set limits in `createSandbox`, in `createRules`, or on a single call. The most specific value wins. Each must be a positive integer.

| Limit | Default |
| --- | --- |
| `ticks` | 2000 interrupt checks, roughly 10,000 operations each |
| `memoryBytes` | 32 MiB |
| `stackBytes` | 128 KiB, which is also the most allowed |
| `programChars` | 4 Mi characters |
| `inputChars`, `outputChars` | 2 Mi characters of JSON |

`stackBytes` allows about 500 nested calls of a plain function. A larger stack would let a browser worker run out of its own stack before the engine does, and hosts would disagree.

Each input or output value may nest arrays and objects at most `MAX_DEPTH` (256) levels deep. Deeper values fail with `size`. Output far deeper than that, past about 1,600 levels, exhausts the engine's stack first and fails with `memory`.

`ticks` also bounds the work builtins do between interrupt checks, such as a string search or a walk over a sparse array. `createSandbox` rewrites the engine so that every function call and loop iteration in its WebAssembly spends fuel. A run gets 20 million units plus 250,000 per tick, roughly a second or two at the default. Code heavy on builtins can run out of fuel before ticks. Either limit fails with `budget`, at the same point on every host. Fuel tracks time only loosely, so large budgets still need a worker's `timeoutMs`.

## Hosting

- If you bundle your server, copy `quickjs-wasi/quickjs.wasm` beside it and pass its bytes as `createSandbox({ wasm })`. Resolve the file from this package's location, since package managers may not hoist it:

  ```js
  const here = createRequire(import.meta.url);
  const wasm = createRequire(here.resolve('@aprovan/rules-sandbox/package.json')).resolve('quickjs-wasi/quickjs.wasm');
  ```

- Vite finds the engine on its own. With other bundlers, serve the file and pass its bytes as `wasm`.
- Browser pages need `'wasm-unsafe-eval'` in their content security policy.

## Development

```sh
pnpm --filter @aprovan/rules-sandbox check     # types, tests, build, and a smoke test of the tarball
pnpm --filter @aprovan/rules-sandbox release   # dry run of a GitHub release
```

`release --yes` publishes from a clean `main`. `release --npm --yes` then publishes that release's tarball to npm. If a change can alter results or where a limit is hit, raise the revision in `ENGINE` and update the cutoffs pinned in the tests.

## License

MIT. This code began in [Zolvery](https://github.com/AprovanLabs/zolvery). The engine is [quickjs-wasi](https://github.com/vercel-labs/quickjs-wasi).
