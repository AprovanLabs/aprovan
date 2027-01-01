# Lahilo hosting

The `lahilo` subdomain of Aprovan's site serves the static build of
[AprovanLabs/lahilo](https://github.com/AprovanLabs/lahilo) from a private S3
bucket behind CloudFront, both in the stack `lahilo-prd-use2-web`. There is no
server, so AI assistance is off. [Decision 0013](../../../docs/decisions/0013-lahilo-static-hosting.md)
records why.

## Deploy

Needs AWS CLI v2, `jq`, `curl`, `git`, Node 24, and pnpm. Each command is a
dry run without `--yes`.

```bash
lahilo/deploy.sh status
lahilo/deploy.sh deploy <full commit SHA> --yes
lahilo/deploy.sh setup --yes   # after changing site.yml or edge.js
```

`deploy` clones a commit on `main`, runs its unit tests, builds it with
`VITE_LAHILO_STATIC=1`, uploads `dist/`, and checks the result. The build gets
none of your credentials. To undo a release, deploy the earlier commit.

## What it serves

[edge.js](edge.js) runs on every request:

- `/privacy`, `/account/privacy-policy`, and
  `/account/request-android-account-deletion` serve `privacy.html`.
- `/api/ai/status` says AI is off. Other `/api/` paths and `/.well-known/`
  return 404.
- Other paths without an extension, such as links into the earlier app,
  redirect to `/`.

Only GET and HEAD are accepted. Files under `assets/` are cached for a year
and kept across releases, and everything else is revalidated. The content
security policy in [site.yml](site.yml) matches `e2e/static.spec.ts` in the
Lahilo repository, so change both together. Access logs are off.

## The legacy site

The earlier app's stack, `Lahilo-Production`, is kept for rollback. Its
distribution stays enabled without the domain.

```bash
lahilo/deploy.sh rollback --yes   # legacy site again
lahilo/deploy.sh cutover --yes    # this site again
```

Both move the domain between the two distributions with
`update-domain-association` and repoint the DNS record in the stack
`lahilo-prd-use2-domain`. Visitors see no outage, and the switch takes about
a minute. `cutover` moves the domain back by itself if its checks fail.

- Never update or redeploy `Lahilo-Production`. Its template names a
  certificate that no longer exists, and deleting it destroys its data.
- The first cutover saved the legacy distribution's settings, the DNS
  parameters, and the legacy files under `rollback/lahilo/` in the archive
  bucket.
- After a rollback, signing in or out of the legacy site clears the browser's
  storage, including progress from this site.
- Before deleting either distribution, make sure the other holds the domain.
