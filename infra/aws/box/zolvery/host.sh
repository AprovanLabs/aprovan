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
# Days a copy left in remote storage after a rollback is kept.
LEFT_DAYS=3
VIA="" uncleared=0
VOLUME=zolvery_data
SCRATCH=zolvery_scratch
die() { echo "zolvery: $*" >&2; exit 1; }
cd "$HOME_DIR"

app() { docker compose -f compose.yml "$@"; }
edge() { docker compose -f edge.yml "$@"; }
setting() { [ ! -f "$1" ] || sed -n "s/^$2=//p" "$1" | tail -n 1; }
image() { setting .env ZOLVERY_IMAGE; }
lock() { exec 8>.lock; flock -w 600 8 || die "another Zolvery operation is running"; }

# The backup command in a container of its own. It has no network unless VIA
# names a file of remote storage settings, which are all the settings it gets.
# Verifying a backup never needs them.
tool() {
  local img=$1 net=(--network none); shift
  if [ -n "$VIA" ] && ! { [ "$1" = restore ] && [ "${2:-}" != --yes ]; }; then
    net=(--network zolvery --env-file "$VIA")
  fi
  docker rm -f "$TOOL" >/dev/null 2>&1 || true
  docker run --rm -i --name "$TOOL" --pull never "${net[@]}" --init --read-only \
    --tmpfs /tmp:size=16m,noexec,nosuid,nodev --cap-drop ALL \
    --security-opt no-new-privileges:true --pids-limit 128 \
    --memory 200m --memory-swap 200m --cpus 0.5 --cpu-shares 512 \
    --oom-score-adj 500 -v "$VOLUME:/data" "$img" zolvery-backup "$@"
}

# Storage. See STORAGE.md. `storage.env` exists while Zolvery keeps its data in
# Aurora DSQL and S3, and holds the settings that select them. `storage.conf`
# names the same resources for this script.
remote() { [ -s storage.env ]; }
mode() { if remote; then echo cloud; else echo local; fi; }
# The settings for the storage in use. Empty means local.
live() { ! remote || echo storage.env; }

# Sets the storage settings in an env file, replacing any it had.
set_storage() {
  local f=$1 names
  [ -f storage.names ] || return 0
  names="$(paste -sd'|' storage.names)"
  [ -n "$names" ] || return 0
  { awk -v re="^[[:space:]]*(export[[:space:]]+)?($names)[[:space:]]*[=:]" '$0 !~ re' "$f"
    [ -z "${2:-}" ] || cat "$2"; } >"$f.new"
  mv "$f.new" "$f"
}

# Releases from before remote storage answer `migrate` with their usage and 2.
capable() {
  local rc=0 was=$VIA
  VIA=$2
  tool "$1" migrate </dev/null >/dev/null 2>&1 || rc=$?
  VIA=$was
  [ "$rc" != 2 ] && [ "$rc" -lt 125 ]
}

# Replaces the data with backup $2, using the release that will run on it.
# A release with `migrate` gets --rebuild-schema, so that it can replace a
# remote schema a newer release left behind. The flag does nothing otherwise.
# Older releases refuse it. Call this before any `migrate` of that release.
refill() {
  local img=$1 f=$2 rc=0
  if capable "$img" ""; then
    tool "$img" restore --yes --rebuild-schema <"$f" || rc=$?
    # 2 means the arguments were refused before anything was read or changed.
    [ "$rc" = 2 ] || return "$rc"
    echo "zolvery: $img has no --rebuild-schema. Restoring without it" >&2
  fi
  tool "$img" restore --yes <"$f"
}

# True when a restore stopped halfway through replacing the data.
cut_short() {
  local vol
  vol="$(docker volume inspect -f '{{.Mountpoint}}' zolvery_data 2>/dev/null)" || return 1
  [ -e "$vol/.backup/swapping" ]
}

# `migrating` exists from when a deploy on remote storage stops the server to
# change the data until the host next starts a server. It names the backup
# from before. Meanwhile remote storage may hold a schema that the configured
# release can't read, and no server has written anything since. Moves between
# storages have `moving` for this.
# The mark's second line records the stopped container and when it last
# started. Once that differs, a server may have run and the mark is void.
starts() {
  local ids id
  ids="$(app ps -a -q zolvery)" || return 1
  for id in $ids; do
    docker inspect -f '{{.Id}} {{.State.StartedAt}} {{.State.Running}}' "$id" || return 1
  done | sort | paste -sd' ' -
}
recorded() { head -n 1 migrating; }
# 0 while the mark holds, 1 once it is void, 2 when Docker can't say.
holds() {
  local now
  [ -f migrating ] || return 1
  now="$(starts)" || return 2
  [ "$now" = "$(sed -n 2p migrating)" ] && [[ " $now " != *" true "* ]]
}
# Removes a void mark for good. Call with the lock held.
settle() {
  local rc=0
  [ -f migrating ] || return 0
  holds || rc=$?
  [ "$rc" = 1 ] || return 0
  rm -f migrating
  echo "zolvery: the server was started or removed since an unfinished deploy, so its backup is no longer offered" >&2
}
# Call only once the server is stopped. An earlier mark keeps its backup.
mark_migrating() {
  local now
  settle
  [ ! -f migrating ] || return 0
  now="$(starts)" || return 1
  printf '%s\n%s\n' "$1" "$now" >migrating.new && mv migrating.new migrating
}
# Warns when the backup about to replace the data isn't the one recorded.
compare() {
  local was
  holds || return 0
  was="$(recorded)"
  [ "$1" = "$was" ] || echo "zolvery: WARNING: restoring $1, but the unfinished deploy recorded $was as the backup from before it" >&2
}
# Starts the server. It may write new data from here on.
launch() { rm -f migrating && app up -d "$@"; }

# Builds the remote schema while the server still runs locally, which saves
# minutes of downtime. `migrate` refuses beside a local database, so it gets an
# empty volume. Only for a cluster no server uses.
prebuild() {
  local rc=0
  echo "Building the remote schema. The site stays up meanwhile."
  docker volume rm -f "$SCRATCH" >/dev/null 2>&1 || true
  docker volume create "$SCRATCH" >/dev/null
  VIA=$2 VOLUME=$SCRATCH
  tool "$1" migrate --yes </dev/null || rc=$?
  VIA="" VOLUME=zolvery_data
  docker volume rm -f "$SCRATCH" >/dev/null 2>&1 || true
  return "$rc"
}

# Runs dsql.mjs as the server, inside a Zolvery image.
helper() {
  local conf=$1 img; shift
  img="$(image)"
  [ -n "$img" ] || return 1
  AWS_ACCESS_KEY_ID="$(setting "$conf" KEY_ID)" AWS_SECRET_ACCESS_KEY="$(setting "$conf" KEY_SECRET)" \
    docker run --rm -i --pull never --network zolvery --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --pids-limit 64 --memory 128m --cpus 0.5 \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY "$img" \
    node --input-type=module - "$@" <dsql.mjs
}

# Notes that remote storage holds a copy nobody uses. `prune` removes it.
abandon() {
  cp storage.conf leftover.conf
  date +%s >leftover.at
}
forget_leftover() { rm -f leftover.conf leftover.at; }

clear_leftover() {
  local c=leftover.conf
  helper "$c" clear "$(setting "$c" ENDPOINT)" "$(setting "$c" USER)" "$(setting "$c" SCHEMA)" >/dev/null &&
    helper "$c" empty "$(setting "$c" REGION)" "$(setting "$c" BUCKET)" >/dev/null || return 1
  forget_leftover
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
  find . -maxdepth 1 -name 'job.*' -mmin +1440 -exec rm -rf -- {} +
  [ ! -d incoming ] || find incoming -mindepth 1 -maxdepth 1 -mmin +1440 -exec rm -rf -- {} +

  if [ -f leftover.at ] && ! remote && [ ! -f moving ] &&
    [ "$(cat leftover.at)" -lt $(($(date +%s) - LEFT_DAYS * 86400)) ]; then
    clear_leftover || { echo "zolvery: could not clear the copy left in remote storage" >&2; uncleared=1; }
  fi

  # Staging that a killed backup or restore left inside the volume.
  docker rm -f "$TOOL" >/dev/null 2>&1 || true
  docker volume rm "$SCRATCH" >/dev/null 2>&1 || true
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

# The single-line keys deploy.sh manages: the flag and file name, then the setting.
PLAIN_KEYS="ai:OPENROUTER_API_KEY flags:POSTHOG_SECRET_KEY metrics:POSTHOG_PROJECT_TOKEN analytics:ZOLVERY_ANALYTICS"
plain_label() {
  case "$1" in
    ai) echo "AI game building" ;;
    flags) echo "Feature flag reading" ;;
    metrics) echo "Voice usage reporting" ;;
    analytics) echo "Website analytics" ;;
  esac
}
# The form a key must have.
plain_form() {
  case "$1" in
    flags) echo '^phs_' ;;
    metrics) echo '^phc_' ;;
    analytics) echo '^ask$' ;;
    *) echo . ;;
  esac
}
# The value key $2 in $PLAIN_KEYS will have after a deploy from folder $1.
plain_next() {
  if [ -f "$1/${2%%:*}" ]; then cat "$1/${2%%:*}"; else setting zolvery.env "${2#*:}"; fi
}
# Refuses, before anything changes, website analytics without the token it sends with.
analytics_ready() {
  local mode
  mode="$(plain_next "$1" analytics:ZOLVERY_ANALYTICS)"
  [ -n "$mode" ] || return 0
  [ "$mode" = ask ] || die "bad ZOLVERY_ANALYTICS"
  [ -n "$(plain_next "$1" metrics:POSTHOG_PROJECT_TOKEN)" ] ||
    die "website analytics needs the token from --metrics on. Add --metrics on, or --analytics off. Nothing changed"
}
# Sets key $2 in zolvery.env to $3, or removes it when empty.
set_plain() {
  local f=$1
  # awk ends every line, even when the file's last one has no newline.
  { awk -v re="^[[:space:]]*(export[[:space:]]+)?$2[[:space:]]*[=:]" '$0 !~ re' "$f"
    [ -z "$3" ] || printf '%s=%s\n' "$2" "$3"; } >"$f.new"
  mv "$f.new" "$f"
}

# The sets of settings deploy.sh manages together: the flag and file name,
# then the prefix of their settings.
APPLE_KEYS="apns:APNS apple-signin:APPLE_SIGNIN"
KEY_SETS="$APPLE_KEYS fcm:FCM feedback-webhook:FEEDBACK_WEBHOOK"
# The settings of prefix $1, as alternatives for a pattern.
group_names() {
  case "$1" in
    APNS) echo 'APNS_(KEY_ID|PRIVATE_KEY)' ;;
    FCM) echo 'FCM_(SERVICE_ACCOUNT|ANDROID_APP_ID|ANDROID_API_KEY)' ;;
    FEEDBACK_WEBHOOK) echo 'FEEDBACK_WEBHOOK_(URL|SECRET)' ;;
    *) echo "$1_(CLIENT_ID|KEY_ID|PRIVATE_KEY)" ;;
  esac
}
group_label() {
  case "$1" in
    APNS) echo "iPhone notifications" ;;
    FCM) echo "Android notifications (FCM)" ;;
    FEEDBACK_WEBHOOK) echo "Feedback webhook" ;;
    *) echo "Sign in with Apple key" ;;
  esac
}
# True when env file $1 holds the settings of prefix $2.
group_on() {
  case "$2" in
    FCM) [ -n "$(setting "$1" FCM_SERVICE_ACCOUNT)" ] ;;
    FEEDBACK_WEBHOOK) [ -n "$(setting "$1" FEEDBACK_WEBHOOK_URL)" ] && [ -n "$(setting "$1" FEEDBACK_WEBHOOK_SECRET)" ] ;;
    *) [ -n "$(setting "$1" "$2_KEY_ID")" ] ;;
  esac
}
# Replaces the settings of prefix $2 in env file $1 with those in file $3, or
# removes them when $3 holds none.
set_group() {
  local f=$1 names
  names="$(group_names "$2")"
  { awk -v re="^[[:space:]]*(export[[:space:]]+)?${names}[[:space:]]*[=:]" '$0 !~ re' "$f"
    if group_on "$3" "$2"; then grep -E "^$names=" "$3"; fi; } >"$f.new"
  mv "$f.new" "$f"
}
# Refuses, before anything changes, Firebase settings that are partial or malformed.
fcm_ready() {
  local from=zolvery.env account app api
  [ ! -f "$1/fcm" ] || from="$1/fcm"
  account="$(setting "$from" FCM_SERVICE_ACCOUNT)"
  app="$(setting "$from" FCM_ANDROID_APP_ID)"
  api="$(setting "$from" FCM_ANDROID_API_KEY)"
  [ -n "$account$app$api" ] || return 0
  if [ -z "$account" ] || [ -z "$app" ] || [ -z "$api" ]; then
    die "--fcm needs FCM_SERVICE_ACCOUNT, FCM_ANDROID_APP_ID, and FCM_ANDROID_API_KEY together. Nothing changed"
  fi
  if ! [[ ${#account} -le 4096 && $((${#account} % 4)) -eq 0 && "$account" =~ ^[A-Za-z0-9+/]+={0,2}$ &&
    "$app" =~ ^1:[0-9]{1,20}:android:[0-9a-f]{1,64}$ && "$api" =~ ^AIza[A-Za-z0-9_-]{35}$ ]]; then
    die "bad settings for --fcm. Nothing changed"
  fi
}
# Refuses, before anything changes, feedback webhook settings that are partial
# or malformed. The secret is one line in single quotes, as deploy.sh writes it.
feedback_ready() {
  local from=zolvery.env url secret
  [ ! -f "$1/feedback-webhook" ] || from="$1/feedback-webhook"
  url="$(setting "$from" FEEDBACK_WEBHOOK_URL)"
  secret="$(setting "$from" FEEDBACK_WEBHOOK_SECRET)"
  [ -n "$url$secret" ] || return 0
  if [ -z "$url" ] || [ -z "$secret" ]; then
    die "--feedback-webhook needs FEEDBACK_WEBHOOK_URL and FEEDBACK_WEBHOOK_SECRET together. Nothing changed"
  fi
  local q="'" body
  body="${secret#"$q"}" body="${body%"$q"}"
  if ! [[ "$url" =~ ^https://[A-Za-z0-9._-]+(:[0-9]+)?([/?][A-Za-z0-9._~:/?&=%+,-]*)?$ &&
    "$secret" == "$q"?*"$q" && "$body" != *\\ && "$body" != *[[:cntrl:]]* && ${#body} -le 8192 ]] ||
    # Inside the quotes, each single quote follows one backslash.
    [[ "${body//"\\$q"/}" == *"$q"* || "$body" == *"\\\\$q"* ]]; then
    die "bad settings for --feedback-webhook. Nothing changed"
  fi
}
# Refuses Apple settings Zolvery would not start with. $1 is the deploy's folder.
apple_ready() {
  local k flag pre from env=zolvery.env
  [ ! -f "$1/zolvery.env" ] || env="$1/zolvery.env"
  for k in $APPLE_KEYS; do
    flag=${k%%:*} pre=${k#*:} from=zolvery.env
    [ ! -f "$1/$flag" ] || from="$1/$flag"
    if [ -z "$(setting "$from" "${pre}_KEY_ID")$(setting "$from" "${pre}_PRIVATE_KEY")$(setting "$from" "${pre}_CLIENT_ID")" ]; then
      if [ "$pre" = APPLE_SIGNIN ] && grep -qiw apple <<<"$(setting "$env" SIGN_IN_PROVIDERS)"; then
        die "SIGN_IN_PROVIDERS includes apple, which needs --apple-signin on. Nothing changed"
      fi
      continue
    fi
    if ! [[ "$(setting "$from" "${pre}_KEY_ID")" =~ ^[A-Z0-9]{10}$ &&
      "$(setting "$from" "${pre}_PRIVATE_KEY")" =~ ^[A-Za-z0-9+/]{100,400}={0,2}$ ]]; then die "bad key for --$flag"; fi
    [ "$pre" = APNS ] || [[ "$(setting "$from" "${pre}_CLIENT_ID")" =~ ^[A-Za-z0-9.-]{3,155}$ ]] || die "bad client for --$flag"
    [[ "$(setting "$env" APPLE_TEAM_ID)" =~ ^[A-Z0-9]{10}$ ]] ||
      die "--$flag needs APPLE_TEAM_ID in zolvery.env. Set it, or add --$flag off. Nothing changed"
  done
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

# Work on remote storage can take many minutes. It runs apart from the SSH
# session, so a dropped connection can't stop it halfway.
detach() {
  local job pid rc
  job="$(mktemp -d -p "$HOME_DIR" job.XXXXXX)"
  cp -a "$2/." "$job/"
  cp "$0" "$job/host.sh"
  set -- "$1" "$job" "${@:3}"
  # A background job may create its log only after tail has looked for it.
  : >"$job.log"
  ZOLVERY_JOB=1 setsid bash -c 'job=$2; bash "$job/host.sh" "$@"; echo $? >"$job.rc"' job "$@" \
    </dev/null >>"$job.log" 2>&1 &
  pid=$!
  tail -n +1 -f --pid="$pid" "$job.log" || true
  wait "$pid" || true
  rc="$(cat "$job.rc" 2>/dev/null || echo 1)"
  rm -rf "$job" "$job.rc" "$job.log"
  exit "$rc"
}
if [ -z "${ZOLVERY_JOB:-}" ]; then
  case "${1:-}" in
    deploy) if remote || [ -f moving ] || [ -f "$2/storage" ]; then detach "$@"; fi ;;
    restore) if remote && [ "${3:-}" = --yes ]; then detach "$@"; fi ;;
  esac
fi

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

    was="$(mode)" want="$(mode)"
    [ ! -f "$in/storage" ] || want="$(cat "$in/storage")"
    [[ "$want" =~ ^(local|cloud)$ ]] || die "unknown storage $want"
    [ ! -f moving ] || [ -f "$in/restore.tar.gz" ] ||
      die "a move between storages was interrupted. Deploy with --storage local|cloud and --restore $(cat moving)"
    if [ -f moving ] && [ ! -f "$in/storage" ]; then die "say where to go with --storage local or --storage cloud"; fi
    if [ "$want" = cloud ]; then
      next=storage.env
      if [ -f "$in/storage.env" ]; then
        next="$in/storage.env"
        if [ "$was" = cloud ]; then
          for k in ENDPOINT SCHEMA BUCKET; do
            [ "$(setting storage.conf "$k")" = "$(setting "$in/storage.conf" "$k")" ] ||
              die "remote storage moved ($k). Go back to local storage first"
          done
        fi
      fi
      [ -s "$next" ] || die "no remote storage settings"
      capable "$new" "$next" || die "$new cannot use remote storage. To run it, add --storage local --restore NAME"
      if [ "$was" = local ] && [ -n "$old" ] && [ ! -f moving ]; then
        capable "$old" "$next" || die "deploy $new without --storage first, so that a failed move can return to it"
      fi
    fi
    apple_ready "$in"
    fcm_ready "$in"
    feedback_ready "$in"
    analytics_ready "$in"
    move=0 again=0
    [ ! -f moving ] || again=1
    [ "$was" = "$want" ] && [ "$again" = 0 ] || move=1

    if [ "$was" = local ] && [ "$want" = cloud ] && [ "$again" = 0 ] && [ -n "$old" ]; then
      # A copy left by an earlier rollback goes first.
      if [ -f leftover.at ]; then
        install -m 600 "$in/dsql.mjs" dsql.mjs
        cp "$in/storage.conf" leftover.conf
        clear_leftover || die "could not clear the copy left in remote storage, so nothing changed"
      fi
      prebuild "$new" "$next" || die "could not build the remote schema, so nothing changed. Rerun to continue"
    fi

    rm -rf previous && install -d -m 700 previous
    kept="compose.yml zolvery.env .env storage.env storage.conf"
    for f in $kept; do [ ! -f "$f" ] || cp -p "$f" previous/; done
    undo() { for f in $kept; do if [ -f "previous/$f" ]; then cp -p "previous/$f" "$f"; else rm -f "$f"; fi; done; }

    saved="" escape=0
    chosen="$(cat "$in/restore.name" 2>/dev/null || echo NAME)"
    # Before anything here stops a server that someone started by hand.
    settle
    [ ! -f "$in/restore.tar.gz" ] || compare "$chosen"
    VIA="$(live)"
    if [ -f moving ]; then
      # Only an explicit restore gets here. What is there now is incomplete.
      app stop
      saved="$in/restore.tar.gz"
    elif [ -n "$old" ]; then
      # Nothing may change between the last backup and the move.
      [ "$move" = 0 ] || app stop
      # After an unfinished deploy the server stays stopped, so the way out stays open.
      resume() { [ "$move" = 0 ] || [ -f migrating ] || launch --wait --wait-timeout 120 || true; die "$1"; }
      stuck="could not back up the current data, so nothing changed"
      ! holds || stuck="$stuck. An earlier deploy did not finish. Deploy with --restore $(recorded)"
      if [ "$was" = cloud ] && [ -f "$in/restore.tar.gz" ] && ! saved="$(save "$old")"; then
        # Leaving broken remote storage, or finishing a restore or deploy cut short, must stay possible.
        [ "$want" = local ] || cut_short || holds || resume "$stuck"
        echo "zolvery: could not back up remote storage. Continuing with the chosen backup" >&2
        saved="" escape=1
      else
        [ -n "$saved" ] || saved="$(save "$old")" || resume "$stuck"
        # Kept off the host so that a later deploy can return to this point.
        upload "$saved" || resume "could not upload the backup, so nothing changed"
      fi
    fi
    # From here until the new storage serves, only a restore can finish the move.
    if [ "$move" = 1 ] && [ "$again" = 0 ]; then
      if [ -n "$saved" ]; then basename "$saved" >moving; else cat "$in/restore.name" >moving 2>/dev/null || echo NAME >moving; fi
    fi
    back() { undo; [ "$again" = 1 ] || rm -f moving; [ "$was" = local ] || forget_leftover; [ "$move" = 0 ] || [ "$again" = 1 ] || [ -z "$old" ] || [ -f migrating ] || launch || true; }
    if [ -f "$in/storage.env" ]; then
      cat "$in/storage.env" storage.env 2>/dev/null | cut -d= -f1 | sort -u >storage.names || true
      install -m 600 "$in/dsql.mjs" dsql.mjs
      install -m 600 "$in/storage.env" storage.env
      install -m 600 "$in/storage.conf" storage.conf
    fi
    [ ! -f "$in/zolvery.env" ] || install -m 600 "$in/zolvery.env" zolvery.env
    [ -f zolvery.env ] || { back; die "the first deploy needs --env FILE"; }
    # These keys change only when asked, even if --env replaces the other settings.
    for k in $PLAIN_KEYS; do
      if [ -f "$in/${k%%:*}" ]; then
        key="$(cat "$in/${k%%:*}")"
        [[ "$key" =~ ^[A-Za-z0-9_-]{0,200}$ ]] || { back; die "bad ${k#*:}"; }
        [[ -z "$key" || "$key" =~ $(plain_form "${k%%:*}") ]] || { back; die "bad ${k#*:}"; }
        set_plain zolvery.env "${k#*:}" "$key"
      elif [ -f "$in/zolvery.env" ]; then
        key="$(setting previous/zolvery.env "${k#*:}")"
        [ -z "$key" ] || set_plain zolvery.env "${k#*:}" "$key"
      fi
    done
    # The same holds for the sets of settings.
    for k in $KEY_SETS; do
      if [ -f "$in/${k%%:*}" ]; then
        set_group zolvery.env "${k#*:}" "$in/${k%%:*}"
      elif [ -f "$in/zolvery.env" ] && group_on previous/zolvery.env "${k#*:}"; then
        set_group zolvery.env "${k#*:}" previous/zolvery.env
      fi
    done
    if [ "$want" = cloud ]; then
      set_storage zolvery.env storage.env
    elif [ "$was" = cloud ]; then
      set_storage zolvery.env ""
      abandon
      rm -f storage.env storage.conf
    fi
    install -m 644 "$in/compose.yml" compose.yml
    echo "ZOLVERY_IMAGE=$new" >.env
    (vet compose.yml) || { back; exit 1; }

    VIA="$(live)"
    within=0
    [ "$was" != cloud ] || [ "$move" = 1 ] || within=1
    point=${saved##*/}
    [ -n "$point" ] || point=$chosen
    halt() {
      app stop || return 1
      [ "$within" = 0 ] || mark_migrating "$point"
    }
    start() {
      local from=""
      [ "$move" = 0 ] || from=$saved
      [ ! -f "$in/restore.tar.gz" ] || from="$in/restore.tar.gz"
      # A copy left by an earlier rollback goes before the new one arrives.
      if [ "$move" = 1 ] && [ "$want" = cloud ] && [ -f leftover.at ]; then clear_leftover || return 1; fi
      if [ -n "$from" ]; then
        halt && refill "$new" "$from" || return 1
      fi
      # Schema changes can outlast the wait for health below.
      [ "$want" = local ] || { halt && tool "$new" migrate --yes </dev/null; } || return 1
      launch --wait --wait-timeout 120 && healthy
    }
    if start; then
      rm -f moving previous/storage.env previous/storage.conf
      [ ! -f previous/zolvery.env ] || set_storage previous/zolvery.env ""
      [ "$want" = cloud ] || [ ! -f leftover.at ] || [ "$move" = 0 ] || echo "Back on local storage. The copy in remote storage is removed in $LEFT_DAYS days"
      [ ! -f "$in/host.sh" ] || { install -m 700 "$in/host.sh" host.sh.new && mv host.sh.new host.sh; }
      for k in $PLAIN_KEYS; do
        [ -f "$in/${k%%:*}" ] || continue
        # No earlier key stays behind on the box.
        [ ! -f previous/zolvery.env ] || set_plain previous/zolvery.env "${k#*:}" ""
        if [ -s "$in/${k%%:*}" ]; then echo "$(plain_label "${k%%:*}") is on"; else echo "$(plain_label "${k%%:*}") is off"; fi
      done
      for k in $KEY_SETS; do
        [ -f "$in/${k%%:*}" ] || continue
        [ ! -f previous/zolvery.env ] || set_group previous/zolvery.env "${k#*:}" ""
        if [ -s "$in/${k%%:*}" ]; then echo "$(group_label "${k#*:}"): on"; else echo "$(group_label "${k#*:}"): off"; fi
      done
      prune
      docker images zolvery --format '{{.Repository}}:{{.Tag}}' | grep -vxF -e "$new" -e "${old:-$new}" |
        xargs -r docker rmi >/dev/null 2>&1 || true
      echo "Running $new"
      exit 0
    fi
    app logs --no-color --tail 30 >&2 || true
    halted=1
    app stop || halted=0
    if [ "$escape" = 1 ] && [ "$move" = 0 ]; then
      [ -f migrating ] || cut_short ||
        die "$new failed. The server is stopped. Deploy again with --restore $chosen, or run: deploy.sh restore $chosen --yes"
      die "$new failed. The server is stopped. Deploy again with --restore $chosen"
    fi
    [ "$again" = 0 ] && [ "$escape" = 0 ] || die "$new failed. The move is still unfinished. Deploy with --storage and --restore $(cat moving)"
    if [ "$move" = 1 ] && [ "$want" = cloud ]; then abandon; fi
    undo
    VIA="$(live)"
    if [ -n "$old" ]; then
      # Migrations only go forward, so the old release needs the old data.
      [ "$within" = 0 ] || [ "$halted" = 0 ] || mark_migrating "$point" || true
      refill "$old" "$saved" || {
        again_with="restore ${saved##*/} --yes"
        [ ! -f moving ] || again_with="deploy CHECKOUT --storage $was --restore ${saved##*/} --yes"
        die "$new failed and its data could not be restored from $saved. The server is stopped. To finish, run: deploy.sh $again_with"
      }
      rm -f moving
      [ "$was" = local ] || forget_leftover
      launch --wait --wait-timeout 120 || die "$new failed and $old did not start again"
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

  prune) lock; settle; prune; [ "$uncleared" = 0 ] ;;

  backup)
    lock
    prune
    [ ! -f moving ] || die "a move between storages was interrupted"
    VIA="$(live)"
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
    [ ! -f moving ] || die "a move between storages was interrupted. Use deploy --storage --restore"
    VIA="$(live)"
    settle
    compare "$(cat "$2/restore.name" 2>/dev/null || echo NAME)"
    app stop
    if docker volume inspect zolvery_data >/dev/null 2>&1 && ! save "$img" >/dev/null; then
      echo "zolvery: the current data could not be saved" >&2
    fi
    refill "$img" "$f" || die "the restore failed. The server is stopped. Run the restore again to finish it"
    launch --wait --wait-timeout 120
    prune
    ;;

  storage) if [ -f moving ]; then echo moving; else mode; fi ;;
  cleared) lock; ! remote || die "remote storage is in use"; forget_leftover ;;

  status)
    echo "Image: $(image)"
    echo "Storage: $(mode)"
    [ ! -f moving ] || echo "A move between storages was INTERRUPTED. Deploy with --storage and --restore $(cat moving)"
    if [ -f migrating ]; then
      # Leave a mark alone while an operation holds the lock.
      (exec 8>.lock; ! flock -n 8 || settle) 2>/dev/null || true
      rc=0; holds || rc=$?
      [ "$rc" != 0 ] || echo "A deploy stopped the server to change remote storage and has NOT started it again. If no deploy is running, deploy with --restore $(recorded)"
      [ "$rc" != 2 ] || echo "Could not check whether an unfinished deploy's backup still applies"
    fi
    [ ! -f leftover.at ] || echo "A copy remains in remote storage until $(date -u -d "@$(($(cat leftover.at) + LEFT_DAYS * 86400))" '+%F %R UTC')"
    for k in $PLAIN_KEYS; do
      if [ -n "$(setting zolvery.env "${k#*:}")" ]; then echo "$(plain_label "${k%%:*}"): on"; else echo "$(plain_label "${k%%:*}"): off"; fi
    done
    for k in $KEY_SETS; do
      if group_on zolvery.env "${k#*:}"; then echo "$(group_label "${k#*:}"): on"; else echo "$(group_label "${k#*:}"): off"; fi
    done
    docker ps -a --filter name=^zolvery --format '{{.Names}} {{.Status}}'
    if [ -s backup.ok ]; then echo "Last upload: $(cat backup.ok) at $(date -u -r backup.ok '+%F %R UTC')"; else echo "Last upload: never"; fi
    systemctl list-timers --no-pager "$UNIT.timer" zolvery-prune.timer || true
    systemctl is-active -q zolvery-prune.timer || echo "Pruning of on-box backups is OFF. Run setup again"
    ! systemctl is-failed -q zolvery-prune.service || echo "Pruning FAILED. See: journalctl -u zolvery-prune"
    ! systemctl is-failed -q "$UNIT.service" || echo "The last backup FAILED. See: journalctl -u $UNIT"
    ;;
  *) die "unknown command" ;;
esac
