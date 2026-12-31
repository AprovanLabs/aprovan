# Google sign-in

`google.mjs` lets chosen accounts in the shared Cognito user pool sign in to
Laurelin and Aprovan Workspace with Google. Password sign-in keeps working.

Google never creates an account here. A pre sign-up trigger
(`trigger/index.mjs`, deployed with the `main` stack) links a Google account to
the existing account with the same verified email, and only if an operator
allowed that account. Everyone else is refused. Linked accounts keep their id
and groups, so each app's own access rules apply unchanged.

Cognito asks for no authenticator code when someone signs in with Google. The
Google account's own two-step verification is the protection.

## Set up

The script needs Node 20 or later, AWS CLI v2, and credentials that can
administer the pool and read `/aprovan/prd/env` and
`/aprovan/prd/laurelin/cognito-client-id`. Commands only show what they would
do until given `--yes`.

1. Deploy the trigger. `diff` should show only the new function, its role,
   policy, permission, and log group, and the pool's `LambdaConfig`.

   ```bash
   cd infra/aws
   ./core.sh diff main
   ./core.sh deploy main
   ```

2. In Google Cloud, create an OAuth client of type **Web application** with
   the redirect URI
   `https://aprovan.auth.us-east-2.amazoncognito.com/oauth2/idpresponse` and
   only the `openid` and `email` scopes. Download its JSON file.

3. Wait a minute for the trigger to take effect, then add Google and allow an
   account.

   ```bash
   node infra/aws/google/google.mjs setup --google client.json --yes
   node infra/aws/google/google.mjs allow you@example.com --yes
   node infra/aws/google/google.mjs status
   ```

4. Redeploy Laurelin so that it accepts Google sign-in. Workspace needs no
   deploy.

`setup` offers Google on the Laurelin and Workspace clients. The shared client
used by the homepage and the Lab, and Registry's client, stay password only.
`--client ID` adds another client, unless that client can change accounts,
as one for setting up MFA can. The Google secret is kept only in Cognito.
To rotate it, run `setup --google NEW_FILE --yes`.

The link is made at the first Google sign-in. If Cognito answers that attempt
with "Already found an entry for username", sign in once more.

## Take away

```bash
node infra/aws/google/google.mjs revoke you@example.com --yes  # one account
node infra/aws/google/google.mjs off --yes                     # every app
```

`revoke` unlinks the Google account and signs the person out of Cognito. `off`
keeps the provider and the links, and `setup --yes` turns Google back on.
Workspace sessions that already exist last until they expire.

## Limits

- Linking trusts Google's word that the email is verified. That is strongest
  for Gmail and Google Workspace addresses. Check other addresses before
  allowing them.
- Each Google sign-in copies the Google account's email onto the linked
  account.
- Laurelin accepts Google only for people on its fixed allowlist who are also
  listed for Google. Administrators it admits by invitation keep using a
  password and an authenticator code. A Google sign-in doesn't count as the
  password-only sign-in that withdraws an invited administrator's approval.
- `mfa.mjs rollback` stops password sign-in to Laurelin. The classic pages
  still report Google sign-ins as federated, so Google sign-in may keep
  working. Run `off --yes` first to be sure it stops.
- Keep the trigger deployed while Google is offered. Without it, any Google
  account could create a user in the pool.

## Test

```bash
node --test infra/aws/google/google.test.mjs
```
