#!/usr/bin/env bash
# Shows or applies changes to one core stack.
#
#   ./core.sh diff <main|web|ci>
#   ./core.sh deploy <main|web|ci>
set -euo pipefail
cd "$(dirname "$0")"
die() { echo "core: $*" >&2; exit 1; }

ACTION="${1:-}"
case "${2:-}" in
  main) STACK="aprovan-${ENVIRONMENT:-prd}-use2-main" REGION=us-east-2 ;;
  ci) STACK="aprovan-${ENVIRONMENT:-prd}-use2-ci" REGION=us-east-2 ;;
  web) STACK="aprovan-${ENVIRONMENT:-prd}-glb-web" REGION=us-east-1 ;;
  *) die "usage: core.sh <diff|deploy> <main|web|ci>" ;;
esac
[[ "$ACTION" == diff || "$ACTION" == deploy ]] || die "usage: core.sh <diff|deploy> <main|web|ci>"

# A missing stack means the names are wrong, and deploying would create a copy.
aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" >/dev/null ||
  die "stack $STACK was not found in $REGION"

# CDK runs esbuild from the repository root, where it isn't installed.
export PATH="$PWD/node_modules/.bin:$PATH"
OUT=cdk.out/core
tsc
cdk synth --quiet -o "$OUT"

if [ "$ACTION" = diff ]; then
  # Compares templates only, so nothing is created in AWS.
  exec cdk diff "$STACK" --exclusively --app "$OUT" --method=template
fi
exec cdk deploy "$STACK" --exclusively --app "$OUT" --require-approval any-change
