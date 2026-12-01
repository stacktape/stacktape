# Cost estimates

Every `stacktape deploy` and `stacktape diff` shows what your configuration costs per month at AWS list prices, and how
the deploy changes that cost. `stacktape init` shows the same estimate for the file it writes.

The estimate is made on your machine. Your configuration is never sent anywhere to be priced, and it works without a
Stacktape account.

## What a deploy shows

Before the last confirmation, the deploy prints a block like this one:

```text
Monthly cost estimate at AWS list prices in eu-west-1 as of 1 Dec 2026:
  Fixed: $125/mo · NAT $76/mo, db $31/mo (up to $54/mo at its configured maximum), api $18/mo
  Change from the deployed version v000012: +$13/mo fixed · db $18/mo → $31/mo
  Billed per use: HTTP API requests $1.11 per 1M requests (api), S3 storage $0.023 per GB-month (uploads)
  Billed by others: mongo (MongoDB Atlas, $58/mo)
  Not priced: construct (Stacktape cannot see which resources the construct creates)
```

The estimate has four parts. It never shows one total, because a total would hide what depends on your traffic.

| Part | What it contains |
| --- | --- |
| **Fixed** | What the stage costs every month, whatever the traffic: container tasks at their minimum count, database instances and their allocated storage, load balancers, NAT, public IPv4 addresses, CloudWatch alarms and Lambda provisioned concurrency. "Up to" is the cost at the maximum you configured, such as the most tasks scaling can start or the largest database storage. |
| **Billed per use** | Requests, compute time, stored data and processed data, with the unit price. The estimate does not know your traffic, so these are not in the fixed amount. |
| **Billed by others** | Charges another company sends you, such as MongoDB Atlas or Upstash. They are not part of your AWS bill. |
| **Not priced** | Resources Stacktape cannot price, with the reason. A CDK construct is one: Stacktape cannot see which resources it creates. |

## The change from the deployed version

Each deploy stores the configuration it deployed with its release, in the stack's deployment bucket in your AWS
account. The next deploy reads that configuration back and prices it with the same prices as the new one. The
difference therefore comes from your changes, never from AWS changing a price in between.

- A deploy that changes only code shows "no change".
- After `stacktape rollback`, the next deploy compares with the release the rollback restored.
- `stacktape diff` shows the same comparison without deploying.

The deploy shows the new estimate without a comparison when:

- it is the stage's first deploy;
- the deployed release has no stored configuration (for example, a release made by an old CLI version);
- the deployed configuration sets a priced value, such as a size or a task count, with a directive like `$CliArgs()`
  that cannot be resolved again later.

## Where the prices come from

The prices are AWS's on-demand list prices in USD, from AWS's public price list. Stacktape reads them once a day and
publishes them as one file at `https://prices.stacktape.com/v1/aws-prices.json.gz`.

The CLI downloads that file with a plain request that carries no account, project or machine information. It keeps the
last valid copy in `~/.stacktape/aws-prices.json.gz` and downloads again after six hours. When the download fails, it
uses that copy or the prices bundled with the CLI, so estimates also work offline. The first line of the estimate says
how old the prices are.

To never download prices and always use the bundled copy, set `STACKTAPE_PRICE_SNAPSHOT_URL=off`.

## What the estimate does not know

- Your traffic, data volumes and how long your functions run.
- Credits, Savings Plans, Reserved Instances, free tiers and private pricing agreements.
- Spot prices. AWS does not publish Fargate Spot prices in its price list, so Spot tasks are listed as billed per use,
  at most the on-demand rate.
- Taxes and data transfer out of AWS.
- The shared NAT of the non-production network. A stage placed there does not pay for a NAT of its own; the shared
  network's stack does.

The estimate uses a 30-day month (720 hours).

## For coding agents

`stacktape deploy --agent` and `stacktape diff --agent` return the estimate in the command result as `price`
(`schemaVersion: 1`): the four parts under `estimate`, the age and source of the prices under `prices`, and, when there
is one, the comparison under `comparison` with the deployed version, its estimate and the change per resource. When there
is no comparison, `noComparisonReason` says why.
