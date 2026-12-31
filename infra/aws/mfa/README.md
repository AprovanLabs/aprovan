# Optional MFA and the Laurelin sign-in client

`mfa.mjs` lets people add an authenticator app to their existing Aprovan
account and gives Laurelin its own client in the shared Cognito user pool.
Laurelin then admits only administrators whose sign-in used a password and an
authenticator code. People without an authenticator keep signing in to other
apps with a password.

The script needs Node 20 or later, a current AWS CLI v2, and credentials that
can administer the user pool in `us-east-2`, read `/aprovan/prd/env`, and read
and create `/aprovan/prd/laurelin/cognito-client-id` and
`/aprovan/prd/laurelin/cognito-setup-client-id`.

## Before you start

- **Open client registration.** The old gateway's role can create, change, and
  delete clients in this pool. Its unauthenticated
  `POST https://aprovan.com/api/gateway/oauth/register`
  (`server/workspace/src/routes/oauth.ts`) accepts any client name, callback,
  and scope, including `aws.cognito.signin.user.admin`, which lets a token
  change MFA settings. Before going on, take away the gateway role's
  permission to create, update, and delete Cognito clients, either by removing
  it or with an inline deny policy on the role. Then delete any clients it
  created. `GATEWAY_DISABLE_DCR=1` is not enough, because the role keeps those
  permissions.
- **Rehearse.** The write operations here have not been run against AWS. Try
  them in a throwaway pool, as described under [Rehearse](#rehearse).
- **The shared client.** The older Laurelin deployment inside the Lab accepts
  tokens from `aprovan-prd-use2-public-client` without MFA for as long as it
  keeps running.

## Set up

```bash
node infra/aws/mfa/mfa.mjs setup        # shows what would change
node infra/aws/mfa/mfa.mjs setup --yes  # applies it and prints the client id
node infra/aws/mfa/mfa.mjs enroll you@example.com
```

`setup` is safe to rerun. It:

1. Makes authenticator-app (TOTP) MFA optional in the pool.
2. Creates the `laurelin` client and records its id in the SSM parameter
   `/aprovan/prd/laurelin/cognito-client-id`, where Laurelin's deploy script
   finds it.
   Its only callback is `https://laurelin.aprovan.com/auth/callback`, its only
   sign-out address is `https://laurelin.aprovan.com/auth/signed-out`, and its
   tokens last one hour. It cannot request `aws.cognito.signin.user.admin`, so
   its tokens cannot change MFA settings. `projects/laurelin/deploy/deploy.sh`
   in the experiments repo runs Laurelin in Docker on the shared box and
   creates the DNS record for that hostname.
3. Gives each known client the default sign-in style.
4. Switches the `aprovan` sign-in domain from the classic hosted UI to managed
   login. The classic UI reports every sign-in as password only, so Laurelin
   could not tell that MFA was used.

`setup` recognizes clients only by id: the shared client, the two Aprovan
Workspace clients listed in `mfa.mjs`, and the recorded Laurelin client. It
names every other client and leaves it alone. Such a client has no sign-in page
after the switch. To include one you trust, pass `--client ID` or add it to the
list.

`enroll` asks for the person's password and a code from their app. It signs in
through a temporary client that only AWS credentials can use, and deletes that
client afterward. Install `qrencode` to get a QR code. The person needs to have
signed in to Aprovan at least once.

## Invitations from Laurelin

```bash
node infra/aws/mfa/mfa.mjs invites        # shows what would change
node infra/aws/mfa/mfa.mjs invites --yes  # applies it
```

`invites` creates the `laurelin-setup` client and records its id in
`/aprovan/prd/laurelin/cognito-setup-client-id`. From Laurelin's next deploy,
an administrator can invite another member of the `admin` group, who then sets
up an authenticator on Laurelin's website. `enroll` remains for the first
administrator and as a fallback.

Cognito registers an authenticator only for a token with the
`aws.cognito.signin.user.admin` scope, so this client has that scope. It has a
secret, which Laurelin's deploy script copies to the box, and it allows no
direct sign-in through the API. Its only callback is
`https://laurelin.aprovan.com/auth/setup/callback`, its tokens last 15 minutes,
and Laurelin's server never passes them to the browser. The `laurelin` client
used for ordinary sign-in is unchanged.

To turn invitations off, delete that parameter and the client, and redeploy
Laurelin. Invited administrators then lose access.

## What changes for everyone

- Every Aprovan app shows Cognito's newer sign-in pages. The switch can take up
  to four minutes, and people have to sign in again.
- Someone with an authenticator enters a code whenever they sign in to any
  Aprovan app. Scripts that sign in with only a password stop working for that
  account.
- The Lab's `lab-oauth-login-playwright.mjs` looks for fields of the classic
  page and needs updating.
- Any client created later needs a style before its sign-in page works. Moving
  Aprovan Workspace to a new domain creates one. Run `setup --client ID --yes`
  afterward unless its deploy script already styles new clients.

## Rehearse

Create a throwaway Essentials pool with email sign-in, a prefix domain on the
classic hosted UI, one client, and one confirmed user in an `admin` group. Set
`REHEARSAL_PASSWORD` first.

```bash
export AWS_REGION=us-east-2
POOL=$(aws cognito-idp create-user-pool --pool-name mfa-rehearsal \
  --user-pool-tier ESSENTIALS --username-attributes email \
  --admin-create-user-config AllowAdminCreateUserOnly=true \
  --query UserPool.Id --output text)
DOMAIN="mfa-rehearsal-$RANDOM$RANDOM"
aws cognito-idp create-user-pool-domain --user-pool-id "$POOL" \
  --domain "$DOMAIN" --managed-login-version 1
OTHER=$(aws cognito-idp create-user-pool-client --user-pool-id "$POOL" \
  --client-name other --supported-identity-providers COGNITO \
  --allowed-o-auth-flows-user-pool-client --allowed-o-auth-flows code \
  --allowed-o-auth-scopes openid email \
  --callback-urls http://localhost:3000/auth/callback \
  --query UserPoolClient.ClientId --output text)
aws cognito-idp create-group --user-pool-id "$POOL" --group-name admin
aws cognito-idp admin-create-user --user-pool-id "$POOL" \
  --username you@example.com --message-action SUPPRESS \
  --user-attributes Name=email,Value=you@example.com Name=email_verified,Value=true
aws cognito-idp admin-set-user-password --user-pool-id "$POOL" \
  --username you@example.com --password "$REHEARSAL_PASSWORD" --permanent
aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL" \
  --username you@example.com --group-name admin
```

Keep the name `mfa-rehearsal`, the only one `--rehearse` accepts. Then run
each command with `--rehearse "$POOL"`. The recorded client id goes
under `/aprovan/rehearsal/`.

```bash
mfa() { node infra/aws/mfa/mfa.mjs "$@" --rehearse "$POOL" --origin http://localhost:3000; }
mfa setup --client "$OTHER" --yes
mfa setup --client "$OTHER" --yes   # should report nothing to change
mfa invites --yes
mfa enroll you@example.com
```

Sign in through the new client, exchange the code, and check that the access
token's `amr` claim holds `pwd`, `otp`, and `mfa`. Then finish and clean up:

```bash
mfa reset you@example.com --yes
mfa rollback --yes
aws cognito-idp delete-user-pool-domain --user-pool-id "$POOL" --domain "$DOMAIN"
aws cognito-idp delete-user-pool --user-pool-id "$POOL"
aws ssm delete-parameter --name "/aprovan/rehearsal/$POOL/laurelin-client-id"
aws ssm delete-parameter --name "/aprovan/rehearsal/$POOL/laurelin-setup-client-id"
```

## Recover

```bash
node infra/aws/mfa/mfa.mjs reset you@example.com --yes  # lost authenticator
node infra/aws/mfa/mfa.mjs rollback --yes               # classic pages again
```

`reset` removes the authenticator and signs the person out. For an invited
administrator, remove them in Laurelin first and invite them again afterward.
Otherwise run `enroll` right after. `rollback` leaves MFA settings and clients in place. No administrator
can sign in to Laurelin at `laurelin.aprovan.com` until `setup --yes` runs
again.

## Limits

- Until someone enrolls, anyone with their password can enroll an
  authenticator through another client in the pool. Laurelin admits only
  people on its allowlist or approved through an invitation, so that alone
  gives no access to Laurelin.
- Other clients in the pool allow direct password sign-in through the API.
  Tokens from that path can replace or disable MFA, but getting one for an
  enrolled account already takes a valid code.

## The core stack

`src/stacks/main.ts` declares the same admin-only sign-up, optional MFA, and
managed login. It leaves alone the clients and sign-in styles that this script
and other apps create. After `rollback`, set `managedLoginVersion` there to
match before the next deploy of that stack. See [../README.md](../README.md).

## Test

```bash
node --test infra/aws/mfa/mfa.test.mjs
```
