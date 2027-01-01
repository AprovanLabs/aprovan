# Alerts

Where Aprovan's alarms live and how they reach a person.
[Decision 0010](../../../docs/decisions/0010-alerts.md) records why.

| Kind | Where | Delivery |
| --- | --- | --- |
| Spending | AWS Budgets, `templates/billing.yml` | Email through the billing topic |
| Server health | PostHog log alerts | Email through this relay and the billing topic |
| AWS-only metrics that must act or react fast | CloudWatch alarms | Email through SNS |

## Reporting health to PostHog

Servers post OpenTelemetry JSON to `https://us.i.posthog.com/i/v1/logs` with
`Authorization: Bearer <token>`. The `phc_` project token is in the SSM
parameter `/aprovan/prd/alerts/posthog-token`. Deploy scripts read it and pass
it to the server. It can only write.

Each line carries three things and nothing else:

- the resource attribute `service.name`, such as `laurelin-control`;
- the attribute `signal`, a fixed name such as `heartbeat` or `disk`, which is
  also the body;
- the attribute `value`, a number.

Never send log text, error messages, addresses, URLs, or anything that
identifies a user. Decide on the server whether a problem exists, and send a
line only while it does. Send `heartbeat` every two minutes or faster.

## Adding an alert

Create a log alert in PostHog named `<service>-<problem>`, filtered on the
service and on `signal`. Use a window of 10 minutes or more, because PostHog
checks every 5. For an outage, alert when `heartbeat` is below 1. For a
problem, alert when its count is above 0. A project holds 20 log alerts.

Add a webhook destination with the address from `alerts/alerts.sh url`. To try
an alert without emailing anyone, use `alerts/alerts.sh url check` and read
`alerts/alerts.sh status`.

### Alerts on events

Log alerts can't read events. For an event, use a PostHog destination
filtered on the event and its threshold. It posts
`{"alerts":[{"status":"firing","labels":{"alertname":"..."},"annotations":{"summary":"..."}}]}`
to the same address and uses masking to send once per period.
`zolvery-voice-cap` works this way: it fires once per Zolvery day when
`today_cap_used` on `zolvery voice usage` passes 0.8.

## The relay

PostHog's log alerts can't send email. The stack `aprovan-prd-use2-alerts` in
`us-east-2` is one Lambda function with a public URL that forwards firing and
broken alerts to the billing topic. It ignores recoveries and single failed
checks. Both stay inside the free tiers.

```bash
alerts/alerts.sh setup --yes    # first run needs POSTHOG_PROJECT_TOKEN
alerts/alerts.sh status
alerts/alerts.sh rotate --yes   # then update every webhook and destination in PostHog
node --test alerts/relay.test.mjs
```

The webhook address contains its key. The function keeps only a hash of it,
and the key itself is in `/aprovan/prd/alerts/relay-key`. Anyone with the
address can send alert emails.

## Limits

- PostHog turns an alert off after five failed checks and sends one last
  email saying so. Reset it in PostHog.
- On the free plan PostHog stops accepting logs past 10 GB a month, which
  raises every outage alert.
- Whoever holds the project token can send false heartbeats.
