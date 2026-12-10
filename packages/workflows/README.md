# @stacktape/workflows

Start runs of [Stacktape durable workflows](https://docs.stacktape.com) and answer their approvals from your app code.
The workflow code itself uses AWS's SDK, `@aws/durable-execution-sdk-js`.

```sh
npm install @stacktape/workflows @aws-sdk/client-lambda
```

```ts
// src/workflows/onboarding.ts
import { withDurableExecution, type DurableContext } from '@aws/durable-execution-sdk-js';

export const onboarding = async (event: { userId: string }, ctx: DurableContext) => {
  await ctx.step('send-welcome', () => sendWelcome(event.userId));
};
export const handler = withDurableExecution(onboarding);
```

```ts
// in the app
import { start } from '@stacktape/workflows';
import type { onboarding } from './workflows/onboarding';

const runId = await start<typeof onboarding>('onboarding', { userId }, { id: `onboarding-${userId}` });
```

- The payload is type-checked against the workflow function. Pass the type of the function you give to
  `withDurableExecution`, or the payload type itself. The wrapped `handler` does not carry the payload type.
- Starting the same `id` with the same payload again returns the id without starting a second run; a different payload
  throws. Without an `id`, a random one is used.
- Payloads are compared as JSON: whitespace and key order do not matter, strings compare by their text, and numbers
  compare by their exact digits (`1` and `1.0` differ). `@stacktape/workflows/payload` exports the comparison
  (`samePayload`).
- `approve(callbackId, result)` and `reject(callbackId, reason)` answer a run that waits in `waitForCallback`.
- `getRun(workflow, id)` reads a run. Its `status` is one of `RUNNING`, `PAUSING`, `PAUSED`, `SUCCEEDED`, `FAILED`,
  `TIMED_OUT`, `STOPPED`, `DELETING`, or `UNKNOWN` for a status this version does not know (`awsStatus` then holds it).

## Permissions

`connectTo` grants everything below. When you write the policy yourself:

- `lambda:InvokeFunction` on the alias ARN, to start runs.
- `lambda:GetDurableExecution` on `function:<name>:*`. A run keeps the version that started it, so `start()` reads runs
  of older versions too.
- `lambda:ListDurableExecutionsByFunction` on the unqualified `function:<name>`. `getRun()` needs it, and `start()`
  needs it when the id belongs to a run on older code.
- `lambda:SendDurableExecutionCallbackSuccess` and `lambda:SendDurableExecutionCallbackFailure` on `function:<name>:*`,
  to answer callbacks.

## How it finds the workflow

Add the workflow to `connectTo` of the resource that runs this code. Stacktape then sets `STP_<NAME>_ARN` (for
`onboarding`: `STP_ONBOARDING_ARN`) to the workflow's alias ARN and grants the permissions to start runs and answer
callbacks. Outside Stacktape, set that variable yourself, or pass the alias ARN in place of the name.

The ARN must end with the `stp-live` alias or a version number. `$LATEST`, other aliases and unqualified ARNs are
refused: a run started on them would continue on newly deployed code after a deploy.

Region and credentials come from the environment, like any AWS SDK client. Pass `{ client }` to use your own
`LambdaClient`.
