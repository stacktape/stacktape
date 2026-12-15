# Batch Job

A Stacktape batch job runs a containerized task to completion on AWS Batch (data processing, ML training, video encoding, imports). AWS starts EC2 instances when jobs queue and terminates them once the queue drains, so you only pay while instances run. Spot capacity cuts compute cost by up to 90% for restartable jobs.

## When to use

- **Use a batch job** for long-running, compute- or GPU-heavy tasks that start, finish a unit of work, and exit, triggered by schedules, queues, streams, storage events, HTTP, or on-demand runs.
- **Skip it** for always-on HTTP or internal services ([web service](/resources/compute/web-service) / [private service](/resources/compute/private-service)), continuous background consumers ([worker service](/resources/compute/worker-service)), short per-invocation handlers ([Lambda function](/resources/compute/lambda-function)), or multi-step jobs with waits/approvals ([durable workflow](/resources/compute/durable-workflow)). Don't enable Spot for non-idempotent work (payments, emails).

## Basic example

A nightly scheduled TypeScript container requesting 2 vCPU, 4096 MB RAM, and a 1-hour timeout:


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, JsBundleImagePackaging, ScheduleIntegration } from 'stacktape';
export default defineConfig(() => {
  const nightlyReport = new BatchJob({
    container: {
      packaging: new JsBundleImagePackaging({
        entryfilePath: './src/jobs/nightly-report.ts'
      }),
      environment: { REPORT_BUCKET_PREFIX: 'reports/nightly' }
    },
    resources: {
      cpu: 2,
      memory: 4096
    },
    timeout: 3600,
    events: [
      new ScheduleIntegration({
        scheduleRate: 'cron(0 2 * * ? *)'
      })
    ]
  });

  return {
    resources: {
      nightlyReport
    }
  };
});
```


Schedule expressions use UTC (`cron(...)` for fixed times, `rate(...)` for intervals). See [schedule triggers](/resources/triggers/schedule-triggers).

## Running and monitoring in the Console

Open **Projects → `<project>` → `<stage>` → `<job>`** in the Console:

- **Run on demand:** click **Run now**, enter a JSON **Input** payload, and click **Run now** to start one run without changing the job's schedule.
- **Track or stop runs:** open the **Runs** tab to inspect run status and history, and click **Stop** on an active run to cancel it.
- **Read logs:** open the **Logs** tab (or **Observability → Logs**). From the CLI, run [`stacktape logs`](/cli/logs).

## Compute resources

Declare whole vCPUs (`cpu`), memory in MB (`memory`), and optionally `gpu` (for ML training or GPU rendering):


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const trainingJob = new BatchJob({
    container: {
      packaging: new JsBundleImagePackaging({
        entryfilePath: './src/jobs/train-model.ts'
      })
    },
    resources: {
      cpu: 8,
      memory: 30720,
      gpu: 1
    }
  });

  return {
    resources: {
      trainingJob
    }
  };
});
```


Request slightly below exact powers of two for memory-sensitive jobs (for example `7680` MB instead of `8192` MB on an 8 GB instance) because AWS reserves memory for system processes.

Jobs run on x86 EC2 instances using the Amazon ECS-optimized Amazon Linux 2023 AMI with a 100 GiB root EBS volume (GPU jobs use the NVIDIA variant on `p4d` and `g5` instances). Instances enforce IMDSv2 and cgroup v2. Job credentials come from the job role, but container software reading IMDSv1 or cgroup v1 memory limits (such as Java before 8u372) must be updated.

## Packaging

Start with `js-bundle` for JS/TS or `buildpack` for other languages, and switch to `dockerfile` or `prebuilt-image` when you need full image control:

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | Single-entry JS/TS job bundled into a small image |
| [`buildpack`](/packaging/containers/buildpack) | Build Python, Go, Rust, Java, PHP, Ruby, .NET, Node.js, and more without a Dockerfile |
| [`dockerfile`](/packaging/containers/dockerfile) | Custom Dockerfile, build args, or system packages |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Existing registry image, optionally overriding its command |

Pass runtime settings in `container.environment`, using [`$Secret()`](/configuration/directives) for secrets and [resource parameters](/configuration/referenceable-parameters) for values from other resources.

## Dev mode

Batch jobs run in AWS Batch, not locally, and `--resources`/`--skip-resources` don't apply to them. Images build and push on `stacktape dev` startup, so restart dev mode after editing job code. Deployed jobs can still reach local databases over the [dev network](/local-development/debugging-lambda-functions#the-dev-network) (with normal AWS costs and latency).

## Triggers

Supported event sources (see [triggers overview](/resources/triggers/overview)):

| Trigger type | Use it for |
|--------------|------------|
| `schedule` | Recurring reports, cleanup, imports, syncs |
| `s3` | Bucket object created, removed, restored, or replicated |
| `sqs` / `sns` | Queue messages or pub/sub fanout |
| `kinesis-stream` / `dynamo-db-stream` | Stream or table change batches |
| `http-api-gateway` / `application-load-balancer` | Starting a job from an HTTP request |
| `cloudwatch-log` / `event-bus` | Matching log records or EventBridge patterns |

### Reading trigger data

Your container entrypoint receives the serialized trigger payload in `STP_TRIGGER_EVENT_DATA`, plus attempt counters in `STP_CURRENT_ATTEMPT` and `STP_MAXIMUM_ATTEMPTS`:

```typescript
const event = JSON.parse(process.env.STP_TRIGGER_EVENT_DATA ?? '{}');
const attempt = Number(process.env.STP_CURRENT_ATTEMPT ?? '1');
const maximumAttempts = Number(process.env.STP_MAXIMUM_ATTEMPTS ?? '1');
await processJob(event, { attempt, maximumAttempts });
```

## Retries and timeout

Set `timeout` (seconds) to kill hung jobs and `retryConfig` to retry transient failures:


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const importJob = new BatchJob({
    container: {
      packaging: new JsBundleImagePackaging({
        entryfilePath: './src/jobs/import-catalog.ts'
      })
    },
    resources: { cpu: 2, memory: 4096 },
    timeout: 7200,
    retryConfig: {
      attempts: 3,
      retryIntervalSeconds: 30,
      retryIntervalMultiplier: 2
    }
  });

  return {
    resources: {
      importJob
    }
  };
});
```


Defaults: `attempts: 1` (includes the first run), `retryIntervalSeconds: 0`, `retryIntervalMultiplier: 1`. Wait time follows `interval × failedAttemptNumber × multiplier` (here: 60s before attempt 2, 120s before attempt 3).


> **Warning:** Retries re-run the entire job from the start. Make writes, imports, and notifications idempotent before setting `attempts` above 1.


## Spot capacity

`useSpotInstances: true` runs jobs on spare EC2 capacity for up to 90% lower compute cost. Always pair it with `retryConfig` and checkpointing: when AWS reclaims a Spot instance, the container receives `SIGTERM` and has 120 seconds to shut down.

A retry starts the job from the beginning. If the job saves its progress, for example to a bucket, the retry does only the rest:


> Picture: An example: a job needs 60 minutes, and AWS takes its Spot instance back after 40. Without checkpoints the retry does all 60 minutes again, and the job ends after 105 minutes. With a checkpoint every 10 minutes the retry does the last 20 minutes, and the job ends after 65.


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const thumbnailJob = new BatchJob({
    container: {
      packaging: new JsBundleImagePackaging({
        entryfilePath: './src/jobs/thumbnails.ts'
      })
    },
    resources: { cpu: 1, memory: 2048 },
    useSpotInstances: true,
    retryConfig: {
      attempts: 5,
      retryIntervalSeconds: 60
    }
  });

  return {
    resources: {
      thumbnailJob
    }
  };
});
```


## Connecting to resources

`connectTo` grants IAM permissions, opens VPC security groups for databases and Redis, and injects `STP_[RESOURCE_NAME]_[PARAM]` variables (for example `STP_MAIN_DATABASE_CONNECTION_STRING` and `STP_REPORTS_NAME`). Add `iamRoleStatements` for permissions outside `connectTo`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  BatchJob,
  Bucket,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig(() => {
  const reports = new Bucket({});
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({ version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
    credentials: { masterUserPassword: $Secret('database', 'password') }
  });

  const exportJob = new BatchJob({
    connectTo: [mainDatabase, reports],
    container: {
      packaging: new JsBundleImagePackaging({
        entryfilePath: './src/jobs/export.ts'
      })
    },
    resources: { cpu: 1, memory: 2048 }
  });

  return {
    resources: {
      reports,
      mainDatabase,
      exportJob
    }
  };
});
```


## Logging

Container `stdout` and `stderr` stream to CloudWatch Logs with 90-day retention by default (disable with `logging.disabled: true`). View logs on the job's **Logs** tab in the Console or via [`stacktape logs`](/cli/logs).


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const cleanupJob = new BatchJob({
    container: {
      packaging: new JsBundleImagePackaging({
        entryfilePath: './src/jobs/cleanup.ts'
      })
    },
    resources: { cpu: 1, memory: 2048 },
    logging: {
      retentionDays: 30
    }
  });

  return {
    resources: {
      cleanupJob
    }
  };
});
```


`retentionDays` accepts standard CloudWatch values (`1`, `3`, `5`, `7`, `14`, `30`, `60`, `90`, `120`, `150`, `180`, `365`, `400`, `545`, `731`, `1827`, `3653`).

## FAQ

### When should I use a batch job vs a Lambda function, worker service, or durable workflow?

Use a [Lambda function](/resources/compute/lambda-function) for short event handlers, a [worker service](/resources/compute/worker-service) for continuously running containers, and a [durable workflow](/resources/compute/durable-workflow) for multi-step jobs with waits or approvals (each step ≤ 30 min). Use a batch job for long-running, compute- or GPU-heavy container tasks that finish and exit.

### Should I use Spot instances for batch jobs?

Enable `useSpotInstances: true` with `retryConfig` for restartable or checkpointed jobs to save up to 90% on compute (on interruption, the container gets `SIGTERM` with 120 seconds to shut down). Avoid Spot for deadline-sensitive or non-idempotent work.

### How much does a batch job cost?

Batch jobs run on managed EC2 On-Demand or Spot instances, not Fargate. You pay for the EC2 instances while they run (including startup, drain, and idle time) plus EBS storage and networking; see [optimization tips](/managing-costs/optimization-tips).

## API Reference


### Definition: `BatchJobProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/batch-job` with definition name `BatchJobProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `container` | yes | `BatchJobContainer` | - |
| `resources` | yes | `BatchJobResources` | - |
| `connectTo` | no | `Array<string>` | - |
| `events` | no | `Array<application-load-balancer \| sns \| sqs \| kinesis-stream \| dynamo-db-stream \| s3 \| schedule \| cloudwatch-log \| http-api-gateway \| event-bus>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `logging` | no | `BatchJobLogging` | - |
| `retryConfig` | no | `BatchJobRetryConfiguration` | - |
| `timeout` | no | `number` | - |
| `useSpotInstances` | no | `boolean` | `false` |


## Referenceable parameters


## Referenceable Parameters: `batch-job`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `jobDefinitionArn` | Arn of the job definition resource | `$ResourceParam("<<resource-name>>", "jobDefinitionArn")` |
| `stateMachineArn` | Arn of the state machine controlling the execution flow of the batch job | `$ResourceParam("<<resource-name>>", "stateMachineArn")` |
| `logGroupArn` | Arn of the log group aggregating logs from the batch job | `$ResourceParam("<<resource-name>>", "logGroupArn")` |
