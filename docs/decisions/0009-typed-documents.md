# 0009. Typed documents share one adapter interface

- **Status**: accepted
- **Date**: 2026-12-31
- **Origin**: Growing Aprovan Docs into a general document standard

## Context

`@aprovan/docs` handled Markdown and whiteboards, with each caller branching
on the file's kind. Sheets, staged decks, and types from extensions need the
same merging, review, relinking, and data access.

## Decision

Each document stays one ordinary file. A `type`, separate from the storage
`kind`, comes from a compound suffix such as `.sheet.yaml`. Every type is
handled through one synchronous `TypeAdapter`, and a declaration alone is
enough to build one. The existing functions dispatch to it when given a path.
Computed values come from evaluators the host supplies and are never stored.
A `docpack.yaml` turns a folder into a package without changing how
references resolve.

## Alternatives

- **One container file per project**: lost. It breaks Git diffs and ordinary
  tools.
- **New storage kinds**: lost. Existing allowlists and sync would drop them.

## Consequences

- Hosts must pass `path` to merging and review.
- The core stays free of engines. Hosts that need computed data await
  `loadAsync`.
