#!/usr/bin/env bash
# Connects to the box over SSH with your AWS credentials.
#   box/ssh.sh                 interactive shell
#   box/ssh.sh uptime          run one command
#   box/ssh.sh --reset         remove any leftover temporary access
# SSH is opened to your address only while the connection is made.
set -euo pipefail

REGION="${BOX_REGION:-us-east-2}" # pragma: allowlist secret
die() { echo "box: $*" >&2; exit 1; }

# A resize moves the box to a new instance, which carries the tag
# box=prd-use2-box. BOX_NAME picks an instance directly.
NAME="${BOX_NAME:-}"
if [ -z "$NAME" ]; then
  NAME="$(aws lightsail get-instances --region "$REGION" --output text \
    --query "instances[?tags[?key=='box' && value=='prd-use2-box']].name")"
  [ "$(wc -w <<<"$NAME")" -le 1 ] || die "several instances are tagged as the box: $NAME"
  NAME="${NAME:-prd-use2-box}"
fi
ls_() { aws lightsail "$@" --region "$REGION" --instance-name "$NAME"; }

reset() {
  ls_ put-instance-public-ports --port-infos \
    '[{"fromPort":22,"toPort":22,"protocol":"tcp","cidrListAliases":["lightsail-connect"]}]' >/dev/null
}

if [ "${1:-}" = "--reset" ]; then
  reset
  echo "SSH is limited to the Lightsail console."
  exit 0
fi

CIDR="${BOX_SSH_CIDR:-}"
if [ -z "$CIDR" ]; then
  CIDR="$(curl -4 -fsS --max-time 10 https://checkip.amazonaws.com | tr -d '[:space:]')/32"
fi
[[ "$CIDR" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/(2[4-9]|3[0-2])$ ]] ||
  die "BOX_SSH_CIDR must be an IPv4 range of /24 or narrower"
RULE="fromPort=22,toPort=22,protocol=tcp,cidrs=$CIDR"

umask 077
DIR="$(mktemp -d /tmp/box.XXXXXX)"
OPENED=0
close() {
  [ "$OPENED" = 1 ] || return 0
  if ls_ close-instance-public-ports --port-info "$RULE" >/dev/null; then
    OPENED=0
  else
    echo "box: could not close SSH for $CIDR. Run $0 --reset" >&2
    return 1
  fi
}
cleanup() {
  close || true
  [ -S "$DIR/s" ] && ssh -S "$DIR/s" -O exit box 2>/dev/null || true
  rm -rf "$DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# One call, so the key and its certificate belong together.
ls_ get-instance-access-details --protocol ssh --output json >"$DIR/d.json"
read -r HOST USER_ < <(node -e '
const fs = require("fs"), dir = process.argv[1];
const d = JSON.parse(fs.readFileSync(dir + "/d.json", "utf8")).accessDetails;
const put = (f, v) => fs.writeFileSync(dir + "/" + f, v.trim() + "\n", { mode: 0o600 });
put("key", d.privateKey);
put("key-cert.pub", d.certKey);
put("known", d.hostKeys.map((k) => "box " + k.algorithm + " " + k.publicKey).join("\n"));
console.log(d.ipAddress, d.username);' "$DIR")
rm "$DIR/d.json"

ls_ open-instance-public-ports --port-info "$RULE" >/dev/null
OPENED=1

connected=0
for _ in 1 2 3 4 5; do
  if ssh -M -S "$DIR/s" -fN -i "$DIR/key" \
    -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=8 \
    -o HostKeyAlias=box -o UserKnownHostsFile="$DIR/known" -o StrictHostKeyChecking=yes \
    -o ServerAliveInterval=30 -o ForwardAgent=no \
    "$USER_@$HOST" </dev/null; then
    connected=1
    break
  fi
  sleep 2
done
close
[ "$connected" = 1 ] || die "could not connect from $CIDR"
rm -f "$DIR/key" "$DIR/key-cert.pub"

# The open connection outlives the firewall rule.
trap ':' INT
status=0
ssh -S "$DIR/s" -o ControlMaster=no -o ProxyCommand=false "$USER_@$HOST" "$@" || status=$?
exit "$status"
