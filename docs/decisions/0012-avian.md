# 0012. Avian, a standalone agent loop on Registry

- **Status**: accepted
- **Date**: 2027-01-01
- **Origin**: Moving the agent loop out of Aprovan Workspace

## Context

Aprovan Workspace had an agent loop built into its server. Other agents
reach Workspace over MCP, and the built-in loop used a private path of its
own. Separating the loop lets Workspace treat every agent alike and lets
people run the loop on its own.

## Decision

`packages/avian` holds `@aprovan/avian` under the MIT license.

- A program is one TypeScript file that exports an async function. The
  default agent loop is a program like any other.
- A run executes a program in Registry's QuickJS sandbox and journals every
  call. Waiting and recovery replay that journal.
- Programs reach the outside only through a Tools port. The standard
  implementation is an embedded Registry, through
  `@aprovan/registry-server/connections`. Its Dispatcher alone decides
  access.
- Models are model APIs reached through Registry's `llm` interface.
- `@aprovan/native` supplies files, storage, and a light shell.
  `@aprovan/rules-sandbox` supplies deterministic functions as `rules.run`.
- Callers use the `@utdk/agent` contract.
- A program may rewrite programs. Grants, credentials, limits, and the
  journal stay outside its reach.

## Alternatives

- **Inside `registry`**: lost. Registry leaves agent loops and scheduling to
  hosts.
- **Inside Workspace**: lost. It kept a second path for one agent.
- **A separate repository**: lost. `native` and `rules-sandbox` are here.

## Consequences

- Until npm publishing works, Avian builds Registry from a pinned commit.
- A call interrupted by a crash is repeated only when repeating it is safe.
  Otherwise the program is told the outcome is unknown.
