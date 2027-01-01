# 0010. Free alerts: AWS Budgets for spending, PostHog for server health

- **Status**: accepted. Amends [0008](0008-feature-flags.md).
- **Date**: 2027-01-01
- **Origin**: Jacob asked to keep alarms free by moving them to PostHog

## Context

The account had 15 CloudWatch alarms, more than the 10 AWS gives free. The
five billing alarms had never worked, because they watched for a metric in a
region that doesn't publish it.

## Decision

- Spending alerts are AWS Budgets, which are free and read billing directly.
- Server health alerts are PostHog log alerts on the free plan. Servers send
  only a fixed signal name and a number. 0008's rule that apps send no events
  still holds for analytics and for anything about users.
- A small relay in `infra/aws/alerts` emails those alerts through the billing
  topic, whose subscription is already confirmed.
- A CloudWatch alarm stays when it acts on AWS itself, or watches a metric
  only AWS has and must react within minutes. Today those are Zolvery's
  sign-in trigger and its two DSQL usage alarms.

## Alternatives

- **PostHog insight alerts by email**: lost. The free plan allows five and
  checks hourly, too few and too slow for outages.
- **Slack**: lost. No workspace is connected.
- **A budget for DSQL usage**: lost. Billing data arrives hours late and
  mixes test usage with the live cluster's.

## Consequences

- Alerts cost nothing while fewer than 10 CloudWatch alarms remain.
- PostHog checks every five minutes, so alerts can arrive that much later.
- The relay is one more hop. If it fails, PostHog alerts are silent.
- The PostHog project token is write-only but shared, and its holder can
  forge heartbeats.
