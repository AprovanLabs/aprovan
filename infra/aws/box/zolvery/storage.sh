#!/usr/bin/env bash
# Aurora DSQL and S3 storage for Zolvery. See STORAGE.md. Changes need --yes.
#   storage.sh setup [--yes]                 Create or update the live cluster, bucket, and role
#   storage.sh key [--yes]                   Make a second server key, to rotate
#   storage.sh retire [--yes]                Delete every server key but the newest
#   storage.sh env                           Print the settings deploy.sh injects (no secret)
#   storage.sh clear [--yes]                 Empty the live cluster and bucket after a rollback
#   storage.sh test-setup [--yes]            Create or update the validation cluster and bucket
#   storage.sh test [--schema NAME] -- CMD   Run CMD against validation storage
#   storage.sh test-reset [--yes]            Empty validation storage
#   storage.sh status
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REGION=us-east-2 # pragma: allowlist secret
STACK=prd-use2-zolvery-storage
TEST_STACK=test-use2-zolvery-storage
IP_NAME=prd-use2-box-ip
# The Cognito pool `zolvery-players`. Accounts are tied to it, so it is fixed.
POOL=${REGION}_xu3V9tzku
KEY_PARAM=/aprovan/prd/zolvery/storage-key # pragma: allowlist secret
ROLE=zolvery
SCHEMA=zolvery
TEST_SCHEMAS="test_zolvery test_1 test_2 test_3 test_4"
die() { echo "zolvery storage: $*" >&2; exit 1; }
usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
export AWS_DEFAULT_REGION=$REGION AWS_PAGER=""
umask 077
cmd="${1:-}"
[ $# -eq 0 ] || shift

# Hands this shell's AWS credentials to dsql.mjs.
admin() {
  (
    while IFS='=' read -r k v; do export "$k=$v"; done < <(aws configure export-credentials --format env-no-export)
    unset DSQL_TOKEN
    node "$HERE/dsql.mjs" "$@"
  )
}
outputs() {
  aws cloudformation describe-stacks --stack-name "$1" --output json |
    jq -c '.Stacks[0].Outputs | map({(.OutputKey): .OutputValue}) | add'
}
get() { jq -er --arg k "$1" '.[$k]' <<<"$o"; }
keys() { aws iam list-access-keys --user-name "$1" --output json | jq -r '.AccessKeyMetadata | sort_by(.CreateDate)[] | .AccessKeyId'; }
# The account's billing alerts, when it has them.
alerts() { aws sns list-topics --output json | jq -r '[.Topics[].TopicArn | select(test("-glb-billing-BillingAlertTopic-"))][0] // ""'; }
stack() {
  local topic
  topic="$(alerts)"
  aws cloudformation deploy --stack-name "$1" --template-file "$HERE/$2" --capabilities "$3" \
    --no-fail-on-empty-changeset --parameter-overrides "AlertTopic=$topic" "${@:4}"
}

# Fills in storage.env. Secrets arrive through the environment, off the command list.
render() {
  K_ID="$1" K_SECRET="$2" E="$3" U="$ROLE" S="$4" B="$5" R="$REGION" awk '
    /^[[:space:]]*(#|$)/ { next }
    !/^[A-Z][A-Z0-9_]*=[A-Za-z0-9_{}./:-]*$/ { print "storage.env: bad line " NR > "/dev/stderr"; exit 1 }
    {
      gsub(/\{endpoint\}/, ENVIRON["E"]); gsub(/\{user\}/, ENVIRON["U"]); gsub(/\{schema\}/, ENVIRON["S"])
      gsub(/\{bucket\}/, ENVIRON["B"]); gsub(/\{region\}/, ENVIRON["R"])
      if ($0 ~ /\{[a-z_]+\}/ && $0 !~ /=\{key_(id|secret)\}$/) { print "storage.env: unknown value on line " NR > "/dev/stderr"; exit 1 }
      sub(/=\{key_id\}$/, "=" ENVIRON["K_ID"]); sub(/=\{key_secret\}$/, "=" ENVIRON["K_SECRET"])
      print
    }' "$HERE/storage.env"
}
stored() { aws ssm get-parameter --name "$KEY_PARAM" --with-decryption --output json | jq -er '.Parameter | select(.Type == "SecureString") | .Value'; }
newkey() {
  local made id
  made="$(aws iam create-access-key --user-name "$1" --output json)" || die "could not make a key"
  id="$(jq -r .AccessKey.AccessKeyId <<<"$made")"
  jq -r '.AccessKey | "\(.AccessKeyId):\(.SecretAccessKey)"' <<<"$made" |
    aws ssm put-parameter --name "$KEY_PARAM" --type SecureString --tier Standard --overwrite --value file:///dev/stdin >/dev/null ||
    { aws iam delete-access-key --user-name "$1" --access-key-id "$id"; die "could not store the key"; }
}

if [ "$cmd" = test ]; then
  schema="${TEST_SCHEMAS%% *}"
  if [ "${1:-}" = --schema ]; then schema="${2:-}"; shift 2; fi
  [[ " $TEST_SCHEMAS " == *" $schema "* ]] || die "--schema is one of: $TEST_SCHEMAS"
  [ "${1:-}" != -- ] || shift
  [ $# -gt 0 ] || usage
  o="$(outputs "$TEST_STACK")"
  creds="$(aws sts assume-role --role-arn "$(get TesterArn)" --role-session-name zolvery-test --duration-seconds 3600 --output json)"
  vars="$(render "$(jq -r .Credentials.AccessKeyId <<<"$creds")" "$(jq -r .Credentials.SecretAccessKey <<<"$creds")" \
    "$(get Endpoint)" "$schema" "$(get Bucket)")"
  unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_SECURITY_TOKEN
  export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true
  while IFS='=' read -r k v; do export "$k=$v"; done <<<"$vars"
  AWS_SESSION_TOKEN="$(jq -r .Credentials.SessionToken <<<"$creds")"
  export AWS_SESSION_TOKEN AWS_REGION=$REGION
  echo "Using validation storage, schema $schema, for one hour" >&2
  exec "$@"
fi

yes=0
[ "${1:-}" != --yes ] || yes=1
approve() { echo "$1"; [ "$yes" = 1 ] || { echo "Dry run. Add --yes to go ahead."; exit 0; }; }

case "$cmd" in
  setup)
    ip="$(aws lightsail get-static-ip --static-ip-name "$IP_NAME" --output json | jq -er '.staticIp | select(.isAttached) | .ipAddress')" ||
      die "the static IP $IP_NAME is not attached"
    name="$(aws cognito-idp describe-user-pool --user-pool-id "$POOL" --query UserPool.Name --output text)" ||
      die "could not find the user pool $POOL"
    [ "$name" = zolvery-players ] || die "$POOL is not the zolvery-players pool"
    approve "Create or update stack $STACK: a DSQL cluster and a private bucket, usable from $ip only, and let the server remove users of the pool $POOL."
    stack "$STACK" storage.yml CAPABILITY_IAM "SourceCidr=$ip/32" "UserPool=$POOL"
    o="$(outputs "$STACK")"
    admin grant "$(get Endpoint)" "$(get ServerArn)" "$ROLE" "$SCHEMA"
    echo "Ready: $(get Endpoint), s3://$(get Bucket)"
    ;;

  key)
    o="$(outputs "$STACK")"
    user="$(get Server)"
    have="$(keys "$user" | wc -l)"
    [ "$have" -lt 2 ] || die "two keys exist. Run: storage.sh retire --yes"
    approve "Make a key for $user and store it in $KEY_PARAM. The next deploy --storage cloud hands it to the server."
    newkey "$user"
    echo "Stored a new key."
    ;;

  retire)
    o="$(outputs "$STACK")"
    user="$(get Server)"
    keep="$(stored | cut -d: -f1)"
    all="$(keys "$user")"
    grep -qxF "$keep" <<<"$all" || die "the stored key is not one of $user's"
    old="$(grep -vxF "$keep" <<<"$all" || true)"
    [ -n "$old" ] || { echo "Only the newest key exists."; exit 0; }
    approve "Delete the older key of $user. Deploy with --storage cloud first, or the server loses access."
    for k in $old; do aws iam delete-access-key --user-name "$user" --access-key-id "$k"; done
    ;;

  env) o="$(outputs "$STACK")"; render '<id>' '<secret>' "$(get Endpoint)" "$SCHEMA" "$(get Bucket)" ;;
  # For deploy.sh only. Writes the settings with the key into a folder.
  inject)
    o="$(outputs "$STACK")"
    if [ -z "$(keys "$(get Server)")" ]; then
      # The first move makes the key. IAM needs a moment to know it.
      newkey "$(get Server)"
      sleep 15
    fi
    pair="$(stored 2>/dev/null)" || die "no key in $KEY_PARAM. Run: storage.sh key --yes"
    [[ "$pair" =~ ^([A-Z0-9]{16,128}):([A-Za-z0-9/+=]{30,128})$ ]] || die "$KEY_PARAM does not hold a key"
    id="${BASH_REMATCH[1]}" secret="${BASH_REMATCH[2]}"
    keys "$(get Server)" | grep -qxF "$id" || die "the key in $KEY_PARAM no longer exists"
    dir="${1:?}"
    render "$id" "$secret" "$(get Endpoint)" "$SCHEMA" "$(get Bucket)" >"$dir/storage.env"
    printf 'ENDPOINT=%s\nUSER=%s\nSCHEMA=%s\nBUCKET=%s\nREGION=%s\nKEY_ID=%s\nKEY_SECRET=%s\n' \
      "$(get Endpoint)" "$ROLE" "$SCHEMA" "$(get Bucket)" "$REGION" "$id" "$secret" >"$dir/storage.conf"
    cp "$HERE/dsql.mjs" "$dir/"
    ;;

  clear)
    o="$(outputs "$STACK")"
    approve "Delete every table in schema $SCHEMA and every object in s3://$(get Bucket)."
    mode="$("$HERE/../ssh.sh" 'sudo bash /srv/zolvery/host.sh storage' </dev/null)" || die "could not ask the box which storage is live"
    [ "$mode" = local ] || die "the box is using $mode storage. Move it back to local first"
    echo "Dropped $(admin clear "$(get Endpoint)" admin "$SCHEMA") tables"
    echo "Deleted $(admin empty "$REGION" "$(get Bucket)") objects"
    "$HERE/../ssh.sh" 'sudo bash /srv/zolvery/host.sh cleared' </dev/null
    ;;

  test-setup)
    approve "Create or update stack $TEST_STACK for validation."
    stack "$TEST_STACK" validation.yml CAPABILITY_NAMED_IAM
    o="$(outputs "$TEST_STACK")"
    # shellcheck disable=SC2086
    admin grant "$(get Endpoint)" "$(get TesterArn)" "$ROLE" $TEST_SCHEMAS
    echo "Ready: $(get Endpoint), s3://$(get Bucket)"
    ;;

  test-reset)
    o="$(outputs "$TEST_STACK")"
    approve "Delete every table and object in validation storage."
    echo "Dropped $(admin clear "$(get Endpoint)" admin) tables"
    echo "Deleted $(admin empty "$REGION" "$(get Bucket)") objects"
    ;;

  status)
    for s in "$STACK" "$TEST_STACK"; do
      o="$(outputs "$s" 2>/dev/null)" || { echo "$s: not created"; continue; }
      dpu="$(aws cloudwatch get-metric-statistics --namespace AWS/AuroraDSQL --metric-name TotalDPU \
        --dimensions "Name=ClusterId,Value=$(get Cluster)" --statistics Sum --period 86400 \
        --start-time "$(date -u -d '-1 day' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" --output json |
        jq '[.Datapoints[].Sum] | add // 0 | round')"
      echo "$s: $(get Endpoint) ($(admin count "$(get Endpoint)" admin) tables, $dpu DPU in 24h), s3://$(get Bucket) ($([ "$(admin objects "$REGION" "$(get Bucket)")" = 0 ] && echo empty || echo 'has objects'))"
    done
    aws cloudwatch describe-alarms --alarm-name-prefix zolvery-storage --output json |
      jq -r '.MetricAlarms[] | "\(.AlarmName): \(.StateValue)"'
    ;;
  *) usage ;;
esac
