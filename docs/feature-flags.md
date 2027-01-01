# Feature flags

How Aprovan apps release features behind flags kept in PostHog.
[Decision 0008](decisions/0008-feature-flags.md) records why.

## Scope

Use a flag to ship work before it is released and turn it on later. Leave
these where they are:

- **Permissions and admission.** A flag may hide a feature. It never grants
  access that authorization refuses.
- **Entitlements.** Who has paid for what belongs in the app's billing records.
- **Deployment configuration**, such as budgets, keys, hostnames, and limits.
- **Permanent product settings.**

Existing environment switches can stay until they need runtime or per-account
control.

## PostHog setup

| Setting | Value |
| --- | --- |
| Organization and project | `Aprovan` / `Aprovan`, shared by every app |
| Console | `https://us.posthog.com` |
| API host | `https://us.i.posthog.com` |
| Key | One project secret API key per app and deployment, with the **Local feature flag evaluation** preset (`feature_flag:read`) and the label `<app>-production` |

Every app reads the same variables:

| Variable | Meaning |
| --- | --- |
| `POSTHOG_SECRET_KEY` | The `phs_` key. Unset turns every flag off and contacts nothing. |
| `POSTHOG_HOST` | Defaults to `https://us.i.posthog.com`. |
| `<APP>_FLAGS` | Comma-separated flags to turn on for everyone in development and tests. Production ignores it. |

The key alone identifies the project, so no project token is needed. Refuse a
key that doesn't start with `phs_`, and accept only a known PostHog host.
Keep the key in the deployment's secret settings. To rotate it, create a new
key, deploy it, and then delete the old one.

## Contract

Each app declares its flags in one place.

```ts
const FLAGS = {
  'zolvery-billing': {
    about: 'Paid plans: /plans, checkout, archive gating, and daily limits',
    owner: 'zolvery',
    review: '2027-03-31',
    client: false, // true sends the caller's value to the browser
  },
};

type Rule =
  | { mode: 'off' }
  | { mode: 'some'; accounts: string[]; groups: string[] }
  | { mode: 'all' };

interface Subject {
  account: string | null; // the app's own account id; null for visitors
  groups: string[];
}

flags.on('zolvery-billing', subject); // boolean for one caller
flags.everyone('zolvery-billing');    // true only in mode 'all'
flags.onChange((name) => { ... });    // after a rule changes
```

Reads are synchronous, come from memory, and never throw. The declared names
form a type, so a misspelled name fails the build.

## Evaluation

- The server decides and enforces. A gated route answers 404 while the flag
  is off for the caller.
- Build the `Subject` only from the authenticated session or token.
- Read each flag in the one module that owns the feature. Other code asks
  that module.
- Register routes at startup and check the flag on each request.
- For work that spans requests, such as a match or a job, evaluate once and
  store the result with that work.
- When several people share one thing, evaluate for its owner and store the
  result on it, or apply the feature only once `everyone()` is true.
- The browser receives the names of client-visible flags that are on for the
  caller, in the session response the app already serves. Where an existing
  field carries the same answer, keep using that field.

## Targeting

Create each flag in PostHog as a boolean release toggle with evaluation
runtime **Server-side only**. Leave persistence across sign-in, device
bucketing, early access, and payloads off.

| Goal | In PostHog |
| --- | --- |
| Off | Disable the flag |
| Some accounts | A condition set with `flag_account` equals one or more flag ids, at 100% |
| Some groups | A condition set with `flag_group` equals one or more group names, at 100% |
| Everyone | A condition set with no filters, at 100% |

- Type `flag_account` or `flag_group` into the person property picker and
  choose the name you typed. The picker accepts names PostHog has never seen.
- Put one filter in each condition set. Add another set for another kind of
  target.
- Use only 0% and 100%. A set at 0% is ignored.
- A flag id is `<app>-` followed by at least 16 random lowercase hex
  characters. The app creates one when an operator asks for it, stores the
  mapping, and shows the id in its admin view.
- A group name is `<app>-<group>`, such as `zolvery-moderators`. Each app
  declares a fixed list and computes membership from its own data.
- Visitors without an account get a flag only when it is on for everyone.
- List at most 100 accounts on a flag.

## Fetching

```http
GET https://us.i.posthog.com/flags/definitions
Authorization: Bearer <POSTHOG_SECRET_KEY>
If-None-Match: <last ETag>
```

Poll once at startup and then every 60 seconds, with a 5 second timeout and a
cap on the response size. Don't follow redirects. Keep the ETag in memory
only. At startup, load the saved rules and wait at most 3 seconds for the
first poll before serving.

| Response | Action |
| --- | --- |
| 200 with a `flags` array | Translate each declared flag and save the result |
| 304 | Keep the current rules |
| Anything else, including 401, 402 (over quota), 429, 5xx, a timeout, or a malformed body | Keep the current rules and report the failure |

## Translating

PostHog leaves disabled and deleted flags out of the response.

1. A declared flag that is absent, has `active: false`, or has
   `deleted: true` is `off`.
2. Refuse the definition if `ensure_experience_continuity` is true,
   `bucketing_identifier` is `device_id`, or `filters` has a `version` other
   than 1, a missing `groups` array, any `multivariate.variants`, a `holdout`
   with an `exclusion_percentage` above 0, `feature_enrollment: true`, or a
   non-null `aggregation_group_type_index`.
3. For each set in `filters.groups`:
   - `rollout_percentage` of 0 skips the set. A missing or null value means
     100. Any other value refuses the definition.
   - Refuse a set with a non-null `aggregation_group_type_index` or more
     than one filter.
   - No filters means `all`.
   - The filter needs `type: "person"`, `operator` `exact` or absent, no
     `negation`, and a string or array of strings as `value`.
   - `flag_account` adds accounts. `flag_group` adds groups. Refuse any other
     key, any undeclared group, and more than 100 accounts.
4. If no set means `all`, the rule is `some`, or `off` when nothing was added.

Compare values without regard to case, as PostHog does. Drop account ids the
app doesn't know. Ignore descriptive fields such as `condition_id` and
`description`, and ignore flags the app hasn't declared.

The module that owns a feature may also refuse a rule, for example `all`
before payments are configured.

A refused definition leaves that flag's last accepted rule in force and is
reported with its reason. Reconsider refused flags on every poll, even after
a 304. Disabling the flag in PostHog always turns it off.

## Failure

- With no saved rule, or a saved rule that can't be read, a flag is off.
- Saved rules survive restarts and outages with no expiry.
- Removing `POSTHOG_SECRET_KEY` and redeploying turns every flag off.
- Log failures and rule changes once, without the key or account ids. Show
  the operator each flag's mode, the time of the last successful poll, and
  any refusal.
- Obligations outlive flags. Webhooks, reconciliation, refunds,
  cancellation, data export, and account deletion run whatever a flag says.

## Naming

`<app>-<feature>` in lowercase words joined by hyphens, such as
`zolvery-billing`. Name the feature that turns on. Avoid `disable`, `no`,
`new`, `v2`, and `test`, and never reuse a retired name.

## Lifecycle

1. **Declare** the flag in the change that adds the feature, with a
   description, an owning project, and a review date at most 90 days out.
   Test the feature with the flag off and on.
2. **Create** it in PostHog, disabled, with one empty condition set at 0%.
   Put the description, owner, and review date in its description.
3. **Ship** with the flag off.
4. **Preview** with a few accounts or a group.
5. **Release** to everyone.
6. **Retire** within 30 days of release. Delete the flag, its checks, and the
   old code path, deploy, and only then delete the flag in PostHog.

A passed review date is shown to the operator and never changes the flag.
A person changes flags in production. Agents may create disabled flags.
PostHog's activity log records who changed what.

Development and tests never contact PostHog. They use `<APP>_FLAGS` or set
rules directly.

## Cost

PostHog includes 1,000,000 flag requests a month across the organization. An
unchanged poll costs 1 and a changed one costs 10, so one server polling
every minute uses about 43,200. Polls are free while no flag in the project
is enabled. On the free plan, going over the quota pauses updates and apps
keep their saved rules. If the organization moves to a paid plan, set a
billing limit for feature flags.

## Privacy

- Browsers never contact PostHog. Apps send no events and create no person
  profiles.
  Server health signals for [alerts](../infra/aws/alerts/README.md) are the one
  exception and carry nothing about users.
- Keep emails, names, internal ids, and free text about people out of
  conditions and descriptions.
- Prefer groups, which put no account ids in PostHog.
- Deleting an account deletes its flag id mapping. The id left in PostHog
  then matches no one. Remove it at the next review.
- Before targeting individual accounts, say in the app's privacy policy that
  a random id may be stored with PostHog to choose who gets new features.
- Treat flag names and descriptions as public.
