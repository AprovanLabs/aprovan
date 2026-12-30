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
| `backups.yml` | CloudFormation stack for the backup bucket and upload key.    |

## Limits

- The server is capped at 200 MB and 0.5 CPU, and Caddy at 64 MB and 0.5 CPU.
  Neither swaps, and both get half the usual CPU share. A deploy refuses a
  `compose.yml` that asks for more, publishes a port, or leaves the tenant.
- A backup runs in a separate container capped at 200 MB with no network. It
  is killed first if the host runs out of memory.

## Traffic

The [shared router](../ROUTER.md) passes `zolvery.com` and `www.zolvery.com` to
`127.0.0.1:9443` with PROXY protocol, so Zolvery's per-client limits see real
addresses. Caddy gets its certificates with the TLS-ALPN challenge and forwards
to `zolvery:3700`. It keeps no access log. `FRAME_ORIGIN` is refused until that
hostname has a route of its own.

## Set up and deploy

`deploy.sh` needs Docker, `jq`, and AWS credentials that can manage the stack,
IAM keys, and the bucket, besides what `box/ssh.sh` uses. Commands that change
something only describe it until you add `--yes`.

```bash
box/router.sh apply --yes
box/zolvery/deploy.sh setup --yes
box/zolvery/deploy.sh deploy ~/zolvery --env zolvery.env --yes
box/zolvery/deploy.sh backup --yes
# Point zolvery.com at the box's static IP with one A record and no AAAA.
box/zolvery/deploy.sh serve --yes
```

`setup` is safe to repeat. Run it again after changing `Caddyfile`, `edge.yml`,
or `host.sh`. `deploy` builds the checkout's commit here and uploads the image.
The first deploy needs `--env`, a copy of Zolvery's `deploy/zolvery.env.example`
with `ORIGIN=https://zolvery.com`. Later deploys keep those settings unless
`--env` replaces them.

A deploy saves and uploads a backup, swaps the server, and waits for
`/health`. If the new release fails, it restores that backup and the previous
release. Migrations only go forward, so to return to an earlier commit later,
deploy it with `--restore NAME`, naming the backup uploaded before the upgrade.
That discards everything since.

`serve` waits for DNS so that failed certificate requests don't use up Let's
Encrypt's limits. No script here changes DNS.

## Backups

The timer `zolvery-backup.timer` runs daily at 07:30 UTC. It takes a backup
with `zolvery-backup`, verifies it, and uploads it to
`s3://<bucket>/backups/`. S3 deletes backups after 30 days. The three newest
also stay in `/srv/zolvery/backups`. `zolvery.env` is not included.

```bash
box/zolvery/deploy.sh status
box/zolvery/deploy.sh backups
box/zolvery/deploy.sh restore zolvery-20270101-073000.tar.gz        # verify
box/zolvery/deploy.sh restore zolvery-20270101-073000.tar.gz --yes  # replace
```

The box holds one access key in `/srv/zolvery/backup.curl`, readable only by
root and never given to a container. It works only from the box's static IP and
can only add new objects under `backups/`. It cannot read, overwrite, or delete
them. To replace the key, delete it in IAM and run `setup --yes`.

A failed backup retries for about an hour and then shows in `status`. Nothing
sends an alert, and if backups stop for 30 days the last one in S3 expires.

To recover on a new box, run `setup`, deploy the same or a newer commit, and
restore the newest backup.

## Cost

Hosting adds nothing to the box's fixed price. S3 Standard costs $0.023 per GB
a month, so thirty 100 MB backups cost about $0.07. Requests and uploads from
the box are negligible.
