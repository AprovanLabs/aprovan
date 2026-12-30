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
npm install @aprovan/rules-sandbox@https://github.com/AprovanLabs/aprovan/releases/download/rules-sandbox-v0.1.0/aprovan-rules-sandbox-0.1.0.tgz
```

Once the package is on npm, the same tarball installs as `@aprovan/rules-sandbox@0.1.0`. Some package managers, such as pnpm 9, record no hash for a tarball URL, so never replace a published release asset. The package is an ES module and needs Node 20.19 or later.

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

The type parameters describe the expected result. Validate results from untrusted programs.

### Executors

An `Executor` is anything that runs programs. `createSandbox` and `createWorker` both return one, and you can wrap one to log, meter, or fix limits.

- `run(program, args, limits?)` calls `program(...args)`. Use it for programs with another signature.
- `fold(program, { state, moves, seed }, limits?)` applies every move in one run. `createRules` is built on it.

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
  () => connectWorker(new Worker(new URL('./worker.js', import.meta.url))),
  { timeoutMs: 5000, queue: 64 },
);
const rules = createRules(worker, program);
```

In a browser, pass `self` to `serveWorker` and a web `Worker` to `connectWorker`. The `/host` entry has everything except `createSandbox` and doesn't load the engine.

`createWorker` runs one call at a time on a single worker. It starts the worker on demand and replaces one that fails or overruns.

| Option | Default | Meaning |
| --- | --- | --- |
| `timeoutMs` | 5000 | Wall-clock limit on one run, after which the worker is killed. |
| `startMs` | 10000 | Wall-clock limit on starting a worker. |
| `queue` | 64 | Calls that may wait. |
| `waitMs` | 5000 | Longest a call waits. |
| `idleMs` | 60000 | An unused worker stops after this long. |

`stats()` reports `{ waiting, busy, alive }` and `close()` shuts the worker down. Scheduling across tenants belongs in the host, in front of this queue.

### Errors

Failures reject with a `SandboxError`. `isSandboxError(e)` also recognizes errors from another copy of the package.

| `kind` | Cause |
| --- | --- |
| `budget` | The program used up its work budget. |
| `memory` | The program used too much memory or stack. |
| `size` | The program, input, output, or replay was too large. |
| `program` | The program is malformed, failed to load, or isn't a synchronous function. |
| `thrown` | The function threw. |
| `engine` | The engine or worker failed, or the worker overran `timeoutMs`. |
| `busy` | The queue was full or closed, or the call waited too long. The run never started. |

`engine` and `busy` depend on the host. The others are reproducible. Messages of `program` and `thrown` can contain text chosen by the program, so don't show them to other users unfiltered. Invalid limits and inputs that JSON can't encode throw a `TypeError` or `RangeError`.

## Guarantees

- Each run gets a fresh engine instance. Nothing survives between runs.
- The program has no I/O, clock, or randomness. `Date`, `Promise`, `WeakRef`, `performance`, and `SharedArrayBuffer` are absent, and `Math.random` throws. Pass any seed or time as an argument.
- The same program, arguments, and limits give the same result or the same failure under the same `ENGINE`. Store `ENGINE` beside anything you may replay later.

The engine is pinned to one exact build, and `createSandbox` refuses any other binary. Results are guaranteed between two runs in this sandbox. Native JavaScript engines can differ in `Math` functions such as `sin` and `pow`.

## Limits

Set limits in `createSandbox`, in `createRules`, or on a single call. The most specific value wins. Each must be a positive integer.

| Limit | Default |
| --- | --- |
| `ticks` | 2000 interrupt checks, roughly 10,000 operations each |
| `memoryBytes` | 32 MiB |
| `stackBytes` | 256 KiB, at most 512 KiB |
| `programChars` | 4 Mi characters |
| `inputChars`, `outputChars` | 2 Mi characters of JSON |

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

`release --yes` publishes from a clean `main`. Add `--npm` to publish the same tarball to npm. If a change can alter results or where a budget runs out, change `ENGINE` too.

## License

MIT. This code began in [Zolvery](https://github.com/AprovanLabs/zolvery). The engine is [quickjs-wasi](https://github.com/vercel-labs/quickjs-wasi).
