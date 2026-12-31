#!/usr/bin/env bash
# Runs Zolvery on the box, as root, from /srv/zolvery. deploy.sh calls it.
set -euo pipefail
umask 077
export LC_ALL=C
HOME_DIR=/srv/zolvery
UNIT=zolvery-backup
DOMAIN=zolvery.com
PORT=9443
KEEP=3
# The box's daily snapshots hold on-box copies for about 8 more days, so this
# stays well under the 30 days Zolvery promises.
KEEP_DAYS=7
TOOL=zolvery-backup-run
die() { echo "zolvery: $*" >&2; exit 1; }
cd "$HOME_DIR"

app() { docker compose -f compose.yml "$@"; }
edge() { docker compose -f edge.yml "$@"; }
setting() { [ ! -f "$1" ] || sed -n "s/^$2=//p" "$1" | tail -n 1; }
image() { setting .env ZOLVERY_IMAGE; }
lock() { exec 8>.lock; flock -w 600 8 || die "another Zolvery operation is running"; }

# The backup command in a container of its own, with no network.
tool() {
  local img=$1; shift
  docker rm -f "$TOOL" >/dev/null 2>&1 || true
  docker run --rm -i --name "$TOOL" --pull never --network none --init --read-only \
    --tmpfs /tmp:size=16m,noexec,nosuid,nodev --cap-drop ALL \
    --security-opt no-new-privileges:true --pids-limit 128 \
    --memory 200m --memory-swap 200m --cpus 0.5 --cpu-shares 512 \
    --oom-score-adj 500 -v zolvery_data:/data "$img" zolvery-backup "$@"
}

# Saves and verifies a backup. Prints its path.
save() {
  local f
  install -d -m 700 backups
  f="backups/zolvery-$(date -u +%Y%m%d-%H%M%S).tar.gz"
  while [ -e "$f" ]; do sleep 1; f="backups/zolvery-$(date -u +%Y%m%d-%H%M%S).tar.gz"; done
  if tool "$1" create </dev/null >"$f.part" && tool "$1" restore <"$f.part"; then
    mv "$f.part" "$f"
    echo "$f"
  else
    rm -f "$f.part"
    return 1
  fi
}

# Removes on-box copies. Call with the lock held and no backup in progress.
prune() {
  local cutoff f stamp born vol work
  cutoff=$(($(date +%s) - KEEP_DAYS * 86400))
  if [ -d backups ]; then
    while IFS= read -r -d '' f; do
      born="$(stat -c %Y "$f")"
      if [[ "$f" =~ ^backups/zolvery-([0-9]{8})-([0-9]{2})([0-9]{2})([0-9]{2})\.tar\.gz$ ]] &&
        stamp="$(date -u -d "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[4]}" +%s 2>/dev/null)"; then
        [ "$stamp" -ge "$born" ] || born=$stamp
        [ "$born" -ge "$cutoff" ] || rm -f -- "$f"
      else
        # Partial or unrecognized copies.
        rm -rf -- "$f"
      fi
    done < <(find backups -mindepth 1 -maxdepth 1 -print0)
    find backups -maxdepth 1 -name 'zolvery-*.tar.gz' | sort -r | tail -n +$((KEEP + 1)) | xargs -r rm -f --
  fi
  # Uploads abandoned by an interrupted deploy or restore.
  [ ! -d incoming ] || find incoming -mindepth 1 -maxdepth 1 -mmin +1440 -exec rm -rf -- {} +

  # Staging that a killed backup or restore left inside the volume.
  docker rm -f "$TOOL" >/dev/null 2>&1 || true
  vol="$(docker volume inspect -f '{{.Mountpoint}}' zolvery_data 2>/dev/null)" || return 0
  work="$(realpath "$vol")/.backup"
  [ -d "$work" ] && [ ! -L "$work" ] || return 0
  # After an interrupted swap these hold the only copy of the earlier data.
  # Keep them for as long as any other copy.
  if [ -e "$work/swapping" ] && [ "$(stat -c %Y "$work/swapping")" -ge "$cutoff" ]; then return 0; fi
  (cd -P "$work" && [ "$(pwd -P)" = "$work" ] &&
    exec setpriv --reuid=1000 --regid=1000 --clear-groups \
    find . -mindepth 1 -maxdepth 1 ! -name '*.lock' ! -name '*.lock-journal' ! -name swapping \
    -exec rm -rf -- {} +)
}

upload() {
  local f=$1 bucket region sum key out code
  bucket="$(setting backup.conf BUCKET)" region="$(setting backup.conf REGION)"
  [ -s backup.curl ] || die "backups are not set up"
  key="backups/${f##*/}"
  sum="$(sha256sum "$f" | cut -d' ' -f1)"
  out="$(mktemp)"
  code="$(curl -4 -sS -K backup.curl --aws-sigv4 "aws:amz:$region:s3" \
    --connect-timeout 10 --max-time 900 -o "$out" -w '%{http_code}' \
    -H "x-amz-content-sha256: $sum" -H 'If-None-Match: *' -H 'Expect:' \
    -T "$f" "https://$bucket.s3.$region.amazonaws.com/$key")" || code=000
  # 412 means an earlier attempt of this same upload arrived.
  if [ "$code" != 200 ] && [ "$code" != 412 ]; then
    echo "zolvery: upload failed ($code) $(grep -o '<Code>[^<]*</Code>' "$out" || true)" >&2
    rm -f "$out"
    return 1
  fi
  rm -f "$out"
  echo "$key" >backup.ok
  echo "Uploaded $key"
}

units() {
  cat >"/etc/systemd/system/$UNIT.service" <<UNITFILE
[Unit]
Description=Back up Zolvery off the host
After=docker.service network-online.target
Wants=network-online.target
Requires=docker.service
StartLimitIntervalSec=2h
StartLimitBurst=4
[Service]
Type=oneshot
ExecStart=/bin/bash $HOME_DIR/host.sh backup
Restart=on-failure
RestartSec=15min
TimeoutStartSec=30min
Nice=10
UNITFILE
  # Before the box's daily snapshot at 08:00 UTC.
  cat >"/etc/systemd/system/$UNIT.timer" <<'UNITFILE'
[Unit]
Description=Back up Zolvery every day
[Timer]
OnCalendar=*-*-* 07:30:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
UNITFILE
  # Separate from backups, so copies expire even when backups stop.
  cat >/etc/systemd/system/zolvery-prune.service <<UNITFILE
[Unit]
Description=Remove expired Zolvery backups on the host
After=docker.service
[Service]
Type=oneshot
ExecStart=/bin/bash $HOME_DIR/host.sh prune
TimeoutStartSec=20min
UNITFILE
  cat >/etc/systemd/system/zolvery-prune.timer <<'UNITFILE'
[Unit]
Description=Remove expired Zolvery backups every hour
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
UNITFILE
  chmod 644 /etc/systemd/system/"$UNIT".* /etc/systemd/system/zolvery-prune.*
  systemctl daemon-reload
  systemctl enable -q --now "$UNIT.timer" zolvery-prune.timer
}

# Refuses a Compose file that would reach outside the tenant or outgrow it.
vet() {
  docker compose -f "$1" --project-directory "$HOME_DIR" config --format json | jq -e '
    (.services | keys) == ["zolvery"] and
    ([.networks[] | [.external, .name]] == [[true, "zolvery"]]) and
    (.volumes | keys) == ["data"] and .volumes.data.name == "zolvery_data" and
    (.services.zolvery | (
      (.ports // []) == [] and (.privileged // false) == false and
      (.cap_add // []) == [] and (.devices // []) == [] and
      (.network_mode // "") == "" and (.pid // "") == "" and (.ipc // "") == "" and
      .read_only == true and .user == "1000:1000" and
      (.cap_drop // []) == ["ALL"] and
      ((.mem_limit // "0" | tonumber) as $m | $m > 0 and $m <= 209715200) and
      ((.cpus // 0 | tonumber) as $c | $c > 0 and $c <= 0.5) and
      all(.volumes[]?; .type == "volume" and .source == "data") and
      .environment.ORIGIN == "https://zolvery.com" and
      (.environment.FRAME_ORIGIN // "") as $f | ($f == "" or $f == "https://frames.zolvery.com")
    ))' >/dev/null || die "compose.yml or zolvery.env breaks the tenant's limits (one service, 200 MB, 0.5 CPU, ORIGIN=https://$DOMAIN, FRAME_ORIGIN empty or https://frames.$DOMAIN)"
}

# Sets OPENROUTER_API_KEY in zolvery.env, or removes it when empty.
set_ai() {
  local f=$1
  # awk ends every line, even when the file's last one has no newline.
  { awk '!/^[[:space:]]*(export[[:space:]]+)?OPENROUTER_API_KEY[[:space:]]*[=:]/' "$f"
    [ -z "$2" ] || printf 'OPENROUTER_API_KEY=%s\n' "$2"; } >"$f.new"
  mv "$f.new" "$f"
}

frames() { docker compose -f compose.yml config --format json | jq -r '.services.zolvery.environment.FRAME_ORIGIN // ""'; }

healthy() {
  local ip
  ip="$(docker inspect -f '{{(index .NetworkSettings.Networks "zolvery").IPAddress}}' "$(app ps -q zolvery)")"
  curl -fsS --max-time 10 "http://$ip:3700/health" >/dev/null || return 1
  [ -n "$(frames)" ] || return 0
  # Releases from before the frame cache accept FRAME_ORIGIN but lack this.
  curl -fsS --max-time 10 -o /dev/null -H "Host: frames.$DOMAIN" "http://$ip:3700/f/cache" ||
    { echo "zolvery: this release has no frame cache. Clear FRAME_ORIGIN to run it" >&2; return 1; }
}

case "${1:-}" in
  install)
    in=$2
    lock
    install -d -m 700 -o 2201 -g 2201 caddy
    changed=0
    cmp -s "$in/Caddyfile" Caddyfile || changed=1
    chmod 644 "$in/Caddyfile"
    docker compose -f "$in/edge.yml" --project-directory "$HOME_DIR" pull -q
    docker compose -f "$in/edge.yml" --project-directory "$HOME_DIR" run --rm --no-deps -T \
      -v "$in/Caddyfile:/etc/caddy/Caddyfile:ro" caddy caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>"$in/err" ||
      { cat "$in/err" >&2; die "invalid Caddyfile"; }
    install -m 644 "$in/Caddyfile" Caddyfile
    install -m 644 "$in/edge.yml" edge.yml
    install -m 700 "$in/host.sh" host.sh
    if [ "$changed" = 1 ] && [ -n "$(edge ps -q caddy)" ]; then edge up -d --force-recreate; fi
    units
    ;;

  key) sed -n 's/^user = "\([A-Z0-9]*\):.*/\1/p' backup.curl 2>/dev/null || true ;;
  setkey)
    printf 'BUCKET=%s\nREGION=%s\n' "$2" "$3" >backup.conf
    cat >backup.curl.new
    grep -q '^user = "[A-Z0-9]*:[A-Za-z0-9/+=]*"$' backup.curl.new || { rm -f backup.curl.new; die "bad key"; }
    mv backup.curl.new backup.curl
    ;;

  deploy)
    in=$2 new=$3
    lock
    box-router check "$DOMAIN" "$PORT" proxy
    box-router check "www.$DOMAIN" "$PORT" proxy
    box-router check "frames.$DOMAIN" "$PORT" proxy
    docker image inspect "$new" >/dev/null || die "$new is not loaded"
    old="$(image)"
    [ ! -f "$in/restore.tar.gz" ] || tool "$new" restore <"$in/restore.tar.gz" || die "that backup cannot be restored"
    rm -rf previous && install -d -m 700 previous
    for f in compose.yml zolvery.env .env; do [ ! -f "$f" ] || cp -p "$f" previous/; done
    undo() { for f in compose.yml zolvery.env .env; do if [ -f "previous/$f" ]; then cp -p "previous/$f" "$f"; else rm -f "$f"; fi; done; }

    saved=""
    if [ -n "$old" ]; then
      saved="$(save "$old")" || die "could not back up the current data, so nothing changed"
      # Kept off the host so that a later deploy can return to this point.
      upload "$saved" || die "could not upload the backup, so nothing changed"
    fi
    [ ! -f "$in/zolvery.env" ] || install -m 600 "$in/zolvery.env" zolvery.env
    [ -f zolvery.env ] || die "the first deploy needs --env FILE"
    # The AI key changes only when asked, even if --env replaces the other settings.
    if [ -f "$in/ai" ]; then
      ai="$(cat "$in/ai")"
      [[ "$ai" =~ ^[A-Za-z0-9_-]{0,200}$ ]] || { undo; die "bad AI key"; }
      set_ai zolvery.env "$ai"
    elif [ -f "$in/zolvery.env" ]; then
      ai="$(setting previous/zolvery.env OPENROUTER_API_KEY)"
      [ -z "$ai" ] || set_ai zolvery.env "$ai"
    fi
    install -m 644 "$in/compose.yml" compose.yml
    echo "ZOLVERY_IMAGE=$new" >.env
    (vet compose.yml) || { undo; exit 1; }

    start() {
      if [ -f "$in/restore.tar.gz" ]; then
        app stop && tool "$new" restore --yes <"$in/restore.tar.gz" || return 1
      fi
      app up -d --wait --wait-timeout 120 && healthy
    }
    if start; then
      [ ! -f "$in/host.sh" ] || { install -m 700 "$in/host.sh" host.sh.new && mv host.sh.new host.sh; }
      if [ -f "$in/ai" ]; then
        # No earlier key stays behind on the box.
        [ ! -f previous/zolvery.env ] || set_ai previous/zolvery.env ""
        if [ -n "$ai" ]; then echo "AI game building is on"; else echo "AI game building is off"; fi
      fi
      prune
      docker images zolvery --format '{{.Repository}}:{{.Tag}}' | grep -vxF -e "$new" -e "${old:-$new}" |
        xargs -r docker rmi >/dev/null 2>&1 || true
      echo "Running $new"
      exit 0
    fi
    app logs --no-color --tail 30 >&2 || true
    app stop || true
    undo
    if [ -n "$old" ]; then
      # Migrations only go forward, so the old release needs the old data.
      tool "$old" restore --yes <"$saved" || die "$new failed and its data could not be restored from $saved"
      app up -d --wait --wait-timeout 120 || die "$new failed and $old did not start again"
      die "$new failed. $old is running again with the data from before"
    fi
    die "$new failed to start"
    ;;

  serve)
    lock
    [ -n "$(image)" ] || die "deploy Zolvery first"
    box-router check "$DOMAIN" "$PORT" proxy
    # Restarting retries certificates at once after DNS moves.
    edge up -d --force-recreate
    ;;

  prune) lock; prune ;;

  backup)
    lock
    prune
    img="$(image)"
    [ -n "$img" ] || { echo "Nothing to back up yet"; exit 0; }
    f="$(save "$img")" || die "the backup failed"
    prune
    for try in 1 2 3; do
      upload "$f" && exit 0
      sleep $((try * 10))
    done
    die "could not upload $f"
    ;;

  restore)
    f="$2/restore.tar.gz"
    lock
    img="$(image)"
    [ -n "$img" ] || die "deploy Zolvery first"
    tool "$img" restore <"$f" || die "that backup cannot be restored"
    [ "${3:-}" = --yes ] || exit 0
    app stop
    if docker volume inspect zolvery_data >/dev/null 2>&1 && ! save "$img" >/dev/null; then
      echo "zolvery: the current data could not be saved" >&2
    fi
    tool "$img" restore --yes <"$f" || die "the restore failed. The server is stopped"
    app up -d --wait --wait-timeout 120
    prune
    ;;

  status)
    echo "Image: $(image)"
    if [ -n "$(setting zolvery.env OPENROUTER_API_KEY)" ]; then echo "AI game building: on"; else echo "AI game building: off"; fi
    docker ps -a --filter name=^zolvery --format '{{.Names}} {{.Status}}'
    if [ -s backup.ok ]; then echo "Last upload: $(cat backup.ok) at $(date -u -r backup.ok '+%F %R UTC')"; else echo "Last upload: never"; fi
    systemctl list-timers --no-pager "$UNIT.timer" zolvery-prune.timer || true
    systemctl is-active -q zolvery-prune.timer || echo "Pruning of on-box backups is OFF. Run setup again"
    ! systemctl is-failed -q zolvery-prune.service || echo "Pruning FAILED. See: journalctl -u zolvery-prune"
    ! systemctl is-failed -q "$UNIT.service" || echo "The last backup FAILED. See: journalctl -u $UNIT"
    ;;
  *) die "unknown command" ;;
esac
