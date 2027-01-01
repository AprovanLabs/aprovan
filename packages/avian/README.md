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
- A **bot** is a named setup: a program, instructions, a model, and the connections it may use.
- A **run** executes one program and records every call. When a run waits for an answer or the process stops, it continues by replaying that record.
- A **trigger** starts a run of a bot on a schedule or from a webhook.
- **Tools** are everything a program can reach. Registry holds the credentials and decides what each call may do.

`<home>` is `$AVIAN_HOME` or `~/.avian`. One process uses a home at a time. While `avian serve` runs, other commands on the same machine go through it.

## Writing programs

```ts
export default async function (input) {
  const note = await tools.vfs.read({ path: 'notes/today.md' });
  const day = await tools.avian.ask({ question: 'Which day?' });
  await tools.keyvalue.set({ key: 'day', value: day });
  return `${input.text}: ${day}`;
}
```

`input` has `id`, `text`, `messages`, `instructions`, `session`, `metadata`, `files`, `namespaces`, `maxTurns`, and `bot`.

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
| `tools.avian.call({ call, args, retry? })` | Calls a tool by name. `retry: { attempts, delay?, backoff? }` tries again after passing failures |
| `tools.avian.ask({ question, detail?, options? })` | Pauses the run until someone answers |
| `tools.avian.sleep({ for } \| { until })` | Waits durably, such as `{ for: '2h' }`, and returns the time |
| `tools.avian.now()` | The current time in milliseconds |
| `tools.avian.run({ code, input?, timeoutMs? })` | Runs the body of an async function in its own sandbox and returns `{ value, logs? }` or `{ error, logs? }` |
| `tools.avian.run({ program, input? })` | Runs another program inside this run and returns its result |

With `returnAsk: true`, a question asked inside `tools.avian.run` ends that code and comes back as `{ asked }`. A program run this way returns `{ value }` otherwise.

A sleeping run holds no resources and shows as `queued` with `meta.wakeAt`. It continues while `avian serve` is running.

Inside a program, `Date` stays at the run's start and `Math.random` is seeded, so a replay follows the same path. A failed call throws an error with `code` and `status`.

If Avian stops in the middle of a call, it repeats reads, model calls, and idempotent writes. For any other call the program gets an error saying the outcome is unknown.

## The default loop

`programs/default.ts` gives the model one tool, `run`, which takes TypeScript. The loop runs that code, returns the outcome, and repeats until the model answers in plain text. Runs that share a `session` remember their recent turns. Long outcomes and long histories are trimmed.

## Bots

```bash
avian bots set planner --about "Plans launches" --instructions @planner.md --uses vfs,keyvalue
avian run "Plan the launch" --bot planner
```

`uses` limits a bot to the connections named. The model is always included, and Registry enforces the limit. Over HTTP, pass `providerOptions: { bot: "planner" }`.

## Triggers

```bash
avian triggers set standup --bot planner --cron "0 9 * * 1-5" --zone America/Chicago --input "Write today's plan"
avian triggers set deploys --bot planner --input "Review this deploy"
avian triggers fire standup
```

A trigger without `--cron` is a webhook. `avian triggers` shows its path, `/hooks/<secret>`, and the path itself is the credential. The body of each `POST` is added to the run's input. Senders can pass `Idempotency-Key` to avoid repeats.

Triggers fire while `avian serve` runs. A trigger skips while its previous run is unfinished unless `--overlap` is set. Times missed while Avian was off fire once when it starts.

## Aprovan Workspace

The `workspace` program does tasks assigned in Aprovan Workspace over its MCP server. It picks the task up, hands the work to the default loop, and reports the reply as the result. A question goes on the task and ends the run. The answer arrives in a later run of the same session.

A run that is lent an MCP server named `workspace` and names no program or bot uses this program. To give Avian standing access, connect once:

```bash
avian connect workspace --mcp https://workspace.example.com/mcp --access all
avian run "Check for work" --program workspace
```

## Spending

Avian allows $5 and 400 model calls per UTC day across all runs. A run that reaches either limit stops.

```bash
avian usage
avian usage --usd 10 --calls 1000   # or off
```

`AVIAN_BUDGET_USD` and `AVIAN_MAX_CALLS` set the defaults. Cost is what the provider reports, or an estimate from list prices. Models without a known price count at `AVIAN_PRICE_PER_MTOK` dollars per million tokens, 5 by default. A run's cost is in `usage.costUsd`.

## Connections

```bash
AVIAN_KEY=... avian connect xai --model grok-4.7
AVIAN_KEY=... avian connect github --access all
AVIAN_KEY=... avian connect docs --mcp https://example.com/mcp
avian connections
avian disconnect github
```

Services are read-only unless you pass `--access all`. Connecting an MCP server without a key opens its OAuth sign-in. If your browser is on another machine, paste the address it lands on back into the terminal. Keys are stored encrypted. Avian creates the encryption key in `<home>/secret` unless `CREDENTIALS_CIPHER_SECRET` is set.

## HTTP API

```bash
avian serve --port 4100
```

The API speaks the `@utdk/agent/remote` contract, so `createRemoteAgentClient` from that package drives it. Send the token from `$AVIAN_TOKEN` or `<home>/token` as `Authorization: Bearer <token>`.

| Route | Does |
| --- | --- |
| `GET /capabilities` | What Avian supports |
| `POST /runs` | Starts a run. `background: true` returns at once |
| `GET /runs?status=&limit=` | Lists recent runs |
| `GET /runs/:id` | One run with its recent turns |
| `GET /runs/:id/events` | Server-sent events: `turn` for each step and `run` for each change of state |
| `POST /runs/:id/cancel` | Cancels a run |
| `POST /runs/:id/results` | Answers what a run waits for, with `{ results: [{ id, result }] }` |
| `GET /bots`, `GET`, `PUT`, `DELETE /bots/:name` | Manages bots |
| `GET /triggers`, `GET`, `PUT`, `DELETE /triggers/:name` | Manages triggers |
| `POST /hooks/:secret` | Fires a webhook trigger, without the API token |
| `GET /usage` | Today's spending and limits |
| `GET /health` | Liveness, without a token |

`providerOptions.program` picks the program. Repeating an `idempotencyKey` returns the first run. Tools passed in `tools` are run by the caller: the run pauses in `awaiting_tools` until `/results` brings the outcome.

`mcp: [{ name, url, token }]` lends a run access to an MCP server as `tools.mcp.<name>`. Only that run can use it, and Avian deletes it when the run ends. MCP servers must be on public https. To allow a server on your own network, set `AVIAN_PRIVATE_ORIGINS` to its origin, such as `http://workspace:8080`.

Avian listens on `127.0.0.1` unless `--host` or `AVIAN_HOST` says otherwise. Put TLS in front of it before exposing it.

## Library

```ts
import { openAvian } from '@aprovan/avian';

const home = await openAvian({ dir: './data' });
const run = await home.avian.run({ input: 'Hello' });
await home.close();
```

`home.avian` implements the `@utdk/agent` driver. `@aprovan/avian/core` exports `createAvian({ tools, store, program })` for hosts that bring their own tools.

## Running in a container

```bash
cd packages/avian/deploy
cp avian.env.example avian.env
docker compose up -d --build
docker compose exec -e AVIAN_KEY avian avian connect openrouter
docker compose exec avian cat /data/token
```

Data lives in the `data` volume. To run beside a self-hosted Aprovan Workspace on the same machine, add the override:

```bash
docker compose -f compose.yml -f compose.workspace.yml up -d
```

Workspace then reaches Avian at `http://avian:4100`, and Avian may reach Workspace at `http://coordinator:4310`.

Without Docker, unpack a release tarball and run `node avian/bin/avian.mjs serve`.

## Development

`pnpm turbo run test --filter @aprovan/avian` builds and tests offline.

`pnpm --filter @aprovan/avian release` is a dry run that builds the tarball and the container image. Add `--yes` on `main` to publish them.
