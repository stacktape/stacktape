# Durable Workflow

A durable workflow runs background work as named steps on AWS Lambda durable functions. AWS checkpoints each finished step, so after a crash, a deploy, or a multi-day wait, the run resumes at the next step instead of starting over.

You write steps with AWS's SDK (`@aws/durable-execution-sdk-js` or `aws-durable-execution-sdk-python`). Stacktape deploys the workflow, keeps in-flight runs on their original code version across deploys, gives your app a typed `start()` helper, alerts on failures, and lets you inspect, start, approve, and stop runs in the Console.

**Pricing:** Lambda compute plus AWS's charge per step/wait (~$8 per million operations) and ~$0.70/month fixed monitoring. Waiting costs zero compute. See [Pricing](#pricing).

The [onboarding workflow](#long-workflow-a-wait-and-an-approval) below takes days, but its code runs for seconds:


> Picture: A run of the onboarding workflow over four days. load-user and send-welcome run on day 0. The run then waits a day, and after that for manager-approval until day 3, and no code runs in that time. When someone approves it, send-tips runs. A deploy on day 2 does not change the run: it finishes on the version it started with.


## When to use

- **Use a durable workflow** for multi-step background jobs (reports, imports, emails), scheduled syncs where a late failure shouldn't repeat earlier steps, or long workflows that wait hours/days for timers or human approvals.
- **Skip it** for synchronous HTTP responses (start the run from a [Lambda function](/resources/compute/lambda-function)), single steps over 30 minutes (use a [batch job](/resources/compute/batch-job)), non-Node/Python runtimes, or visual AWS-service orchestrations without code (use a [state machine](/resources/orchestration/state-machine#state-machine-or-durable-workflow)).

## Basic example: a background job

An API endpoint starts a run that builds a report and emails it. `connectTo` gives the `api` function the workflow's address and the permissions to start runs.


Example (TypeScript):

```typescript
import {
  defineConfig,
  DurableWorkflow,
  HttpApiGateway,
  JsBundleLambdaPackaging,
  LambdaFunction,
  HttpApiIntegration
} from 'stacktape';

export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});
  const report = new DurableWorkflow({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/workflows/report.ts' })
  });
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts', bundleAwsSdk: true }),
    connectTo: [report],
    events: [
      new HttpApiIntegration({
          httpApiGatewayName: apiGateway,
          method: 'POST',
          path: '/accounts/{accountId}/report'
        })
    ]
  });
  return {
    resources: {
      apiGateway,
      report,
      api
    }
  };
});
```


The workflow is a function that takes the run's input and a `context`. Each `context.step` runs once, and AWS saves what it returns. Export the function, then export the handler that wraps it:

```ts
// src/workflows/report.ts
import { withDurableExecution, type DurableContext } from '@aws/durable-execution-sdk-js';
import { buildReport, emailReport } from '../reports';

export const report = async (event: { accountId: string; month: string }, context: DurableContext) => {
  const fileKey = await context.step('build-report', async () => buildReport(event.accountId, event.month));
  await context.step('email-report', async () => emailReport(event.accountId, fileKey));
  return { fileKey };
};

export const handler = withDurableExecution(report);
```

The API starts a run with `start` from `@stacktape/workflows`. The type parameter checks the input against the workflow function. The run ID makes the start safe to repeat: the same ID with the same input returns the existing run.

```ts
// src/api.ts
import { start } from '@stacktape/workflows';
import type { report } from './workflows/report';

export const handler = async (event: { pathParameters: { accountId: string } }) => {
  const { accountId } = event.pathParameters;
  const runId = await start<typeof report>(
    'report',
    { accountId, month: '2026-11' },
    { id: `report-${accountId}-2026-11` }
  );
  return { statusCode: 202, body: JSON.stringify({ runId }) };
};
```

Install the packages in your project: `npm install @aws/durable-execution-sdk-js @stacktape/workflows @aws-sdk/client-lambda`. `bundleAwsSdk: true` bundles the Lambda client from your lockfile instead of using the one in the Lambda runtime, which can be older than the durable APIs.

## Scheduled workflow

A `schedule` event starts a run on a cron or rate expression. If the sync of one customer fails, the run fails and alerts you, and the customers synced before it are not synced again when you [run it again](/resources/orchestration/durable-workflows-guide#failures-and-retries).


Example (TypeScript):

```typescript
import {
  defineConfig,
  DurableWorkflow,
  JsBundleLambdaPackaging,
  ScheduleIntegration
} from 'stacktape';

export default defineConfig(() => {
  const nightlySync = new DurableWorkflow({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/workflows/nightly-sync.ts' }),
    events: [new ScheduleIntegration({ scheduleRate: 'cron(0 3 * * ? *)' })]
  });
  return {
    resources: {
      nightlySync
    }
  };
});
```


```ts
// src/workflows/nightly-sync.ts
import { withDurableExecution, type DurableContext } from '@aws/durable-execution-sdk-js';
import { listChangedCustomers, syncCustomer } from '../crm';

export const nightlySync = async (_event: unknown, context: DurableContext) => {
  const customerIds = await context.step('list-changed', async () => listChangedCustomers());
  for (const customerId of customerIds) {
    await context.step(`sync-${customerId}`, async () => syncCustomer(customerId));
  }
  return { synced: customerIds.length };
};

export const handler = withDurableExecution(nightlySync);
```

The loop is safe on replay: `customerIds` comes from a saved step, so every replay calls the same steps in the same order.

## Long workflow: a wait and an approval

Onboarding sends a welcome email, waits a day, waits for a teammate to approve the account, and then sends tips. The run uses no compute while it waits.

```ts
// src/workflows/onboarding.ts
import { defaultSerdes, withDurableExecution, type DurableContext } from '@aws/durable-execution-sdk-js';
import { sendEmail } from '../email';
import { getUser } from '../users';

export const onboarding = async (event: { userId: string }, context: DurableContext) => {
  const user = await context.step('load-user', async () => getUser(event.userId));
  await context.step('send-welcome', async () =>
    sendEmail({ to: user.email, template: 'welcome', idempotencyKey: `welcome-${user.id}` })
  );

  await context.wait('wait-a-day', { days: 1 });

  const approval = await context.waitForCallback<{ approvedBy: string }>(
    'manager-approval',
    async (callbackId) => {
      // Send the callback ID to whoever approves: an email, a Slack message, a row in your admin tool.
      await sendEmail({ to: 'team@example.com', template: 'approve-account', data: { callbackId } });
    },
    { timeout: { days: 7 }, serdes: defaultSerdes }
  );

  await context.step('send-tips', async () =>
    sendEmail({ to: user.email, template: 'tips', idempotencyKey: `tips-${user.id}` })
  );
  return { approvedBy: approval.approvedBy };
};

export const handler = withDurableExecution(onboarding);
```

The answer to a callback reaches the workflow as a string. `serdes: defaultSerdes` parses it as JSON, so `approval` is an object. Without it, parse the string yourself with `JSON.parse`.

Answer the callback from your app with `approve` or `reject`:

```ts
import { approve, reject } from '@stacktape/workflows';

await approve(callbackId, { approvedBy: 'ana' });
await reject(callbackId, 'Not a real company'); // waitForCallback throws in the workflow
```

You can also approve or reject directly on the run in the Stacktape Console (**Approve** / **Reject**), or from the CLI with [`stacktape workflow approve`](/cli/workflow-approve) and [`stacktape workflow reject`](/cli/workflow-reject). The [`durable-workflow-onboarding` starter](/getting-started/starter-projects) includes this workflow, an API, a local test, and ESLint rules.

## Managing runs in the Console and CLI

Open **Projects → `<project>` → `<stage>` → `<workflow>` → Runs** in the Console to filter runs (**Needs approval**, **Running or waiting**, **Paused**, **Failed**, **Timed out**, **Stopped**, **Succeeded**), click **Start run** (with JSON **Payload** and optional **Run ID**) or **Rerun failed runs**, and open any run to inspect steps, logs, inputs, and outputs or click **Approve**, **Reject**, **Stop**, **Resume**, or **Run again**.

Every Console action has a CLI equivalent: [`workflow runs`](/cli/workflow-runs), [`workflow show`](/cli/workflow-show), [`workflow start`](/cli/workflow-start), [`workflow approve`](/cli/workflow-approve), [`workflow reject`](/cli/workflow-reject), [`workflow stop`](/cli/workflow-stop), [`workflow resume`](/cli/workflow-resume), and [`workflow rerun`](/cli/workflow-rerun).

## Starting runs

| From | How |
|---|---|
| Stacktape Console | **Start run** on the workflow's **Runs** tab |
| Your app code | `start()` from `@stacktape/workflows` in a resource with the workflow in `connectTo` |
| Schedules & events | `schedule`, `event-bus`, `sns`, `s3`, `cloudwatch-log`, `cloudwatch-alarm` |
| Queues & streams | `sqs`, `kinesis-stream`, `dynamo-db-stream`, `kafka-topic` (requires `runTimeout` ≤ 1,800s) |
| CLI | [`stacktape workflow start`](/cli/workflow-start) |

AWS caps queue- and stream-triggered runs at 30 minutes (`runTimeout` ≤ 1,800s). Request-response triggers (HTTP API, ALB, AppSync, WebSocket, function URL) are not supported. Python apps start runs with boto3; see the [guide](/resources/orchestration/durable-workflows-guide#starting-runs).

## Runs keep their code

Every deploy (including [fast deploys](/deployment-and-lifecycle/code-swap)) publishes a new Lambda version and moves the `stp-live` alias to it. In-flight runs stay pinned to the code and environment variables of the version that started them; only new runs use the new deploy. To apply a fix to active runs, stop them and click **Run again** (or run [`workflow rerun`](/cli/workflow-rerun)).

Stacktape doesn't delete old versions. AWS caps Lambda code storage at 300 GB per region, so prune unused old versions in the AWS Lambda console if you approach it.

## Timeouts

- **`timeout`:** max length of one invocation, which replays saved steps and runs until the next wait or end (default 300s, max 1,800s).
- **`runTimeout`:** total run length including waits (default and max 366 days).
- **`historyRetentionDays`:** how long finished run history is kept (1–90 days, default 14). A run ID cannot be reused until retention expires.

All three can be updated on a deployed workflow.

## Alerts

`stacktape deploy` creates two CloudWatch alarms per workflow by default, one for failed runs and one for timed-out runs (`stacktape dev` skips alarms). Built-in alarms can open incidents in the Console. To route notifications to a channel, define your own alarm with the `durable-workflow-failed-runs` or `durable-workflow-timed-out-runs` trigger (this replaces the built-in alarm for that trigger).

Because AWS doesn't emit `DurableExecutionFailed` for every failure, your stack also runs a 1-minute check that counts newly failed/timed-out runs under `Stacktape/DurableWorkflows`. Each alarm watches both metrics (catching missed failures within ~2 minutes without double-alerting). A burst sends one alert with the count, and one recovery alert after 5 clean minutes (`period` stays 60s; custom `evaluationPeriods` must be ≥ 5).

## Deleting a workflow

Deleting a workflow or stack breaks in-flight runs on their next wakeup (and paused runs can't resume). Stop active runs first in the Console (**Stop**) or with [`workflow stop`](/cli/workflow-stop). Before deleting, replacing, or rolling back a workflow with active runs, Stacktape lists them and asks for confirmation (non-interactive and agent runs stop unless you pass `--yes`).

## What data reaches Stacktape

Run inputs, outputs, and step results stay in your AWS account and aren't stored by Stacktape:

- **Reading runs:** the Console's **Runs** tab reads runs, step results, errors, and logs directly from your AWS account in your browser.
- **Console actions:** **Start run**, **Run again**, **Rerun failed runs**, **Approve**, **Reject**, **Stop**, and **Resume** proxy through the Stacktape API straight to Lambda without storing or logging payloads.
- **Audit log:** records account, region, stage, workflow, run ID, approval step name, and outcome. Never inputs, results, or callback IDs.
- **Errors and alarms:** [error tracking](/observability/error-tracking) sends masked error messages, stack frames, and matching log lines (avoid putting customer data in error messages). Run alarms send only alarm/metric counts, never run data.

## Limits

| Limit | Value |
|---|---|
| Run length (`runTimeout`) | Up to 366 days |
| One invocation (`timeout`) | Up to 30 minutes |
| Operations per run (steps, waits, callbacks, retries) | 30,000 |
| Size of one step result, callback answer, or run input | 1 MB |
| Data written per run | 100 MB |
| History retention (`historyRetentionDays`) | 1–90 days |
| Run ID | 1–64 letters, digits, `-`, or `_` |
| Runs started by queue/stream events | 30 minutes |
| Runtimes | `nodejs24.x`, `nodejs22.x`, `python3.14`, `python3.13` |
| Regions | Every Stacktape region except `me-south-1` (Bahrain) |

## Pricing

AWS charges for durable workflows on top of Lambda compute (us-east-1 rates; Stacktape adds no per-run fee):

- **Operations:** $8 per million (each step, wait, callback, and retry counts as one).
- **Storage:** $0.25/GB written (inputs + step results) and $0.15/GB-month of retained history.
- **Compute:** Lambda duration per invocation (replays of cached steps are fast; waits cost $0). A 4-step run with a 3-day wait uses ~5 operations (~$4 per 100,000 runs).
- **Fixed monitoring (~$0.70/month per workflow):** ~$0.40/month for the two 2-metric CloudWatch alarms (first 10 alarm metrics/account are free), ~$0.30/month for the 1-minute failed-run check (43,200 invocations, usually within the Lambda free tier), plus ~$0.0004/hour for custom metrics only during hours with failures.

## FAQ

### Does a step run exactly once?

No. Finished steps aren't re-run, but a step can execute twice if it fails or crashes before AWS checkpoints its result. Make external writes idempotent (for example with an idempotency key); see [writing safe steps](/resources/orchestration/durable-workflows-guide#writing-safe-steps).

### Can I start a run from code outside Stacktape?

Yes. Pass the workflow's alias ARN (the `arn` [referenceable parameter](#referenceable-parameters)) to `start()` or set `STP_<NAME>_ARN`. Grant the caller `lambda:InvokeFunction` on the alias ARN and `lambda:GetDurableExecution` on `<function ARN>:*`.

## API Reference


### Definition: `DurableWorkflowProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/durable-workflow` with definition name `DurableWorkflowProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| buildpack \| custom-artifact` | - |
| `alarms` | no | `Array<DurableWorkflowAlarm>` | - |
| `architecture` | no | `string: "arm64" \| "x86_64"` | `x86_64` |
| `connectTo` | no | `Array<string>` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `events` | no | `Array<kafka-topic \| sns \| sqs \| kinesis-stream \| dynamo-db-stream \| s3 \| schedule \| cloudwatch-alarm \| cloudwatch-log \| event-bus>` | - |
| `historyRetentionDays` | no | `number` | `14` |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `joinDefaultVpc` | no | `boolean` | `false` |
| `layers` | no | `Array<string>` | - |
| `logging` | no | `LambdaFunctionLogging` | - |
| `memory` | no | `number` | `1024` |
| `reservedConcurrency` | no | `number` | - |
| `runTimeout` | no | `number` | `31622400` |
| `runtime` | no | `string: "nodejs22.x" \| "nodejs24.x" \| "python3.13" \| "python3.14"` | - |
| `storage` | no | `number` | `512` |
| `tags` | no | `Array<CloudformationTag>` | - |
| `timeout` | no | `number` | `300` |
| `volumeMounts` | no | `Array<efs \| s3files>` | - |


## Referenceable parameters


## Referenceable Parameters: `durable-workflow`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | ARN of the `stp-live` alias. Start every run with it: AWS refuses unqualified calls | `$ResourceParam("<<resource-name>>", "arn")` |
| `functionName` | Name of the workflow function | `$ResourceParam("<<resource-name>>", "functionName")` |
| `logGroupArn` | Log group ARN | `$ResourceParam("<<resource-name>>", "logGroupArn")` |
