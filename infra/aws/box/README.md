# Lightsail box

One persistent Ubuntu 24.04 instance for running several containers. The live
instance is `prd-use2-box-2`, restored from a snapshot on December 30, 2026.
Scripts find it by its tag `box=prd-use2-box`. The stack in
[src/box.ts](../src/box.ts) creates a fresh box, and [setup.sh](setup.sh) is its
first-boot setup.

## Cost

| Item | Monthly |
| --- | --- |
| `small_3_0`: 2 vCPUs (20% baseline), 2 GB memory, 60 GB SSD, 3 TB transfer, public IPv4 | $12.00 |
| Static IP `prd-use2-box-ip`, free while attached | $0.00 |
| Daily automatic snapshots, seven kept, $0.05 per GB | about $0.50–1.50 |
| **Total** | **about $12.50–13.50** |

There is no NAT gateway, load balancer, or extra disk. A stopped instance is
still billed, and so is a static IP left unattached for over an hour. Transfer
beyond 3 TB costs extra.

## Create a fresh box

The box is its own CDK app, so deploying it never touches the core stacks.

```bash
pnpm turbo run build --filter '@aprovan/infra^...'
cd infra/aws
export CDK_DEFAULT_ACCOUNT=<account>
pnpm box:diff
pnpm box:deploy
```

After deploying, confirm that SSH is limited to the console:

```bash
aws lightsail get-instance-port-states --instance-name prd-use2-box
```

`box:deploy` refuses while a box restored from a snapshot exists, or when the
change would replace the live instance. Deleting the stack keeps the instance
and its billing; delete the instance itself to stop paying.

## Resize

Lightsail cannot resize an instance, rerun its launch script, rename it, or
hand a restored instance to CloudFormation. To resize:

1. Snapshot the running box and create a new instance from the snapshot with
   the new bundle, a new name, and the same tags and automatic snapshots.
2. Limit SSH on the new instance to `lightsail-connect` and open the ports the
   old one served.
3. Stop the containers on both, copy `/srv` and the Docker volumes across,
   check that they match, and start the containers on the new instance. Copy
   any host configuration or images added since the snapshot too.
4. Move the static IP and the `box` tag to the new instance, then stop the old
   one.
5. If Zolvery was on the old instance, delete that instance and the manual
   snapshot within 7 days. See [Zolvery's retention](zolvery/README.md#retention).

## Roll back the December 30 resize

The 1 GB instance `prd-use2-box` is stopped and holds the data as it was at
the move. To return to it, start it and reach it with
`BOX_NAME=prd-use2-box box/ssh.sh`. Copy current images, `/srv`, and volumes
back with the containers stopped, then run
`cd /srv/coordinator && sudo docker compose up -d` there. Attach the static IP
to it and move the `box` tag there. Its CloudFormation stack `prd-use2-box`
still exists. Delete that stack and the instance together once it is no longer
needed.

## Connect

```bash
box/ssh.sh            # interactive shell
box/ssh.sh uptime     # one command; stdin and the exit code pass through
```

The script needs the AWS CLI, `curl`, `node`, and `ssh`, with credentials that
may call `lightsail:GetInstances`, `GetInstanceAccessDetails`,
`OpenInstancePublicPorts`, and `CloseInstancePublicPorts`. It connects to the
instance tagged `box=prd-use2-box`, or to the one named in `BOX_NAME`. It opens
port 22 to your public address, connects with a short-lived certificate, and
closes the port before your session starts. Set `BOX_SSH_CIDR` (no wider than
/24) if your outbound address varies. If the script is killed while
connecting, `box/ssh.sh --reset` restores the firewall and closes every other
port.

The browser SSH client in the Lightsail console also works. Run `docker` with
`sudo`. `/var/lib/box-setup.done` appears when setup has finished, and
`/var/log/box-setup.log` has its output.

## Run containers

Tenants share port 443 through the [shared router](ROUTER.md).

Each tenant has a private directory and its own Docker network: `laurelin`,
`coordinator`, `sandbox`, `zolvery`, and `registry`. Put its Compose file in
`/srv/<tenant>` and join only that network:

```yaml
services:
  app:
    image: example/app
    restart: unless-stopped
    mem_limit: 256m
    ports: ["8080:8080"] # bound to 127.0.0.1
    networks: [tenant]
networks:
  tenant: { external: true, name: sandbox }
```

To reach an app from outside, run an outbound tunnel such as `cloudflared` in
the same network.

`setup.sh` creates tenants on a fresh box. To add one to the running box, list
it in `setup.sh` and run `box/tenant.sh apply <tenant> --yes`. Other tenants
keep running.

## Laurelin control plane

Aprovan accepts Laurelin's production control plane in the `laurelin` tenant
on the 2 GB box. Jacob confirmed that he accepts the risk that root on this
box controls Laurelin. Its deployment lives in `projects/laurelin/deploy/` of
`AprovanLabs/experiments`.

- It runs three unprivileged containers capped at 320 MB together, at the
  same CPU and out-of-memory priority as other tenants. Artifacts and job
  logs are capped at 1 GB by default and 2 GB at most.
- It keeps two access keys in root-owned files under `/srv/laurelin`. Both
  work only from the box's static IP. One can list group members in the
  Cognito pool, append to Laurelin's audit log, and publish metrics. The
  other can use only Laurelin's backup bucket. These are the keys allowed
  under the credentials rule below.
- It is reached through the box's shared router for port 443, which Aprovan
  owns, on `127.0.0.1:8443`.
- Every tenant's deploy runs as root through `box/ssh.sh`. Anyone who can
  deploy a tenant, or who holds the AWS permissions that script uses, can
  therefore read Laurelin's data and keys and change what it serves.

## Zolvery

The public game site https://zolvery.com runs in the `zolvery` tenant. Its
server and proxy are capped at 264 MB together, and a daily backup briefly
uses up to 200 MB more. One access key in a root-owned file under
`/srv/zolvery` can only add backups to Zolvery's bucket from the box's static
IP. Once its data moves to Aurora DSQL and S3, its container holds a second
key, also limited to that address, which can use only Zolvery's own cluster
and bucket. Copies of its data may last at most 30 days, which limits how long manual
snapshots and retired instances can be kept.
[zolvery/README.md](zolvery/README.md) covers setup, deploys, and backups.

## Hosted Registry

The invite-only hosted Registry service runs in the `registry` tenant at
https://registry.aprovan.com. Its server is capped at 384 MB and half a CPU, its
proxy at 64 MB, and both are stopped first when memory runs out. It holds no
AWS credentials. [registry/README.md](registry/README.md) covers deploys and
invitations.

## What fits

About 1,300 MB of the 1,905 MB visible to Linux is available while the
coordinator and the harness runner idle. A 2 GB swap file absorbs spikes but
is slow.

- A freshly started coordinator used about 200 MB and a Laurelin control plane
  about 90 MB. Long-running coordinator demos reached about 800 MB, and the
  coordinator's README asks for 2 GB.
- The coordinator fits with room for a few small services beside it. Give
  each container a memory limit.
- The harness runner in `sandbox` is capped at 512 MB and is killed first
  when memory runs out. Typical use of every tenant fits. If the runner,
  Laurelin, and Zolvery all reached their caps while the coordinator was
  busy, they would need more than the box has.
- Build images elsewhere. Sustained CPU is limited to 20%.

## Isolation

- The instance has no IAM role or credentials from this account. Lightsail
  exposes its own AWS-managed `AmazonLightsailInstanceRole` to the host, and
  containers cannot reach it. Add no AWS credentials except the two Laurelin
  keys and the Zolvery backup and storage keys described above. Leave Lightsail VPC peering off.
- Containers cannot open connections to the host, to other tenants' networks,
  to instance metadata, or to private address ranges. Tenants talk only over
  public endpoints with scoped credentials.
- All tenants share one kernel and one Docker daemon, and every tenant's
  deploy has root. Never mount the Docker socket or run privileged
  containers. A hard boundary for Laurelin's control plane would take a host
  of its own.
