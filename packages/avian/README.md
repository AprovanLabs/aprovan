# Avian

Avian is a standalone, programmable agent loop built on [Registry](https://github.com/AprovanLabs/registry).

```bash
pnpm turbo run build --filter @aprovan/avian
alias avian="node $PWD/packages/avian/bin/avian.mjs"

avian demo                                   # offline, with a scripted model
AVIAN_KEY=... avian connect openrouter --model <model>
avian run "Summarize my notes" --session notes
avian help
```

Avian needs Node 22.13 or later. The first build fetches and compiles Registry from the commit in `registry/pin.json`.

## Concepts

- A **program** is one TypeScript file that exports an async function. Programs live in `<home>/files/programs/<name>.ts`. The default loop is `default.ts`, and you or a run can change it.
- A **run** executes one program and records every call. When a run waits for an answer or the process stops, it continues by replaying that record.
- **Tools** are everything a program can reach. Registry holds the credentials and decides what each call may do.

`<home>` is `$AVIAN_HOME` or `~/.avian`. One process uses a home at a time.

## Writing programs

```ts
export default async function (input) {
  const note = await tools.vfs.read({ path: 'notes/today.md' });
  const day = await tools.avian.ask({ question: 'Which day?' });
  await tools.keyvalue.set({ key: 'day', value: day });
  return `${input.text}: ${day}`;
}
```

`input` has `id`, `text`, `messages`, `instructions`, `session`, `metadata`, `files`, and `namespaces`.

Every connection appears as `tools.<namespace>.<operation>(args)`. These are built in:

| Namespace | What it is |
| --- | --- |
| `llm` | The model you connected |
| `vfs` | Files in `<home>/files` |
| `keyvalue` | Stored JSON values |
| `sandbox` | A light shell. Its sandboxes end with the run |
| `rules` | `rules.run({ program, args })` runs a pure function deterministically |

Avian adds a few calls of its own:

| Call | Does |
| --- | --- |
| `tools.avian.find({ q, namespace?, limit? })` | Searches the available tools |
| `tools.avian.describe({ call })` | Shows a tool's arguments |
| `tools.avian.call({ call, args })` | Calls a tool by name |
| `tools.avian.ask({ question, detail?, options? })` | Pauses the run until someone answers |
| `tools.avian.now()` | The current time in milliseconds |

Inside a program, `Date` stays at the run's start and `Math.random` is seeded, so a replay follows the same path. A failed call throws an error with `code` and `status`.

If Avian stops in the middle of a call, it repeats reads, model calls, and idempotent writes. For any other call the program gets an error saying the outcome is unknown.

## Connections

```bash
AVIAN_KEY=... avian connect xai --model grok-4.7
AVIAN_KEY=... avian connect github --access all
AVIAN_KEY=... avian connect docs --mcp https://example.com/mcp
avian connections
avian disconnect github
```

Services are read-only unless you pass `--access all`. Keys are stored encrypted. Avian creates the encryption key in `<home>/secret` unless `CREDENTIALS_CIPHER_SECRET` is set.

## Library

```ts
import { openAvian } from '@aprovan/avian';

const home = await openAvian({ dir: './data' });
const run = await home.avian.run({ input: 'Hello' });
await home.close();
```

`home.avian` implements the `@utdk/agent` driver. `@aprovan/avian/core` exports `createAvian({ tools, store, program })` for hosts that bring their own tools.

## Development

`pnpm turbo run test --filter @aprovan/avian` builds and tests offline.
