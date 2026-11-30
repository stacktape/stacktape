# Durable Workflow

A durable workflow runs background work as named steps on AWS Lambda durable functions. AWS records each finished step. After a crash, a deploy or a long wait, the run continues with the next step instead of starting over.

You write the steps with AWS's durable execution SDK (`@aws/durable-execution-sdk-js` for Node.js, `aws-durable-execution-sdk-python` for Python). Stacktape deploys the workflow with your app, starts every run on its `stp-live` alias, and alerts you when a run fails or times out.

**Pricing context:** you pay for Lambda compute like a function, including the short replays after each wait, plus AWS's durable operations (about $8 per million steps and waits in us-east-1), data written and history retained. Waiting costs no compute.

## When to use

- **Background jobs** started from your API: send emails, generate reports, sync data. Each step runs once its previous step has finished, and a crash does not repeat finished steps.
- **Scheduled jobs** with several steps that should not start over when one of them fails.
- **Long workflows** that wait for hours or days: onboarding sequences, trials, reminders, approvals.

## When NOT to use

- **Request/response handlers** — a workflow runs in the background and cannot answer an HTTP request. Use a [Lambda function](/resources/compute/lambda-function) and start a run from it.
- **One step longer than 30 minutes** — each invocation is capped at 30 minutes. Use a [batch job](/resources/compute/batch-job) for long computations.
- **Java or .NET** — durable workflows support Node.js and Python.

## Basic example

The workflow loads a user, sends a welcome email, waits three days and sends tips. The API function starts runs; `connectTo` gives it the workflow's alias ARN in `STP_ONBOARDING_ARN` and the permissions to start and read runs.


Example (TypeScript):

```typescript
import { defineConfig, DurableWorkflow, LambdaFunction } from 'stacktape';

export default defineConfig(() => {
  const onboarding = new DurableWorkflow({
    packaging: {
      type: 'js-bundle',
      properties: { entryfilePath: './src/workflows/onboarding.ts' }
    }
  });
  const api = new LambdaFunction({
    packaging: {
      type: 'js-bundle',
      properties: { entryfilePath: './src/api.ts' }
    },
    connectTo: [onboarding]
  });
  return { resources: { onboarding, api } };
});
```


```ts
// src/workflows/onboarding.ts
import { withDurableExecution } from '@aws/durable-execution-sdk-js';

export const handler = withDurableExecution(async (event: { userId: string }, ctx) => {
  const user = await ctx.step('load-user', () => users.get(event.userId));
  await ctx.step('send-welcome', () => email.welcome(user));
  await ctx.wait('three-days', { days: 3 });
  await ctx.step('send-tips', () => email.tips(user));
});
```

## Runs keep their code

Every deploy publishes a new version of the workflow and moves the `stp-live` alias to it. A run stays on the version that started it, including its environment variables. A run that waits for a week wakes up on the code and configuration of the deploy that started it; runs started after the deploy use the new code. Fast deploys work the same way.

Old versions are not deleted. AWS limits code storage to 300 GB per region; delete old versions in the Lambda console if you get close.

## Triggers

Schedules, event bus events, SNS, S3, CloudWatch Logs and CloudWatch alarms start runs asynchronously. Queue and stream events (`sqs`, `kinesis-stream`, `dynamo-db-stream`, `kafka-topic`) need `runTimeout` of 1,800 seconds or less, because AWS caps runs started from them at 30 minutes. HTTP API, load balancer, AppSync and WebSocket events are not available: start the run from a function behind the API.

## Timeouts

- `timeout` limits one invocation (default 300 seconds, at most 1,800). An invocation replays the finished steps and runs until the workflow waits or ends.
- `runTimeout` limits the whole run, waits included (default and maximum 366 days).

## Alerts

Each workflow has two alarms without any configuration: one for failed runs and one for timed-out runs. They appear in the Stacktape Console like other alarms. Define an alarm with the `durable-workflow-failed-runs` or `durable-workflow-timed-out-runs` trigger to add notification channels; it replaces the built-in one.

Each alarm counts a run in two ways: Lambda's `DurableExecutionFailed` or `DurableExecutionTimedOut` metric, and Lambda's run status event, which your stack turns into a count in the `Stacktape/DurableWorkflows` namespace. AWS doesn't always emit the metric for a failed run, so the alarm fires when either one counts a run. A failure that both count is still one alarm and one notification.

A burst of failures sends one notification, with the number of failed runs, and one more when the workflow has had no failed run for five minutes. Set `evaluation` on your own alarm to change that window.

## Deleting a workflow

When a deploy deletes a workflow, or you delete the stack, its runs in progress cannot finish: each one fails the next time it continues, for example when its wait ends. A paused run can't be resumed either. Stacktape lists the running and paused runs first and asks for confirmation. It does the same before a deploy replaces the workflow's function, before `stacktape dev` updates a dev stage without the workflow, and before `stacktape rollback` returns to a release that did not have it. Without a terminal, or in agent mode, the command stops unless you pass `--yes`.

## What data reaches Stacktape

Run inputs, outputs and step results stay in your AWS account. The Console reads them from your account in your browser, and the CLI with your AWS credentials.

Errors in a workflow's logs are tracked like errors of a [Lambda function](/observability/error-tracking): when error tracking is on, the error message, stack frames and the matching log line go to Stacktape, with known shapes of sensitive text masked first. An error message can still contain values your code put into it, so don't put customer data in error messages. The run alarms send only the alarm, its metric and the number of runs, never run data. The run status event carries no run input or output either; your stack passes on only the run's name, status and times, and they stay in your account.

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
