# Durable Workflows Guide

How a [durable workflow](/resources/compute/durable-workflow) executes, and how to write, start, test, and operate one. See the [resource page](/resources/compute/durable-workflow) for config options and limits.

## How a run works

A workflow receives its input and a `context`. Put real work inside `context.step` calls, and pause with `context.wait` or `context.waitForCallback`:

- **Checkpoint**: each finished `context.step` saves its return value in AWS.
- **Zero-cost wait**: `context.wait` and `context.waitForCallback` stop the Lambda invocation. Nothing runs or bills while waiting.
- **Replay**: when the run resumes (or recovers after a crash, timeout, or retry), Lambda calls your function from the top. Finished steps return their saved checkpoint immediately without running again, and execution resumes at the first unfinished step.


> Picture: The first invocation runs load-user and send-welcome, and AWS saves each result. At wait-a-day the invocation ends. A day later AWS calls the function again from the top. load-user and send-welcome return their saved results without running, and send-tips, the first unfinished step, runs.


```ts
export const onboarding = async (event: { userId: string }, context: DurableContext) => {
  const user = await context.step('load-user', async () => getUser(event.userId)); // replay: saved result
  await context.step('send-welcome', async () => sendWelcome(user)); // replay: saved result
  await context.wait('wait-a-day', { days: 1 }); // the first invocation ends here
  await context.step('send-tips', async () => sendTips(user)); // runs in the second invocation
};
```

## Writing safe steps

### Keep code outside steps deterministic

Code outside steps runs on every replay and must execute the same steps in the same order. Put anything that can change between replays inside a `context.step`:

- current time (`Date.now()`, `new Date()`)
- random values and generated IDs (`Math.random()`, `crypto.randomUUID()`)
- database or API reads

```ts
// Wrong: a replay gets a new date and a new ID.
const invoiceId = crypto.randomUUID();

// Right: the step saves the ID, and replays get the same one.
const invoiceId = await context.step('new-invoice-id', async () => crypto.randomUUID());
```

Always return values from steps instead of mutating outer variables (a replayed step skips its body, so mutations are lost). Environment variables are safe outside steps because every run keeps the environment of the deploy that started it.

### Make outside writes safe to repeat

Finished steps don't repeat, but a step can still run more than once if an attempt fails or the invocation crashes before AWS saves the checkpoint. Make external writes idempotent:

- Pass an idempotency key derived from run input or an earlier saved step (never generated inside the same step), such as `welcome-${userId}`.
- Use unique keys or upserts for database writes.
- If a step must never run twice (even at the risk of not running), combine `semantics: StepSemantics.AtMostOnce` with `retryStrategy: () => ({ shouldRetry: false })`.

### Check the code with ESLint

AWS's ESLint plugin catches replay bugs (time/random outside steps, outer-variable mutation, nested durable operations):

```bash
npm install --save-dev eslint @aws/durable-execution-sdk-js-eslint-plugin @typescript-eslint/parser
```

```js
// eslint.config.js
import durableExecution from '@aws/durable-execution-sdk-js-eslint-plugin';
import typescriptParser from '@typescript-eslint/parser';

export default [
  { files: ['**/*.ts'], languageOptions: { parser: typescriptParser } },
  { ...durableExecution.configs['flat/recommended'], files: ['src/workflows/**/*.ts'] }
];
```

Write workflows as arrow functions; the plugin doesn't detect `context` in `function` declarations.

## Starting runs

### From the Console and the CLI

- **Console**: open **Observability → Workflows** (or select the workflow inside a stage), open the **Runs** tab, and click **Start run**.
- **CLI**: run [`stacktape workflow start`](/cli/workflow-start) with a JSON payload (add `--wait` to wait up to 15 minutes for the result).

### From your code

Add the workflow to `connectTo` on the calling workload. Stacktape injects `STP_<NAME>_ARN` (e.g. `STP_ONBOARDING_ARN`) and grants permissions to start runs, read them, and answer callbacks.

```ts
import { start } from '@stacktape/workflows';
import type { onboarding } from './workflows/onboarding';

const runId = await start<typeof onboarding>('onboarding', { userId }, { id: `onboarding-${userId}` });
```

- Pass `typeof onboarding` (the inner function), not the `withDurableExecution` wrapper, so input types stay intact.
- `id` is optional (random if omitted). Starting again with the same `id` and same input returns the existing run; same `id` with different input throws.
- Finished runs keep their ID until `historyRetentionDays` expires; use a new ID to run the same work again.
- `start` returns as soon as AWS accepts the run. Read status later with `getRun('onboarding', runId)` (authorize callers before returning run input/result from an API).

### From Python

Use `boto3` (add a recent `boto3` to your requirements so `DurableExecutionName` is supported):

```python
import json
import os

import boto3

lambda_client = boto3.client("lambda")


def start_onboarding(user_id: str) -> str:
    response = lambda_client.invoke(
        FunctionName=os.environ["STP_ONBOARDING_ARN"],
        InvocationType="Event",
        DurableExecutionName=f"onboarding-{user_id}",
        Payload=json.dumps({"userId": user_id}),
    )
    return response["DurableExecutionArn"]


def approve(callback_id: str, approved_by: str) -> None:
    lambda_client.send_durable_execution_callback_success(
        CallbackId=callback_id,
        Result=json.dumps({"approvedBy": approved_by}),
    )
```

AWS accepts a duplicate `DurableExecutionName` without error. To detect a different payload for the same name, call `get_durable_execution(DurableExecutionArn=..., IncludeExecutionData=True)` and compare `InputPayload` (`@stacktape/workflows` does this automatically in Node.js).

### From schedules, events and queues

Attach triggers on the workflow just like a [Lambda function](/resources/compute/lambda-function#triggers):

- **Schedules, event bus, SNS, S3, CloudWatch Logs, CloudWatch alarms**: start runs in the background with the event as input.
- **Queues and streams** (`sqs`, `kinesis-stream`, `dynamo-db-stream`, `kafka-topic`): AWS caps these runs at 30 minutes (`runTimeout` must be `1800` or less) and doesn't support custom run IDs. For longer runs, consume the queue in a Lambda and call `start` with an ID from the message.

## Approvals

`context.waitForCallback` pauses the run until someone answers. Send the `callbackId` to your approvers (email, Slack, or admin UI):

```ts
const approval = await context.waitForCallback<{ approvedBy: string }>(
  'manager-approval',
  async (callbackId) => notifyApprovers({ userId: event.userId, callbackId }),
  { timeout: { days: 7 }, serdes: defaultSerdes }
);
```

- Pass `serdes: defaultSerdes` (from `@aws/durable-execution-sdk-js`) to parse JSON answers automatically; otherwise `waitForCallback` returns a string.
- Without `timeout`, the run waits until `runTimeout`. Rejection or timeout throws (catch it to branch, or let the run fail).
- Treat `callbackId` like a one-time secret and avoid logging it widely.

Answer a waiting callback from the Console, your app, or the CLI:

| Where | Approve | Reject |
|---|---|---|
| Stacktape Console | **Approve** on the run's page | **Reject** on the run's page |
| Your app | `approve(callbackId, { approvedBy })` | `reject(callbackId, 'reason')` |
| CLI | [`stacktape workflow approve`](/cli/workflow-approve) | [`stacktape workflow reject`](/cli/workflow-reject) |

The Console and CLI look up the waiting callback ID automatically; answering twice fails. Find waiting runs under **Observability → Workflows** or with the **Needs approval** status filter on the **Runs** tab.


## Failures and retries

### Retries

Throwing inside a step retries automatically (default: 6 attempts over ~1 minute, then the run fails). Configure retries in code; there is no retries setting in `stacktape.ts`, and each retry counts as an AWS operation:

```ts
import { createRetryStrategy } from '@aws/durable-execution-sdk-js';

await context.step('charge-card', async () => chargeCard(order), {
  retryStrategy: createRetryStrategy({ maxAttempts: 3, initialDelay: { seconds: 10 } })
});

// Never retry this step.
await context.step('send-sms', async () => sendSms(user), { retryStrategy: () => ({ shouldRetry: false }) });
```

### When a run fails

Stacktape deploys built-in alarms for failed and timed-out runs, opening or joining an [incident](/observability/incidents) on awake stages (defining your own alarm for the same trigger replaces the built-in one; set `includeInHistory: false` to keep it out of Console history). Inspect the failing step, attempts, errors, and invocation logs on the run's page in the Console or with [`stacktape workflow show`](/cli/workflow-show).

A failed run can't continue from the failed step. Recover with:

- **Run again**: click **Run again** on the run's page in the Console (or [`stacktape workflow rerun`](/cli/workflow-rerun)). Starts a new run from step 1 on the latest deployed code using the original input (derived ID prevents duplicate reruns).
- **Rerun failed runs**: click **Rerun failed runs** on the **Runs** tab in the Console (or `stacktape workflow rerun <workflow> --since 24h`) after deploying a fix. Targets runs that failed in that window (not timed-out runs, which usually need a config change first).
- **Stop**: click **Stop** (or **More actions → Stop run** when waiting for approval) on the run's page, or run [`stacktape workflow stop`](/cli/workflow-stop). The active step finishes and no further steps start.

### Pause and resume

A retry strategy can return `{ shouldRetry: true, pause: true }` (marked experimental by AWS) to pause instead of failing during an external outage. Click **Resume** on the run's page in the Console (or run [`stacktape workflow resume`](/cli/workflow-resume)) to continue the paused step on its original code and config (`runTimeout` doesn't tick while paused). After a code fix, use **Run again** instead. Runs started outside Stacktape on `$LATEST` can't be resumed.

## Deploys

### Runs keep their code and environment

Every deploy (including [fast deploys](/deployment-and-lifecycle/code-swap)) publishes a new Lambda version and moves the `stp-live` alias. Active runs stay pinned to the version and environment variables that started them, while new runs use the new version.


- You can reorder or edit workflow steps safely without breaking runs in progress.
- A deployed bug fix doesn't affect in-flight runs; stop and rerun them if needed.
- `stacktape dev` deploys workflows to the dev stage, but doesn't run or hot-reload them locally; restart dev mode or redeploy to publish workflow edits.

### Deleting a workflow

Removing a workflow or deleting its stack doesn't stop active runs immediately: Lambda keeps the function while runs wait, and they fail on their next wake-up. Stacktape warns you with the active-run count before deleting, so stop active runs first if they should end cleanly.

## Testing locally

AWS's test runner executes workflows in-process against a local checkpoint server. `skipTime: true` skips waits and retry delays so day-long workflows run in milliseconds:

```bash
npm install --save-dev @aws/durable-execution-sdk-js-testing vitest
```

```ts
// src/workflows/onboarding.test.ts
import { LocalDurableTestRunner, WaitingOperationStatus } from '@aws/durable-execution-sdk-js-testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { handler } from './onboarding';

beforeAll(() => LocalDurableTestRunner.setupTestEnvironment({ skipTime: true }));
afterAll(() => LocalDurableTestRunner.teardownTestEnvironment());

it('onboards a user after approval', async () => {
  const runner = new LocalDurableTestRunner({ handlerFunction: handler });

  // Start without await: the run stops at the approval until the test answers.
  const running = runner.run({ payload: { userId: 'u_1' } });
  const approval = runner.getOperation('manager-approval');
  await approval.waitForData(WaitingOperationStatus.SUBMITTED);
  await approval.sendCallbackSuccess(JSON.stringify({ approvedBy: 'ana' }));

  const execution = await running;
  expect(execution.getStatus()).toBe('SUCCEEDED');
  expect(execution.getResult()).toEqual({ approvedBy: 'ana' });
});
```

- Inspect any step or wait with `runner.getOperation(name)` (`getStepDetails()`, `getWaitDetails()`), and test rejections with `sendCallbackFailure`.
- Standard module mocks work inside steps. Don't combine `skipTime: true` with `vi.useFakeTimers()`.

## How a coding agent tests a workflow

An agent using the [Stacktape MCP server](/using-with-ai/mcp-server-setup) or CLI can test end to end:

1. **Test locally**: run `LocalDurableTestRunner` tests with `skipTime: true`.
2. **Deploy to dev**: `stacktape deploy --stage dev --region eu-west-1`.
3. **Start and wait**: `stacktape workflow start onboarding --stage dev --region eu-west-1 --payload '{"userId":"u_test"}' --wait --agent` (for approvals, omit `--wait` and answer with `stacktape workflow approve`).
4. **Inspect failures**: `stacktape workflow show onboarding <run-id> --stage dev --region eu-west-1 --agent` prints JSON with step statuses, errors, and each invocation's `requestId`; pull its logs with `stacktape logs onboarding --stage dev --region eu-west-1 --filter '"<requestId>"'`.
5. **Fix and rerun**: deploy and run `stacktape workflow rerun onboarding <run-id> --stage dev --region eu-west-1`.

In MCP, `workflow runs` and `workflow show` run without confirmation; mutating actions (`start`, `stop`, `resume`, `rerun`, `approve`, `reject`) require your confirmation.

## Durable workflow or state machine

See [State machine or durable workflow](/resources/orchestration/state-machine#state-machine-or-durable-workflow).

## Data and the Stacktape Console

Your workflow, runs, and payloads stay in your AWS account:

| Action | Where data goes |
|---|---|
| **Reading runs & logs** | Loaded directly in your browser from Lambda and CloudWatch Logs via scoped credentials; never passes through Stacktape servers. |
| **Start, Run again, Rerun failed, Approve, Reject, Stop, Resume** | Proxied through the Stacktape API to AWS Lambda; inputs, results, reasons, and callback IDs are not stored or logged. |
| **Audit log** | Records only AWS account, region, stage, workflow, run ID, answered step name, and outcome (never payloads or callback IDs). |
| **Error tracking** | Tracks error messages from workflow logs like a [Lambda function](/observability/error-tracking); run inputs and outputs stay in AWS. |

Mutating run actions in the Console require resource-management permissions and ask for confirmation on production stages. The CLI talks directly to AWS with your credentials.
