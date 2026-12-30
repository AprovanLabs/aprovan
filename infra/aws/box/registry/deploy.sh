#!/usr/bin/env bash
# Hosts the Registry service on the shared box. See README.md. Changes need --yes.
#   deploy.sh deploy [--admit RULE] [--oauth FILE|off] [--yes]   Set up and roll out this commit
#   deploy.sh invite EMAIL [--group registry|workspace] [--yes]  Add an account to a group
#   deploy.sh uninvite EMAIL [--group registry|workspace] [--yes]
#   deploy.sh rollback [--yes]                                   Return to the previous release
#   deploy.sh stop [--yes]                                       Take the service offline
#   deploy.sh status | logs
#   deploy.sh admin accounts | requests | disable WHO | enable WHO
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BOX="$(dirname "$HERE")"
ROOT="$(cd "$HERE/../../../.." && pwd)"
REGION=us-east-2 # pragma: allowlist secret
ZONE_NAME=aprovan.com
DOMAIN="registry.$ZONE_NAME"
die() { echo "registry: $*" >&2; exit 1; }
usage() { sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

yes=0 admit="" oauth="" group=registry args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) yes=1 ;;
    --admit) admit="${2:?--admit needs a rule}"; shift ;;
    --oauth) oauth="${2:?--oauth needs a file or off}"; shift ;;
    --group) group="${2:?--group needs a name}"; shift ;;
    *) args+=("$1") ;;
  esac
  shift
done
set -- "${args[@]+"${args[@]}"}"
cmd="${1:-}"
[ $# -eq 0 ] || shift
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
approve() { echo "$1"; [ "$yes" = 1 ] || { echo "Dry run. Add --yes to go ahead."; exit 0; }; }
host() { "$BOX/ssh.sh" "sudo bash /srv/registry/host.sh $*" </dev/null; }

pool() {
  SHARED="$(aws ssm get-parameter --region "$REGION" --name /aprovan/prd/env --query Parameter.Value --output text)"
  POOL="$(sed -n 's/^COGNITO_USER_POOL_ID=//p' <<<"$SHARED")"
  ISSUER="$(sed -n 's/^COGNITO_AUTHORITY=//p' <<<"$SHARED")"
  [ -n "$POOL" ] && [ -n "$ISSUER" ] || die "no user pool in the shared settings"
}
idp() { aws cognito-idp "$@" --region "$REGION" --user-pool-id "$POOL"; }
ensure_group() {
  idp get-group --group-name "$1" >/dev/null 2>&1 ||
    idp create-group --group-name "$1" --description "$2" >/dev/null
}

case "$cmd" in
  deploy)
    [ -z "$(git -C "$ROOT" status --porcelain)" ] || die "commit or stash local changes first"
    image="hosted-registry:$(git -C "$ROOT" rev-parse --short=12 HEAD)"
    [[ -z "$admit" || "$admit" =~ ^(group:[A-Za-z0-9_-]+|subjects:[A-Za-z0-9,-]+|anyone)$ ]] ||
      die "--admit takes group:NAME, subjects:A,B, or anyone"
    mkdir "$TMP/in"
    if [ "$oauth" = off ]; then : >"$TMP/in/oauth.env"
    elif [ -n "$oauth" ]; then
      grep -vE '^[[:space:]]*(#.*)?$' "$oauth" >"$TMP/in/oauth.env" || die "$oauth holds no settings"
      ! grep -qvE '^REGISTRY_OAUTH_[A-Z0-9_]+=[^"'"'"'$\\]+$' "$TMP/in/oauth.env" ||
        die "$oauth may hold only REGISTRY_OAUTH_<NAME>=<value> lines"
    fi
    approve "Build $image and run it at https://$DOMAIN${admit:+, admitting $admit}."

    ip="$(aws lightsail get-static-ip --region "$REGION" --static-ip-name prd-use2-box-ip --output json |
      jq -er '.staticIp | select(.isAttached) | .ipAddress')" || die "the box's static IP is not attached"
    zone="$(aws route53 list-hosted-zones-by-name --dns-name "$ZONE_NAME" --max-items 1 --output json |
      jq -er --arg z "$ZONE_NAME." '.HostedZones[] | select(.Name == $z) | .Id')" || die "no hosted zone for $ZONE_NAME"
    have="$(aws route53 list-resource-record-sets --hosted-zone-id "$zone" --output json |
      jq -c --arg n "$DOMAIN." '[.ResourceRecordSets[] | select(.Name == $n)]')"
    [ "$have" = "[]" ] || jq -e --arg ip "$ip" 'length == 1 and .[0].Type == "A" and .[0].ResourceRecords[0].Value == $ip' <<<"$have" >/dev/null ||
      die "$DOMAIN already has another DNS record"

    # Build before changing anything.
    docker image inspect "$image" >/dev/null 2>&1 ||
      docker build --platform linux/amd64 -f "$ROOT/packages/hosted-registry/Dockerfile" -t "$image" "$ROOT"

    # Applying routes replaces them all, so never drop one that is live.
    live="$("$BOX/ssh.sh" 'cat /etc/box-router/routes' </dev/null)"
    want="$("$BOX/router.sh" apply | grep -v '^Dry run')"
    lost="$(comm -23 <(sort <<<"$live") <(sort <<<"$want"))"
    [ -z "$lost" ] || die "routes.conf lacks live routes: $lost"
    "$BOX/tenant.sh" apply registry --yes </dev/null
    [ -z "$(comm -13 <(sort <<<"$live") <(sort <<<"$want"))" ] || "$BOX/router.sh" apply --yes

    if [ "$have" = "[]" ]; then
      aws route53 change-resource-record-sets --hosted-zone-id "$zone" --change-batch \
        "{\"Changes\":[{\"Action\":\"CREATE\",\"ResourceRecordSet\":{\"Name\":\"$DOMAIN\",\"Type\":\"A\",\"TTL\":300,\"ResourceRecords\":[{\"Value\":\"$ip\"}]}}]}" >/dev/null
    fi

    pool
    ensure_group registry "May use hosted Registry while it is invite-only"
    ensure_group workspace "Has Workspace access"
    name="registry-$DOMAIN"
    client="$(idp list-user-pool-clients --max-results 60 --output json |
      jq -r --arg n "$name" '.UserPoolClients[] | select(.ClientName == $n) | .ClientId')"
    [[ "$client" != *$'\n'* ]] || die "more than one sign-in client is named $name"
    if [ -n "$client" ]; then
      idp describe-user-pool-client --client-id "$client" --output json |
        jq -e --arg cb "https://$DOMAIN/auth/callback" '.UserPoolClient |
          .ClientSecret == null and .CallbackURLs == [$cb] and
          ((.AllowedOAuthScopes // []) | sort) == ["email", "openid"]' >/dev/null ||
        die "sign-in client $client is not the one this script creates"
    else
      # The service discards tokens after sign-in, so they are short-lived.
      client="$(idp create-user-pool-client --client-name "$name" \
        --supported-identity-providers COGNITO \
        --allowed-o-auth-flows-user-pool-client --allowed-o-auth-flows code \
        --allowed-o-auth-scopes openid email \
        --callback-urls "https://$DOMAIN/auth/callback" \
        --logout-urls "https://$DOMAIN/auth/signed-out" \
        --explicit-auth-flows ALLOW_USER_SRP_AUTH ALLOW_REFRESH_TOKEN_AUTH \
        --prevent-user-existence-errors ENABLED --enable-token-revocation \
        --id-token-validity 5 --access-token-validity 5 --refresh-token-validity 60 \
        --token-validity-units IdToken=minutes,AccessToken=minutes,RefreshToken=minutes \
        --query UserPoolClient.ClientId --output text)"
    fi
    # Managed login shows no page for a client without a style.
    login="$(sed -n 's#^COGNITO_DOMAIN=https://\([a-z0-9-]*\)\.auth\..*#\1#p' <<<"$SHARED")"
    [ -n "$login" ] || die "no sign-in domain in the shared settings"
    version="$(aws cognito-idp describe-user-pool-domain --region "$REGION" --domain "$login" \
      --query DomainDescription.ManagedLoginVersion --output text)"
    if [ "$version" = 2 ] && ! style="$(idp describe-managed-login-branding-by-client --client-id "$client" 2>&1 >/dev/null)"; then
      [[ "$style" == *ResourceNotFoundException* ]] || die "$style"
      idp create-managed-login-branding --client-id "$client" --use-cognito-provided-values >/dev/null
    fi

    [ -n "$admit" ] || admit="$("$BOX/ssh.sh" 'sudo sed -n "s/^ADMIT=//p" /srv/registry/registry.env 2>/dev/null || true' </dev/null)"
    printf 'OIDC_ISSUER=%s\nOIDC_CLIENT_ID=%s\nADMIT=%s\n' "$ISSUER" "$client" "${admit:-group:registry}" >"$TMP/in/registry.env"

    "$BOX/ssh.sh" "sudo docker image inspect $image >/dev/null 2>&1" </dev/null ||
      docker save "$image" | gzip -1 | "$BOX/ssh.sh" 'gunzip | sudo docker load'
    cp "$HERE/compose.yml" "$HERE/Caddyfile" "$HERE/host.sh" "$TMP/in/"
    tar -C "$TMP/in" -c . | "$BOX/ssh.sh" "sudo bash -c 'set -e; umask 077; t=\$(mktemp -d -p /srv/registry); trap \"rm -rf \$t\" EXIT; tar -x -C \$t; bash \$t/host.sh deploy \$t $image'"

    for _ in $(seq 30); do
      if curl -fsS --max-time 10 --resolve "$DOMAIN:443:$ip" "https://$DOMAIN/session" 2>/dev/null | jq -e '.signedIn == false' >/dev/null; then
        echo "Serving https://$DOMAIN"
        exit 0
      fi
      sleep 5
    done
    die "https://$DOMAIN is not answering. See: deploy.sh logs"
    ;;

  invite|uninvite)
    who="${1:?usage: $cmd EMAIL [--yes]}"
    case "$group" in registry|workspace) ;; *) die "--group takes registry or workspace" ;; esac
    approve "$cmd $who ($group)"
    pool
    if [ "$cmd" = invite ]; then
      ensure_group registry "May use hosted Registry while it is invite-only"
      ensure_group workspace "Has Workspace access"
      idp admin-add-user-to-group --username "$who" --group-name "$group"
    else
      idp admin-remove-user-from-group --username "$who" --group-name "$group"
      echo "Open sessions last up to seven days and MCP tokens up to 90. To cut access now: deploy.sh admin disable $who"
    fi
    ;;
  rollback) approve "Return to the previous release."; host rollback ;;
  stop) approve "Stop hosted Registry. Deploying again starts it."; host stop ;;
  status|logs) host "$cmd" ;;
  admin)
    for a in "$@"; do [[ "$a" =~ ^[A-Za-z0-9._@+-]+$ ]] || die "bad argument"; done
    host admin "$@"
    ;;
  *) usage ;;
esac
