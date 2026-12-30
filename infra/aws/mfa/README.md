# Optional MFA and the Laurelin sign-in client

`mfa.mjs` lets people add an authenticator app to their existing Aprovan
account and gives Laurelin its own client in the shared Cognito user pool.
Laurelin then admits only administrators whose sign-in used a password and an
authenticator code. People without an authenticator keep signing in to other
apps with a password.

The script needs Node 20 or later, a current AWS CLI v2, and credentials that
can read `/aprovan/prd/env` and administer the user pool in `us-east-2`.

## Set up

```bash
node infra/aws/mfa/mfa.mjs setup        # shows what would change
node infra/aws/mfa/mfa.mjs setup --yes  # applies it and prints the client id
node infra/aws/mfa/mfa.mjs enroll you@example.com
```

`setup` is safe to rerun. It:

1. Makes authenticator-app (TOTP) MFA optional in the pool.
2. Creates the `laurelin` client. Its only callback is
   `https://laurelin.aprovan.com/auth/callback`, its only sign-out address is
   `https://laurelin.aprovan.com/auth/signed-out`, and its tokens last one
   hour. It cannot request `aws.cognito.signin.user.admin`, so its tokens
   cannot change MFA settings.
3. Gives every existing client the default sign-in style.
4. Switches the `aprovan` sign-in domain from the classic hosted UI to managed
   login. The classic UI reports every sign-in as password only, so Laurelin
   could not tell that MFA was used.

`enroll` asks for the person's password and a code from their app. It signs in
through a temporary client that only AWS credentials can use, and deletes that
client afterward. Install `qrencode` to get a QR code. The person needs to have
signed in to Aprovan at least once.

## What changes for everyone

- Every Aprovan app shows Cognito's newer sign-in pages. The switch can take up
  to four minutes, and people have to sign in again.
- Someone with an authenticator enters a code whenever they sign in to any
  Aprovan app. Scripts that sign in with only a password stop working for that
  account.
- The Lab's `lab-oauth-login-playwright.mjs` looks for fields of the classic
  page and needs updating.
- Any client created later needs a style before its sign-in page works. Rerun
  `setup --yes` after creating one. This includes a coordinator deploy to a new
  domain and the gateway's dynamic client registration in
  `server/workspace/src/routes/oauth.ts`. No role in the account can create
  clients for that route today. That
  route also accepts any requested scope, so limit its scopes before deploying
  it.

## Recover

```bash
node infra/aws/mfa/mfa.mjs reset you@example.com --yes  # lost authenticator
node infra/aws/mfa/mfa.mjs rollback --yes               # classic pages again
```

`reset` removes the authenticator and signs the person out. Run `enroll` right
after. `rollback` leaves MFA settings and clients in place, and Laurelin
refuses every sign-in until `setup --yes` runs again.

## Limits

- Until an administrator enrolls, anyone with their password can enroll an
  authenticator through another client in the pool. Enroll each administrator
  promptly.
- Other clients in the pool allow direct password sign-in through the API.
  Tokens from that path can replace or disable MFA, but getting one for an
  enrolled account already takes a valid code.

## Why a script

The core CDK stack in `src/stacks/main.ts` is not in step with the live pool.
Its deployed template allows self sign-up while the live pool is admin-only,
and neither the template nor the source has the `/lab` callback and sign-out
addresses. This script changes only the settings above. Before the core stack
is deployed again, carry over optional TOTP MFA, managed login, admin-only
sign-up, and the `/lab` addresses, or that deploy can undo them.

## Test

```bash
node --test infra/aws/mfa/mfa.test.mjs
```
