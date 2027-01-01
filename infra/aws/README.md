# Core infrastructure

This CDK app owns what the Aprovan sites share.

| Stack | Name | Contents |
| --- | --- | --- |
| `main` | `aprovan-prd-use2-main` | Cognito user pool, shared sign-in client, identity tables, `/aprovan/prd/env` |
| `web` | `aprovan-prd-glb-web` | CloudFront distribution and the shared web bucket |
| `ci` | `aprovan-prd-use2-ci` | Role that Registry's workflows on `main` assume |

[Naming conventions](../../docs/infrastructure.md) apply to every resource
and SSM parameter.

The shared box ([box/README.md](box/README.md)) and MFA setup
([mfa/README.md](mfa/README.md)), alerts ([alerts/README.md](alerts/README.md)),
and Lahilo hosting ([lahilo/README.md](lahilo/README.md))
are managed separately.

## Deploy

```bash
pnpm turbo run build --filter '@aprovan/infra^...'
cd infra/aws
export CDK_DEFAULT_ACCOUNT=<account>
pnpm diff web     # main, web, or ci
pnpm run deploy web
```

`diff` compares templates and creates nothing in AWS. `run deploy` changes one
stack and asks before applying. Both refuse when the stack doesn't exist.

## Before you change a stack

- Every stack has termination protection. The user pool, tables, and bucket
  are retained if their stack is deleted.
- Other apps add clients to the user pool and may edit the shared client or
  CloudFront directly. `diff` compares against the last deployed template, so
  check the live settings too.
- The Lab and hosted Laurelin depend on the `lab`, `lab/*`, and `api/lab/*`
  routes and on the `/lab` sign-in addresses. The Lab origin comes from
  `/aprovan/prd/lab/function-url` in `us-east-1`. Every Lab publish rewrites those routes with
  `configure-cloudfront-lab-gate.sh` in the experiments repo, so change both
  together.
- `ci` names the distribution by id. Update it if the distribution is ever
  replaced.
- After a deploy, check the homepage, `/lab/`, and `/api/lab/`.

## Sign-in pages

[login/README.md](login/README.md) covers the look of the sign-in pages.

## Retired Chat app

`legacy-chat/sw.js` is served at `/chat/sw.js` and `/workspace/sw.js`. It
removes the old app's service worker from any browser that still has one.
`legacy-chat/retire-service-worker.sh` publishes it.
