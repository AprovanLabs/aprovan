# Lightsail box

One persistent Ubuntu 24.04 instance for running several containers. The stack
is [src/box.ts](../src/box.ts) and the first-boot setup is [setup.sh](setup.sh).

## Cost

| Item | Monthly |
| --- | --- |
| `micro_3_0`: 2 vCPUs (10% baseline), 1 GB memory, 40 GB SSD, 2 TB transfer, public IPv4 | $7.00 |
| Daily automatic snapshots, seven kept, $0.05 per GB | about $0.25–1.00 |
| **Total** | **about $7.25–8.00** |

There is no NAT gateway, load balancer, extra disk, or static IP. A stopped
instance is still billed. Transfer beyond 2 TB costs extra. The 2 GB plan is
$12, or $10 with IPv6 only.

## Deploy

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

Lightsail cannot resize an instance or rerun its launch script in place.
Deleting the stack keeps the instance and its billing; delete the instance
itself to stop paying.

## Connect

```bash
box/ssh.sh            # interactive shell
box/ssh.sh uptime     # one command; stdin and the exit code pass through
```

The script needs the AWS CLI, `curl`, `node`, and `ssh`, with credentials that
may call `lightsail:GetInstanceAccessDetails`, `OpenInstancePublicPorts`, and
`CloseInstancePublicPorts`. It opens port 22 to your public address, connects
with a short-lived certificate, and closes the port before your session starts.
Set `BOX_SSH_CIDR` (no wider than /24) if your outbound address varies. If the
script is killed while connecting, `box/ssh.sh --reset` restores the firewall.

The browser SSH client in the Lightsail console also works. Run `docker` with
`sudo`. `/var/lib/box-setup.done` appears when setup has finished, and
`/var/log/box-setup.log` has its output.

## Run containers

Each tenant has a private directory and its own Docker network: `laurelin`,
`coordinator`, and `sandbox`. Put its Compose file in `/srv/<tenant>` and join
only that network:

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

## What fits

After a fresh boot, about 550 MB of the 909 MB visible to Linux is available. A 2 GB swap
file absorbs spikes but is slow.

- A freshly started coordinator used about 200 MB and a Laurelin control plane
  about 90 MB. Long-running coordinator demos reached about 800 MB, and the
  coordinator's README asks for 2 GB.
- Expect the coordinator alone with a light workload, or a handful of small
  services. Running the coordinator, its adapter, and Laurelin together under
  real load will swap heavily.
- Build images elsewhere. Sustained CPU is limited to 10%.

## Isolation

- The instance has no IAM role or credentials from this account. Lightsail
  exposes its own AWS-managed `AmazonLightsailInstanceRole` to the host, and
  containers cannot reach it. Add no AWS credentials except the two Laurelin
  keys described above. Leave Lightsail VPC peering off.
- Containers cannot open connections to the host, to other tenants' networks,
  to instance metadata, or to private address ranges. Tenants talk only over
  public endpoints with scoped credentials.
- All tenants share one kernel and one Docker daemon, and every tenant's
  deploy has root. Never mount the Docker socket or run privileged
  containers. A hard boundary for Laurelin's control plane would take a host
  of its own.
