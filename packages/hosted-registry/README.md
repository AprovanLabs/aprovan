# Hosted Registry

Aprovan's hosted Registry service. People sign in with their Aprovan account,
save connections to services, call those services from the catalog, and give
MCP clients scoped tokens. Each account gets its own tenant.

It combines two libraries:

- `@aprovan/session` signs people in and applies the admission rule.
- `@aprovan/registry-server/connections` stores credentials and grants and
  makes every call. `src/policy.ts` implements its `HostAdapter`.

Registry's own HTTP router is never served.

## Run locally

```bash
pnpm turbo run build --filter '@aprovan/hosted-registry^...'
pnpm --filter @aprovan/hosted-registry dev    # http://localhost:4100
pnpm --filter @aprovan/hosted-registry test
```

`dev.mjs` stands in for sign-in, GitHub, and the catalog. Set `DEV_SITE` to
the address of a local catalog build to try the two together.

The build fetches and builds Registry from the commit in
[registry/pin.json](registry/pin.json), because that version is not on npm.
`REGISTRY_SOURCE` fetches the same commit from a local clone.

## Routes

| Route | Who may call it |
| --- | --- |
| `GET /session`, `GET /connections`, `POST /tools/:namespace/:operation`, `POST /auth/logout` | This origin and the catalog's origin, with the session cookie |
| `/api/*` | This origin only, with the session cookie |
| `POST /mcp` | Holders of a token. Cookies are ignored |
| `/account`, `/account/connect?provider=&return=` | Browsers |

## Settings

| Variable | Meaning |
| --- | --- |
| `ORIGIN` | Public origin of this service |
| `SITE_URL` | Address of the catalog. Its origin may call the routes above |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | OpenID Connect provider and public client |
| `ADMIT` | `group:<name>`, `subjects:<a>,<b>`, or `anyone`. Required |
| `CREDENTIALS_CIPHER_SECRET` | Encrypts stored credentials |
| `WORKSPACE_URL`, `WORKSPACE_GROUP` | Members of the group see a link there. Others can ask for access |
| `REGISTRY_OAUTH_<SERVICE>_CLIENT_ID`, `_CLIENT_SECRET` | Optional OAuth apps. The callback is `<ORIGIN>/connect/callback` |
| `DATA_DIR`, `PORT` | Default `/data` and `4000` |

Limits are in `src/policy.ts`: 10 connections, 5 tokens lasting 90 days,
1,000 calls a day, 2 calls a second, 4 at once, 1 MB results, and 30 days of
call history. `node dist/admin.js` lists accounts and Workspace requests and
disables accounts.

[infra/aws/box/registry](../../infra/aws/box/registry/README.md) deploys it.
