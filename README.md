# aprovan

![Aprovan Labs](https://raw.githubusercontent.com/AprovanLabs/aprovan.com/main/docs/assets/header-labs.svg)
<br />
<a href="https://aprovan.com">
<img height="20" src="https://img.shields.io/badge/aprovan.com-ef4444?style=flat-square" alt="aprovan.com">
</a>
<a href="https://github.com/AprovanLabs">
<img height="20" src="https://img.shields.io/badge/-AprovanLabs-000000?style=flat-square&logo=GitHub&logoColor=white&link=https://github.com/AprovanLabs/" alt="Aprovan Labs GitHub" />
</a>
<a href="https://www.linkedin.com/company/aprovan">
<img height="20" src="https://img.shields.io/badge/-Aprovan-blue?style=flat-square&logo=Linkedin&logoColor=white&link=https://www.linkedin.com/company/aprovan)" alt="Aprovan LinkedIn">
</a>

Shared packages, infrastructure, and the hosted Registry service for Aprovan
projects. Other repositories use
these packages to compile and sandbox widgets, run untrusted rules, and build
their interfaces.

## Packages

| Path | Package | Contents |
| --- | --- | --- |
| [`packages/compiler`](packages/compiler) | `@aprovan/patchwork` | Compiles React widgets, mounts them in a sandbox, and answers their service calls |
| [`packages/images/shadcn`](packages/images/shadcn) | `@aprovan/patchwork-image-shadcn` | Patchwork image with shadcn/ui, Tailwind CSS, and Radix UI |
| [`packages/rules-sandbox`](packages/rules-sandbox) | `@aprovan/rules-sandbox` | Runs untrusted JavaScript rules deterministically within fixed limits |
| [`packages/ui`](packages/ui) | `@aprovan/ui` | Design tokens and React primitives |
| [`packages/editor`](packages/editor) | `@aprovan/editor` | Components for generating and editing widgets |
| [`packages/registry-ui`](packages/registry-ui) | `@aprovan/registry-ui` | React components for the Registry |
| [`packages/registry-main`](packages/registry-main) | `@aprovan/registry-main` | Gateway client and shared Registry types |
| [`packages/native`](packages/native) | `@aprovan/native` | Native implementations of workspace contracts and sandbox execution |
| [`packages/node`](packages/node) | `@aprovan/node` | Environment loading and utilities |
| [`packages/cdk`](packages/cdk) | `@aprovan/cdk` | CDK naming, constants, and environment helpers |
| [`packages/session`](packages/session) | `@aprovan/session` | Server-side sign-in with cookie sessions and explicit admission |
| [`packages/avian`](packages/avian) | `@aprovan/avian` | A standalone, programmable agent loop built on Registry |
| [`packages/hosted-registry`](packages/hosted-registry) | `@aprovan/hosted-registry` | Aprovan's hosted Registry service |
| [`packages/docs`](packages/docs) | `@aprovan/docs` | Parses, edits, merges, and shows Aprovan Docs documents and whiteboards |
| [`packages/docs-books`](packages/docs-books) | `@aprovan/docs-books` | Optional Aprovan Docs extension for books |

## Infrastructure

[`infra/aws`](infra/aws/README.md) holds the CDK app for shared sign-in, web hosting, and
deploy access, along with the [shared box](infra/aws/box/README.md) and the
[hosted Registry deployment](infra/aws/box/registry/README.md).
[`docs/infrastructure.md`](docs/infrastructure.md) describes naming conventions,
and [`docs/feature-flags.md`](docs/feature-flags.md) is the feature flag standard.

## Development

Use Node 22 and pnpm 9 (`corepack enable`).

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm run test
```

To work on one package and its dependencies:

```bash
pnpm run test --filter @aprovan/editor
```

[`.github/workflows/check.yml`](.github/workflows/check.yml) runs these checks
on pull requests and lists the known failures it skips.

## Releases

- `.github/workflows/publish.yml` publishes new package versions to npm on
  pushes to `main`.
- `pnpm --filter @aprovan/patchwork release` builds a Patchwork tarball.
  `.github/workflows/patchwork-release.yml` can attach it to a GitHub release.
- `pnpm --filter @aprovan/rules-sandbox release` dry-runs a rules sandbox
  release. Add `--yes` to create it.

## Decisions

Lasting decisions are recorded in [`docs/decisions`](docs/decisions/README.md).
The retired Chat app is available at the `legacy-chat-final` tag.

## License

[MIT](LICENSE) © Aprovan Labs.
