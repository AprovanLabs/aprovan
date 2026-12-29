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

## Laurelin

```bash
box/laurelin.sh start [MINUTES]   # online for 60 minutes by default, 480 at most
box/laurelin.sh status
box/laurelin.sh stop
box/laurelin.sh install [EXPERIMENTS_DIR]   # build or update, and enroll once
box/laurelin.sh remove
```

In the Laurelin console, open the node `prd-use2-box` and its **Box terminal**
tab. The node connects outward, so no port opens. The simulated desktop and
emulator beside it come from Laurelin and do nothing.

The node runs only on request. An online node polls hosted Laurelin every 1.5
seconds, which measured on another node costs roughly $4 a month in Lambda and
DynamoDB usage. It also uses about 150–300 MB of memory.

Laurelin has no shell of its own, so the terminal is a web terminal in a
headless browser inside the node's container. That container sits on the
`laurelin` network with no access to the host, Docker, or other tenants. Files
in `/work` persist. Anyone who can control this node's screens in Laurelin can
use the terminal.

`install` needs Docker and a checkout of `AprovanLabs/experiments` with
dependencies installed, plus AWS access to Laurelin's store to create a
one-time enrollment key. Only the node's own token is kept on the box.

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
  containers cannot reach it. Add no AWS credentials, and leave Lightsail VPC
  peering off.
- Containers cannot open connections to the host, to other tenants' networks,
  to instance metadata, or to private address ranges. Tenants talk only over
  public endpoints with scoped credentials.
- All tenants share one kernel and one Docker daemon. Never mount the Docker
  socket or run privileged containers. For a hard boundary, keep Laurelin's
  production control plane off this box.
