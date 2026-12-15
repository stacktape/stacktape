# Sleeping Stages

Non-production stages usually run overnight and all weekend with no users. With `stackConfig.sleep`, Stacktape stops eligible containers, databases, NAT instances, and bastions outside your working hours or [when nobody uses the stage](#when-nobody-uses-it), and wakes them automatically. You can also sleep and wake stages manually from the Console or CLI.

A sleeping stage costs less, not nothing. Load balancers, NAT gateways, stopped database storage, and per-use resources keep billing. Run [`stacktape stage status`](/cli/stage-status) to see what still bills on your stage.

`sleep` applies only to non-production stages. Stages that count as production ignore it and stay awake, so one config can safely deploy both staging and production.


## Turning it on


Example (TypeScript):

```typescript
import { defineConfig, JsBundleImagePackaging, WebService } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 }
  });

  return {
    stackConfig: {
      sleep: {
        awakeHours: { timezone: 'Europe/Prague', from: '08:00', to: '19:00' }
      }
    },
    resources: {
      api
    }
  };
});
```


After you deploy, Stacktape checks every 5 minutes whether the stage should be awake or asleep. Wake starts early (8–12 minutes before `from`) so the stage is up on time; sleep starts within 5 minutes after `to`.

| Option | What it does |
|---|---|
| `awakeHours.timezone` | IANA time zone for `from` and `to` (such as `Europe/Prague`). Daylight saving time follows local clock time (a skipped time like `02:30` shifts forward to `03:30`; a repeated time runs on the first occurrence). |
| `awakeHours.from`, `awakeHours.to` | 24-hour `HH:MM` window (at least 15 minutes long). A `to` earlier than `from` ends the next day; `to: '24:00'` is end of day. |
| `awakeHours.days` | Days the window starts on. Defaults to Monday through Friday, so the stage sleeps all weekend. |
| `whenIdle` | Sleep after a period with no traffic or queue work, and wake on demand. See [When nobody uses it](#when-nobody-uses-it). |
| `keepAwake` | Resource names that never stop. See [Work that runs at night](#work-that-runs-at-night). |

Without `awakeHours` or `whenIdle`, the stage only sleeps and wakes when triggered manually. On non-production stages without `sleep`, deploys show a cost-saving tip when weekday sleep would save at least $10/month; set `sleep: false` to hide it.

### Which stages may sleep

A stage can sleep only when Stacktape knows it isn't production:

- `stackConfig.stageType: non-production` is set, or
- It was created as a non-production stage in the Console, or
- Its name indicates non-production (`staging`, `dev`, `test`, `preview`, `pr-123`, and similar).

Ambiguous names like `main` count as production unless you set `stageType: non-production`. On production stages, `stacktape deploy` ignores `sleep` (and wakes/removes sleep if the stage used to sleep):

```text
Sleep: off for stage `production`, which counts as production because of its name. Stacktape never puts production to sleep. If it isn't, set `stackConfig.stageType: non-production`.
```

`stacktape rollback` refuses to restore an older release that included `sleep` onto a stage that now counts as production. If CloudFormation itself rolls back to one (such as during a failed deploy or `stacktape cf:rollback`), Stacktape keeps the stage awake until the next deploy.

## When nobody uses it

Use `whenIdle` for preview or test stages that sit unused after short bursts of testing:


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 }
  });

  return {
    stackConfig: {
      sleep: {
        whenIdle: { afterMinutes: 20 }
      }
    },
    resources: {
      api
    }
  };
});
```


`whenIdle: true` uses the 30-minute default (minimum `10`). Preview deploys enable `whenIdle` automatically unless your config overrides it: see [Sleep and Spot for previews](/ci-cd-and-gitops/stacks-per-git-branch-pattern#sleep-and-spot-for-previews).


Containers and the database instance stop billing while the stage sleeps. Its storage does not:


### What counts as use

Every 5 minutes, Stacktape checks whether the stage was idle for the full `afterMinutes` window:

- **Fewer than 3 non-4xx responses** across HTTP APIs, Application Load Balancers (including internal ones), function URLs, and CDNs, excluding probes from your configured [uptime checks](/observability/uptime-checks). Stray scanner 404s don't keep a stage awake.
- **No waiting, received, or deleted messages** in SQS queues listed in `connectTo` by the stage's services.
- **No recent deploy or manual wake.** Deploys and manual wakes reset the timer and keep the stage awake for 2 hours (or `afterMinutes` after a deploy when `whenIdle` is active).

If CloudWatch or SQS can't be read, the stage stays awake rather than sleeping on missing data.

### Uptime monitors and bots

- **While awake:** your configured Stacktape [uptime checks](/observability/uptime-checks) don't count as traffic, but external monitors or polling dashboards that receive non-4xx answers will keep the stage awake.
- **While asleep:** `HEAD` requests, direct IP requests to a load balancer, and bots/monitors (known monitor `User-Agent` strings or `bot`, `crawler`, `spider`, `monitor`) get a response without waking the stage. Requests to a load balancer's `*.elb.amazonaws.com` address wake the stage only when that address is the one the stage exposes (internal ALBs or ALBs with custom domains/certs), not when the stage uses a Stacktape domain.

### Combining `awakeHours` and `whenIdle`

You can use both: the stage stays awake during `awakeHours`, then sleeps outside them once idle for `afterMinutes` and wakes on demand.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 }
  });

  return {
    stackConfig: {
      sleep: {
        awakeHours: { timezone: 'Europe/Prague', from: '08:00', to: '19:00' },
        whenIdle: true
      }
    },
    resources: {
      api
    }
  };
});
```


Rule priority (first match wins):

1. Production stages always stay awake.
2. A manual wake or deploy holds the stage awake for 2 hours.
3. A manual sleep holds it asleep until a visit, queue message, manual wake, deploy, or next `awakeHours` start.
4. Inside `awakeHours` (including early wake, or within 30 minutes of early wake if already awake), the stage stays awake.
5. With `whenIdle`, traffic or queue work wakes it and idleness sleeps it.
6. Without `whenIdle`, it sleeps outside `awakeHours`.

### Opening a sleeping stage

While asleep, HTTP API routes and ALB rules for sleeping container services point to a lightweight waker function:


> Picture: Opening a sleeping stage that has a database. The browser requests the page and the waker answers with a waking page and wakes the stage. The database starts first, and then the containers start and connect to it. The waking page reloads every 10 seconds, and after about 5 minutes the app answers.


- **Browsers** (detected via `Sec-Fetch-Mode`, `Accept` allowing HTML, or `GET` without `Accept`) receive a waking page that reloads every 10 seconds until the app responds.
- **API and programmatic callers** receive `503 Service Unavailable` with `Retry-After`, `Cache-Control: no-store`, `X-Stacktape-Stage: waking` (or `asleep` if the request didn't trigger a wake), and a JSON body:

  ```json
  { "stage": "waking", "message": "This stage is waking up. That takes about 6 minutes, because its database has to start.", "retryAfterSeconds": 30, "expectedSeconds": 330 }
  ```

- **CORS:** the waker allows cross-origin requests, handles `OPTIONS` with `204`, and exposes `Retry-After` and `X-Stacktape-Stage`. On HTTP APIs with [`cors`](/resources/networking/http-api-gateway#cors), read the JSON body instead of custom headers unless you add `X-Stacktape-Stage` to `exposedResponseHeaders`. Stacktape CDNs are configured not to cache `503` responses.

```js
// Calls the API. While the stage wakes, shows how long it takes and tries again.
async function callApi(url, init) {
  const response = await fetch(url, init);
  if (response.status !== 503) return response;
  const waking = await response.clone().json().catch(() => null);
  if (!waking?.stage) return response;
  showNotice(`Waking up, about ${Math.ceil(waking.expectedSeconds / 60)} minutes`);
  await new Promise((resolve) => setTimeout(resolve, waking.retryAfterSeconds * 1000));
  return callApi(url, init);
}
```

Key limits while asleep:

- **Writes aren't queued:** `POST`/write requests get `503` and are dropped; the client must retry. The waker logs neither bodies nor headers, and HTTP API authorizers still block unauthorized requests before waking.
- **WebSockets** can't connect until the stage is awake.
- **ALB body limit:** requests over 1 MB are refused by the load balancer while routed to the waker.
- **Network Load Balancers** can't wake on traffic; Stacktape refuses `whenIdle` for NLB services unless listed in `keepAwake`.
- **Lambda routes** keep answering normally. If a route or rule was edited outside Stacktape, its service stays awake.
- **Concurrency cap:** the waker reserves concurrency of 5 when the account allows it so request floods don't starve other functions.

### Work that arrives while it sleeps

Messages arriving in an SQS queue connected to a sleeping service (including delayed messages) trigger a wake at the next 5-minute check. Because a message can wait up to 5 minutes plus wake time, Stacktape refuses any sleep configuration when a sleeping service reads a queue with `messageRetentionPeriodSeconds` under 3600 (1 hour).

### Fargate Spot

Services on [Fargate Spot](/resources/compute/web-service#spot-instances) can fail to wake if AWS temporarily lacks Spot capacity in the region. The waking page and `stacktape stage status` report this, and Stacktape retries automatically until capacity returns (it doesn't fall back to on-demand).

### What the check costs

While awake, the 5-minute check reads CloudWatch metrics at ~$0.09/month per metric (3 per ALB, 2 per HTTP API/function URL/CDN, 2 per queue). Queue depth reads cost fractions of a cent, and the waker costs nothing unless a sleeping stage is visited.

## What stops

| Resource | What happens |
|---|---|
| Fargate containers with rolling updates (`web-service`, `private-service`, `worker-service`, `multi-container-workload`) | Scaled to 0 tasks and auto-scaling suspended; previous task count and scaling restore on wake (unless edited manually while asleep). |
| Aurora Serverless v2 (`minCapacity: 0`, default) | Pauses itself ~5 minutes after the last connection closes and resumes on the next connection. |
| Other Aurora clusters and RDS instances | Stopped. |
| Stage-owned NAT instances (`nat: ec2` or `ha-ec2`) | Stopped. |
| Bastion | Stopped. |

Containers stop first (with up to 10 minutes to drain in-flight requests), followed by databases and NAT instances. Wake reverses the order: databases and NAT instances start first (waiting until NAT forwards traffic), then containers. Any service kept running also keeps its `connectTo` databases and NAT instances awake.

## What keeps billing

- **Load balancers and NAT gateways** (billed hourly regardless of traffic).
- **Storage and backups** of stopped databases (only compute stops).
- **Public IPv4 address** of a stopped NAT instance.
- **Redis, OpenSearch, and Kafka** (not stopped by sleep).
- **EC2 containers (`instanceTypes`) and services with gradual `deployment`** (kept running along with their connected databases and NAT instances).
- **Databases with read replicas** (AWS doesn't allow stopping them).
- **Per-use resources** (Lambda, S3, SQS, logs, CDN traffic).

Notes on stopped databases:

- AWS automatically restarts a stopped RDS/Aurora database after 7 days; Stacktape stops it again on the next 5-minute check.
- Automated backups and maintenance run only while a database is awake. Set `preferredMaintenanceWindow` (UTC) inside your awake hours if needed.

See [Cost estimates for a sleeping stage](/managing-costs/cost-estimates#a-stage-that-sleeps) for how pre-deploy estimates reflect sleep.

## Work that runs at night

Lambda functions, schedules, and queue triggers aren't stopped (they already bill $0 when idle).

- With **`whenIdle`**, Lambda functions, batch jobs, and Lambda web apps keep answering without waking the stage, so their `connectTo` databases and VPC NAT instances stay awake automatically.
- With **`awakeHours` alone**, a function running at night will fail if its database is asleep. Add it to `keepAwake` to keep the function's dependencies (connected databases and NAT instances) running:


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });

  const nightlyReport = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/report.ts' }),
    joinDefaultVpc: true,
    connectTo: [database]
  });

  return {
    stackConfig: {
      sleep: {
        awakeHours: { timezone: 'Europe/Prague', from: '08:00', to: '19:00' },
        keepAwake: [nightlyReport]
      }
    },
    resources: {
      database,
      nightlyReport
    }
  };
});
```


### Queues

SQS deletes messages older than `messageRetentionPeriodSeconds` (default 4 days). Stacktape monitors queues connected to sleeping services and wakes the stage before the oldest message can expire (allowing `2 × last wake + 15 min + 5% of retention`, staying awake at least 30 minutes, and waking if waiting messages have no age metric after 6 hours).

- **Minimum retention:** deploys refuse sleep if a sleeping service reads a queue with retention under 1 hour (`3600` seconds). Either add the service to `keepAwake` or raise retention to at least 1 hour.
- **Longer sleep than retention:** deploys warn you; nothing is lost, but the stage will wake outside `awakeHours` to drain messages.

## Sleeping and waking by hand

### Console

- **All sleeping stages:** open **Costs → Savings → Sleeping stages** to see every stage with `sleep`, its current state, and estimated 7-day savings. Click **Sleep now** or **Wake** on any row.
- **Single stage:** open the stage's **Costs** tab to view its sleep status panel and click **Sleep now** or **Wake**.


### CLI

```bash
stacktape stage sleep --stage staging --region eu-west-1
stacktape stage wake --stage staging --region eu-west-1
stacktape stage status --stage staging --region eu-west-1
```

- [`stage wake`](/cli/stage-wake) wakes the stage, waits until it's up, and holds it awake for 2 hours.
- [`stage sleep`](/cli/stage-sleep) puts it to sleep immediately until a visit, queue message, manual wake, deploy, or next `awakeHours` window.
- [`stage status`](/cli/stage-status) shows current state, reason, last wake duration, resources still billing, and next scheduled transition.

The most recent manual command wins. All three support `--agent` for JSON output.

## How long a wake takes

Measured in `eu-west-1` on small test stages:

| What wakes | Command or schedule wake | `whenIdle` browser/queue wake |
|---|---|---|
| Containers only | 1–2 min | 1.5–2 min (HTTP API) |
| Containers + NAT + RDS PostgreSQL (`db.t4g.micro`) | 4.5–5.5 min | 4.5–6 min (ALB + RDS) |
| Containers + Aurora cluster | 6+ min (~5.5 min for cluster alone) | 6+ min |
| Paused Aurora Serverless v2 | ~15 s on first connection (AWS) | ~15 s on first connection |
| Sleeping worker via SQS message | — | Up to 5 min for next check + ~1.5 min wake |

Going to sleep takes ~1.5 minutes for containers only, and 5–8 minutes with a database. With `afterMinutes: 10`, an unused new stage sleeps in ~15 minutes (10 min idle + ~2 min CloudWatch delay + up to 5 min until check).

### The stage is up at `from`

Stacktape starts waking early by `last wake duration + 6 minutes` (a wake longer than 20 minutes counts as 20; before the first wake, assumes 1m 40s for containers only or 5m 20s with a database, rounding up to 8 or 12 minutes before `from`). An unusually fast wake doesn't push future wakes later, and days outside `awakeHours.days` get no wake. `stacktape stage status` shows both the ready time and wake start time.

## Alarms and uptime checks

While a stage goes to sleep, sleeps, or wakes, Stacktape suppresses noise from expected downtime:

- **Alarms** aren't sent to config channels or Console notifications (recoveries right after waking are suppressed too; the Console logs suppressed firings in history as not sent). An alarm that is still firing after the stage wakes notifies only after it recovers and fires again.
- **[Uptime checks](/observability/uptime-checks)** ignore waker responses and sleep failures so uptime charts reflect only awake time.

If a sleep or wake fails, takes longer than 30 minutes, or the stage check stops reporting for 3 hours, the stage is treated as awake and alerts resume normally. Stacktape's own operational alerts (failed wakes, spend alerts) are always sent.

## Deploys, rollbacks, and deletes

- **Deploy, rollback, or `dev`:** automatically wakes a sleeping stage first (waiting for databases, NAT, bastion, and tasks to start, without blocking on service health so broken code stays deployable). If waking fails, the command stops before modifying the stack; rerun to resume, or see [`STP_STAGE_FORCE`](/cli/deploy#when-sleep-or-spend-protection-stops-a-deploy). After deploy, the stage stays awake for 2 hours (`afterMinutes` with `whenIdle`), except the very first deploy enabling `sleep`, which sleeps within 5 minutes outside `awakeHours`.
- **Interactive commands** (`bastion session`, `bastion tunnel`, `query sql`, `query redis` via bastion, `container exec`, `container session`, `script run`, `deployment-script run`) detect stopped resources and prompt to wake the stage before continuing (resources in `keepAwake` don't block them).
- **Delete (`stacktape delete`):** starts any stopped Aurora cluster first (AWS requires Aurora to be running to delete it) and leaves everything else asleep. Removing `sleep` from config wakes the stage before removing the feature. If a delete or command was killed mid-run, `stage wake` can't steal its lock and fails after 40 minutes.


> **Warning:** Everyone working on a stage with `sleep` (including CI) must use Stacktape 4.1.0 or newer (`stacktape upgrade`). Older 4.x versions reject configs with `sleep`, and the Console blocks older CLI deploys, rollbacks, and deletes on sleeping stages. Do not run older versions' `dev` or `cf:rollback` against a stage using `sleep`.


## How it works

Deploying with `sleep` adds a 5-minute check function and a durable workflow function to your stack (plus the waker function when using `whenIdle` with HTTP API/ALB). They run in your AWS account with permissions scoped to that stack, recording prior task counts and scaling in the stack's deployment bucket and restoring only values that sleep changed.

Failed sleeps, wakes, or checks retry on the next 5-minute tick and alert you in the Console and your alert channels (with a recovery alert once resolved). The functions emit `AsleepSeconds` and `WakeSeconds` in CloudWatch (`Stacktape/Cost`, dimension `Stack`).

`sleep` is unavailable in `me-south-1`, where AWS doesn't offer durable Lambda functions.
