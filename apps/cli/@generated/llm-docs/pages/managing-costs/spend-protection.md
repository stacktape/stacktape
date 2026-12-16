# Spend protection

Spend protection watches per-resource spend inside a stage and alerts you within 10 to 20 minutes when a resource burns far above its normal rate. When the cause can be paused safely (such as a runaway SQS queue consumer), spend protection can stop it automatically or propose a one-click pause in the Console.

Spend protection doesn't cap your AWS bill: it watches only the resources listed below, uses list-price estimates, and reacts minutes after spending starts. Use it alongside [budgets](/managing-costs/budgets), not instead of them.


## Turn it on


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' })
  });

  return {
    stackConfig: {
      spendProtection: {
        alarm: { timesNormal: 5, minimumUsdPerHour: 1 },
        stop: 'ask'
      }
    },
    resources: {
      api
    }
  };
});
```


- `alarm.timesNormal` (default `5`): multiplier above the resource's normal rate required to alert.
- `alarm.minimumUsdPerHour` (default `1`): minimum hourly USD rate before alerting.
- `alarm: false`: disables spend protection for the stage.
- `stop`: `ask` (default on production), `automatic`, or `never`. See [What gets stopped](#what-gets-stopped).

Every deploy prints how many resources are watched and the estimated monthly monitoring cost. Alerts appear in the Console (**Costs → Savings**, the stage's **Costs** tab, alarm history, and incidents) and route to your Console alert channels with hourly spend, normal baseline, projected daily cost, and a direct link to act.

## Responding to alerts and stops

### Console

Open **Costs → Savings** (under **Needs you now** for active alerts and pending approvals, or **History → Earlier spend alerts** for past ones) or open the stage's **Costs** tab:

- **Approve a proposed pause:** click **Pause trigger** (queue trigger) or **Pause function** (concurrency to 0).
- **Reject a proposed pause:** click **Keep running** (the alert stays visible).
- **Resume early:** click **Resume trigger** or **Resume function** to restore the previous setting immediately.

### CLI

```bash
stacktape spend list --stage staging --region eu-west-1
stacktape spend approve <stop-id> --stage staging --region eu-west-1
stacktape spend reject <stop-id> --stage staging --region eu-west-1
stacktape spend undo <stop-id> --stage staging --region eu-west-1
```

- `spend list`: shows alerts and stops from the last 7 days, what each stop holds back, and projected avoided spend (`rate × duration`, not a billing measurement).
- `spend approve`: carries out a proposed stop (prompts for confirmation on production unless `--yes` is passed).
- `spend reject`: dismisses a proposed stop while keeping the alert.
- `spend undo`: ends an active stop immediately and restores the prior configuration.

All four support `--agent` for JSON output and are available through the MCP server (`spend list` is read-only; the rest mutate state).

## How it decides

Every 5 minutes, a stage check function in your AWS account converts CloudWatch metrics into USD/hour using list prices saved at deploy time:

- **Normal baseline:** the 99th percentile of the resource's 5-minute estimates over the last 7 days (excluding prior alerts so runaways don't raise the baseline).
- **24-hour warm-up:** a new or replaced resource (or a function/container whose size changed) needs 24 hours of history before a baseline exists. Until then it only alerts above `minimumUsdPerHour` and never stops.
- **Two consecutive windows:** alerts only when two full 5-minute windows in a row exceed both `timesNormal` and `minimumUsdPerHour` (filtering out 5-minute spikes).
- **30-minute post-deploy grace period:** nothing stops for 30 minutes after a deploy finishes or monitoring begins. Alerts still fire; if spend stays high after 30 minutes, a stop is evaluated and a follow-up alert is sent if proposed.
- **Late metrics:** only windows ended at least 3 minutes ago are evaluated, re-reading the last 30 minutes each tick. Late-arriving spikes still alert (without stopping if spend already dropped). Unreadable metrics count as unknown, never zero.

A recovery alert is sent once spend returns below the threshold, and undelivered messages retry every tick.

## What it watches, and what it cannot see

| Resource | Estimate formula | Not counted |
|---|---|---|
| Function | `duration × configured memory × GB-s price + invocations × request price` | Sub-ms rounding, ephemeral storage >512 MB, provisioned concurrency (priced at on-demand rate), init phase, free tier/discounts, data transfer, older memory versions still running |
| Container service (Fargate) | `running tasks/min × task vCPU & memory prices` (approximated from utilization samples without Container Insights; alert notes this) | Storage >20 GB, public IPv4s, load balancers, data transfer, Spot discount (priced at on-demand) |
| Aurora Serverless v2 | `average ACUs per instance × ACU-hour price` | Storage, I/O, I/O-Optimized rate, backups, RDS Proxy |
| DynamoDB table (on-demand) | `consumed read/write units × list prices` | GSIs, storage, backups, streams, global table replication |
| HTTP API | `requests × request price` | 512 KB request chunks, volume tier >300M/mo, data transfer |
| Log ingestion (functions & containers) | `incoming bytes × ingestion price` | Storage, Logs Insights, Infrequent Access class, subscription filters |
| NAT gateway | `bytes processed × processing price + internet bytes × transfer price` | Hourly charge, free 100 GB transfer, same-region AWS traffic (counted as internet, overestimates) |
| CDN (CloudFront) | `bytes downloaded × NA/Europe rate` | Requests, costlier edge regions, free 1 TB, edge functions |

**Not monitored:** `durable-workflow` resources, provisioned capacity, EC2 instances/containers, load balancers, storage, other data transfer, Bedrock/token-billed services, and third-party services. Amounts are list-price estimates and ignore credits, Savings Plans, and free tiers.

## How late an alert can be

Expect **10 to 20 minutes** from runaway start to alert (longer for multi-minute Lambda invocations, since Lambda reports duration when an invocation finishes). Two windows have to pass, their metrics have to arrive, and the check has to come round:


> Picture: An example of how an alert takes 15 minutes. A queue consumer runs away at minute 0. The windows from 0 to 5 and from 5 to 10 minutes are both far above normal. The check waits 3 more minutes for late metrics, until minute 13. The next 5-minute check is at minute 15: it sends the alert and pauses the queue trigger.


Measured on AWS (`eu-west-1`, 1 Dec 2026) across four canary runs of a queue-triggered function jumping from $0.005/hr to $0.23/hr on a non-production stage (with post-deploy grace cleared):

| From runaway start to | Run 1 | Run 2 | Run 3 | Run 4 |
|---|---|---|---|---|
| Alert (with 24h history) | 12.7 min | 16.7 min | 11.8 min | 12.5 min |
| Queue trigger disabled | 13.1 min | 17.4 min | 12.4 min | 12.7 min |
| Alert (no history, absolute floor) | 14.9 min | 14.9 min | 9.9 min | 9.9 min |

Measured CloudWatch metric settle times (runs 2–4):

| Metric | Median | Slowest |
|---|---|---|
| Function duration & invocations | 65–76 s | 91 s |
| Log ingestion | 28–36 s | 47 s |
| HTTP API requests | 76–85 s | 93 s |
| Queue messages sent | 45–63 s | 77 s |

The check waits 3 minutes after each window closes before reading it. CloudFront publishes metrics in `us-east-1` and can settle slower.

## What gets stopped

| Action | Used for | Effect on in-flight work |
|---|---|---|
| **Disable queue trigger** | A function invoked solely by one SQS queue in the stack (no other triggers, HTTP routes, URLs, schedules, topics, bucket notifications, `connectTo` callers, destinations, or state machines) | Running invocations finish; new messages wait in SQS; polled messages reappear after visibility timeout. |
| **Set reserved concurrency to 0** | Any other function | All callers are throttled (HTTP/sync callers get errors; queues/streams wait; async events go to failure destination/DLQ or are lost without one). Never offered for functions with provisioned concurrency, or public HTTP/ALB/WebSocket/URL functions on production stages. |

Databases, NAT gateways, CDNs, log groups, HTTP APIs, and container services only alert and never stop (containers are already bounded by `scaling.maxInstances`).

### Approval rules

- **Disable queue trigger:** runs automatically on non-production stages (`stageType: non-production`, Console non-production type, or names like `dev`/`staging`), or anywhere with `stop: automatic`. Right before acting, Stacktape re-checks AWS for extra triggers or resource-policy callers; if any exist, it switches to asking for approval.
- **Set concurrency to 0:** always requires human approval (expires after 6 hours).
- **`stop: ask`:** every stop requires approval. **`stop: never`:** alerts only.

Approving in the Console or via `stacktape spend approve` answers the stop's durable workflow callback (requires `lambda:SendDurableExecutionCallbackSuccess` on the stage's spend-stop workflow) and validates that the release, resource, stage type, and `stop` setting haven't changed.

### Automatic resume

- Every stop ends automatically after **at most 24 hours**.
- Disabled queue triggers end earlier, before the oldest message can hit SQS retention (with a margin of 2 hours or 25% of retention, whichever is larger). Triggers aren't disabled if retention is under 1 hour, if the queue is a DLQ, or if waiting messages lack a recent age metric. End times use a one-time EventBridge Scheduler entry in your AWS account so triggers resume even if the stage check or a deploy fails.
- On resume, Stacktape restores the exact previous state (leaving alone anything edited manually meanwhile; if AWS refuses to restore reserved concurrency due to unreserved minimums, reserved concurrency is removed and noted). The same resource isn't stopped again until two clean 5-minute windows pass.

## Deploys, rollbacks, and deletes

Stops belong to the release that triggered them. Before any deploy, rollback, or `stacktape dev` update, the CLI ends active stops, restores prior settings, drops pending proposals, and closes open alerts.

- **Normal deploys don't block:** if AWS temporarily throttles a restore, the deploy warns and continues while the stage check finishes restoring within minutes.
- **Deploys stop before irreversible changes:** deleting a stack, turning spend protection off (`stop: never`), or changing a resource so spend protection can no longer restore it requires restoring first (for emergencies, see [`STP_STAGE_FORCE`](/cli/deploy#when-sleep-or-spend-protection-stops-a-deploy)). Stack deletes remove resources with their stops, except `DeletionPolicy: Retain` resources, which are restored first.
- **Interrupted commands:** a killed deploy, rollback, or delete leaves the stage locked until rerun. Spend protection keeps alerting (and disabled queue triggers still auto-resume on schedule), but won't start new stops and alerts you if a concurrency-0 stop is waiting on the next deploy.

## What the monitoring costs

The 5-minute check bills in your AWS account at CloudWatch's metric read price ($0.01 per 1,000 metrics read: 3 per function, 2 per container service or DynamoDB table, 1 per HTTP API, read every 5 minutes for 30-min data plus hourly for 7-day history):

| Stack | Metrics read every 5 min | Metric reads | Stack metric | Check function | Total / month |
|---|---|---|---|---|---|
| 5 functions | 15 | $1.40 | $0.39 | $0.05 | ~$1.84 |
| 20 functions | 60 | $5.62 | $0.39 | $0.05 | ~$6.05 |
| 100 functions | 300 | $28.08 | $0.39 | $0.05 | ~$28.52 |

Spend protection creates no CloudWatch alarms. It writes `EstimatedSpendUsdPerHour` in `Stacktape/Cost` (plus one per-resource metric only while alerting). EventBridge Scheduler entries exist only during active queue-trigger stops at negligible cost.
