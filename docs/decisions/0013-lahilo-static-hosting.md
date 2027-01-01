# 0013. Lahilo is a static site on its own CloudFront distribution

- **Status**: accepted
- **Date**: 2027-01-01
- **Origin**: Launching the rebuilt Lahilo with AI assistance off

## Context

The rebuilt Lahilo keeps reader data in the browser and needs a server only
for optional AI assistance. Its domain belonged to the earlier app, whose
stack and data had to stay available for rollback.

## Decision

`infra/aws/lahilo` hosts the static build in a bucket and distribution of its
own. The domain moves between the new and the legacy distribution with
CloudFront's `update-domain-association`. Aprovan deploys by hand from a
named commit.

## Alternatives

- **A container on the shared box**: lost. It adds nothing while AI is off,
  and moving DNS to the box causes a short outage.
- **Reusing the legacy distribution**: lost. It would rewrite a resource of a
  stack that has drifted and can't be previewed before the switch.

## Consequences

- Hosting fits in the free tier, and switching back takes about a minute.
- Live AI would need a server elsewhere, reached through `/api/*` on this
  distribution.
- The legacy distribution lacks the alias its template declares.
