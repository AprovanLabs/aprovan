#!/usr/bin/env bash
# Deploys the box stack. Refuses when that would replace a live instance or
# create an empty one beside a box that was restored from a snapshot.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=cdk.out/box
APP="node dist/box.js"
die() { echo "box: $*" >&2; exit 1; }

cdk synth --quiet --app "$APP" -o "$OUT"
read -r STACK REGION BUNDLE < <(node -e '
const fs = require("fs"), out = process.argv[1];
const read = (f) => JSON.parse(fs.readFileSync(out + "/" + f, "utf8"));
const all = read("manifest.json").artifacts;
const a = Object.values(all).find((x) => x.type === "aws:cloudformation:stack");
const box = read(a.properties.templateFile).Resources.Box.Properties;
console.log(box.InstanceName, a.environment.split("/").pop(), box.BundleId);' "$OUT")

live="$(aws lightsail get-instances --region "$REGION" --output text \
  --query "instances[?starts_with(name, '$STACK') || tags[?key=='box' && value=='$STACK']].[name,bundleId]")"
while read -r name bundle; do
  [ -n "$name" ] || continue
  [ "$name" = "$STACK" ] || die "$name is the live box and was made from a snapshot. Deploying would create an empty $STACK"
  [ "$bundle" = "$BUNDLE" ] || die "$name runs $bundle. Deploying $BUNDLE would replace it with an empty instance. Resize from a snapshot instead"
done <<<"$live"

exec cdk deploy --all --app "$OUT" "$@"
