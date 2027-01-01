---
description: AprovanLabs infrastructure reference — naming conventions for packages, cloud resources (`<app>-<env>-<region>-<name>`), and SSM parameters (`/aprovan/<env>/<app>/<name>`), with the stacks in use.
---

# Infrastructure

How AprovanLabs names packages, cloud resources, and configuration, and which
stacks exist. [Decision 0014](decisions/0014-aws-naming.md) records why.

## Packages

Published packages live under the `@aprovan/` npm scope. A package that
belongs to one project starts with that project's name
(`@aprovan/registry-ui`). Shared packages have no prefix (`@aprovan/ui`).

| Suffix  | Meaning                      |
| ------- | ---------------------------- |
| `infra` | Infrastructure code          |
| `ui`    | UI component library         |
| `app`   | API or backend service       |
| `main`  | Shared resources             |
| `web`   | Deployable web frontend      |

## Cloud resources

```
<app>-<env>-<region>-<name>
```

For example `aprovan-prd-use2-users` or `zolvery-prd-use2-storage`.

| Part     | Values |
| -------- | ------ |
| `app`    | One lowercase word for the product, such as `zolvery`, `laurelin`, `lahilo`, `registry`, `workspace`, `lab`, or `avian`. `aprovan` is for infrastructure several products share. |
| `env`    | `dev`, `tst`, `stg`, or `prd`. `tst` is for disposable test infrastructure. |
| `region` | `use1`, `use2`, `usw1`, or `usw2`, where the resource lives. `glb` is for account-wide resources and those pinned to `us-east-1` for CloudFront. |
| `name`   | What the resource is for, in lowercase words joined by hyphens. `main` when there is only one. Leave out the AWS service. |

- Names that must be unique worldwide, such as S3 buckets, start with
  `aprovan-`: `aprovan-zolvery-prd-use2-files`. Write it once when the app is
  `aprovan`: `aprovan-prd-glb-web`.
- Where hyphens aren't allowed, as in Glue databases, use underscores.
- Inside a stack, name only what people or scripts look up. The rest may keep
  the name CloudFormation generates.
- Tag every stack and standalone resource with `project=<app>` and
  `environment=<env>`. Resources without a name of their own, such as DSQL
  clusters and CloudFront distributions, also get a `Name` tag.
- Keep names within 63 characters.

CDK code builds these names and SSM paths with `namer()` from
`@aprovan/cdk`. `infra/aws/naming.test.mjs` checks the names written in
`infra/aws`.

## SSM parameters

```
/aprovan/<env>/<app>/<name>
```

For example `/aprovan/prd/zolvery/posthog-secret-key`.

- `env` and `app` take the same values as for resources. Shared areas have
  their own: `web`, `alerts`, and `identity`. A credential several apps use
  goes under `shared`.
- `/aprovan/<env>/env` is the one shared settings bundle, in dotenv format.
  The `main` stack writes it and `@aprovan/node` loads it.
- There is no region part. Store parameters in `us-east-2`, except those a
  `us-east-1` stack reads.
- `name` says what the value is, usually `<vendor>-<thing>`, as in
  `apns-private-key` or `openrouter-api-key`.
- A set of related values may add one level. Only there may the last part be
  an exact environment variable name: `/aprovan/tst/registry/utdk/GITHUB_TOKEN`.
- Store secrets as SecureStrings in the Standard tier under `alias/aws/ssm`,
  with a description.
- Control access with IAM. Don't create other trees for secrets.
- New CloudWatch log groups use the same shape.

## Stacks

| Stack | Holds |
| ----- | ----- |
| `aprovan-prd-use2-main` | Shared sign-in and `/aprovan/prd/env` |
| `aprovan-prd-glb-web` | The `aprovan.com` distribution and bucket |
| `aprovan-prd-use2-ci` | The role Registry's workflows assume |
| `aprovan-prd-use2-alerts` | Email delivery for PostHog alerts (`infra/aws/alerts`) |
| `aprovan-prd-use2-domain` | DNS for `aprovan.com` |
| `lahilo-prd-use2-web` | Static hosting for Lahilo (`infra/aws/lahilo`) |
| `lahilo-prd-use2-domain`, `docs-prd-use2-domain`, `lotus-prd-use2-domain`, `extron-prd-use2-domain` | DNS for those subdomains |

These predate the convention and keep their names while they run:

| Stack | Holds |
| ----- | ----- |
| `aprovan-glb-billing` | A monthly AWS Budgets alert for the whole organization (`infra/aws/templates/billing.yml`, `us-east-2`). It emails when forecast spend passes $50 and when actual spend passes $50, $100, $500, and $1,000. |
| `aprovan-glb-certificate` | The `aprovan.com` certificate |
| `prd-use2-box` | The shared box. Its live instance is found by the tag `box=prd-use2-box`. |
| `prd-use2-zolvery-storage`, `test-use2-zolvery-storage`, `prd-use2-zolvery-backups` | Zolvery's data, test data, and backups |
| `zolvery-players-linking` | Zolvery's sign-up trigger. Its user pool `zolvery-players` is outside any stack. |
| `laurelin-control` | Laurelin's backups and access |
| `aprovan-prd-experiments-lab` | The Lab API |
| `Lahilo-Production` | The earlier Lahilo app, kept for rollback |
