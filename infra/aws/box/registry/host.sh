#!/usr/bin/env bash
# Runs hosted Registry on the box, as root, from /srv/registry.
# deploy.sh calls it.
set -euo pipefail
umask 077
cd /srv/registry
die() { echo "registry: $*" >&2; exit 1; }
app() { docker compose -f compose.yml "$@"; }
current() { sed -n 's/^REGISTRY_IMAGE=//p' .env 2>/dev/null || true; }
lock() { exec 8>.lock; flock -w 300 8 || die "another deploy is running"; }
FILES="compose.yml Caddyfile .env registry.env oauth.env"

case "${1:-}" in
  deploy)
    in=$2 new=$3
    lock
    box-router check registry.aprovan.com 10443 proxy
    docker image inspect "$new" >/dev/null || die "$new is not loaded"
    install -d -m 700 -o 2301 -g 2301 data caddy
    # Made once. Replacing it would make every stored credential unreadable.
    [ -s secret.env ] || echo "CREDENTIALS_CIPHER_SECRET=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" >secret.env
    touch oauth.env
    chmod 644 "$in/Caddyfile"
    docker run --rm --network none -v "$in/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine \
      caddy adapt --config /etc/caddy/Caddyfile >/dev/null 2>"$in/err" || { cat "$in/err" >&2; die "invalid Caddyfile"; }

    old="$(current)"
    rm -rf previous && install -d -m 700 previous
    for f in $FILES; do [ ! -f "$f" ] || cp -p "$f" previous/; done
    install -m 644 "$in/compose.yml" compose.yml
    install -m 644 "$in/Caddyfile" Caddyfile
    install -m 700 "$in/host.sh" host.sh
    install -m 600 "$in/registry.env" registry.env
    [ ! -f "$in/oauth.env" ] || install -m 600 "$in/oauth.env" oauth.env
    echo "REGISTRY_IMAGE=$new" >.env

    if app up -d --force-recreate --wait --wait-timeout 120; then
      docker images hosted-registry --format '{{.Repository}}:{{.Tag}}' | grep -vxF -e "$new" -e "${old:-$new}" |
        xargs -r docker rmi >/dev/null 2>&1 || true
      echo "Running $new"
      exit 0
    fi
    app logs --no-color --tail 30 >&2 || true
    app stop || true
    [ -n "$old" ] || die "$new failed to start"
    for f in $FILES; do cp -p "previous/$f" "$f"; done
    app up -d --force-recreate --wait --wait-timeout 120 || die "$new failed and $old did not start again"
    die "$new failed. $old is running again"
    ;;
  rollback)
    lock
    [ -f previous/.env ] || die "there is no earlier release"
    for f in $FILES; do cp -p "previous/$f" "$f"; done
    app up -d --force-recreate --wait --wait-timeout 120
    echo "Running $(current)"
    ;;
  status)
    echo "Image: $(current)"
    grep '^ADMIT=' registry.env || true
    docker ps -a --filter name=^registry- --format '{{.Names}} {{.Status}}'
    docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' registry-registry-1 registry-caddy-1 2>/dev/null || true
    ;;
  logs) app logs --no-color --tail 100 ;;
  stop) lock; app stop ;;
  admin) shift; app exec -T registry node --no-warnings dist/admin.js "$@" ;;
  *) die "unknown command" ;;
esac
