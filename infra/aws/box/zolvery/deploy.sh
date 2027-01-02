#!/usr/bin/env bash
# Hosts Zolvery on the shared box. See README.md. Changes need --yes.
#   deploy.sh setup [--yes]                        Tenant, backup bucket and key, proxy, timer
#   deploy.sh deploy CHECKOUT [--env FILE] [--ai on|off] [--apns on|off] [--fcm on|off] [--feedback-webhook on|off] [--apple-signin on|off] [--flags on|off] [--metrics on|off] [--analytics ask|off] [--restore NAME] [--yes]
#                                                  Build and roll out a Zolvery checkout
#     --storage cloud|local                        Move its data to or from DSQL and S3
#   deploy.sh serve [--yes]                        Start the proxy once DNS points here
#   deploy.sh backup [--yes]                       Back up off the host now
#   deploy.sh backups                              List backups off the host
#   deploy.sh restore NAME [--yes]                 Verify a backup, or restore it
#   deploy.sh status
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BOX="$(dirname "$HERE")"
REGION=us-east-2 # pragma: allowlist secret
STACK=prd-use2-zolvery-backups
DOMAIN=zolvery.com
IP_NAME=prd-use2-box-ip
# Shared with other apps.
AI_PARAM=/aprovan/prd/shared/openrouter-api-key # pragma: allowlist secret
FLAGS_PARAM=/aprovan/prd/zolvery/posthog-secret-key # pragma: allowlist secret
# The write-only project token that alerts share. See ../../alerts/README.md.
METRICS_PARAM=/aprovan/prd/alerts/posthog-token # pragma: allowlist secret
# Each Apple key is NAME-key-id and NAME-private-key here.
APPLE_PARAMS=/aprovan/prd/zolvery
# The Firebase service account, then the Android app's id and API key.
FCM_ACCOUNT_PARAM=/aprovan/prd/zolvery/firebase-service-account # pragma: allowlist secret
FCM_APP_PARAM=/aprovan/prd/zolvery/firebase-android-app-id
FCM_API_PARAM=/aprovan/prd/zolvery/firebase-android-api-key # pragma: allowlist secret
# Where new player feedback goes, and the secret that signs each delivery.
FEEDBACK_URL=https://api2.cursor.sh/automations/webhook/a0cacd78-0a62-5d9a-bc8b-d9cf83bc0a5c
FEEDBACK_PARAM=/aprovan/prd/zolvery/feedback-webhook-secret # pragma: allowlist secret
APPLE_SIGNIN_CLIENT=app.aprovan.zolvery.signin # pragma: allowlist secret
die() { echo "zolvery: $*" >&2; exit 1; }
usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

yes=0 envfile="" from="" ai="" apns="" fcm="" feedback="" apple="" flags="" metrics="" analytics="" storage="" args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) yes=1 ;;
    --env) envfile="${2:?--env needs a file}"; shift ;;
    --ai) ai="${2:-}"; [[ "$ai" =~ ^(on|off)$ ]] || die "--ai needs on or off"; shift ;;
    --apns) apns="${2:-}"; [[ "$apns" =~ ^(on|off)$ ]] || die "--apns needs on or off"; shift ;;
    --fcm) fcm="${2:-}"; [[ "$fcm" =~ ^(on|off)$ ]] || die "--fcm needs on or off"; shift ;;
    --feedback-webhook) feedback="${2:-}"; [[ "$feedback" =~ ^(on|off)$ ]] || die "--feedback-webhook needs on or off"; shift ;;
    --apple-signin) apple="${2:-}"; [[ "$apple" =~ ^(on|off)$ ]] || die "--apple-signin needs on or off"; shift ;;
    --flags) flags="${2:-}"; [[ "$flags" =~ ^(on|off)$ ]] || die "--flags needs on or off"; shift ;;
    --metrics) metrics="${2:-}"; [[ "$metrics" =~ ^(on|off)$ ]] || die "--metrics needs on or off"; shift ;;
    --analytics) analytics="${2:-}"; [[ "$analytics" =~ ^(ask|off)$ ]] || die "--analytics needs ask or off"; shift ;;
    --storage) storage="${2:-}"; [[ "$storage" =~ ^(cloud|local)$ ]] || die "--storage needs cloud or local"; shift ;;
    --restore) from="${2:?--restore needs a backup name}"; shift ;;
    *) args+=("$1") ;;
  esac
  shift
done
set -- "${args[@]}"
cmd="${1:-}"
[ $# -eq 0 ] || shift
[ -z "$ai" ] || [ "$cmd" = deploy ] || die "--ai goes with deploy"
[ -z "$apns" ] || [ "$cmd" = deploy ] || die "--apns goes with deploy"
[ -z "$fcm" ] || [ "$cmd" = deploy ] || die "--fcm goes with deploy"
[ -z "$feedback" ] || [ "$cmd" = deploy ] || die "--feedback-webhook goes with deploy"
[ -z "$apple" ] || [ "$cmd" = deploy ] || die "--apple-signin goes with deploy"
[ -z "$flags" ] || [ "$cmd" = deploy ] || die "--flags goes with deploy"
[ -z "$metrics" ] || [ "$cmd" = deploy ] || die "--metrics goes with deploy"
[ -z "$analytics" ] || [ "$cmd" = deploy ] || die "--analytics goes with deploy"
[ -z "$storage" ] || [ "$cmd" = deploy ] || die "--storage goes with deploy"

umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
approve() { echo "$1"; [ "$yes" = 1 ] || { echo "Dry run. Add --yes to go ahead."; exit 0; }; }

host() { "$BOX/ssh.sh" "sudo bash /srv/zolvery/host.sh $*" </dev/null; }
# Sends the files in $TMP/in to the box and runs a command on their folder.
send() {
  local run=/srv/zolvery/host.sh
  # A deploy runs the host.sh it brings, so the box never ignores what it carries.
  [ ! -f "$TMP/in/host.sh" ] || run="\$t/host.sh"
  tar -C "$TMP/in" -c . | "$BOX/ssh.sh" "sudo bash -c 'set -e; umask 077; install -d -m 700 /srv/zolvery/incoming; t=\$(mktemp -d -p /srv/zolvery/incoming); trap \"rm -rf \$t\" EXIT; tar -x -C \$t; bash $run $1 \$t ${*:2}'"
}
box_ip() {
  aws lightsail get-static-ip --region "$REGION" --static-ip-name "$IP_NAME" --output json |
    jq -er '.staticIp | select(.isAttached) | .ipAddress'
}
output() {
  aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" --output json |
    jq -er --arg k "$1" '.Stacks[0].Outputs[] | select(.OutputKey == $k) | .OutputValue'
}
keys() { aws iam list-access-keys --user-name "$1" --query 'AccessKeyMetadata[].AccessKeyId' --output text; }
fetch() {
  [[ "$1" =~ ^zolvery-[0-9]{8}-[0-9]{6}\.tar\.gz$ ]] || die "give a name from: deploy.sh backups"
  local bucket born
  born="$(date -u -d "$(sed -E 's/zolvery-(....)(..)(..)-(..)(..)(..).*/\1-\2-\3 \4:\5:\6/' <<<"$1")" +%s)"
  [ "$born" -ge $(($(date +%s) - 25 * 86400)) ] || die "$1 has expired"
  bucket="$(output Bucket)"
  aws s3 cp --region "$REGION" --only-show-errors "s3://$bucket/backups/$1" "$TMP/in/restore.tar.gz"
  echo "$1" >"$TMP/in/restore.name"
}
# True when the zone sends the name to the box and nowhere else.
pointed() {
  local zone
  zone="$(aws route53 list-hosted-zones-by-name --dns-name "$DOMAIN" --max-items 1 --output json |
    jq -er --arg z "$DOMAIN." '.HostedZones[] | select(.Name == $z and (.Config.PrivateZone | not)) | .Id')" ||
    die "no hosted zone for $DOMAIN"
  aws route53 list-resource-record-sets --hosted-zone-id "$zone" --output json |
    jq -e --arg n "${2:-$DOMAIN}." --arg ip "$1" '[.ResourceRecordSets[] | select(.Name == $n and (.Type == "A" or .Type == "AAAA"))
      | .ResourceRecords[]?.Value // "alias"] == [$ip]' >/dev/null
}

# True once the frame host has a valid certificate. Its root answers 404.
framed() { curl -sS -o /dev/null --max-time 10 --resolve "frames.$DOMAIN:443:$1" "https://frames.$DOMAIN/" 2>/dev/null; }

# Checks that a secret is stored as intended, without reading it.
stored() {
  local kind
  kind="$(aws ssm describe-parameters --region "$REGION" --output json \
    --parameter-filters "Key=Name,Option=Equals,Values=$1" |
    jq -r '.Parameters[0] // empty | "\(.Type) \(.Tier)"')" || die "could not look up $1"
  [ -n "$kind" ] || die "$1 is not in SSM in $REGION"
  [ "$kind" = "SecureString Standard" ] || die "$1 must be a SecureString in the Standard tier. It is $kind"
}
# Prints a secret, for capture only.
secret() {
  aws ssm get-parameter --region "$REGION" --name "$1" --with-decryption --output json |
    jq -er '.Parameter | select(.Type == "SecureString") | .Value | gsub("^\\s+|\\s+$"; "")'
}
# Reads the AI key into $TMP/in/ai once OpenRouter confirms it has a credit limit.
ai_key() {
  local key code limit
  key="$(secret "$AI_PARAM")" || die "could not read $AI_PARAM"
  # Plain characters only, so the value can't add settings or be expanded by Compose.
  [[ "$key" =~ ^[A-Za-z0-9_-]{20,200}$ ]] || die "$AI_PARAM does not look like an OpenRouter key"
  code="$(printf 'header = "Authorization: Bearer %s"\n' "$key" |
    curl -q -sS -K - --max-time 20 -o "$TMP/ai.json" -w '%{http_code}' https://openrouter.ai/api/v1/key)" ||
    die "could not reach OpenRouter"
  [ "$code" = 200 ] || die "OpenRouter refused the key in $AI_PARAM ($code)"
  limit="$(jq -er '.data | select((.is_management_key or .is_provisioning_key) | not)
    | select((.limit | type) == "number" and .limit > 0)
    | "$\(.limit) (resets: \(.limit_reset // "never"))"' \
    "$TMP/ai.json")" || die "the key in $AI_PARAM needs a credit limit at OpenRouter and can't be a management key"
  rm -f "$TMP/ai.json"
  echo "OpenRouter accepts the key. Its credit limit is $limit."
  printf '%s\n' "$key" >"$TMP/in/ai"
}
# Reads the PostHog key into $TMP/in/flags once PostHog accepts it.
flags_key() {
  local key code on
  key="$(secret "$FLAGS_PARAM")" || die "could not read $FLAGS_PARAM"
  [[ "$key" != phc_* ]] ||
    die "$FLAGS_PARAM holds a public phc_ project token. Store a phs_ project secret API key there"
  [[ "$key" =~ ^phs_[A-Za-z0-9_-]{16,196}$ ]] ||
    die "$FLAGS_PARAM is not a PostHog project secret API key starting with phs_"
  code="$(printf 'header = "Authorization: Bearer %s"\n' "$key" |
    curl -q -sS -K - --max-time 20 -o "$TMP/flags.json" -w '%{http_code}' https://us.i.posthog.com/flags/definitions)" ||
    die "could not reach PostHog"
  [ "$code" = 200 ] || die "PostHog refused the key in $FLAGS_PARAM ($code)"
  on="$(jq -er '.flags | select(type == "array")
    | map(select(.active != false and .deleted != true) | .key | strings | select(startswith("zolvery-")))
    | join(", ")' "$TMP/flags.json" 2>/dev/null)" || die "PostHog sent no list of flags"
  rm -f "$TMP/flags.json"
  echo "PostHog accepts the key. Zolvery flags enabled there: ${on:-none}."
  printf '%s\n' "$key" >"$TMP/in/flags"
}
# Reads the PostHog project token into $TMP/in/metrics.
metrics_token() {
  local token
  token="$(secret "$METRICS_PARAM")" || die "could not read $METRICS_PARAM"
  [[ "$token" =~ ^phc_[A-Za-z0-9_-]{16,196}$ ]] ||
    die "$METRICS_PARAM is not a PostHog project token starting with phc_"
  printf '%s\n' "$token" >"$TMP/in/metrics"
}
# Reads Apple key $1 into $TMP/in/$1 as the settings Zolvery takes under prefix $2.
apple_key() {
  local id raw key ids="$APPLE_PARAMS/$1-key-id" keys="$APPLE_PARAMS/$1-private-key"
  id="$(secret "$ids")" || die "could not read $ids"
  [[ "$id" =~ ^[A-Z0-9]{10}$ ]] || die "$ids is not a ten-character Apple key id"
  raw="$(secret "$keys")" || die "could not read $keys"
  # Accepts the .p8 file as PEM, with \n for line breaks, or its base64 body,
  # and writes the body on one line of plain characters.
  key="$(printf '%s' "$raw" | node -e '
    const { createPrivateKey } = require("node:crypto");
    const body = require("node:fs").readFileSync(0, "utf8")
      .replace(/\\n/g, "\n").replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) process.exit(1);
    let key;
    try { key = createPrivateKey({ key: Buffer.from(body, "base64"), format: "der", type: "pkcs8" }); } catch { process.exit(1); }
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") process.exit(1);
    process.stdout.write(body);' 2>/dev/null)" || die "$keys is not the .p8 key Apple issued"
  printf '%s_KEY_ID=%s\n%s_PRIVATE_KEY=%s\n' "$2" "$id" "$2" "$key" >"$TMP/in/$1"
}
# Checks a request to turn Apple key $1 on or off ($3), for what $4 names.
apple_plan() {
  case "$3" in
    on)
      grep -rqs "$2_PRIVATE_KEY" "$src/apps/server/src" || die "$tag predates $2_PRIVATE_KEY"
      [ -z "$envfile" ] || grep -Eq '^APPLE_TEAM_ID=[A-Z0-9]{10}$' "$envfile" ||
        die "--$1 on needs APPLE_TEAM_ID in $envfile"
      stored "$APPLE_PARAMS/$1-key-id"
      stored "$APPLE_PARAMS/$1-private-key"
      note="$note, turning on $4 with the key in $APPLE_PARAMS/$1-private-key"
      ;;
    off) : >"$TMP/in/$1"; note="$note, turning off $4" ;;
  esac
}
# Reads the three Firebase settings into $TMP/in/fcm.
fcm_settings() {
  local app api raw account
  app="$(secret "$FCM_APP_PARAM")" || die "could not read $FCM_APP_PARAM"
  [[ "$app" =~ ^1:[0-9]{1,20}:android:[0-9a-f]{1,64}$ ]] ||
    die "$FCM_APP_PARAM is not a Firebase Android app id (1:NUMBER:android:HEX)"
  api="$(secret "$FCM_API_PARAM")" || die "could not read $FCM_API_PARAM"
  [[ "$api" =~ ^AIza[A-Za-z0-9_-]{35}$ ]] ||
    die "$FCM_API_PARAM is not a 39-character Firebase API key starting with AIza"
  raw="$(secret "$FCM_ACCOUNT_PARAM")" || die "could not read $FCM_ACCOUNT_PARAM"
  # The service account's JSON file as one line of padded base64, within the
  # 4 KB of the Standard tier. These checks follow fcmKeys() in Zolvery's
  # apps/server/src/notifications/fcm.ts. Errors never show the contents.
  account="$(printf '%s' "$raw" | node -e '
    const { createPrivateKey } = require("node:crypto");
    const fail = (why) => { process.stderr.write(why); process.exit(1); };
    const body = require("node:fs").readFileSync(0, "utf8");
    if (body.length > 4096) fail("is longer than the 4096 characters of the Standard tier");
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body))
      fail("is not one line of padded base64");
    let a;
    try { a = JSON.parse(Buffer.from(body, "base64").toString()); } catch { fail("does not decode to JSON"); }
    if (a?.type !== "service_account") fail("is not a service account key file");
    const str = (k) => (typeof a[k] === "string" ? a[k] : "");
    if (!/^[a-z0-9-]{6,30}$/.test(str("project_id"))) fail("has no valid project_id");
    if (!/^[^\s@]+@[^\s@]+\.gserviceaccount\.com$/.test(str("client_email")))
      fail("has no client_email of the form NAME@DOMAIN.gserviceaccount.com");
    if (a.token_uri !== undefined && a.token_uri !== "https://oauth2.googleapis.com/token")
      fail("has a token_uri other than https://oauth2.googleapis.com/token");
    let key;
    try { key = createPrivateKey(String(a.private_key)); } catch {}
    if (key?.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      fail("has no RSA private_key of 2048 bits or more");
    process.stdout.write(body);' 2>"$TMP/fcm.err")" || die "$FCM_ACCOUNT_PARAM $(cat "$TMP/fcm.err")"
  printf 'FCM_SERVICE_ACCOUNT=%s\nFCM_ANDROID_APP_ID=%s\nFCM_ANDROID_API_KEY=%s\n' "$account" "$app" "$api" >"$TMP/in/fcm"
}
# Checks the feedback webhook's address ($1) and secret ($2, read from stdin)
# as webhookConfig() does in Zolvery's apps/server/src/feedback/webhook.ts,
# and prints the value zolvery.env takes. Errors never show either value.
feedback_value() {
  node -e '
    const fail = (why) => { process.stderr.write(why); process.exit(1); };
    const [kind, fixed] = process.argv.slice(1);
    if (kind === "url") {
      let url = null;
      try { url = new URL(fixed.trim()); } catch {}
      if (!url || url.protocol !== "https:" || url.username || url.password)
        fail("must be an https address without credentials");
      if (!/^https:\/\/[A-Za-z0-9._-]+(:[0-9]+)?([/?][A-Za-z0-9._~:\/?&=%+,-]*)?$/.test(url.href))
        fail("has characters that zolvery.env cannot hold");
      process.stdout.write(url.href);
    } else {
      const secret = require("node:fs").readFileSync(0, "utf8").trim();
      if (!secret) fail("is empty");
      if (Buffer.byteLength(secret) > 4096) fail("is longer than the 4096 bytes of the Standard tier");
      // Single quotes keep Compose from changing the value. Compose cannot
      // hold these inside them, and its errors would quote the value.
      if (/[\u0000-\u001f\u007f]/.test(secret)) fail("must be one line without control characters");
      if (/\\(?:\x27|$)/.test(secret)) fail("cannot end in a backslash or have one before a single quote");
      process.stdout.write("\x27" + secret.replaceAll("\x27", "\\\x27") + "\x27");
    }' "$@" 2>"$TMP/feedback.err"
}
# Reads the feedback webhook's settings into $TMP/in/feedback-webhook.
feedback_settings() {
  local url raw quoted
  url="$(feedback_value url "$FEEDBACK_URL" </dev/null)" || die "FEEDBACK_URL $(cat "$TMP/feedback.err")"
  raw="$(secret "$FEEDBACK_PARAM" 2>/dev/null)" || die "could not read $FEEDBACK_PARAM"
  quoted="$(printf '%s' "$raw" | feedback_value secret)" || die "$FEEDBACK_PARAM $(cat "$TMP/feedback.err")"
  printf 'FEEDBACK_WEBHOOK_URL=%s\nFEEDBACK_WEBHOOK_SECRET=%s\n' "$url" "$quoted" >"$TMP/in/feedback-webhook"
}

case "$cmd" in
  setup)
    ip="$(box_ip)" || die "the static IP $IP_NAME is not attached"
    approve "Add the zolvery tenant, create stack $STACK (bucket and an upload-only key limited to $ip), and install the proxy and daily backup timer."
    "$BOX/tenant.sh" apply zolvery --yes
    aws cloudformation deploy --region "$REGION" --stack-name "$STACK" \
      --template-file "$HERE/backups.yml" --capabilities CAPABILITY_IAM \
      --no-fail-on-empty-changeset --parameter-overrides "SourceCidr=$ip/32"
    bucket="$(output Bucket)" user="$(output Uploader)"
    mkdir "$TMP/in"
    cp "$HERE/Caddyfile" "$HERE/edge.yml" "$HERE/host.sh" "$TMP/in/"
    send install
    held="$(host key)"
    have="$(keys "$user" | tr '\t' '\n')"
    if [ -z "$held" ] || ! grep -qxF "$held" <<<"$have"; then
      for k in $have; do aws iam delete-access-key --user-name "$user" --access-key-id "$k"; done
      aws iam create-access-key --user-name "$user" --output json |
        jq -r '.AccessKey | "user = \"\(.AccessKeyId):\(.SecretAccessKey)\""' |
        "$BOX/ssh.sh" "sudo bash /srv/zolvery/host.sh setkey $bucket $REGION"
      held="$(host key)"
      [ -n "$held" ] || die "the backup key did not reach the box"
    fi
    for k in $(keys "$user"); do
      [ "$k" = "$held" ] || aws iam delete-access-key --user-name "$user" --access-key-id "$k"
    done
    echo "Zolvery's tenant is ready. Backups go to s3://$bucket/backups/"
    ;;

  deploy)
    src="${1:?usage: deploy CHECKOUT [--env FILE] [--ai on|off] [--apns on|off] [--fcm on|off] [--feedback-webhook on|off] [--apple-signin on|off] [--flags on|off] [--metrics on|off] [--analytics ask|off] [--yes]}"
    [ -f "$src/deploy/Dockerfile" ] || die "$src is not a Zolvery checkout"
    [ -z "$(git -C "$src" status --porcelain)" ] || die "$src has uncommitted changes"
    tag="zolvery:$(git -C "$src" rev-parse --short=12 HEAD)"
    mkdir "$TMP/in"
    cp "$src/deploy/compose.yml" "$HERE/host.sh" "$TMP/in/"
    if [ -n "$envfile" ]; then
      grep -qx "ORIGIN=https://$DOMAIN" "$envfile" || die "$envfile must set ORIGIN=https://$DOMAIN"
      ! grep '^FRAME_ORIGIN=.' "$envfile" | grep -qvx "FRAME_ORIGIN=https://frames.$DOMAIN" ||
        die "FRAME_ORIGIN must be empty or https://frames.$DOMAIN"
      if grep -qx "FRAME_ORIGIN=https://frames.$DOMAIN" "$envfile"; then
        ip="$(box_ip)" || die "the static IP $IP_NAME is not attached"
        framed "$ip" || die "frames.$DOMAIN has no certificate yet, so games would not load. Run serve first"
      fi
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?OPENROUTER_API_KEY[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave OPENROUTER_API_KEY out of $envfile. Use --ai on or --ai off"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?APNS_(KEY_ID|PRIVATE_KEY)[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave APNS_KEY_ID and APNS_PRIVATE_KEY out of $envfile. Use --apns on or --apns off"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?FCM_(SERVICE_ACCOUNT|ANDROID_APP_ID|ANDROID_API_KEY)[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave the FCM_ settings out of $envfile. Use --fcm on or --fcm off"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?FEEDBACK_WEBHOOK_(URL|SECRET)[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave the FEEDBACK_WEBHOOK_ settings out of $envfile. Use --feedback-webhook on or --feedback-webhook off"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?APPLE_SIGNIN_(CLIENT_ID|KEY_ID|PRIVATE_KEY)[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave the APPLE_SIGNIN_ settings out of $envfile. Use --apple-signin on or --apple-signin off"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?POSTHOG_SECRET_KEY[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave POSTHOG_SECRET_KEY out of $envfile. Use --flags on or --flags off"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?POSTHOG_PROJECT_TOKEN[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave POSTHOG_PROJECT_TOKEN out of $envfile. Use --metrics on or --metrics off"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?POSTHOG_HOST[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave POSTHOG_HOST out of $envfile. Zolvery uses the default host"
      ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?ZOLVERY_ANALYTICS[[:space:]]*[=:][[:space:]]*[^[:space:]]' "$envfile" ||
        die "leave ZOLVERY_ANALYTICS out of $envfile. Use --analytics ask or --analytics off"
      managed="$(sed -n 's/^\([A-Z0-9_]*\)=.*/\1/p' "$HERE/storage.env" | paste -sd'|' -)"
      ! grep -Eq "^[[:space:]]*(export[[:space:]]+)?($managed|ZOLVERY_DSQL_[A-Z_]*|ZOLVERY_S3_[A-Z_]*|AWS_[A-Z_]*)[[:space:]]*[=:][[:space:]]*[^[:space:]]" "$envfile" ||
        die "leave storage settings and AWS keys out of $envfile. Use --storage cloud or --storage local"
      cp "$envfile" "$TMP/in/zolvery.env"
    fi
    note=""
    case "$ai" in
      on) stored "$AI_PARAM"; note=", turning on AI game building with the key in $AI_PARAM" ;;
      off) : >"$TMP/in/ai"; note=", turning off AI game building" ;;
    esac
    apple_plan apns APNS "$apns" "iPhone notifications"
    case "$fcm" in
      on)
        for k in FCM_SERVICE_ACCOUNT FCM_ANDROID_APP_ID FCM_ANDROID_API_KEY; do
          grep -rqs "$k" "$src/apps/server/src" || die "$tag predates $k"
        done
        stored "$FCM_ACCOUNT_PARAM"
        stored "$FCM_APP_PARAM"
        stored "$FCM_API_PARAM"
        note="$note, turning on Android notifications with the service account in $FCM_ACCOUNT_PARAM"
        ;;
      off) : >"$TMP/in/fcm"; note="$note, turning off Android notifications" ;;
    esac
    case "$feedback" in
      on)
        for k in FEEDBACK_WEBHOOK_URL FEEDBACK_WEBHOOK_SECRET; do
          grep -rqs "$k" "$src/apps/server/src" || die "$tag predates $k"
        done
        feedback_value url "$FEEDBACK_URL" </dev/null >/dev/null || die "FEEDBACK_URL $(cat "$TMP/feedback.err")"
        stored "$FEEDBACK_PARAM"
        note="$note, turning on the feedback webhook with the secret in $FEEDBACK_PARAM"
        ;;
      off) : >"$TMP/in/feedback-webhook"; note="$note, turning off the feedback webhook" ;;
    esac
    apple_plan apple-signin APPLE_SIGNIN "$apple" "Sign in with Apple"
    case "$flags" in
      on)
        grep -rqs POSTHOG_SECRET_KEY "$src/apps/server/src" || die "$tag predates POSTHOG_SECRET_KEY"
        stored "$FLAGS_PARAM"; note="$note, turning on feature flags with the key in $FLAGS_PARAM"
        ;;
      off) : >"$TMP/in/flags"; note="$note, turning off feature flags" ;;
    esac
    case "$metrics" in
      on)
        grep -rqs POSTHOG_PROJECT_TOKEN "$src/apps/server/src" || die "$tag predates POSTHOG_PROJECT_TOKEN"
        stored "$METRICS_PARAM"; note="$note, turning on voice usage reporting with the token in $METRICS_PARAM"
        ;;
      off) : >"$TMP/in/metrics"; note="$note, turning off voice usage reporting" ;;
    esac
    case "$analytics" in
      ask)
        grep -rqs ZOLVERY_ANALYTICS "$src/apps/server/src" || die "$tag predates ZOLVERY_ANALYTICS"
        [ "$metrics" != off ] || die "--analytics ask needs the token that --metrics off removes"
        echo ask >"$TMP/in/analytics"
        note="$note, turning on opt-in website analytics with the token --metrics on loads"
        ;;
      off) : >"$TMP/in/analytics"; note="$note, turning off website analytics" ;;
    esac
    case "$storage" in
      cloud) "$HERE/storage.sh" env >/dev/null; note="$note, keeping its data in Aurora DSQL and S3 (moved there if it is local)" ;;
      local) note="$note, keeping its data on the box (moved back if it is remote)" ;;
    esac
    approve "Build $tag here and roll it out on the box$note${from:+, replacing its data with $from}."
    [ "$ai" != on ] || ai_key
    [ "$flags" != on ] || flags_key
    [ "$metrics" != on ] || metrics_token
    [ "$apns" != on ] || apple_key apns APNS
    [ "$fcm" != on ] || fcm_settings
    [ "$feedback" != on ] || feedback_settings
    if [ "$apple" = on ]; then
      apple_key apple-signin APPLE_SIGNIN
      echo "APPLE_SIGNIN_CLIENT_ID=$APPLE_SIGNIN_CLIENT" >>"$TMP/in/apple-signin"
    fi
    [ -z "$storage" ] || echo "$storage" >"$TMP/in/storage"
    [ "$storage" != cloud ] || "$HERE/storage.sh" inject "$TMP/in"
    [ -z "$from" ] || fetch "$from"
    docker image inspect "$tag" >/dev/null 2>&1 ||
      docker build --platform linux/amd64 -f "$src/deploy/Dockerfile" -t "$tag" "$src"
    if ! "$BOX/ssh.sh" "sudo docker image inspect $tag >/dev/null 2>&1" </dev/null; then
      docker save "$tag" | gzip | "$BOX/ssh.sh" 'gunzip | sudo docker load'
    fi
    send deploy "$tag"
    ;;

  serve)
    ip="$(box_ip)" || die "the static IP $IP_NAME is not attached"
    for name in "$DOMAIN" "frames.$DOMAIN"; do
      pointed "$ip" "$name" || die "$name must have one A record for $ip and no AAAA record first"
    done
    approve "Start Zolvery's proxy and get certificates for $DOMAIN, www.$DOMAIN, and frames.$DOMAIN."
    host serve
    for _ in $(seq 24); do
      if curl -fsS -o /dev/null --max-time 10 --resolve "$DOMAIN:443:$ip" "https://$DOMAIN/" 2>/dev/null &&
        curl -fsS -o /dev/null --max-time 10 --resolve "www.$DOMAIN:443:$ip" "https://www.$DOMAIN/" 2>/dev/null &&
        framed "$ip"; then
        echo "https://$DOMAIN and https://frames.$DOMAIN are serving"
        exit 0
      fi
      sleep 5
    done
    die "no valid certificate yet. Caddy keeps retrying. See: sudo docker logs zolvery-edge-caddy-1"
    ;;

  backup) approve "Back up Zolvery off the host now."; host backup ;;

  backups)
    bucket="$(output Bucket)"
    aws s3api list-objects-v2 --region "$REGION" --bucket "$bucket" --prefix backups/ --output json |
      jq -r '.Contents[]? | "\(.Key | ltrimstr("backups/")) \(.Size)"'
    ;;

  restore)
    mkdir "$TMP/in"
    fetch "${1:?usage: restore NAME [--yes]}"
    flag=""; [ "$yes" = 0 ] || flag=--yes
    send restore "$flag"
    ;;

  status) host status ;;
  *) usage ;;
esac
