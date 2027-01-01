#!/usr/bin/env bash
# Hosts the static Lahilo site. See README.md. Changes need --yes.
#   deploy.sh setup [--yes]           Create or update the bucket and distribution
#   deploy.sh deploy COMMIT [--yes]   Build a commit of AprovanLabs/lahilo main and publish it
#   deploy.sh cutover [--yes]         Move the domain to this site
#   deploy.sh rollback [--yes]        Move the domain back to the legacy site
#   deploy.sh status                  Show what serves the domain
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export AWS_DEFAULT_REGION=us-east-2 AWS_PAGER="" # pragma: allowlist secret
STACK=lahilo-prd-use2-web
DNS_STACK=lahilo-prd-use2-domain
LEGACY_STACK=Lahilo-Production
ARCHIVE=s3://aprovan-prd-use2-legacy-chat-archive/rollback/lahilo
REPO=https://github.com/AprovanLabs/lahilo.git
die() { echo "lahilo: $*" >&2; exit 1; }
usage() { sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

yes=0 args=()
for a in "$@"; do if [ "$a" = --yes ]; then yes=1; else args+=("$a"); fi; done
set -- "${args[@]+"${args[@]}"}"
cmd="${1:-}"
case "$cmd" in setup | deploy | cutover | rollback | status) ;; *) usage ;; esac
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
approve() { echo "$1"; [ "$yes" = 1 ] || { echo "Dry run. Add --yes to go ahead."; exit 0; }; }

out() {
  aws cloudformation describe-stacks --stack-name "$STACK" --output json 2>/dev/null |
    jq -r --arg k "$1" '.Stacks[0].Outputs[]? | select(.OutputKey == $k) | .OutputValue'
}
site() {
  BUCKET="$(out Bucket)" || die "run setup first"
  NEW="$(out Distribution)" ADDRESS="$(out Address)"
  [ -n "$NEW" ] || die "stack $STACK is incomplete"
}
legacy() {
  aws cloudformation list-stack-resources --stack-name "$LEGACY_STACK" --output json >"$TMP/legacy.json"
  OLD="$(jq -er '.StackResourceSummaries[] | select(.ResourceType == "AWS::CloudFront::Distribution") | .PhysicalResourceId' "$TMP/legacy.json")"
  OLD_ADDRESS="$(aws cloudfront get-distribution --id "$OLD" --query Distribution.DomainName --output text)"
}
holds() { aws cloudfront get-distribution --id "$1" --output json | jq -e --arg d "$DOMAIN" 'any(.Distribution.DistributionConfig.Aliases.Items[]?; . == $d)' >/dev/null; }
param() {
  aws cloudformation describe-stacks --stack-name "$DNS_STACK" --output json |
    jq -er --arg k "$1" '.Stacks[0].Parameters[] | select(.ParameterKey == $k) | .ParameterValue'
}
dns() { param DistributionDomainName; }
DOMAIN="$(param SubdomainName).$(param DomainName)"
[[ "$DOMAIN" =~ ^[a-z0-9-]+\.[a-z0-9.-]+$ ]] || die "can't read the domain from $DNS_STACK"
point() {
  [ "$(dns)" != "$1" ] || return 0
  aws cloudformation update-stack --stack-name "$DNS_STACK" --use-previous-template --parameters \
    ParameterKey=DomainName,UsePreviousValue=true ParameterKey=SubdomainName,UsePreviousValue=true \
    ParameterKey=HostedZoneId,UsePreviousValue=true "ParameterKey=DistributionDomainName,ParameterValue=$1" >/dev/null
  aws cloudformation wait stack-update-complete --stack-name "$DNS_STACK"
}
move() {
  holds "$1" && return 0
  local etag
  etag="$(aws cloudfront get-distribution --id "$1" --query ETag --output text)"
  aws cloudfront update-domain-association --domain "$DOMAIN" --target-resource "DistributionId=$1" --if-match "$etag" >/dev/null
  aws cloudfront wait distribution-deployed --id "$1"
}

# Keeps the first copy only, so a later run can't replace the original.
archive() {
  aws s3 ls "$ARCHIVE/cloudfront.json" >/dev/null 2>&1 && return 0
  local web
  web="$(jq -er '.StackResourceSummaries[] | select(.ResourceType == "AWS::S3::Bucket" and (.LogicalResourceId | test("HostingBucket"))) | .PhysicalResourceId' "$TMP/legacy.json")"
  mkdir "$TMP/old"
  aws s3 sync "s3://$web" "$TMP/old" --only-show-errors
  tar -czf "$TMP/old-web-files.tar.gz" -C "$TMP/old" .
  aws cloudformation describe-stacks --stack-name "$DNS_STACK" --query 'Stacks[0].Parameters' --output json >"$TMP/dns.json"
  aws cloudfront get-distribution-config --id "$OLD" --output json >"$TMP/cloudfront.json"
  for f in old-web-files.tar.gz dns.json cloudfront.json; do aws s3 cp "$TMP/$f" "$ARCHIVE/$f" --only-show-errors; done
}

code() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@"; }
# Checks a host serves the static site with AI off. $2, when given, is the expected commit.
check() {
  local base="https://$1" want="${2:-}" got p
  got="$(curl -fsS --max-time 20 "$base/version.json" 2>/dev/null | jq -er .commit 2>/dev/null)" || { echo "$base has no version.json" >&2; return 1; }
  [[ "$got" =~ ^[0-9a-f]{40}$ ]] && [ "${want:-$got}" = "$got" ] || { echo "$base serves $got" >&2; return 1; }
  curl -fsS --max-time 20 -D "$TMP/h" -o "$TMP/b" "$base/" || return 1
  grep -qi '^content-security-policy:' "$TMP/h" && grep -q 'id="root"' "$TMP/b" || { echo "$base/ is wrong" >&2; return 1; }
  for p in $(grep -oE '/assets/[^"]+' "$TMP/b") /content/index.json; do
    [ "$(code "$base$p")" = 200 ] || { echo "$base$p failed" >&2; return 1; }
  done
  for p in /privacy /account/privacy-policy /account/request-android-account-deletion; do
    curl -fsS --max-time 20 -o "$TMP/b" "$base$p" && grep -q 'id="delete-account"' "$TMP/b" || { echo "$base$p failed" >&2; return 1; }
  done
  [ "$(curl -fsS --max-time 20 "$base/api/ai/status" | jq -r .mode)" = off ] || { echo "$base: AI is not off" >&2; return 1; }
  [ "$(code -X POST "$base/api/ai")" = 403 ] || { echo "$base accepts writes" >&2; return 1; }
  echo "$base serves $got with AI off"
}
settle() {
  for _ in $(seq 12); do check "$@" && return 0; sleep 10; done
  return 1
}

type_of() {
  case "$1" in
    html) echo 'text/html; charset=utf-8' ;;
    js) echo 'text/javascript; charset=utf-8' ;;
    css) echo 'text/css; charset=utf-8' ;;
    json) echo 'application/json' ;;
    svg) echo 'image/svg+xml' ;;
    png) echo 'image/png' ;;
    jpg | jpeg) echo 'image/jpeg' ;;
    webp) echo 'image/webp' ;;
    ico) echo 'image/x-icon' ;;
    woff2) echo 'font/woff2' ;;
    webmanifest) echo 'application/manifest+json' ;;
    txt | md) echo 'text/plain; charset=utf-8' ;;
    xml) echo 'application/xml' ;;
    *) return 1 ;;
  esac
}
# upload DIR PREFIX CACHE [EXCLUDE...]
upload() {
  local dir="$1" prefix="$2" cache="$3" ext type skip=() x
  shift 3
  for x in "$@"; do skip+=(--exclude "$x"); done
  for ext in $(cd "$dir" && find . -type f | sed 's/.*\.//' | sort -u); do
    type="$(type_of "$ext")" || die "no content type for .$ext"
    aws s3 cp "$dir" "s3://$BUCKET/$prefix" --recursive --only-show-errors --exclude '*' --include "*.$ext" \
      "${skip[@]+"${skip[@]}"}" --content-type "$type" --cache-control "$cache"
  done
}
# The build sees none of this shell's credentials or settings.
clean() { env -i PATH="$PATH" HOME="$HOME" CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 "$@"; }

case "$cmd" in
  setup)
    live=false
    id="$(out Distribution || true)"
    if [ -n "$id" ] && holds "$id"; then live=true; fi
    approve "Create or update stack $STACK for $DOMAIN."
    cert="$(aws ssm get-parameter --region us-east-1 --name /aprovan/prd/web/certificate-arn --query Parameter.Value --output text)"
    awk -v f="$HERE/edge.js" '/# edge.js/ { print "      FunctionCode: |"; while ((getline l < f) > 0) print "        " l; next } 1' \
      "$HERE/site.yml" >"$TMP/site.yml"
    aws cloudformation deploy --stack-name "$STACK" --template-file "$TMP/site.yml" --no-fail-on-empty-changeset \
      --parameter-overrides "Domain=$DOMAIN" "Certificate=$cert" "Live=$live"
    site
    echo "Ready at https://$ADDRESS"
    ;;
  deploy)
    sha="${2:-}"
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "give the full commit SHA"
    site
    approve "Build $sha of $REPO with AI off and publish it to s3://$BUCKET."
    git clone -q --no-checkout "$REPO" "$TMP/src"
    git -C "$TMP/src" merge-base --is-ancestor "$sha" origin/main || die "$sha is not on main"
    git -C "$TMP/src" checkout -q --detach "$sha"
    (
      cd "$TMP/src"
      clean pnpm install --frozen-lockfile
      clean pnpm test
      clean VITE_LAHILO_STATIC=1 LAHILO_COMMIT="$sha" pnpm build
    )
    dist="$TMP/src/dist"
    [ "$(jq -r .commit "$dist/version.json")" = "$sha" ] || die "version.json names another commit"
    for f in index.html privacy.html content/index.json; do [ -f "$dist/$f" ] || die "the build has no $f"; done
    ! grep -rq '/api/ai/status' "$dist/assets" || die "this build still asks for AI status"
    for ext in $(find "$dist" -type f | sed 's/.*\.//' | sort -u); do type_of "$ext" >/dev/null || die "no content type for .$ext"; done
    # Earlier assets stay, so tabs opened before this release keep working.
    upload "$dist/assets" assets/ 'public, max-age=31536000, immutable'
    upload "$dist" '' no-cache 'assets/*' index.html version.json
    for f in index.html version.json; do
      aws s3 cp "$dist/$f" "s3://$BUCKET/$f" --only-show-errors --content-type "$(type_of "${f#*.}")" --cache-control no-cache
    done
    inv="$(aws cloudfront create-invalidation --distribution-id "$NEW" --paths '/*' --query Invalidation.Id --output text)"
    aws cloudfront wait invalidation-completed --distribution-id "$NEW" --id "$inv"
    settle "$ADDRESS" "$sha"
    ;;
  cutover)
    site
    legacy
    holds "$OLD" || holds "$NEW" || die "another distribution holds $DOMAIN"
    check "$ADDRESS"
    approve "Move $DOMAIN from the legacy distribution $OLD to $NEW."
    if holds "$OLD"; then archive; fi
    move "$NEW"
    if ! settle "$DOMAIN"; then
      move "$OLD"
      point "$OLD_ADDRESS"
      die "checks failed, so $DOMAIN is back on the legacy site"
    fi
    point "$ADDRESS"
    echo "$DOMAIN is live on $NEW"
    ;;
  rollback)
    site
    legacy
    approve "Move $DOMAIN back to the legacy distribution $OLD."
    point "$OLD_ADDRESS"
    move "$OLD"
    echo "$DOMAIN is back on the legacy site"
    ;;
  status)
    site
    legacy
    if holds "$NEW"; then echo "$DOMAIN: this site ($NEW)"
    elif holds "$OLD"; then echo "$DOMAIN: legacy site ($OLD)"
    else echo "$DOMAIN: neither distribution"; fi
    echo "DNS: $(dns)"
    echo "Site: https://$ADDRESS $(curl -fsS --max-time 20 "https://$ADDRESS/version.json" 2>/dev/null || echo '(empty)')"
    ;;
  *) usage ;;
esac
