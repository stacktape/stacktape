# Cost estimates

Every `stacktape diff`, `stacktape init`, and CloudFormation `stacktape deploy` prints an estimate of what your configuration costs per month at AWS list prices, along with how the deploy changes that cost. [Fast deployments](/cli/deploy#fast-deployments) update only code, so they print no estimate.

The estimate is calculated locally from AWS list prices bundled with the CLI. Your configuration is never uploaded to be priced.

## What a deploy shows

`stacktape deploy` prints the estimate at the end of the **Build & Package** phase, before it uploads or changes anything:

```text
$ stacktape deploy --stage production --region eu-west-1
stacktape deploy
acme-shop / production  · eu-west-1

── Initialize ──────────────────────────────────────────────────────────
✓ Loading user data — Signed in as Dana Okafor (acme) · 424ms
✓ Loading AWS credentials — AWS credentials loaded for account acme-prod (111122223333) · 611ms
✓ Loading configuration · 311ms
✓ Fetching stack data · 901ms
✓ Loading metadata from AWS — AWS metadata loaded · 751ms
i Error tracking: on (production stage).

── Build & Package ─────────────────────────────────────────────────────
  ✓ worker — Lambda bundle · 1.8 MB (412 KB zipped) · 640ms
  ✓ api — Container image · 82.1 MB · 2.8s
✓ Packaging workloads — Packaged 2 workloads · 2.8s
i Monthly cost estimate at AWS list prices in eu-west-1 as of 1 Dec 2026:
    Fixed: at least $53/mo
      db $31/mo (up to $54/mo at its configured maximum)
      api $21/mo (up to $64/mo at its configured maximum)
    Change from the deployed version v000012: +$13/mo fixed
      db $18/mo → $31/mo, at the configured maximum $41/mo → $54/mo
    Billed per use:
      Log data ingested into CloudWatch: $0.57 per GB (api)
      Log data stored in CloudWatch: $0.03 per GB-month (api)
      HTTP API requests: $1.11 per 1M requests (api)
      S3 storage: $0.023 per GB-month (uploads)
    Billed by others (not priced; see their pricing):
      mongo: MongoDB Atlas, cluster tier M10
    Not priced:
      api: Cloud Map service discovery (a private namespace and one registration per running task)
      db: backup storage beyond the size of the database
i Infrastructure changes: 4 resources to update (plan 01b11a735dfe)

── Upload ──────────────────────────────────────────────────────────────
  ✓ worker — Artifact uploaded · 381ms
  ✓ api — Container image uploaded · 1.9s
✓ Uploading deployment artifacts — Deployment artifacts uploaded · 1.9s

── Deploy ──────────────────────────────────────────────────────────────
  · 1/4 resource complete — DbInstance
  · 2/4 resources complete — ApiTaskDefinition
  · 3/4 resources complete — ApiService
  · 4/4 resources complete — ApiLogGroup
✓ CloudFormation update — 4/4 resources · 4 updated · 6m 12s

── Finalize ────────────────────────────────────────────────────────────
✓ Deleting obsolete artifacts — Obsolete artifacts deleted · 401ms

✓ DEPLOYMENT SUCCESSFUL
  api: https://api.acme-shop.example
```

Stacktape never merges fixed and usage charges into one total, because a combined number would hide what depends on your traffic.

| Section | What it contains |
|---|---|
| **Fixed** | Monthly baseline regardless of traffic: minimum container tasks, database instances and allocated storage, load balancers and public IPv4 addresses, NAT, CloudWatch alarms (per watched metric, including Console global alarms), and Lambda provisioned concurrency. "Up to" shows the cost at your configured maximum (scaling `maxInstances`, maximum storage, highest Aurora capacity; a service scaling from zero lists `$0` and its maximum). "At least" means an unpriced monthly charge is listed under **Not priced**. |
| **Billed per use** | Unit prices for requests, compute time, logs, stored data, and processed data. Excluded from **Fixed** because the estimate doesn't know your traffic. |
| **Billed by others** | Third-party resources (such as MongoDB Atlas or Upstash) that aren't part of your AWS bill. |
| **Not priced** | Charges Stacktape doesn't estimate, with the reason. |
| **Notes** | Non-charge context, such as a stage using the shared NAT of the non-production network. |

Stacktape only prices items whose rate and unit are verified against AWS's price list. Anything else is listed under **Not priced** instead of guessed, including:

- CloudFront requests and data transfer (rates vary by viewer region);
- Cognito user pools (depends on feature plan);
- Cloud Map service discovery behind an HTTP API, database backup storage beyond database size, SQS requests, Step Functions state transitions, CloudWatch Synthetics canaries, and batch job compute;
- Changes from CloudFormation `overrides`, uncountable alarms, and resources the estimate doesn't know, such as CDK constructs.

## A stage that sleeps

When [`stackConfig.sleep`](/managing-costs/sleeping-stages) is enabled, **Fixed** counts stoppable resources (container tasks, database instances, NAT instances, bastions) only for awake hours, while always-billing items (load balancers, NAT gateways, database storage, NAT instance public IPv4) count for the full month:

```text
i Monthly cost estimate at AWS list prices in eu-west-1 as of 1 Dec 2026:
    Fixed: $63/mo (asleep 6 h 10 min a day; $86/mo if always awake)
```

- **`awakeHours` only:** deducts sleep time minus the early wake and shutdown time (10 minutes/day for containers only; 19 minutes/day with a stopped database). Partial-week schedules report hours asleep per week.
- **`awakeHours` + `whenIdle`:** adds `afterMinutes` (default `30`) to each awake window to show the floor and maximum sleep time: `from $63/mo (asleep at most 5 h 40 min a day; $86/mo if always awake)`. Preview deploys enable `whenIdle` automatically, so previews with `awakeHours` show this format.
- **`whenIdle` only or manual sleep:** prints the always-awake price with `less while asleep`, since actual usage hours aren't predictable.

[`stacktape cost`](/cli/cost), which needs a free Stacktape account, prices a deployed stage the same way and adds per-use charges measured over the last 14 days. If some per-use charges aren't measured, the total reads `from $X a month` and lists what was left out.

## The change from the deployed version

Each deploy saves its configuration with the release in the stack's deployment bucket. The next deploy (or `stacktape diff`) prices both the previous and new configurations with the same bundled price table, so the diff reflects only your changes, never AWS price updates.

The comparison also flags changed scaling maximums, changed unit prices (such as switching a function from `x86_64` to `arm64`), new third-party resources, and usage-cost multipliers like `resizeImage: each second of run time costs 8× more (1,024 MB instead of 128 MB)`.

- A CloudFormation deploy that changes only code (such as `--full`) reports `no change`.
- After `stacktape rollback`, the next deploy compares against the restored release.

The estimate prints without a comparison (and explains why) when:

- It is the stage's first deploy.
- The last deploy failed and left the stack partially updated.
- The deployed release has no stored configuration (for example, deployed with an older CLI).
- The stored configuration can't be read or priced.
- A priced value (size, task count, alarm, or override) used a directive like `$CliArgs()` that can't be resolved later.

## Estimates never block a deploy

Pricing runs in parallel with the build, with a 4-second timeout to read the stored configuration and at most 5 extra seconds to finish the estimate. If anything fails, the deploy prints a one-line note (`Could not estimate the price: …`) and proceeds. Rollbacks copy the restored configuration for future diffs under the same timeout; if copying fails, the next deploy skips the comparison instead of using untrusted data.

## Price source and limitations

Prices are AWS on-demand list prices in USD (30-day / 720-hour month), bundled into each CLI release (the estimate header shows their date). Updating the CLI updates the prices; the Console uses the same bundled price list.

The estimate cannot account for:

- Actual traffic, data volume, or function execution duration.
- Credits, Savings Plans, Reserved Instances, free tiers, or private pricing agreements.
- Fargate Spot discounts (AWS doesn't publish Spot list prices, so Spot tasks are listed under **Billed per use** at up to the on-demand rate).
- Taxes and internet data transfer out of AWS.
- The shared NAT of the non-production network (billed to the shared network's stack, not the stage).

## For coding agents

`stacktape deploy --agent` and `stacktape diff --agent` include the estimate in the JSON output under `price` (`schemaVersion: 1`): `estimate` (`fixed`, `usage`, `thirdParty`, `unpriced`, `notes`), `prices` (age and source), `comparison` (deployed version, estimate, and diff), plus `noComparisonReason` or `problem` when omitted.
