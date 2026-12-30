# Hosted Registry on the box

[packages/hosted-registry](../../../../packages/hosted-registry/README.md) runs
in the `registry` tenant at https://registry.aprovan.com.

## Deploy

From a clean checkout, with Docker, the AWS CLI, and `jq`:

```bash
infra/aws/box/registry/deploy.sh deploy         # shows what would happen
infra/aws/box/registry/deploy.sh deploy --yes
```

The first deploy adds the tenant, applies `routes.conf`, creates the DNS
record, the Cognito client `registry-registry.aprovan.com`, and the groups
`registry` and `workspace`. Later deploys keep data and settings. If a new
release fails to start, the previous one comes back.

`deploy.sh status`, `logs`, `rollback --yes`, and `stop --yes` do what they say.

## Access

Only members of the Cognito group `registry` get in. The account must already
exist in the pool.

```bash
deploy.sh invite someone@example.com --yes
deploy.sh invite someone@example.com --group workspace --yes   # shows the Workspace link
deploy.sh uninvite someone@example.com --yes
deploy.sh admin disable someone@example.com                    # ends sessions and tokens now
deploy.sh admin accounts
deploy.sh admin requests                                       # Workspace requests
```

`--admit RULE` changes the rule for this and later deploys. The `workspace`
group only decides who sees the link. Workspace admits people by its own
setting.

## OAuth apps

Register an app with the callback `https://registry.aprovan.com/connect/callback`,
then pass a file of `REGISTRY_OAUTH_<SERVICE>_CLIENT_ID=` and `_CLIENT_SECRET=`
lines with `deploy --oauth FILE --yes`. `--oauth off` removes them.

## Limits and data

The server is capped at 384 MB and half a CPU, and Caddy at 64 MB. Both run
unprivileged on a read-only filesystem and hold no AWS credentials. Caddy
listens on `127.0.0.1:10443` behind the [shared router](../ROUTER.md).

Data lives in `/srv/registry/data`, and its encryption key in the root-only
`/srv/registry/secret.env`. The box's daily snapshots are the only backup. If
the data or key is lost, people connect their services again.
