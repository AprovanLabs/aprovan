#!/usr/bin/env bash
# Runs inside the container: `join NAME` reads an enrollment key on stdin,
# `serve MINUTES` stays online for that long, `leave` unenrolls.
set -euo pipefail
cli() { node /opt/laurelin/app/main.mjs "$@"; }

case "${1:-}" in
  join)
    [ ! -f /state/state.json ] || { echo "Already enrolled" >&2; exit 1; }
    LAURELIN_ENROLL_KEY="$(cat)" cli connect --name "$2"
    ;;
  leave) cli leave ;;
  serve)
    [ -f /state/state.json ] || { echo "Not enrolled" >&2; exit 1; }
    minutes="$2"
    ttyd --interface lo --port 7681 --writable --check-origin \
      -t titleFixed="Box terminal" -t disableLeaveAlert=true -t rendererType=dom \
      tmux new-session -A -s box >/dev/null 2>&1 &
    profile="$(mktemp -d)"
    chromium-headless-shell --no-sandbox --disable-gpu --disable-dev-shm-usage \
      --user-data-dir="$profile" --remote-debugging-port=9222 \
      --window-size=1280,800 --mute-audio http://127.0.0.1:7681/ >/dev/null 2>&1 &
    for _ in $(seq 60); do
      curl -fs -o /dev/null http://127.0.0.1:9222/json/version && break
      sleep 0.5
    done
    timeout --foreground -k 10 "${minutes}m" node /opt/laurelin/app/main.mjs serve ||
      [ $? = 124 ]
    ;;
  *) echo "usage: join NAME | serve MINUTES | leave" >&2; exit 2 ;;
esac
