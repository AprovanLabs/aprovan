# 0008. Feature flags in PostHog, evaluated on each app's server

- **Status**: accepted
- **Date**: 2026-12-30
- **Origin**: Hiding Zolvery's paid plans at launch

## Context

Aprovan apps switch unreleased features on with environment variables. Each
change needs a redeploy, and a feature can't be opened to a few accounts
first. Zolvery's paid plans are the first feature that needs both. Aprovan
already has a PostHog account.

## Decision

PostHog holds the state of every feature flag. All apps share one PostHog
project. Each app's server downloads the definitions in the background,
translates them into a small fixed set of rules, saves those rules, and
answers every check from memory. [`docs/feature-flags.md`](../feature-flags.md)
gives the details.

- A flag is a temporary on/off switch for releasing a feature. Permissions,
  admission, paid entitlements, and deployment configuration stay where they
  are.
- Flags are named `<app>-<feature>`. Each app declares its flags in code and
  ignores all others.
- A flag is off, on for chosen accounts and groups, or on for everyone. The
  default is off.
- Only servers talk to PostHog. Browsers receive the results for their own
  caller from the app.
- When PostHog can't be reached or is over quota, the saved rules stay in
  force.
- Apps send PostHog no events. Accounts are targeted by a random id that only
  the app can map back.
- A flag is removed from code within 30 days of reaching everyone.

## Alternatives

- **Keep rules in each app's database**: lost. It avoids an outside service,
  but every app would need its own controls and there would be no shared
  place to manage flags.
- **Evaluate with PostHog's SDK on each request**: lost. Its checks are
  asynchronous, it discards local flags when over quota, and it can't say
  exactly whether a flag is on for everyone.
- **Call PostHog for each check**: lost. It sends account ids to PostHog, adds
  latency, and its cost grows with traffic.
- **Keep environment variables**: lost. They need a redeploy and can't target
  accounts.
- **A flag service of our own, or AWS AppConfig**: lost. The first is another
  service to run, and the second needs AWS credentials in containers.

## Consequences

- Each app needs a read-only PostHog key and a place to save rules. Changes
  take up to a minute to arrive.
- Apps share one quota. Every app's key can read every app's definitions.
- Percentage rollouts, variants, and experiments are out of scope. Adding
  them means extending the rules or moving to PostHog's SDK behind the same
  interface.
- The translation depends on the format of PostHog's definitions. A
  definition it doesn't understand is refused and reported.
- PostHog's usage charts stay empty, because apps send no events.
- The first app implements this itself. A shared package follows when a
  second app adopts it.
