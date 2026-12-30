# 0005. A separate deterministic sandbox for rules

- **Status**: accepted
- **Date**: 2026-12-30
- **Origin**: Zolvery and Aprovan shared-library proposal

## Context

Zolvery runs rules written by other people on its server and on players'
devices, and both must reach the same result. Aprovan's existing sandboxes
(`@aprovan/native`, `@utdk/sandbox`, and the harness runner) host agent code
with I/O and wall-clock limits, so their results can vary between runs.

## Decision

`@aprovan/rules-sandbox` in `packages/rules-sandbox` runs synchronous
`(state, move, seed) => state` programs in a fresh QuickJS instance compiled
to WebAssembly. It moved here from Zolvery's `packages/sandbox`.

- Work is metered by interpreter checks and by fuel counted inside the
  engine's WebAssembly. Memory, stack, input, and output are capped. The
  engine binary is pinned by hash.
- The stack is capped at 128 KiB, because metering enlarges host frames and
  a larger stack lets Chromium workers fail earlier than Node. Nesting of
  inputs and outputs is capped at 256 levels, and workers exchange JSON text.
- One `Executor` interface covers the in-thread sandbox and a supervised
  worker. `createRules` adds `apply` and chunked `replay` on top of it.
- The supervised worker, with its wall-clock backstop and bounded queue,
  ships in the package. Scheduling policy across tenants stays with hosts.
- Releases are GitHub release tarballs from a script that dry-runs without
  `--yes`. The same tarball goes to npm later.

## Alternatives

- **Extend an existing sandbox**: lost — determinism rules out the I/O and
  timing those sandboxes are built around.
- **Leave the worker to each host**: lost — the wall-clock backstop is part
  of the sandbox's protection, and every host would rebuild it.
- **Reuse engine instances**: lost — state could leak between runs.

## Consequences

- Each run reparses its program, so long replays batch moves in chunks.
- Upgrading the engine or changing metering or limits can change results.
  Such a change must also change `ENGINE`, which carries a revision.
- The package stays out of `publish.yml` until npm publishing works again.
- Zolvery keeps its copy until a release exists.
