# Shared router for port 443

One router on the host lets several tenants serve HTTPS on port 443. Aprovan
owns it. Tenants publish a loopback port and check that their route exists,
and they never install or change the router themselves.

## Routes

[routes.conf](routes.conf) has one line per hostname:

```
TENANT       HOSTNAME               PORT  [proxy]
coordinator  *                      443
registry     registry.aprovan.com     10443 proxy
laurelin     laurelin.aprovan.com   8443  proxy
zolvery      zolvery.com            9443  proxy
zolvery      www.zolvery.com        9443  proxy
zolvery      frames.zolvery.com     9443  proxy
```

- The router reads only the hostname in the TLS handshake and passes the
  encrypted stream to `127.0.0.1:PORT`. Each tenant keeps its own certificate
  and can use the TLS-ALPN challenge to get one.
- `*` takes every hostname not listed. It must point at 443, because traffic
  goes there directly whenever the router is stopped.
- `proxy` sends the client's address with PROXY protocol v2. Add it only when
  that tenant's server expects it. Without it, the tenant sees clients as
  coming from its Docker gateway. Workspace's Caddy does not expect it.
- Each source address may hold 200 connections and open 300 in 10 seconds.

## Apply

```bash
box/router.sh apply         # shows the routes
box/router.sh apply --yes   # installs or updates them
```

This installs HAProxy, the systemd service `box-router`, and the command
`box-router`. Applying again reloads the routes without dropping connections.

## What tenants use

```bash
sudo box-router check laurelin.aprovan.com 8443 proxy   # before deploying
sudo box-router healthy
```

A timer checks the service, its listener, and its redirect every minute and
touches `/run/box-router/ok` while all three work. The box has no AWS
credentials of its own, so a tenant that depends on the router watches that
file and raises the alarm. A file older than three minutes, or missing, means
the router is down.

`sudo box-router status` shows the routes, and `sudo box-router remove`
uninstalls the router.
