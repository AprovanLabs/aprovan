#!/usr/bin/env bash
# Adds a tenant to a running box: its private directory, its Docker network,
# and the firewall rule that lets its containers reach each other.
#   box/tenant.sh apply NAME [--yes]
# NAME must be one of the tenants in setup.sh. Other tenants, Docker, and the
# firewall service keep running.
set -euo pipefail
die() { echo "tenant: $*" >&2; exit 1; }

install_tenant() {
  local name=$1 file=/etc/box-firewall.nft bridge="box-$1" rule anchor handle have
  rule="iifname \"$bridge\" oifname \"$bridge\" accept"
  anchor='iifname "box-*" oifname @bridges drop'

  # Persist the rule first. Docker requires box-firewall.service, so
  # restarting that service would restart Docker. Insert the one rule instead.
  grep -qF "$anchor" "$file" || die "$file has an unexpected layout"
  if ! grep -qF "$rule" "$file"; then
    awk -v r="$rule" -v a="$anchor" 'index($0, a) { print "    " r } { print }' "$file" >"$file.new"
    nft -c -f "$file.new" || { rm -f "$file.new"; die "invalid firewall rules"; }
    chmod --reference="$file" "$file.new"
    mv "$file.new" "$file"
  fi
  if ! nft list chain inet box forward | grep -qF "$rule"; then
    handle="$(nft -a list chain inet box forward | awk -v a="$anchor" 'index($0, a) { print $NF }')"
    [[ "$handle" =~ ^[0-9]+$ ]] || die "the live firewall has an unexpected layout"
    nft insert rule inet box forward position "$handle" "$rule"
  fi

  install -d -m 700 "/srv/$name"
  if have="$(docker network inspect "$name" --format '{{index .Options "com.docker.network.bridge.name"}}' 2>/dev/null)"; then
    [ "$have" = "$bridge" ] || die "a network named $name exists outside the box firewall"
  else
    docker network create -o "com.docker.network.bridge.name=$bridge" \
      -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 "$name" >/dev/null
  fi
  echo "Tenant $name is ready in /srv/$name on network $name"
}

case "${1:-}" in
  apply)
    name="${2:-}"
    here="$(cd "$(dirname "$0")" && pwd)"
    known="$(sed -n 's/^for zone in \(.*\); do$/\1/p' "$here/setup.sh" | tr ' ' '\n')"
    if ! [[ "$name" =~ ^[a-z0-9-]+$ ]] || ! grep -qxF "$name" <<<"$known"; then
      die "add the tenant to setup.sh first"
    fi
    if [ "${3:-}" != --yes ]; then
      echo "Would add /srv/$name and the network $name. Dry run. Add --yes to apply."
      exit 0
    fi
    "$here/ssh.sh" "sudo bash -s -- install $name" <"$here/tenant.sh"
    ;;
  install) [[ "${2:-}" =~ ^[a-z0-9-]+$ ]] || die "bad tenant"; install_tenant "$2" ;;
  *) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
