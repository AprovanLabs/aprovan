#!/bin/bash
# Prepares the Lightsail box for containers. Runs once, as root, on first boot.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
exec >>/var/log/box-setup.log 2>&1

# Give the kernel room to swap when memory runs short.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi
echo 'vm.swappiness=10' >/etc/sysctl.d/90-box.conf
sysctl -q -p /etc/sysctl.d/90-box.conf

mkdir -p /etc/systemd/journald.conf.d /etc/docker /etc/ssh/sshd_config.d
printf '[Journal]\nSystemMaxUse=200M\n' >/etc/systemd/journald.conf.d/box.conf

cat >/etc/ssh/sshd_config.d/00-box.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF

# Containers reach the internet only. They cannot open connections to the
# host, to another bridge, to instance metadata, or to private networks.
cat >/etc/box-firewall.nft <<'EOF'
table inet box
delete table inet box
table inet box {
  set bridges { type ifname; flags interval; elements = { "docker0", "br-*", "box-*" } }
  set private4 {
    type ipv4_addr; flags interval
    elements = { 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16 }
  }
  chain input {
    type filter hook input priority filter - 10; policy accept;
    ct state established,related accept
    iifname @bridges drop
  }
  chain forward {
    type filter hook forward priority filter - 10; policy accept;
    ct state established,related accept
    iifname "box-laurelin" oifname "box-laurelin" accept
    iifname "box-coordinator" oifname "box-coordinator" accept
    iifname "box-sandbox" oifname "box-sandbox" accept
    iifname "box-zolvery" oifname "box-zolvery" accept
    iifname "box-registry" oifname "box-registry" accept
    iifname "box-*" oifname @bridges drop
    iifname @bridges oifname "box-*" drop
    iifname "br-*" oifname "br-*" accept
    iifname @bridges ip daddr @private4 drop
    iifname @bridges meta nfproto ipv6 drop
  }
}
EOF

cat >/etc/systemd/system/box-firewall.service <<'EOF'
[Unit]
Description=Container network isolation
Before=docker.service
After=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/box-firewall.nft

[Install]
WantedBy=multi-user.target
EOF
mkdir -p /etc/systemd/system/docker.service.d
printf '[Unit]\nRequires=box-firewall.service\nAfter=box-firewall.service\n' \
  >/etc/systemd/system/docker.service.d/box.conf

cat >/etc/docker/daemon.json <<'EOF'
{
  "log-driver": "local",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "live-restore": true,
  "no-new-privileges": true,
  "icc": false,
  "ip": "127.0.0.1",
  "ipv6": false
}
EOF

apt-get -o DPkg::Lock::Timeout=600 update
apt-get -o DPkg::Lock::Timeout=600 install -y --no-install-recommends \
  nftables docker.io docker-compose-v2 unattended-upgrades
systemctl daemon-reload
systemctl enable --now box-firewall docker unattended-upgrades
systemctl restart docker
systemctl try-reload-or-restart ssh || true

# One network and one private directory per tenant. Each Compose project
# joins only its own network.
for zone in laurelin coordinator sandbox zolvery registry; do
  install -d -m 700 "/srv/$zone"
  docker network inspect "$zone" >/dev/null 2>&1 ||
    docker network create -o "com.docker.network.bridge.name=box-$zone" \
      -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 "$zone"
done

touch /var/lib/box-setup.done
