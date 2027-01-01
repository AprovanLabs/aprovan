# Architecture decisions

Durable, cross-cutting decisions. Format: MADR-lite. Accepted ADRs are
immutable; change course by superseding.

| ADR | Title | Status |
|---|---|---|
| [0005](0005-deterministic-rules-sandbox.md) | A separate deterministic sandbox for rules | accepted |
| [0006](0006-retire-legacy-chat.md) | Retire the legacy Chat app | accepted |
| [0007](0007-hosted-registry.md) | Host shared sign-in and the hosted Registry service here | accepted |
| [0008](0008-feature-flags.md) | Feature flags in PostHog, evaluated on each app's server | accepted |
| [0009](0009-typed-documents.md) | Typed documents share one adapter interface | accepted |
| [0010](0010-alerts.md) | Free alerts: AWS Budgets for spending, PostHog for server health | accepted |
| [0011](0011-rules-sandbox-bytecode-cache.md) | An optional bytecode cache for the rules sandbox | accepted |
| [0012](0012-avian.md) | Avian, a standalone agent loop on Registry | accepted |
| [0013](0013-lahilo-static-hosting.md) | Lahilo is a static site on its own CloudFront distribution | accepted |
| [0014](0014-aws-naming.md) | One naming convention for AWS resources and SSM parameters | accepted |

Decisions 0001 through 0004 covered the retired Chat app and remain at the
`legacy-chat-final` tag.
