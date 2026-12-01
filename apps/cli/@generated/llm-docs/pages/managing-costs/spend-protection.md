# Spend protection

Spend protection watches what each resource of a stage spends. When one resource spends far above its own normal, you
get an alert, usually 10 to 20 minutes after the spending started. When the cause can be stopped without losing work,
spend protection can stop it: for example, it disables a function's queue trigger so that new messages wait in the
queue.

It does not put a bound on your bill. It sees only the resources listed below, its estimate leaves some charges out, and
an alert comes minutes after the spending started. Use it next to [budgets](/managing-costs/budgets), not instead of
them.

## Turn it on

```yaml
stackConfig:
  spendProtection:
    alarm:
      timesNormal: 5
      minimumUsdPerHour: 1
    stop: ask
```

- `alarm.timesNormal` (default 5): how many times its normal a resource must spend before it alerts.
- `alarm.minimumUsdPerHour` (default 1): below this, in US dollars an hour, nothing alerts.
- `alarm: false` turns spend protection off for the stage.
- `stop`: `ask`, `automatic` or `never`. See [What gets stopped](#what-gets-stopped).

Every deploy prints how many resources spend protection watches and what the monitoring costs a month.

The alert goes to the Stacktape Console (alarm history and incidents) and to the Console channels of your
organization-wide alarms, like other alarm notifications. A stack that is not connected to the Console gets no message;
`stacktape spend list` still shows everything.

## How it decides

Every five minutes a small function in your stack (the stage check) reads CloudWatch metrics and turns them into
dollars an hour, with the list prices that the deploy wrote into the stage's settings.

- **Normal.** A resource's normal is a busy five minutes of the last 7 days: the 99th percentile of its five-minute
  estimates. Earlier alerts are left out, so a runaway does not become the new normal.
- **History.** A resource needs 24 hours of history before Stacktape knows its normal. Until then it alerts only above
  `minimumUsdPerHour`, and nothing is stopped.
- **Two windows.** It alerts when a resource spends more than `timesNormal` times its normal, and more than
  `minimumUsdPerHour`, in two complete five-minute windows in a row. A five-minute spike does not alert.
- **After a deploy.** For 30 minutes after a deploy, and after spend protection starts watching a resource, nothing is
  stopped. A new version can change what is normal. Alerts still go out.
- **Late data.** It decides only on windows that ended at least three minutes ago, and reads the last 30 minutes every
  time, so data that CloudWatch receives late is counted on the next check.

The alert says what is spending, about how much an hour, against which normal, since when, and the last deploy before
it. A second message says when the spending is back under the level.

## What it watches, and what it cannot see

| Resource | Estimate | Not counted |
|---|---|---|
| Function | Duration × configured memory × the GB-second price, plus invocations × the request price | Rounding to the next millisecond, ephemeral storage above 512 MB, provisioned concurrency, the initialization phase, durable execution operations, free tier and volume discounts, data transfer |
| Container service (Fargate) | Running tasks per minute × the task's vCPU and memory prices | Storage above 20 GB, public IPv4 addresses, load balancers, data transfer, the Spot discount (Spot tasks are priced at the on-demand rate) |
| Aurora Serverless v2 | Average capacity units of each instance × the ACU-hour price | Storage, I/O, the I/O-Optimized rate, backups, RDS Proxy |
| DynamoDB table, on-demand | Consumed write and read units × their prices | Global secondary indexes, storage, backups, streams, global table replication |
| HTTP API | Requests × the request price | Requests counted once per 512 KB, the lower rate above 300 million a month, data transfer |
| Log ingestion (functions and containers) | Incoming bytes × the ingestion price | Storage, Logs Insights, the Infrequent Access class, subscription filters |
| NAT gateway | Bytes through the gateway × the processing price, plus bytes to the internet × the data transfer price | The hourly charge, the free 100 GB of data transfer, traffic to AWS services in the same region (counted as internet traffic, an overestimate) |
| CDN (CloudFront) | Bytes downloaded × the North America and Europe price | Requests, other edge locations (they cost more), the free 1 TB, edge functions |

Spend protection cannot see anything else: provisioned capacity (it bills the same however much it is used), EC2
instances and container services on EC2, load balancers, storage, other data transfer, Bedrock and other services
billed per token or request, and third-party charges.

Amounts are estimates from metrics and list prices. Your bill can differ: credits, savings plans and free tiers are not
known.

## How late an alert can be

Measured on AWS in `eu-west-1` on 1 December 2026, in four runs of the spend protection canary: a queue-triggered
function suddenly spending about $0.23 an hour against a normal of $0.005, on a stage marked non-production.

| From the start of the spending to | Run 1 | Run 2 | Run 3 | Run 4 |
|---|---|---|---|---|
| The alert (function with 24 hours of history) | 12.7 min | 16.7 min | 11.8 min | 12.5 min |
| The trigger disabled by spend protection | 13.1 min | 17.4 min | 12.4 min | 12.7 min |
| The alert (function without history, absolute rule only) | 14.9 min | 14.9 min | 9.9 min | 9.9 min |

The time depends on where the spending starts within a five-minute window and on when the next check runs. Expect
between about 10 and 20 minutes. A function whose invocations run for many minutes is later: Lambda reports an
invocation's duration when it ends.

How long after a minute ends CloudWatch stops changing that minute's data (runs 2 to 4, 13 to 18 minutes of traffic
each):

| Data | Median | Slowest |
|---|---|---|
| Function duration and invocations | 65–76 s | 91 s |
| Log ingestion | 28–36 s | 47 s |
| HTTP API requests | 76–85 s | 93 s |
| Queue messages sent | 45–63 s | 77 s |

The check waits three minutes after a window ends before it uses it. Container services, Aurora, DynamoDB, NAT gateways
and CloudFront were not measured; CloudFront publishes its metrics in `us-east-1` and can be later.

## What gets stopped

A stop happens only for causes that can be stopped without losing work. Each kind of resource has one way to stop it,
in this order:

| Way | Used for | What it does to work in flight |
|---|---|---|
| Disable the queue or stream trigger | A function with a queue, Kinesis or DynamoDB stream trigger | Invocations already running finish. New messages and records wait in the queue or stream. Messages the poller already received become visible again after the queue's visibility timeout. |
| Lower the maximum number of tasks | A container service that scales between a minimum and a maximum | The service keeps running with its normal number of tasks, never fewer than its minimum. Tasks above that are stopped as in a scale-in. |
| Set reserved concurrency to 0 | A function without a queue or stream trigger | Every trigger is throttled. Synchronous callers get an error. Asynchronous events that arrive meanwhile go to the failure destination, or are dropped after Lambda's retries. Never offered for a function with provisioned concurrency. |

Databases, NAT gateways, CDNs, log groups and HTTP APIs are never stopped: their spending rarely comes from one cause
that can be stopped safely. They only alert.

Who decides:

- **`stop: automatic`**: disabling a trigger and lowering the maximum number of tasks happen right away. Setting
  concurrency to 0 still waits for a person.
- **`stop: ask`**: every stop is proposed and waits for a person for 6 hours.
- **`stop: never`**: only alerts.
- **Left out**: `automatic` on a stage known not to be production (`stackConfig.stageType: non-production`, the type
  chosen in the Console, or a name such as `dev` or `staging`), and `ask` everywhere else. Public traffic can cross the
  same level as a malfunction, and a launch or a scheduled batch looks like a runaway, so production asks.

Every stop ends by itself after at most 24 hours. A disabled queue trigger ends earlier, at least 2 hours before the
oldest waiting message would reach the queue's retention period, because that clock keeps running. A trigger is not
disabled at all when the queue cannot keep its messages for at least an hour. When a stop ends, spend protection
restores exactly what was there: the trigger's state, the service's minimum, maximum, scaling settings and task count, or
the function's reserved concurrency (none, if it had none). A value that someone changed meanwhile is left as it is.

After a stop ends, spend protection does not stop the same resource again for the same alert. If the spending
continues, the alert stays open.

## Commands

```bash
stacktape spend list --stage staging --region eu-west-1
stacktape spend approve <stop-id> --stage staging --region eu-west-1
stacktape spend reject <stop-id> --stage staging --region eu-west-1
stacktape spend undo <stop-id> --stage staging --region eu-west-1
```

- `spend list` shows the alerts and stops of the last 7 days, with what each stop holds back and a projection of what was
  not spent. A projection is the rate when the stop started times the hours it lasted; it is not a measurement.
- `spend approve` carries out a proposed stop. On a stage not known to be non-production it asks for confirmation;
  `--yes` confirms.
- `spend reject` drops a proposed stop. The alert stays.
- `spend undo` ends a stop now and restores exactly what was there.

With `--agent`, each command returns JSON. The MCP server offers `spend list` as read-only and the others as changing
commands. The Console shows the same alerts and stops, with Approve, Refuse and Undo buttons.

## Deploys, rollbacks and deletes during a stop

Before a deploy, a rollback, or a `stacktape dev` update, the CLI says what is stopped by spend protection and keeps the
stop. A deploy that does not change the stopped resource leaves it stopped. A deploy that changes or replaces it applies
your config to it, and that ends the stop.

The CLI ends a stop and restores what was there before the operation when spend protection is turned off, when the new
config says `stop: never`, when the stage becomes production and the stop was taken without a person, or when the stop
has expired. A delete removes the resources together with their stop.

A deploy, rollback or delete that was interrupted (a closed terminal, a killed CI job) keeps the stage locked until the
next deploy, rollback or delete of that stage. Until then spend protection stops nothing, it may not alert, and a stop
that is in effect does not end at its expiry: a disabled queue trigger stays disabled, and the queue's retention keeps
running. Run the deploy again soon; it ends expired stops first.

## What the monitoring costs

The check itself bills in your AWS account. CloudWatch charges for each metric it reads ($0.01 per 1,000), so the cost
grows with the number of resources: a function reads three metrics (duration, invocations, log ingestion), a container
service two, a DynamoDB table two, an HTTP API one. At list prices, before free tiers:

| Stack | Metrics read every five minutes | Metric reads | Stack metric | Check function | A month |
|---|---|---|---|---|---|
| 5 functions | 15 | $1.40 | $0.39 | $0.05 | about $1.84 |
| 20 functions | 60 | $5.62 | $0.39 | $0.05 | about $6.05 |
| 100 functions | 300 | $28.08 | $0.39 | $0.05 | about $28.52 |

Each metric is read every five minutes for the last 30 minutes, and once an hour for the last 7 days; CloudWatch charges
per metric, not per data point. The check function itself ran about 1.0 s per tick at 256 MB in our measurement (1.6 s
at most). Reading 300 metrics took 0.2 s per tick and 2 s for the hourly history, so a large stack adds little compute.

Spend protection creates no CloudWatch alarm. It writes one metric for the stack, `EstimatedSpendUsdPerHour` in the
`Stacktape/Cost` namespace, and one more for a resource only while it spends above its alert level.
