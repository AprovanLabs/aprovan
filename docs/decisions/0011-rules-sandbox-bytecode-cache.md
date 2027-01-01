# 0011. An optional bytecode cache for the rules sandbox

- **Status**: accepted. Amends [0005](0005-deterministic-rules-sandbox.md).
- **Date**: 2027-01-01
- **Origin**: Zolvery's performance spike on rules calls

## Context

Each run in `@aprovan/rules-sandbox` parses its program. For Zolvery's
games, about 120 KiB each, parsing takes most of a 20 ms call. Zolvery's
server has 200 MB in all, and its rules worker has 32 MB of V8 heap.

## Decision

`createSandbox` accepts an optional `bytecodeCache` from
`createBytecodeCache({ maxBytes })`.

- The cache is bounded in bytes and drops the least recently used program.
  Keys hold a SHA-256 of the source, so the source text isn't retained.
- The key covers the source, the compile options, and the memory and stack
  limits, which decide whether a program compiles.
- Bytecode never leaves the package. The engine doesn't verify bytecode, so
  only bytes compiled in the same thread are loaded.
- Every run still gets a fresh engine. Source and positions stay in the
  bytecode, so programs observe the same values.
- A miss compiles in a separate engine and then runs the bytecode just as a
  hit does. The outcome never depends on what the cache held.
- Each run is charged the fuel parsing took and loses the memory parsing
  would have left occupied. Programs that fail to compile run from source.
- `ENGINE` is unchanged, since runs without a cache behave as before.

## Alternatives

- **Snapshots of a loaded engine**: lost — about six times the memory per
  game, and tied to one driver and set of limits.
- **Run misses from source**: lost — a hit and a miss could then disagree
  at a limit.
- **Skip charging for parsing**: lost — cached runs would get a larger
  budget than uncached ones.
- **Strip source from bytecode**: lost — it changes
  `Function.prototype.toString`.

## Consequences

- A cached run of a Zolvery game takes about a third of the time. The first
  run takes about 40% longer.
- Fuel and memory cutoffs can differ slightly from uncached runs, and rarely
  by more when the engine's allocator thrashes. Hosts that must agree at
  those limits configure the cache alike.
- Preparing bytecode calls engine exports outside quickjs-wasi's public API.
  The engine is pinned by hash, and tests cover these calls.
- A worker's cache ends with the worker.
