#!/usr/bin/env bash
# Manages the box's Laurelin node from your machine.
#   box/laurelin.sh install [EXPERIMENTS_DIR]   build, upload, and enroll
#   box/laurelin.sh start [MINUTES]             go online (default 60, max 480)
#   box/laurelin.sh stop
#   box/laurelin.sh status
#   box/laurelin.sh remove                      unenroll and keep /work
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NAME="${BOX_NAME:-prd-use2-box}"
URL="${LAURELIN_CONTROL_URL:-https://aprovan.com/api/lab/laurelin}" # pragma: allowlist secret
IMAGE=box-laurelin
RUN="sudo docker run --rm --init --network laurelin --hostname $NAME \
--cap-drop ALL --security-opt no-new-privileges --pids-limit 512 \
--memory 600m --memory-swap 1200m \
-v box-laurelin-state:/state -v box-laurelin-work:/work \
-e LAURELIN_CONTROL_URL=$URL"
STOP="sudo docker rm -f $IMAGE >/dev/null 2>&1 || true"
on() { "$HERE/ssh.sh" "$@"; }
usage() { sed -n '3,7p' "$0" | sed 's/^# *//' >&2; exit 2; }

case "${1:-}" in
  install)
    SRC="$(cd "${2:-$HERE/../../../../experiments}" && pwd)"
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    # Build from committed files only.
    mkdir "$TMP/src"
    git -C "$SRC" archive HEAD projects/laurelin/packages | tar -x -C "$TMP/src"
    docker build --platform linux/amd64 --build-context "box=$HERE/laurelin" \
      -f "$HERE/laurelin/Dockerfile" -t "$IMAGE" "$TMP/src"
    docker save "$IMAGE" | gzip -1 | on "$STOP; sudo docker load"
    if on "sudo docker run --rm -v box-laurelin-state:/state --entrypoint test $IMAGE -f /state/state.json" </dev/null; then
      echo "Updated. The node keeps its enrollment."
      exit 0
    fi
    (cd "$SRC" && pnpm --silent --filter '@aprovan/lab-api' laurelin-admin \
      enroll --label "$NAME" --out "$TMP/key" >/dev/null)
    on "$RUN -i $IMAGE join $NAME" <"$TMP/key"
    ;;
  start)
    MINUTES="${2:-60}"
    [[ "$MINUTES" =~ ^[0-9]{1,3}$ ]] && [ "$MINUTES" -ge 1 ] && [ "$MINUTES" -le 480 ] || usage
    on "$STOP; $RUN -d --name $IMAGE $IMAGE serve $MINUTES >/dev/null && sleep 15 &&
      { sudo docker inspect $IMAGE >/dev/null 2>&1 || { echo The node exited. Is it enrolled? >&2; exit 1; }; }" </dev/null
    echo "$NAME is online in Laurelin for $MINUTES minutes. Open the 'Box terminal' tab on that node."
    ;;
  stop) on "$STOP" </dev/null ;;
  status)
    on "sudo docker ps --filter name=^$IMAGE\$ --format '{{.Status}}' | grep . || echo offline" </dev/null
    ;;
  remove) on "$STOP; $RUN $IMAGE leave" </dev/null ;;
  *) usage ;;
esac
