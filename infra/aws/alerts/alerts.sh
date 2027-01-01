#!/usr/bin/env bash
# Email delivery for PostHog log alerts. See README.md.
#   alerts.sh setup [--yes]    Create or update the relay and store the PostHog token
#   alerts.sh rotate [--yes]   Replace the webhook key. Update every alert afterward
#   alerts.sh url [check]      Print the webhook address. `check` logs without emailing
#   alerts.sh status           Show recent alerts the relay received
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export AWS_DEFAULT_REGION=us-east-2 AWS_PAGER="" # pragma: allowlist secret
STACK=aprovan-prd-use2-alerts
KEY=/aprovan/prd/alerts/relay-key # pragma: allowlist secret
TOKEN=/aprovan/prd/alerts/posthog-token # pragma: allowlist secret
LOGS=/aprovan/prd/alert-relay
die() { echo "alerts: $*" >&2; exit 1; }
usage() { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
umask 077

# Prints nothing when the parameter doesn't exist, and fails on other errors.
get() {
  local out
  out="$(aws ssm get-parameter --name "$1" --with-decryption --query Parameter.Value --output text 2>&1)" && { echo "$out"; return; }
  [[ "$out" == *ParameterNotFound* ]] || { echo "$out" >&2; return 1; }
}
put() { aws ssm put-parameter --name "$1" --type SecureString --overwrite --value file:///dev/stdin >/dev/null; }
url() {
  aws cloudformation describe-stacks --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='Url'].OutputValue" --output text
}

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

deploy() {
  local topic token key hash
  topic="$(aws sns list-topics --output json | jq -r '[.Topics[].TopicArn | select(test("-glb-billing-BillingAlertTopic-"))][0] // ""')"
  [ -n "$topic" ] || die "no billing alert topic. Deploy infra/aws/templates/billing.yml first"
  token="${POSTHOG_PROJECT_TOKEN:-}"
  [ -n "$token" ] || token="$(get "$TOKEN")"
  [[ "$token" =~ ^phc_[A-Za-z0-9]+$ ]] || die "set POSTHOG_PROJECT_TOKEN to the phc_ project token"
  key="$(get "$KEY")"
  [ "$1" = keep ] && [ -n "$key" ] || key="$(openssl rand -hex 24)"
  hash="$(printf %s "$key" | sha256sum | cut -d' ' -f1)"
  awk -v f="$HERE/relay.cjs" '/# relay.cjs/ { print "        ZipFile: |"; while ((getline l < f) > 0) print "          " l; next } 1' \
    "$HERE/relay.yml" >"$tmp"
  printf %s "$token" | put "$TOKEN"
  printf %s "$key" | put "$KEY"
  aws cloudformation deploy --stack-name "$STACK" --template-file "$tmp" --capabilities CAPABILITY_IAM \
    --no-fail-on-empty-changeset --parameter-overrides "Topic=$topic" "KeyHash=$hash"
}

approve() { echo "$1"; [ "${2:-}" = --yes ] || { echo "Dry run. Add --yes to go ahead."; exit 0; }; }

case "${1:-}" in
  setup) approve "Create or update stack $STACK, which emails PostHog alerts through the billing alert topic." "${2:-}"; deploy keep ;;
  rotate) approve "Replace the webhook key. Alerts stop arriving until each has the new address." "${2:-}"; deploy rotate ;;
  url)
    mode=alert
    [ "${2:-}" != check ] || mode=check
    u="$(url)" || die "run setup first"
    echo "$u$mode/$(get "$KEY")"
    ;;
  status)
    aws logs filter-log-events --log-group-name "$LOGS" --filter-pattern '"alert"' \
      --start-time $((($(date +%s) - 86400) * 1000)) --output json |
      jq -r '.events[] | "\(.timestamp / 1000 | floor | todate) \(.message | capture("(?<j>\\{.*\\})").j)"'
    ;;
  *) usage ;;
esac
