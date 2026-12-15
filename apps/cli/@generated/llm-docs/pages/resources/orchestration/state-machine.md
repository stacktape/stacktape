# State Machine

A Stacktape state machine deploys an AWS Step Functions workflow for multi-step orchestration with branching, retries, parallel execution, and error handling. You write the workflow in [Amazon States Language (ASL)](https://states-language.net/spec.html), and Stacktape creates the state machine and its execution role. Standard workflows bill per state transition (~$0.025 per 1,000 transitions).

## When to use

Use a state machine when you need execution history, per-step retries, or branching logic across steps:

- **Multi-step pipelines:** order processing, ETL, or ingestion flows where each step depends on the previous output.
- **Conditional branching:** approval flows or moderation pipelines that take different paths based on intermediate results.
- **Automatic retries:** payment or third-party API calls that fail transiently and need exponential backoff.
- **Long-running workflows:** Standard workflows can run for up to one year.
- **Parallel fan-out and fan-in:** running branches concurrently and combining their results.

## When NOT to use

At high volume, ~$0.025 per 1,000 state transitions adds up fast. Use a lighter resource for single-step or simple async work:

| Scenario | Better alternative |
|---|---|
| Simple request-response API | [HTTP API Gateway](/resources/networking/http-api-gateway) with a single Lambda function |
| One function calling another | Direct invocation via AWS SDK |
| Decoupled async processing | [SQS queue](/resources/messaging/sqs-queue) trigger on a Lambda function |
| Fan-out to multiple consumers | [SNS topic](/resources/messaging/sns-topic) or [EventBridge event bus](/resources/messaging/event-bus) |
| High-throughput stream processing | [Kinesis stream](/resources/messaging/kinesis-stream) with a Lambda consumer |
| Simple scheduled task | A Lambda function with a [schedule trigger](/resources/triggers/schedule-triggers) |
| Steps written as code, with waits or approvals | [Durable workflow](/resources/compute/durable-workflow) |

## State machine or durable workflow

Both run work in steps, retry failed steps, and can wait up to a year. Pick a state machine when the flow is mostly direct AWS service calls or non-developers need to inspect the diagram; pick a [durable workflow](/resources/compute/durable-workflow) when the steps are your own code.

| | State machine | [Durable workflow](/resources/compute/durable-workflow) |
|---|---|---|
| Steps are written in | Amazon States Language (JSON); each task is a Lambda function or AWS service call | TypeScript or Python in one function, with AWS's durable SDK |
| Branches and loops | `Choice` and `Map` states | `if`, `for`, and `try` in code |
| AWS service calls | Direct integrations, no code | AWS SDK calls inside steps |
| Waiting for a person | Task tokens | `waitForCallback`, answered with `approve()` from `@stacktape/workflows` |
| Tests | Deploy and run, or AWS's `TestState` API for one state | Unit tests with AWS's testing library, waits skipped |
| Price | Per state transition (~$25 per million) | Per operation ($8 per million) plus Lambda compute |

See the [durable workflows guide](/resources/orchestration/durable-workflows-guide) for how durable runs work.

## Basic example

This example wires two [Lambda functions](/resources/compute/lambda-function) into an order workflow. Stacktape resolves `validateOrder.arn` and `processOrder.arn` at deploy time.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  StateMachine,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const validateOrder = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/validate-order.ts' })
  });

  const processOrder = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-order.ts' }),
    timeout: 60
  });

  const orderWorkflow = new StateMachine({
    definition: {
      Comment: 'Order processing workflow',
      StartAt: 'ValidateOrder',
      States: {
        ValidateOrder: {
          Type: 'Task',
          Resource: validateOrder.arn,
          Next: 'CheckValidity',
          Catch: [{ ErrorEquals: ['States.ALL'], Next: 'OrderFailed' }]
        },
        CheckValidity: {
          Type: 'Choice',
          Choices: [{ Variable: '$.valid', BooleanEquals: true, Next: 'ProcessOrder' }],
          Default: 'OrderFailed'
        },
        ProcessOrder: {
          Type: 'Task',
          Resource: processOrder.arn,
          Retry: [
            {
              ErrorEquals: ['States.TaskFailed'],
              IntervalSeconds: 3,
              MaxAttempts: 2,
              BackoffRate: 2
            }
          ],
          End: true
        },
        OrderFailed: {
          Type: 'Fail',
          Error: 'OrderProcessingFailed',
          Cause: 'Validation or processing failed'
        }
      }
    }
  });

  return {
    resources: {
      validateOrder,
      processOrder,
      orderWorkflow
    }
  };
});
```


> Picture: The order workflow. ValidateOrder calls the function validateOrder and leads to the choice CheckValidity. A valid order goes on to ProcessOrder, which calls processOrder and retries after 3 and 6 seconds. An invalid order, or an error in ValidateOrder, ends in OrderFailed.


Every `definition` requires `StartAt` and `States`. Most states continue with `Next` or finish with `End: true`; `Choice` routes via `Choices`/`Default`, and `Succeed`/`Fail` terminate without either.

## Workflow definition

Alongside `StartAt` and `States`, `definition` accepts `Comment`, `Version`, and top-level `TimeoutSeconds`.

### State types

`StateMachine` models eight ASL state types:

| State type | Purpose | Key properties |
|---|---|---|
| **Task** | Invokes a Lambda function or another supported ASL target | `Resource`, `Retry`, `Catch`, `TimeoutSeconds`, `HeartbeatSeconds`, `Parameters` |
| **Choice** | Branches on input conditions | `Choices`, `Default` |
| **Parallel** | Runs branches concurrently and waits for all to finish | `Branches`, `Retry`, `Catch` |
| **Map** | Iterates over an array, running a sub-workflow per item | `ItemProcessor` (or legacy `Iterator`), `ItemsPath`, `MaxConcurrency` |
| **Wait** | Pauses for a duration or until a timestamp | `Seconds`, `Timestamp`, `SecondsPath`, `TimestampPath` |
| **Pass** | Passes input to output, optionally injecting or transforming data | `Result`, `Parameters`, `ResultPath` |
| **Succeed** | Marks successful completion | — |
| **Fail** | Ends execution with an error | `Error`, `Cause` |

Other ASL fields such as `QueryLanguage`, `Arguments`, or `Assign` pass through to AWS unchanged, and `null` path values (like `OutputPath: null`) are preserved. See the [ASL specification](https://states-language.net/spec.html) for full syntax.

### Referencing Lambda functions

For a Lambda function in the same stack, set the task's `Resource` to the function's [`arn` parameter](/configuration/referenceable-parameters).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  StateMachine,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const scoreReceipt = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/score-receipt.ts' })
  });

  const approvalWorkflow = new StateMachine({
    definition: {
      StartAt: 'ScoreReceipt',
      States: {
        ScoreReceipt: {
          Type: 'Task',
          Resource: scoreReceipt.arn,
          End: true
        }
      }
    }
  });

  return {
    resources: {
      scoreReceipt,
      approvalWorkflow
    }
  };
});
```


For an external function or an [ASL service integration](https://states-language.net/spec.html) URI, pass a plain string (or a CloudFormation intrinsic such as `Fn::GetAtt`). Task states also accept `TimeoutSeconds`, `HeartbeatSeconds`, and `Parameters` to bound runtime or reshape input.

### Workflow timeout

Set top-level `TimeoutSeconds` on `definition` to cap the whole execution. Without it, Standard workflows can run for up to one year.

## Error handling

`Task`, `Parallel`, and `Map` states accept `Retry` and `Catch` blocks so failure logic stays out of your Lambda code:

- **Retry:** matches `ErrorEquals` in order using `IntervalSeconds`, `MaxAttempts`, and `BackoffRate`.
- **Catch:** routes to `Next` once retries run out or no retry rule matches.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  StateMachine,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const chargePayment = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/charge.ts' }),
    timeout: 60
  });

  const notifySupport = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/notify-support.ts' })
  });
  const paymentWorkflow = new StateMachine({
    definition: {
      StartAt: 'ChargePayment',
      States: {
        ChargePayment: {
          Type: 'Task',
          Resource: chargePayment.arn,
          Retry: [
            {
              ErrorEquals: ['States.TaskFailed'],
              IntervalSeconds: 5,
              MaxAttempts: 3,
              BackoffRate: 2
            }
          ],
          Catch: [
            {
              ErrorEquals: ['States.ALL'],
              Next: 'NotifySupport'
            }
          ],
          Next: 'PaymentComplete'
        },
        NotifySupport: {
          Type: 'Task',
          Resource: notifySupport.arn,
          Next: 'PaymentFailed'
        },
        PaymentFailed: {
          Type: 'Fail',
          Error: 'PaymentError',
          Cause: 'Payment failed after 3 retries'
        },
        PaymentComplete: {
          Type: 'Succeed'
        }
      }
    }
  });

  return {
    resources: {
      chargePayment,
      notifySupport,
      paymentWorkflow
    }
  };
});
```


Common ASL error strings include `States.ALL`, `States.TaskFailed`, `States.Timeout`, and `States.HeartbeatTimeout`, alongside custom error names thrown by your functions.

## Starting executions

### From the Stacktape Console

Open the state machine in your stage and click **Start execution** to run it with a JSON input. On the **Executions** tab you can:

- Filter runs by status (`Failed`, `Running`, `Succeeded`, `Timed out`, `Stopped`).
- Expand each step to inspect its input, output, retries, and error cause.
- Click **Stop** on a running execution, **Resume from `<step>`** to redrive a failed run without repeating earlier steps, or **Start with this input** to re-run from the beginning.

### From application code

Add the state machine to a workload's [`connectTo`](/configuration/connecting-resources) list to inject `STP_<NAME>_ARN` and `STP_<NAME>_NAME` and grant start, list, and describe permissions for Standard workflows (add `states:StopExecution` separately if your code stops executions).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  StateMachine,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const processOrder = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-order.ts' })
  });

  const orderWorkflow = new StateMachine({
    definition: {
      StartAt: 'ProcessOrder',
      States: {
        ProcessOrder: {
          Type: 'Task',
          Resource: processOrder.arn,
          End: true
        }
      }
    }
  });
  const startOrder = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/start-order.ts' }),
    connectTo: [orderWorkflow],
    environment: { ORDER_WORKFLOW_ARN: orderWorkflow.arn }
  });

  return {
    resources: {
      processOrder,
      orderWorkflow,
      startOrder
    }
  };
});
```


Call Step Functions with `@aws-sdk/client-sfn`:

```typescript
import { Hono } from 'hono';
import { handle } from 'hono/aws-lambda';
import { SFNClient, StartExecutionCommand, DescribeExecutionCommand } from '@aws-sdk/client-sfn';

const sfn = new SFNClient({});
const stateMachineArn = process.env.ORDER_WORKFLOW_ARN!;

const app = new Hono();

app.post('/orders', async (c) => {
  const input = await c.req.text() || '{}';
  const result = await sfn.send(
    new StartExecutionCommand({ stateMachineArn, input })
  );
  return c.json({ executionArn: result.executionArn }, 202);
});

app.get('/orders/status/:executionArn{.+}', async (c) => {
  const executionArn = decodeURIComponent(c.req.param('executionArn'));
  const result = await sfn.send(new DescribeExecutionCommand({ executionArn }));
  return c.json({
    status: result.status,
    output: result.output ? JSON.parse(result.output) : null
  });
});

export default handle(app);
```

Attach `startOrder` to an [HTTP API Gateway](/resources/networking/http-api-gateway) or [Application Load Balancer](/resources/networking/application-load-balancer) to expose these routes over HTTP.

## Overrides

`StateMachineProps` exposes only `definition`. Set other `AWS::StepFunctions::StateMachine` properties, such as logging or `StateMachineType`, through [overrides](/configuration/overrides-and-escape-hatches). Run [`stacktape synth`](/cli/synth) to confirm the CloudFormation logical ID (for `orderWorkflow`, `OrderWorkflowStateMachine`).

Express workflows run for up to five minutes and bill by request and duration. [Changing `StateMachineType` requires replacement](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-stepfunctions-statemachine.html#cfn-stepfunctions-statemachine-statemachinetype), and because Stacktape assigns a physical name, you must create a differently named resource to move an already deployed Standard workflow to Express.


Example (TypeScript):

```typescript
import { defineConfig, StateMachine } from 'stacktape';

export default defineConfig(() => {
  const orderWorkflow = new StateMachine({
    definition: {
      StartAt: 'Process',
      States: {
        Process: { Type: 'Pass', End: true }
      }
    },
    overrides: {
      OrderWorkflowStateMachine: {
        StateMachineType: 'EXPRESS'
      }
    }
  });

  return {
    resources: {
      orderWorkflow
    }
  };
});
```


Override entries set keys directly inside CloudFormation `Properties` (do not prefix with `Properties.`).

## Referenceable parameters


## Referenceable Parameters: `state-machine`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the state machine. | `$ResourceParam("<<resource-name>>", "arn")` |
| `name` | AWS (physical) name of the state machine. | `$ResourceParam("<<resource-name>>", "name")` |


## API Reference


### Definition: `StateMachineProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/state-machine` with definition name `StateMachineProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `definition` | yes | `StateMachineDefinition` | - |


## FAQ

### How do I switch to an Express workflow?

For a new workflow, override `StateMachineType: 'EXPRESS'` as shown in [Overrides](#overrides). For an already deployed Standard workflow, create a separately named Express workflow and switch callers to its ARN because CloudFormation cannot change the type in place.

### How much do AWS Step Functions cost?

Standard workflows bill ~$0.025 per 1,000 state transitions, while Express workflows bill by request count and duration. For high-volume single-step async work, an [SQS queue](/resources/messaging/sqs-queue) with a Lambda consumer is cheaper. Check [AWS Step Functions pricing](https://aws.amazon.com/step-functions/pricing/) for current rates.

### When should I use a state machine vs an SQS queue?

Use a state machine for multi-step ordering, branching, per-step retries, or visual execution history. Use an [SQS queue](/resources/messaging/sqs-queue) when one consumer processes independent messages; SQS is simpler and cheaper at high volume.

### When should I use a state machine vs direct Lambda-to-Lambda invocation?

Direct invocation works for a simple two-function call, but chains tie the caller's timeout to every downstream function. A state machine enforces each step's timeout independently and handles retries, branches, and error catches outside your code.
