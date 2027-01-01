# 0014. One naming convention for AWS resources and SSM parameters

- **Status**: accepted
- **Date**: 2027-01-01
- **Origin**: Jacob asked for one consistent scheme after secrets were stored
  outside `/aprovan/`

## Context

`docs/infrastructure.md` named resources `<app>-<env>-<region>-<name>` and
secrets `<service>/<env>/<region>/<name>`. Every parameter in use followed
`/aprovan/<env>/<app>/<name>` instead. The shared naming library had made the
app optional, so some stacks were created without one. The CI deploy role
could read and overwrite all of `/aprovan/*` and assume the CDK roles, and
newer secrets were put in separate trees to stay out of its reach.

## Decision

[`docs/infrastructure.md`](../infrastructure.md) holds the full convention.

- Resources are named `<app>-<env>-<region>-<name>`. Names that must be
  unique worldwide, such as S3 buckets, start with `aprovan-`.
- Every SSM parameter is `/aprovan/<env>/<app>/<name>`. A credential several
  apps share goes under `shared`.
- IAM decides who reads a parameter. The CI deploy role reads only the
  parameters Registry's workflows use and can't assume the CDK roles.
- Live resources keep the names they have. They carry the standard tags and
  take a conforming name if they are rebuilt.

## Alternatives

- **`<service>/<env>/<region>/<name>` for parameters**: lost. It mirrors
  resource names, but it would move every live parameter, and SSM already
  keeps parameters per region.
- **Separate trees for secrets**: lost. Each app invents its own, and a role
  that can assume the CDK roles reaches them anyway.
- **Renaming live resources**: lost. AWS can't rename stacks, buckets, or
  user pools, so it would mean moving data and accounts.

## Consequences

- One IAM prefix covers an environment, or one app within it.
- A workflow that needs another parameter needs a change to
  `infra/aws/src/stacks/ci.ts`.
- Some live names stay inconsistent for as long as those resources run.
