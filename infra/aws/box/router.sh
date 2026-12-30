#!/usr/bin/env bash
# Shares port 443 on the box between tenants. See ROUTER.md.
#
# From a checkout:
#   box/router.sh apply [--yes]      Install or update the router from routes.conf
# On the box, as root:
#   box-router check HOST PORT [proxy]   Fails unless HOST is routed there
#   box-router healthy               Fails unless the router is carrying traffic
#   box-router status
#   box-router remove                Send all traffic straight to port 443
set -euo pipefail
ETC=/etc/box-router
RUN=/run/box-router
BIN=/usr/local/sbin/box-router
PORT=7443
UNIT=box-router
die() { echo "router: $*" >&2; exit 1; }

# Prints validated routes as "tenant host port mode".
routes() {
  awk '
    function bad(why) { printf "router: line %d: %s\n", NR, why > "/dev/stderr"; failed = 1; exit 1 }
    { sub(/#.*/, "") }
    NF == 0 { next }
    NF < 3 || NF > 4 { bad("expected TENANT HOSTNAME PORT [proxy]") }
    $1 !~ /^[a-z0-9-]+$/ { bad("bad tenant") }
    $2 != "*" && $2 !~ /^[a-z0-9-]+(\.[a-z0-9-]+)+$/ { bad("bad hostname") }
    $2 in seen { bad("hostname listed twice") }
    $3 !~ /^[0-9]+$/ || ($3 != 443 && ($3 < 1024 || $3 > 65535)) || $3 == 7443 { bad("bad port") }
    NF == 4 && $4 != "proxy" { bad("unknown option " $4) }
    $2 == "*" && $3 != 443 { bad("the * route must use 443, where traffic goes when the router stops") }
    ($3 in mode) && mode[$3] != $4 { bad("one port cannot mix proxy and plain") }
    ($3 in owner) && owner[$3] != $1 { bad("port belongs to another tenant") }
    { seen[$2] = 1; mode[$3] = $4; owner[$3] = $1; print $1, $2, $3, ($4 == "" ? "plain" : $4) }
    END { if (!failed && !("*" in seen)) { print "router: no * route" > "/dev/stderr"; exit 1 } }
  ' "$1"
}

config() {
  cat <<CONF
global
  maxconn 2000
  nbthread 1
  user haproxy
  group haproxy
defaults
  mode tcp
  timeout connect 5s
  timeout client 1h
  timeout server 1h
frontend https
  bind 0.0.0.0:$PORT
  stick-table type ip size 10k expire 1m store conn_cur,conn_rate(10s)
  tcp-request connection track-sc0 src
  tcp-request connection reject if { sc0_conn_cur gt 200 } || { sc0_conn_rate gt 300 }
  tcp-request inspect-delay 5s
  tcp-request content accept if { req_ssl_hello_type 1 }
CONF
  routes "$1" | awk '
    $2 != "*" { print "  use_backend port" $3 " if { req.ssl_sni -i " $2 " }" }
    $2 == "*" { fallback = $3 }
    !($3 in done) { done[$3] = 1; back = back "backend port" $3 "\n  server tenant 127.0.0.1:" $3 ($4 == "proxy" ? " send-proxy-v2" : "") "\n" }
    END { print "  default_backend port" fallback; printf "%s", back }'
}

rules() {
  cat <<RULES
table ip box_router
delete table ip box_router
table ip box_router {
  chain prerouting {
    type nat hook prerouting priority dstnat - 10; policy accept;
    iifname "lo" return
    iifname "docker0" return
    iifname "br-*" return
    iifname "box-*" return
    fib daddr type local tcp dport 443 redirect to :$PORT
  }
  chain input {
    type filter hook input priority filter - 20; policy accept;
    tcp dport $PORT ct status dnat accept
    tcp dport $PORT drop
  }
}
RULES
}

healthy() {
  systemctl is-active -q "$UNIT" &&
    nft list chain ip box_router prerouting >/dev/null 2>&1 &&
    [ -n "$(ss -Hltn "sport = :$PORT")" ]
}

# Leaves a mark tenants can watch.
watch() {
  if healthy; then touch "$RUN/ok"; else rm -f "$RUN/ok"; return 1; fi
}

units() {
  cat >"/etc/systemd/system/$UNIT.service" <<UNITFILE
[Unit]
Description=Share port 443 between tenants on this box
After=network-online.target docker.service
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=notify
ExecStart=/usr/sbin/haproxy -Ws -f $ETC/haproxy.cfg
ExecStartPost=/usr/sbin/nft -f $ETC/rules.nft
ExecReload=/bin/kill -USR2 \$MAINPID
ExecStopPost=-/usr/sbin/nft delete table ip box_router
Restart=always
RestartSec=2
MemoryMax=64M
OOMScoreAdjust=-500
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_SETUID CAP_SETGID CAP_KILL

[Install]
WantedBy=multi-user.target
UNITFILE
  cat >"/etc/systemd/system/$UNIT-watch.service" <<UNITFILE
[Unit]
Description=Check the shared port 443 router
[Service]
Type=oneshot
ExecStart=$BIN watch
UNITFILE
  cat >"/etc/systemd/system/$UNIT-watch.timer" <<'UNITFILE'
[Unit]
Description=Check the shared port 443 router every minute
[Timer]
OnActiveSec=5s
OnUnitActiveSec=1min
AccuracySec=5s
[Install]
WantedBy=timers.target
UNITFILE
  echo "d $RUN 0755 root root -" >/etc/tmpfiles.d/box-router.conf
  systemd-tmpfiles --create /etc/tmpfiles.d/box-router.conf
}

install_router() {
  local in=$1 changed=0
  install -d -m 755 "$ETC"
  exec 9>"$ETC/.lock"
  flock 9
  routes "$in/routes.conf" >"$in/routes"
  if ! command -v haproxy >/dev/null; then
    apt-get -o DPkg::Lock::Timeout=300 update -q >/dev/null
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -q --no-install-recommends haproxy >/dev/null
    systemctl disable --now haproxy >/dev/null 2>&1 || true
  fi
  config "$in/routes.conf" >"$in/haproxy.cfg"
  haproxy -c -q -f "$in/haproxy.cfg" || die "invalid configuration"
  rules >"$in/rules.nft"
  nft -c -f "$in/rules.nft" || die "invalid firewall rules"
  cmp -s "$in/haproxy.cfg" "$ETC/haproxy.cfg" || changed=1
  cmp -s "$in/rules.nft" "$ETC/rules.nft" || systemctl stop "$UNIT" 2>/dev/null || true
  install -m 644 "$in/haproxy.cfg" "$in/rules.nft" "$in/routes" "$ETC/"
  install -m 755 "$in/router.sh" "$BIN"
  units
  systemctl daemon-reload
  systemctl enable -q "$UNIT"
  if systemctl is-active -q "$UNIT"; then
    [ "$changed" = 0 ] || systemctl reload "$UNIT"
  else
    systemctl start "$UNIT"
  fi
  systemctl enable -q --now "$UNIT-watch.timer"
  watch || die "the router is not carrying traffic"
  echo "Port 443 is shared:"
  cat "$ETC/routes"
}

case "${1:-}" in
  apply)
    here="$(cd "$(dirname "$0")" && pwd)"
    routes "$here/routes.conf"
    if [ "${2:-}" != --yes ]; then echo "Dry run. Add --yes to apply these routes."; exit 0; fi
    tar -C "$here" -c router.sh routes.conf |
      "$here/ssh.sh" "sudo bash -c 'set -e; t=\$(mktemp -d); trap \"rm -rf \$t\" EXIT; tar -x -C \$t; bash \$t/router.sh install \$t'"
    ;;
  install) install_router "${2:?DIR}" ;;
  check)
    [ $# -ge 3 ] || die "usage: box-router check HOST PORT [proxy]"
    want="$2 $3 ${4:-plain}"
    awk -v w="$want" '$2 " " $3 " " $4 == w { f = 1 } END { exit !f }' "$ETC/routes" 2>/dev/null ||
      die "no route for $want. Add it to infra/aws/box/routes.conf in the aprovan repo and apply it"
    healthy || die "the router is not carrying traffic"
    ;;
  healthy) healthy || die "the router is not carrying traffic" ;;
  watch) watch ;;
  status)
    systemctl is-active "$UNIT" || true
    cat "$ETC/routes" 2>/dev/null || echo "no routes"
    nft list table ip box_router 2>/dev/null || echo "no redirect"
    ;;
  remove)
    systemctl disable --now "$UNIT-watch.timer" "$UNIT" 2>/dev/null || true
    nft delete table ip box_router 2>/dev/null || true
    rm -f /etc/systemd/system/"$UNIT".service /etc/systemd/system/"$UNIT"-watch.* /etc/tmpfiles.d/box-router.conf "$BIN"
    rm -rf "$ETC" "$RUN"
    systemctl daemon-reload
    echo "Port 443 is no longer shared"
    ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
