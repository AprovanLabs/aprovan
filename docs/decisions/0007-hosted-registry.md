# 0007. Host shared sign-in and the hosted Registry service here

- **Status**: accepted
- **Date**: 2026-12-30
- **Origin**: Shared sign-in for Registry and Workspace

## Context

Registry users and Workspace users share one Aprovan account. Registry is
built for any host, and this repository owns the Cognito pool and the shared
box.

## Decision

Registry provides the mechanism: `@aprovan/registry-server/connections` and
the `HostAdapter` interface. This repository provides identity, policy, and
operations.

- `packages/session` is a dependency-free library for server-side sign-in.
  Every app passes its own admission rule.
- `packages/hosted-registry` is the hosted service. It implements
  `HostAdapter` and owns accounts, quotas, tokens, and the account pages.
- `infra/aws/box/registry` deploys it by hand to its own tenant on the box.

Workspace embeds `@aprovan/session` and the connections API in process and
never calls the hosted service.

## Alternatives

- **Everything in `registry`**: lost. It would put Aprovan's sign-in and
  limits in a repository meant for any host.
- **Connections here**: lost. It would rebuild the wrapper the old gateway
  had, which fell behind Registry.

## Consequences

- This repository runs one service beside its shared packages and
  infrastructure.
- Until npm publishing works, `packages/hosted-registry` builds Registry from
  a pinned commit.
