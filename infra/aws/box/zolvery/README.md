# Zolvery on the box

The `zolvery` tenant serves https://zolvery.com. `www.zolvery.com` redirects
there. The Zolvery repository supplies the server image, its `compose.yml`, and
the `zolvery-backup` command. This folder supplies what that repository leaves
to the host: the proxy and certificates, rollouts, and off-host backups.

| File          | Purpose                                                       |
| ------------- | ------------------------------------------------------------- |
| `deploy.sh`   | Every operation. Run it from `infra/aws` in a checkout.       |
| `host.sh`     | The part that runs on the box as root, from `/srv/zolvery`.   |
| `Caddyfile`   | TLS and proxying. Follows `deploy/zolvery.caddy` in Zolvery.  |
| `edge.yml`    | The Caddy container.                                          |
| `backups.yml` | Stack for the backup bucket, upload key, and expiry job.      |
| `STORAGE.md`  | Optional Aurora DSQL and S3 storage, and the files for it.    |

## Limits

- The server is capped at 200 MB and 0.5 CPU, and Caddy at 64 MB and 0.5 CPU.
  Neither swaps, and both get half the usual CPU share. A deploy refuses a
  `compose.yml` that asks for more, publishes a port, or leaves the tenant.
- A backup runs in a separate container capped at 200 MB with no network,
  unless [remote storage](STORAGE.md) is on. It is killed first if the host
  runs out of memory.

## Traffic

The [shared router](../ROUTER.md) passes `zolvery.com`, `www.zolvery.com`, and
`frames.zolvery.com` to `127.0.0.1:9443` with PROXY protocol, so Zolvery's
per-client limits see real addresses. Caddy gets its certificates with the
TLS-ALPN challenge and forwards to `zolvery:3700`. It keeps no access log.

### Frame origin

With `FRAME_ORIGIN=https://frames.zolvery.com`, game frames and their offline
cache come from that hostname. Caddy forwards it unchanged in the same site as
`zolvery.com`. On that hostname it passes only `GET` and `HEAD` requests for a
single plain name under `/f/`, such as `/f/cache` or `/f/cache.js`, and answers
404 to everything else. A release that isn't using the frame origin therefore
can't serve the unsandboxed app there.

To turn it on:

1. Add an `A` record for `frames.zolvery.com` pointing at the box's static IP,
   with no `AAAA` record.
2. Run `box/router.sh apply --yes`, `box/zolvery/deploy.sh setup --yes`, and
   `box/zolvery/deploy.sh serve --yes`.
3. Deploy Zolvery `006af68` or later with `--env` and that setting.

`deploy` refuses the setting until the hostname has a certificate, and rolls
back a release that lacks the frame cache. To turn it off, deploy with
`FRAME_ORIGIN` empty. Do that before going back to an earlier release.

## Set up and deploy

`deploy.sh` needs Docker, `jq`, and AWS credentials that can manage the stack,
IAM keys, and the bucket, besides what `box/ssh.sh` uses. Commands that change
something only describe it until you add `--yes`.

```bash
box/router.sh apply --yes
box/zolvery/deploy.sh setup --yes
box/zolvery/deploy.sh deploy ~/zolvery --env zolvery.env --yes
box/zolvery/deploy.sh backup --yes
# Point zolvery.com and frames.zolvery.com at the box with one A record each.
box/zolvery/deploy.sh serve --yes
```

Use Zolvery `main` at `1527519` or later. `setup` is safe to repeat. Run it
again after changing `Caddyfile`, `edge.yml`, or `host.sh`. `deploy` builds the checkout's commit here and uploads the image.
It runs the `host.sh` from this checkout and installs it once the deploy succeeds.
The first deploy needs `--env`, a copy of Zolvery's `deploy/zolvery.env.example`
with `ORIGIN=https://zolvery.com`. Later deploys keep those settings unless
`--env` replaces them.

A deploy saves and uploads a backup, swaps the server, and waits for
`/health`. If the new release fails, it restores that backup and the previous
release. Migrations only go forward, so to return to an earlier commit later,
deploy it with `--restore NAME`, naming the backup uploaded before the upgrade.
That discards everything since. On remote storage this can rebuild the schema.
See [STORAGE.md](STORAGE.md#return-to-an-earlier-release).

`serve` waits for DNS so that failed certificate requests don't use up Let's
Encrypt's limits. No script here changes DNS.

## AI game building

Zolvery's AI game building is off until a deploy gives it an OpenRouter key.
Storing the key changes nothing by itself.

1. Create a key at https://openrouter.ai/settings/keys and give it a credit
   limit. Other Aprovan apps may share this key and its limit.
2. Store it in SSM Parameter Store in the box's region as a SecureString in
   the Standard tier, named `/aprovan/prd/shared/openrouter-api-key`, with the default <!-- pragma: allowlist secret -->
   KMS key. This keeps the value out of shell history and the process list.
   Replace `REGION` with that region, then paste the key at the prompt:

   ```bash
   (printf 'OpenRouter key: '; read -rs K; echo; printf %s "$K" |
     aws ssm put-parameter --region REGION --type SecureString --tier Standard \
       --value file:///dev/stdin --name /aprovan/prd/shared/openrouter-api-key) # pragma: allowlist secret
   ```

3. Deploy the commit that is running, or a newer one:

   ```bash
   box/zolvery/deploy.sh deploy ~/zolvery --ai on --yes
   ```

`deploy` checks that OpenRouter accepts the key and that it has a credit
limit, then sets `OPENROUTER_API_KEY` in `zolvery.env` on the box. It never
prints the key. Other settings stay as they are, so Zolvery's default daily
budget applies unless `ZOLVERY_AI_BUDGET` is set. A `ZOLVERY_GENERATE_BUDGET`
without `ZOLVERY_GENERATE_KEY` would spend from the same key.

Later deploys keep the key, including those with `--env`, which must leave
`OPENROUTER_API_KEY` out. To replace the key, update the parameter and deploy
with `--ai on` again, and give the new key to every other app that shares it. `--ai off` removes it from the box. `status` shows
whether it is on.

The credentials that run `deploy` need `ssm:DescribeParameters` and
`ssm:GetParameter` for that parameter. On the box the key is readable by root
in `zolvery.env` and in the container's environment, and it is in the box's
daily snapshots. Zolvery's own backups leave it out. If a key leaks, revoke it
at OpenRouter.

## iPhone notifications

Zolvery sends notifications to its iPhone app through Apple's push service
(APNs) once a deploy gives it an APNs key. Storing the key changes nothing.

1. Create an APNs key in the Apple Developer account that covers both Sandbox
   and Production, and download its `.p8` file.
2. Store the key's ten-character id and the file in SSM Parameter Store in the
   box's region as SecureStrings in the Standard tier, with the default KMS
   key. The file may be stored whole or as its base64 body on one line:

   ```bash
   aws ssm put-parameter --region REGION --type SecureString --tier Standard \
     --name /aprovan/prd/zolvery/apns-key-id --value KEYID
   aws ssm put-parameter --region REGION --type SecureString --tier Standard \
     --name /aprovan/prd/zolvery/apns-private-key --value file://AuthKey_KEYID.p8
   ```
3. Deploy a release with APNs support whose settings include `APPLE_TEAM_ID`,
   given with `--env` in this deploy or an earlier one:

   ```bash
   box/zolvery/deploy.sh deploy ~/zolvery --apns on --yes
   ```

`deploy` checks that the id and key are well formed, then sets `APNS_KEY_ID`
and `APNS_PRIVATE_KEY` in `zolvery.env` on the box. It doesn't ask Apple
whether the key is valid. If Apple refuses it, `docker logs zolvery-zolvery-1`
shows `APNs answered 403`. The server connects out to `api.push.apple.com` and
`api.sandbox.push.apple.com` on port 443.

The key is kept, replaced, and removed like the AI key: later deploys keep it,
`--env` files must leave both settings out, `--apns on` replaces it, and
`--apns off` removes it. A deploy that would leave the key without
`APPLE_TEAM_ID` is refused before anything changes. The credentials that run
`deploy` need `ssm:DescribeParameters` and `ssm:GetParameter` for both
parameters. If a key leaks, revoke it in the Apple Developer account.

## Android notifications

Zolvery sends notifications to its Android app through Firebase Cloud
Messaging (FCM) once a deploy gives it a Firebase service account and the
Android app's settings. It is off by default, and storing them changes nothing.

1. In the Firebase project, generate a private key for a service account that
   may send FCM messages, and note the Android app's `mobilesdk_app_id` and
   API key from `google-services.json`. Restrict that API key to the Firebase
   Installations and FCM Registration APIs.
2. Store all three in SSM Parameter Store in the box's region as SecureStrings
   in the Standard tier, with the default KMS key. The key file goes in as one
   line of base64, about 3.2 KB of the tier's 4 KB:

   ```bash
   base64 <service-account.json | tr -d '\n' |
     aws ssm put-parameter --region REGION --type SecureString --tier Standard \
       --name /aprovan/prd/zolvery/firebase-service-account --value file:///dev/stdin
   aws ssm put-parameter --region REGION --type SecureString --tier Standard \
     --name /aprovan/prd/zolvery/firebase-android-app-id --value 1:NUMBER:android:HEX
   aws ssm put-parameter --region REGION --type SecureString --tier Standard \
     --name /aprovan/prd/zolvery/firebase-android-api-key --value APIKEY
   ```

3. Deploy a release with FCM support:

   ```bash
   box/zolvery/deploy.sh deploy ~/zolvery --fcm on --yes
   ```

`deploy` needs all three parameters. It checks them as Zolvery's server does
in `apps/server/src/notifications/fcm.ts`, then sets `FCM_SERVICE_ACCOUNT`,
`FCM_ANDROID_APP_ID`, and `FCM_ANDROID_API_KEY` together in `zolvery.env` on
the box. It doesn't ask Google whether the key is valid. If Google refuses it,
`docker logs zolvery-zolvery-1` shows `FCM credential refused with 400` or
`401`. The server connects out to `oauth2.googleapis.com` and
`fcm.googleapis.com` on port 443.

The settings are kept, replaced, and removed like the AI key: later deploys
keep them, `--env` files must leave all three out, `--fcm on` replaces them,
and `--fcm off` removes them, after which clients fall back to web push.
`status` shows whether they are on, from the first deploy after this was
added. The credentials that run `deploy` need `ssm:DescribeParameters` and
`ssm:GetParameter` for all three. If a key leaks, delete it in the Google
Cloud console. `node --test box/zolvery/fcm.test.mjs` checks this behavior
without AWS or Docker.

## Feedback webhook

Zolvery posts each new piece of player feedback to the receiver named by
`FEEDBACK_URL` in `deploy.sh` once a deploy gives it a signing secret. It is
off by default, and storing the secret changes nothing.
`apps/server/src/feedback/README.md` in the Zolvery repository describes what
is sent. Before the first time,
confirm that Zolvery's `/privacy` fits the receiver and decide how long the
receiver keeps copies, which Zolvery's deletion doesn't reach.

1. Store the secret the receiver checks signatures with, like the AI key:

   ```bash
   (printf 'Webhook secret: '; read -rs K; echo; printf %s "$K" |
     aws ssm put-parameter --region REGION --type SecureString --tier Standard \
       --value file:///dev/stdin --name /aprovan/prd/zolvery/feedback-webhook-secret) # pragma: allowlist secret
   ```

2. Deploy a release with feedback webhook support:

   ```bash
   box/zolvery/deploy.sh deploy ~/zolvery --feedback-webhook on --yes
   ```

`deploy` checks both values as `webhookConfig()` does in Zolvery's
`apps/server/src/feedback/webhook.ts`: an `https` address without credentials
and a secret that isn't empty once trimmed. It then sets
`FEEDBACK_WEBHOOK_URL` and `FEEDBACK_WEBHOOK_SECRET` together in `zolvery.env`
on the box. The secret goes in single quotes, so that Compose passes it on
unchanged. A secret with a line break or other control character, or with a
backslash at its end or before a single quote, is refused. `deploy` doesn't
contact the receiver. If the receiver refuses a delivery,
`docker logs zolvery-zolvery-1` shows `Feedback webhook answered 401` or
another status.

Only `--feedback-webhook on` looks for the parameter, so other deploys work
without it. The settings are kept, replaced, and removed like the AI key:
later deploys keep them, `--env` files must leave both out,
`--feedback-webhook on` replaces them, and `--feedback-webhook off` removes
them. To replace the secret, add `--overwrite` to the command above. The box
refuses one setting without the other. `status` shows whether the webhook is
on, from the first deploy after this was added. The credentials that run
`deploy` need `ssm:DescribeParameters` and `ssm:GetParameter` for the parameter.

The server signs each screenshot link with its storage key, which works only
from the box (see [STORAGE.md](STORAGE.md)). A receiver elsewhere gets 403 for
those links.

`node --test box/zolvery/feedback-webhook.test.mjs` checks this switch
without AWS or Docker.

## Sign in with Apple

Zolvery offers Sign in with Apple through its Cognito pool once
`apps/server/src/auth/provision.ts` in the Zolvery checkout has set it up.
`apps/server/src/auth/README.md` there has the steps. The server needs the
Sign in with Apple key to end that connection when a player deletes their
account.

1. Store the key's id and its `.p8` file like the APNs key, as
   `/aprovan/prd/zolvery/apple-signin-key-id` and
   `/aprovan/prd/zolvery/apple-signin-private-key`.
2. Deploy with `--env` adding the `COGNITO_SOCIAL_CLIENT_ID` and
   `SIGN_IN_PROVIDERS` that `provision.ts` printed, beside `APPLE_TEAM_ID`:

   ```bash
   box/zolvery/deploy.sh deploy ~/zolvery --env zolvery.env --apple-signin on --yes
   ```

`--apple-signin on` sets `APPLE_SIGNIN_CLIENT_ID`, `APPLE_SIGNIN_KEY_ID`, and
`APPLE_SIGNIN_PRIVATE_KEY` together. They are checked, kept, and replaced like
the APNs key, and `--env` files must leave all three out. The server connects
out to `appleid.apple.com` on port 443.

To stop offering it, deploy with `--env` and no `SIGN_IN_PROVIDERS`. Leave the
key on while any player has an Apple identity, so that deleting their account
still ends it. `--apple-signin off` removes the key and is refused while
`SIGN_IN_PROVIDERS` includes `apple`.

## Feature flags

Zolvery reads its [feature flags](../../../../docs/feature-flags.md) from
PostHog once a deploy gives it a key. Without one, every flag is off.

1. Create a project secret API key in PostHog labeled `zolvery-production`,
   with the **Local feature flag evaluation** preset. It starts with `phs_`.
   The public `phc_` project token doesn't work.
2. Store it like the AI key:

   ```bash
   (printf 'PostHog key: '; read -rs K; echo; printf %s "$K" |
     aws ssm put-parameter --region REGION --type SecureString --tier Standard \
       --value file:///dev/stdin --name /aprovan/prd/zolvery/posthog-secret-key) # pragma: allowlist secret
   ```

3. Deploy the commit that is running, or a newer one:

   ```bash
   box/zolvery/deploy.sh deploy ~/zolvery --flags on --yes
   ```

`deploy` checks that PostHog accepts the key, lists the `zolvery-` flags
enabled there, and sets `POSTHOG_SECRET_KEY` in `zolvery.env` on the box.
`POSTHOG_HOST` stays unset, so the server uses `us.i.posthog.com`, which it
reaches on port 443. Flags enabled in PostHog take effect within a minute.
`/moderation/settings` shows when the server last read them.

The key is kept, replaced, and removed like the AI key. `--env` files must
leave `POSTHOG_SECRET_KEY` and `POSTHOG_HOST` out. `--flags off` removes the
key, which turns every flag off. If a key leaks, delete it in PostHog.

## Voice usage reporting

With `--metrics on`, Zolvery sends PostHog one `zolvery voice usage` event
every five minutes in which voice control was used. It holds counts and
dollars across all players and nothing about any one of them. Nothing is sent
while the `zolvery-voice` flag is off.

```bash
box/zolvery/deploy.sh deploy ~/zolvery --metrics on --yes
```

`deploy` sets `POSTHOG_PROJECT_TOKEN` to the `phc_` project token in
`/aprovan/prd/alerts/posthog-token`, <!-- pragma: allowlist secret -->
which [alerts](../../alerts/README.md) share. The token is kept, replaced, and
removed like the AI key, and `--env` files must leave it out.

## Website analytics

`--analytics ask` turns on opt-in PostHog analytics, session replay, and
front-end monitoring on the website. Nothing loads in a browser until its
visitor chooses Allow. It is off by default, and `--metrics on` alone leaves
it off. Before the first time, follow the PostHog steps in
`apps/server/src/analytics/README.md` in the Zolvery repository.

```bash
box/zolvery/deploy.sh deploy ~/zolvery --analytics ask --yes
```

`deploy` sets `ZOLVERY_ANALYTICS=ask`. Browsers send with the
`POSTHOG_PROJECT_TOKEN` that `--metrics on` loads, so that must be on already
or in the same run. `--metrics off` is refused while analytics stays on. Only
`ask` is accepted. Zolvery's `notice` mode, which starts without consent, is
not offered here.

Later deploys keep the setting, and `--env` files must leave it out.
`ZOLVERY_ANALYTICS_REPLAY` in an `--env` file changes the share of sessions
recorded, which is half by default. `--analytics off` removes the setting and
keeps voice usage reporting. `status` shows whether it is on. Automated
browsers never load analytics, so check it in an ordinary one.

## Backups

The timer `zolvery-backup.timer` runs daily at 07:30 UTC. It takes a backup
with `zolvery-backup`, verifies it, and uploads it to
`s3://<bucket>/backups/`. `zolvery.env` is not included.

```bash
box/zolvery/deploy.sh status
box/zolvery/deploy.sh backups
box/zolvery/deploy.sh restore zolvery-20270101-073000.tar.gz        # verify
box/zolvery/deploy.sh restore zolvery-20270101-073000.tar.gz --yes  # replace
```

The box holds a backup access key in `/srv/zolvery/backup.curl`, readable only by
root and never given to a container. It works only from the box's static IP and
can only add new objects under `backups/`. It cannot read, overwrite, or delete
them. To replace the key, delete it in IAM and run `setup --yes`. Remote
storage adds a second key, described in [STORAGE.md](STORAGE.md).

A failed backup retries for about an hour and then shows in `status`. Nothing
sends an alert, and if backups stop for 25 days the last one in S3 expires.

## Retention

Zolvery's privacy page promises that deleted data stays in backups for at most
30 days. Change that page before lengthening anything here.

- **S3.** A Lambda function in the stack runs every 12 hours and permanently
  deletes backups older than 25 days, including old versions. AWS gives no
  deadline for lifecycle removal, so the 26-day lifecycle rule is only a
  fallback. The bucket is unversioned. `deploy.sh` refuses to restore anything
  older than 25 days.
- **On the box.** `/srv/zolvery/backups` holds at most three copies, each for
  at most 7 days. `zolvery-prune.timer` removes expired copies and leftovers of
  interrupted backups every hour, whether or not backups are running.
- **Box snapshots.** Lightsail keeps the seven newest daily snapshots of the
  whole disk. A copy on the box can therefore last about 8 days longer.

These depend on people:

- Leave `zolvery-prune.timer` enabled, even while Zolvery is stopped.
- Delete manual snapshots of the box, copies of automatic ones, and any
  instance retired by a resize within 7 days, or remove Zolvery's data from
  them first. The same goes for a box that stays stopped or has automatic
  snapshots turned off.
- Don't keep downloaded backups.

## Deleted accounts

Zolvery records each deleted account for 40 days in `deletions.jsonl` in the
`zolvery_data` volume. A restore keeps that record, and the server deletes
those accounts again when it starts. Keep backups for less than 40 days. A
restore still brings back single games deleted after the backup.

Don't deploy a commit older than `1527519`. Older releases drop the record on
restore and don't apply it.

Run the `docker` commands below as root on the box. With remote storage,
`/data/zolvery.db` doesn't exist. Take a backup instead and run the query on
`data/zolvery.db` inside the archive. Appending to `/data/deletions.jsonl`
works either way.

### Recover on an empty volume

An empty volume has no record of deletions.

1. Run `setup` if the box is new, and deploy the same or a newer commit.
2. Restore the newest backup. To go further back, restore the older backup
   after that, so the newest record carries over.
3. Find players whose Cognito user is gone. They deleted their accounts after
   the newest backup. Compare the two lists, where `POOL` is
   `COGNITO_POOL_ID` from `zolvery.env`:

   ```bash
   docker exec zolvery-zolvery-1 node -e '
   const { DatabaseSync } = require("node:sqlite");
   const db = new DatabaseSync("/data/zolvery.db", { readOnly: true });
   for (const p of db.prepare("SELECT id, subject FROM players WHERE guest IS NULL").all())
     console.log(p.id, p.subject);'

   aws cognito-idp list-users --user-pool-id POOL --output json |
     jq -r --arg p POOL '.Users[].Attributes[] | select(.Name == "sub") | "\($p):\(.Value)"'
   ```

   Make sure the Cognito listing is complete and from the right pool before
   treating anyone as deleted.
4. Stop the server, record each such player by the id in the first column, and
   start the server again. It removes them at startup.

   ```bash
   docker stop zolvery-zolvery-1
   docker run --rm -v zolvery_data:/data IMAGE node -e '
   require("fs").appendFileSync("/data/deletions.jsonl", JSON.stringify(
     { at: Date.now(), kind: "account", key: process.argv[1], value: "deleted" },
   ) + "\n", { mode: 0o600 });' PLAYER_ID
   docker start zolvery-zolvery-1
   ```

   `IMAGE` is the image `deploy.sh status` shows.

### Cognito users left behind

If Cognito fails while a player deletes their account, the Cognito user
remains and the record lists it. The file is absent when there is nothing
recorded. With `COGNITO_ADMIN_DELETE=1` the server removes these users itself
within about ten minutes; see [STORAGE.md](STORAGE.md#removing-sign-in-users).

```bash
docker exec zolvery-zolvery-1 cat /data/deletions.jsonl |
  jq -r 'select(.kind == "identity" and .value != null) | .value'
```

Each line is `POOL:SUB`. Look up that user's name, which differs from `SUB`
for users who began with Apple or Google, and remove the user:

```bash
aws cognito-idp list-users --user-pool-id POOL --filter 'sub = "SUB"' \
  --query 'Users[0].Username' --output text
aws cognito-idp admin-delete-user --user-pool-id POOL --username NAME
```

The entry stays in the record afterward. It is harmless, because that user can
no longer sign in.

## Cost

Hosting adds nothing to the box's fixed price. S3 Standard costs $0.023 per GB
a month, so twenty-five 100 MB backups cost about $0.06. Requests, uploads
from the box, and the expiry function are negligible.

The Standard SSM parameters for the AI, Apple, and Firebase keys are free. AI game building spends
up to Zolvery's daily budget at OpenRouter, $2 by default.
