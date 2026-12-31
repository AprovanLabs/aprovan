# AGENTS.md

This `pnpm` + `turbo` monorepo holds shared Aprovan packages (`packages/**`)
and infrastructure (`infra/*`). See `README.md` for the layout.

## Toolchain

- Use `pnpm` through **corepack**. `package.json` pins `pnpm@9.15.9`, and a
  global `pnpm` may be a different major. Run `corepack enable` first.
- Use Node 22, which CI uses. `engines` requires `>=20`, and
  `@aprovan/rules-sandbox` needs `>=20.19` and `@aprovan/hosted-registry`
  needs `>=22.13`.
- Root scripts are `build`, `typecheck`, `test`, `dev`, and `format`. Each
  package's `package.json` lists its own commands.
- Turbo builds a package's dependencies before it typechecks or tests it.
  Before running `pnpm --filter <package> test` directly, build them with
  `pnpm turbo run build --filter '<package>^...'`.
- `@aprovan/editor` and `@aprovan/registry-ui` use the root `typescript`, and
  `@aprovan/ui` uses the root `vitest`. Keep both in the root `package.json`.

## Checks

- `.github/workflows/check.yml` builds, typechecks, and tests on every pull
  request. It lists the known failures it skips. Remove an exclusion in the
  change that fixes the failure.
- `pnpm --filter @aprovan/patchwork check` and
  `pnpm --filter @aprovan/rules-sandbox check` run those packages' full checks.
- `pnpm lint` fails at load time because `config/eslint-config/base.mjs`
  imports `typescript-eslint`, which is not a declared dependency. CI does not
  run it. Leave it alone during setup.

## Consumers and releases

- Other repositories consume these packages. Keep `packages/compiler` at its
  path, because other projects build Patchwork from there.
- `.github/workflows/publish.yml` publishes any unreleased version to npm on a
  push to `main`, so a version bump is a release.
- `infra/aws` owns sign-in and hosting shared by several sites. See
  `infra/aws/README.md` and review `pnpm diff <stack>` before deploying.

## Refactor rule

- Delete replaced code in the same change that replaces it — no "keep the old
  one just in case."
- Definition of done for any "delete X" task: `grep X` returns nothing in
  **both** this repo and the sibling `registry` repo, not just the one being
  edited.
- Husk test: a workspace-glob directory with zero git-tracked files
  (`git ls-files <dir> | wc -l` = 0) is build residue, not a package — delete
  it, don't deprecate it.

## Decisions

Record lasting decisions in `docs/decisions/`.
