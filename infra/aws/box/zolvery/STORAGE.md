# Zolvery on Aurora DSQL and S3

Zolvery can keep its database in Aurora DSQL and its files in S3. Until a
deploy moves it there, it keeps SQLite and files in the `zolvery_data` volume
and none of this affects deploys.

| File             | Purpose                                                         |
| ---------------- | --------------------------------------------------------------- |
| `storage.yml`    | Stack `prd-use2-zolvery-storage`: cluster, bucket, key, alarm.  |
| `validation.yml` | Stack `test-use2-zolvery-storage`: separate storage for tests.  |
| `storage.sh`     | Setup, keys, cleanup, and test runs.                            |
| `storage.env`    | The settings given to Zolvery. Rename them here.                |
| `dsql.mjs`       | A small DSQL and S3 client that needs only Node.                |

Run `storage.sh` from `infra/aws`. It needs the AWS CLI, `jq`, and Node 20 or
later, with credentials that can manage these stacks, IAM keys, SSM, and
connect to DSQL as admin.

## What exists

- One single-region DSQL cluster with deletion protection and AWS-owned
  encryption. The database role `zolvery` has `USAGE` and `CREATE` on the
  schema `zolvery` and nothing else.
- One private, unversioned S3 bucket with SSE-S3. It refuses plain HTTP.
  Objects never expire.
- One IAM user. Its key works only from the box's static IPv4 address and
  allows `dsql:DbConnect` on that cluster, `s3:ListBucket` on that bucket, and
  `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject` on its objects. It
  also allows the [report emails](#report-emails) and
  [removing sign-in users](#removing-sign-in-users).
- The alarm `zolvery-storage-usage`, which emails the account's billing alert
  topic when the cluster uses more than 40,000 DPU in 24 hours, about $10 a
  month. It never cuts the site off.

The container reaches both over their public endpoints, on ports 5432 and
443. There is no VPC or NAT gateway.

## Settings

`storage.env` lists every setting the host manages. `deploy.sh` fills in the
values in braces and adds them to `zolvery.env` on the box:

```
ZOLVERY_DB=dsql
ZOLVERY_DSQL_ENDPOINT=<id>.dsql.<region>.on.aws
ZOLVERY_DSQL_USER=zolvery
ZOLVERY_DSQL_SCHEMA=zolvery
ZOLVERY_STORAGE=s3
ZOLVERY_S3_BUCKET=<bucket>
ZOLVERY_S3_REGION=<region>
AWS_ACCESS_KEY_ID=<id>
AWS_SECRET_ACCESS_KEY=<secret>
```

`box/zolvery/storage.sh env` prints the current values. In local mode none of
these is set. Later deploys keep them, and `--env` files must leave them out.

## What Zolvery must provide

- `zolvery-backup create` and `restore [--yes]` keep their arguments, streams,
  and exit codes. Every archive holds a SQLite database and all files,
  whichever storage is live, so moving data either way is a restore.
- `restore` without `--yes` verifies offline.
- `zolvery-backup migrate [--yes]` brings the schema up to date. Releases
  without it exit with 2, which is how the host recognizes them. A release
  with it must not exit with 2 for `migrate`, even when it refuses.
- Every release with `migrate` accepts `restore --yes --rebuild-schema`. When
  the remote schema is newer than that release, even partway through a
  migration, it checks the whole archive, drops every table, builds its own
  schema, and fills it. Otherwise the flag changes nothing. The host passes
  it on every restore with such a release.
- A remote `restore --yes` removes the local database and files. A local one
  removes `/data/storage.json`. Both keep the record of deleted accounts in
  `/data/deletions.jsonl`.
- Tables, views, and sequences in the schema belong to the `zolvery` role.
- `deploy/compose.yml` and the `/data` volume stay as they are.

## Set up

```bash
box/zolvery/storage.sh setup --yes   # safe to repeat
box/zolvery/storage.sh status
```

The first `deploy --storage cloud` makes the access key, stores it in SSM
Parameter Store as a SecureString, and hands it to the box.

## Test

Validation has its own cluster and bucket. `storage.sh test` assumes the role
`zolvery-storage-test` for an hour and runs a command with the same settings
and permissions the server gets, plus `AWS_SESSION_TOKEN`.

```bash
box/zolvery/storage.sh test-setup --yes
box/zolvery/storage.sh test -- pnpm -C ~/zolvery test:dsql
box/zolvery/storage.sh test --schema test_1 -- pnpm -C ~/zolvery test:dsql
box/zolvery/storage.sh test-reset --yes
```

The schemas are `test_zolvery`, `test_1`, `test_2`, `test_3`, and `test_4`.
The role can't create others. A cluster holds at most 1,000 tables, so drop
tables after each test or run `test-reset`. Objects expire after two days.
Past 40,000 DPU in 24 hours, new connections and uploads are refused until
use falls back under that.

Only people and agents with AWS credentials in this account can run tests.
No CI job can reach this storage. The command still runs as you, so run code
you don't trust in a container:

```bash
box/zolvery/storage.sh test -- docker run --rm \
  -e ZOLVERY_DB -e ZOLVERY_DSQL_ENDPOINT -e ZOLVERY_DSQL_USER -e ZOLVERY_DSQL_SCHEMA \
  -e ZOLVERY_STORAGE -e ZOLVERY_S3_BUCKET -e ZOLVERY_S3_REGION \
  -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_SESSION_TOKEN IMAGE ...
```

## Move to DSQL and S3

1. Deploy a release that supports remote storage, still on local storage.
2. Rehearse with a recent archive in validation storage. Time `restore --yes`
   and `create`, and compare the two archives. Run `test-reset --yes` after,
   and delete the downloaded archive.
3. Deploy the same commit with `--storage cloud`:

   ```bash
   box/zolvery/deploy.sh deploy ~/zolvery --storage cloud --yes
   ```

   While the site is still up, the host builds the schema in DSQL, which can
   take several minutes. It runs `migrate --yes` against an empty scratch
   volume and then discards that volume. If the build fails, nothing has
   changed and rerunning the command continues it.

   The host then stops the server, saves and uploads a final backup, restores
   it into DSQL and S3, runs `migrate --yes`, and starts the server. The site
   is down meanwhile. If any step fails, the host restores that backup locally
   and starts the server as before.

   `restore` and `migrate` print their progress and have no time limit. A
   deploy or restore that involves remote storage keeps running on the box if
   the connection drops. Its output is then in `/srv/zolvery/job.*.log`.
4. Check sign-in, a move, a published game, and a profile picture, then run
   `deploy.sh backup --yes`.

Later deploys need no flag. Each one backs up, stops the server, runs
`migrate --yes`, and starts the new release. A release without remote storage
is refused.

## Return to an earlier release

If a deploy fails, the host restores the backup it took beforehand with the
previous release and its settings, then starts that release. To go back later,
deploy the earlier commit with `--restore NAME`, naming the backup uploaded
before the upgrade. The host restores before it runs `migrate --yes`.

When a newer release has changed the schema, that restore drops every table
and builds the schema again. This takes about as long as the first build of
the schema, and the site is down meanwhile.

A restore that stops halfway leaves the server stopped. Run it again to finish:
`deploy.sh restore NAME --yes` for the release now configured, or
`deploy.sh deploy CHECKOUT --restore NAME --yes` for another. Both go ahead
without a fresh backup, since the half-restored data can't be read.

The same way out covers a deploy that stops partway, such as when the box
restarts during `migrate` or a rollback fails before it changes anything. From
the moment a deploy stops the server until the host next starts one,
`/srv/zolvery/migrating` holds the name of the backup taken beforehand, and
`status` shows it. If no deploy is running and that file is there, deploy with
`--restore` and that name. Once the host starts a server the file is gone, and
a failed backup stops `deploy --restore` again.

Starting the container by hand, or removing it, voids the file for good, even
if the server has stopped again. The file records when the container last
started, and `status`, the hourly cleanup, and the next deploy or restore
delete it once that has changed. A server run some other way, such as
`docker compose run --rm`, leaves no such record, so don't run one then.

Naming a backup other than the recorded one prints a warning and goes ahead.

## Move back

To keep everything written since the move, deploy a release that supports
both:

```bash
box/zolvery/deploy.sh deploy ~/zolvery --storage local --yes
```

To return to an earlier point, or to a release from before remote storage,
name a backup. This discards what came after it, and works even when remote
storage can't be read:

```bash
box/zolvery/deploy.sh deploy ~/zolvery-old --storage local --restore NAME --yes
```

The copy left in DSQL and S3 is deleted after three days. Delete it sooner
with `box/zolvery/storage.sh clear --yes`.

If a move is interrupted, `status` says so and backups stop. Finish it with
`deploy --storage local|cloud --restore NAME --yes`.

## Backups and retention

Backups keep their schedule, upload key, bucket, and 25-day expiry. The backup
container joins the `zolvery` network and receives only the storage settings.
DSQL point-in-time recovery, AWS Backup, and S3 versioning are off, so those
archives are the only copies and deleted data leaves live storage at once.
Don't turn them on without counting their retention against the 30 days.

`create` reads the whole database in one DSQL transaction, which may last five
minutes.

## Report emails

Zolvery can email a count of new moderation reports through Amazon SES. The
server's key may send only from `no-reply@zolvery.com` to `help@aprovan.com`. <!-- pragma: allowlist secret -->
To turn this on, deploy with `--env` adding `ZOLVERY_MAIL_FROM` and
`ZOLVERY_REPORT_EMAIL` set to those two addresses.

To send elsewhere, change `ses:Recipients` in `storage.yml` and run
`storage.sh setup --yes` first. Confirm that the address receives mail, because
SES drops later mail to an address that bounced. On local storage the key is
absent, so the server starts with email off. Validation storage can't send.

## Removing sign-in users

With `COGNITO_ADMIN_DELETE=1`, set through `--env`, Zolvery removes the Cognito
users that deleted accounts left behind, such as suspended accounts deleted
after 30 days. The server's key may call `cognito-idp:ListUsers` and
`cognito-idp:AdminDeleteUser` on the `zolvery-players` pool only.

IAM can't limit those calls to particular users, so whoever holds the key on
the box can list and delete every user of that pool. Cognito keeps no copy of
deleted users. To withdraw the permission, remove the statement from
`storage.yml` and run `storage.sh setup --yes`. On local storage the key is
absent and removals wait until the data is back on remote storage. Validation
storage has no such permission.

## Rotate the key

```bash
box/zolvery/storage.sh key --yes
box/zolvery/deploy.sh deploy ~/zolvery --storage cloud --yes
box/zolvery/storage.sh retire --yes
```

On the box the key is in root-only files under `/srv/zolvery`, in the
container's environment, and in the box's daily snapshots. Anyone with root on
the box can read it and use it from there.

## Cost

DSQL costs $8 per million DPU and $0.33 per GB a month after 100,000 DPU and
1 GB free. S3 costs $0.023 per GB a month. At launch traffic expect under $2 a
month. The two alarms cost at most $0.20 together.
