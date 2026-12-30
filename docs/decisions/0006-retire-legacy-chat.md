# 0006. Retire the legacy Chat app

- **Status**: accepted
- **Date**: 2026-12-30
- **Origin**: Workspace migration

## Context

This repository held the Chat app, its gateway, a desktop shell, and an MCP
plugin. The new Workspace replaces them, and almost no one used the old app.
Other projects still depend on the shared packages and infrastructure here.

## Decision

Remove the Chat app, gateway, desktop shell, MCP plugin, their deploy
workflows, and their plans and documentation. Keep the shared packages under
`packages/`, the shared infrastructure in `infra/aws`, and the workflows that
check and release those packages.

The last commit before removal is tagged `legacy-chat-final`. It holds the
removed code, the `openspec/` plans, and decisions 0001 through 0004.

## Alternatives

- **Keep the code in place**: lost — it would keep building and deploying an
  app that has been replaced.
- **Move the old documentation to an archive folder**: lost — the tag keeps
  it available without mixing it into current documentation.

## Consequences

- This repository now holds shared packages and infrastructure only.
- `.github/workflows/check.yml` replaces the old web workflow as the general
  pull request check.
- Parts of `@aprovan/ui`, `@aprovan/registry-ui`, and `@aprovan/native` that
  served the gateway remain until a later release trims them.
