#!/usr/bin/env bash
# Publishes sw.js over the retired Chat app's service workers.
set -euo pipefail
cd "$(dirname "$0")"
BUCKET="$(aws ssm get-parameter --region us-east-1 --name /aprovan/prd/web/bucket --query Parameter.Value --output text)"
for prefix in chat workspace; do
  aws s3 cp sw.js "s3://$BUCKET/$prefix/sw.js" --region us-east-1 \
    --content-type "application/javascript; charset=utf-8" \
    --cache-control "public,max-age=0,must-revalidate"
done
