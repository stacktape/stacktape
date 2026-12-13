# State Machine

A Stacktape state machine uses AWS Step Functions to run multi-step workflows with branching, retries, parallel execution, and error handling. You write the workflow in [Amazon States Language (ASL)](https://states-language.net/spec.html), and Stacktape creates the state machine and its execution role. Standard workflows bill per state transition (~$0.025 per 1,000 transitions).

## When to use

Use a state machine instead of chaining [Lambda function](/resources/compute/lambda-function) calls manually when you need execution history, built-in retries, or branching logic across steps:

- **Multi-step pipelines:** order processing, ETL, or ingestion flows where each step depends on the previous output.
- **Conditional branching:** approval flows or moderation pipelines that take different paths based on intermediate results.
- **Automatic retries:** payment processing or third-party API calls that fail transiently and need exponential backoff.
- **Long-running workflows:** processes that span minutes, hours, or days (AWS Standard workflows can run for up to one year).
- **Parallel fan-out and fan-in:** running multiple branches at once and combining their results.

## When NOT to use

For simple async work, single-step operations, or basic fan-out, lighter resources cost less and need less configuration. At high volume, ~$0.025 per 1,000 state transitions adds up quickly.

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

Both run work in steps, retry failed steps and can wait for up to a year. They differ in where the steps live.

| | State machine | [Durable workflow](/resources/compute/durable-workflow) |
|---|---|---|
| Steps are written in | Amazon States Language (JSON); each task is a Lambda function or an AWS service call | TypeScript or Python in one function, with AWS's durable SDK |
| Branches and loops | `Choice` and `Map` states | `if`, `for` and `try` in code |
| AWS service calls | Direct integrations, no code | AWS SDK calls inside steps |
| Waiting for a person | Task tokens | `waitForCallback`, answered with `approve()` from `@stacktape/workflows` |
| Tests | Deploy and run, or AWS's `TestState` API for one state | Unit tests with AWS's testing library, waits skipped |
| Price | Per state transition (~$25 per million) | Per operation ($8 per million) plus Lambda compute |

Pick a state machine when the flow is mostly calls to AWS services, or when people who do not read code should see the flow as a diagram. Pick a durable workflow when the steps are your own code, and you want to write, test and review them like the rest of your app. The [durable workflows guide](/resources/orchestration/durable-workflows-guide) explains how they run.

## Basic example

This example defines two [Lambda functions](/resources/compute/lambda-function) orchestrated by a state machine. The workflow validates an order, branches on the result, and either processes the order or fails. Task states reference each function's ARN with `$ResourceParam`, which resolves at deploy time.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  StateMachine,
  JsBundleLambdaPackaging,
  $ResourceParam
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
          Resource: $ResourceParam('validateOrder', 'arn'),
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
          Resource: $ResourceParam('processOrder', 'arn'),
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
    resources: { validateOrder, processOrder, orderWorkflow }
  };
});
```


A state machine definition requires `StartAt` and `States`. `StartAt` names the first state to execute, and `States` maps state names to state objects, each with a `Type` field. Most states use `Next` to continue or `End: true` to finish. A `Choice` state selects the next state through its rules or `Default`. `Succeed` and `Fail` end execution without `Next` or `End`.

Using `$ResourceParam('validateOrder', 'arn')` references the function by its Stacktape resource name, so you do not need to look up CloudFormation logical IDs.

## Workflow definition

`StateMachine` takes a `definition` written in [Amazon States Language (ASL)](https://states-language.net/spec.html). Alongside `StartAt` and `States`, you can set `Comment` for a description, `Version` for the ASL version, and `TimeoutSeconds` for the whole workflow.

### State types

The `StateMachine` config type models eight ASL state types:

| State type | Purpose | Key properties |
|---|---|---|
| **Task** | Invokes a Lambda function or another supported ASL task target | `Resource`, `Retry`, `Catch`, `TimeoutSeconds`, `HeartbeatSeconds`, `Parameters` |
| **Choice** | Branches based on input conditions | `Choices` (condition rules), `Default` (fallback state) |
| **Parallel** | Runs multiple branches concurrently and waits for all to complete | `Branches` (each a `StartAt`/`States` workflow), `Retry`, `Catch` |
| **Map** | Iterates over an array, running a sub-workflow per item | `ItemProcessor` (or the older `Iterator`), `ItemsPath`, `MaxConcurrency` |
| **Wait** | Pauses execution for a duration or until a timestamp | `Seconds`, `Timestamp`, `SecondsPath`, `TimestampPath` |
| **Pass** | Passes input to output, optionally injecting or transforming data | `Result`, `Parameters`, `ResultPath` |
| **Succeed** | Marks successful completion and terminates the workflow | — |
| **Fail** | Terminates execution with an error | `Error`, `Cause` |

Stacktape checks the state types and the fields listed above. Other ASL fields, such as `QueryLanguage`, `Arguments` or `Assign`, are passed to AWS unchanged, and a path set to `null` (for example `OutputPath: null`) is kept. See the [ASL specification](https://states-language.net/spec.html) for full syntax details.

### Referencing Lambda functions

Task states use the `Resource` property to identify a Lambda function or another supported ASL task target. For a function in the same config, use the [`$ResourceParam` directive](/configuration/directives) with the function's resource name and its `arn` parameter. Stacktape resolves it to the function's ARN at deploy time.

```yaml
resources:
  scoreReceipt:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/score-receipt.ts
  approvalWorkflow:
    type: state-machine
    properties:
      definition:
        StartAt: ScoreReceipt
        States:
          ScoreReceipt:
            Type: Task
            Resource: $ResourceParam('scoreReceipt', 'arn')
            End: true
```

Use a plain string when you already have a concrete Task `Resource` value, such as the ARN of a function outside this config or an [ASL service integration](https://states-language.net/spec.html) URI. An object with a CloudFormation intrinsic function, such as `Fn::GetAtt`, also works when you need one.

You can also set `TimeoutSeconds` on a Task state to limit how long the state machine waits for the task to complete, and `HeartbeatSeconds` to require periodic heartbeat signals from long-running tasks. The `Parameters` property lets you reshape the input before passing it to the task.

### Workflow timeout

Set `TimeoutSeconds` at the top level of `definition` to cap the execution time of the whole workflow. Without it, AWS Standard Step Functions workflows can run for up to one year.

## Error handling

`Task`, `Parallel`, and `Map` states accept `Retry` and `Catch` blocks so failure handling lives in the workflow definition rather than inside your Lambda code.

- **Retry** checks rules in order and uses the first match in `ErrorEquals`. Set the initial delay with `IntervalSeconds`, the retry limit with `MaxAttempts`, and the delay multiplier with `BackoffRate`.
- **Catch** checks `ErrorEquals` when retries run out or no retry rule matches. A matching rule sends execution to the state named in `Next`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  StateMachine,
  JsBundleLambdaPackaging,
  $ResourceParam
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
          Resource: $ResourceParam('chargePayment', 'arn'),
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
          Resource: $ResourceParam('notifySupport', 'arn'),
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
    resources: { chargePayment, notifySupport, paymentWorkflow }
  };
});
```


In this example, `ChargePayment` retries up to 3 times on failure with exponential backoff (5s, 10s, 20s). If all retries fail, `Catch` redirects to `NotifySupport`, which alerts the support team before the workflow terminates with a `Fail` state. Without the retry block, any transient error would immediately fail the workflow.

Retry and Catch match error strings in `ErrorEquals`. Common ASL error names include `States.ALL`, `States.TaskFailed`, `States.Timeout`, and `States.HeartbeatTimeout`. You can also match custom error strings thrown by your Lambda functions. See the [ASL specification](https://states-language.net/spec.html) for the complete list and matching rules.

## Starting executions

To start executions from application code, add the state machine to the workload's [`connectTo`](/configuration/connecting-resources) list and call Step Functions with the AWS SDK. For Standard workflows, the generated IAM policy lets you start, list, and describe executions. To stop one, grant `states:StopExecution` on the execution ARN. You can also bind the state machine ARN to a custom environment variable with [`$ResourceParam`](/configuration/directives).


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  StateMachine,
  JsBundleLambdaPackaging,
  $ResourceParam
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
          Resource: $ResourceParam('processOrder', 'arn'),
          End: true
        }
      }
    }
  });
  const startOrder = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/start-order.ts' }),
    connectTo: [orderWorkflow],
    environment: { ORDER_WORKFLOW_ARN: "$ResourceParam('orderWorkflow', 'arn')" }
  });

  return {
    resources: { processOrder, orderWorkflow, startOrder }
  };
});
```


With `connectTo: [orderWorkflow]`, `startOrder` receives `STP_ORDER_WORKFLOW_ARN` and `STP_ORDER_WORKFLOW_NAME` automatically. The `environment` entry above additionally sets `ORDER_WORKFLOW_ARN` using `$ResourceParam('orderWorkflow', 'arn')`.

Use the ARN in your handler to start executions:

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

The handler uses `@aws-sdk/client-sfn` to start a Standard workflow, return its execution ARN, and poll its status. To expose these routes over HTTP, attach `startOrder` to an [HTTP API Gateway](/resources/networking/http-api-gateway) or [Application Load Balancer](/resources/networking/application-load-balancer).

## Overrides

`StateMachineProps` exposes only `definition`. Any other `AWS::StepFunctions::StateMachine` CloudFormation property, such as logging or `StateMachineType`, must be set with [overrides](/configuration/overrides-and-escape-hatches). Run [`stacktape synth`](/cli/synth) first to confirm the CloudFormation logical name for your state machine (for `orderWorkflow`, this is `OrderWorkflowStateMachine`).

For a new Express workflow, set `StateMachineType` to `EXPRESS`. Express workflows run for up to five minutes and bill by request and duration. [Changing the type requires replacement](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-stepfunctions-statemachine.html#cfn-stepfunctions-statemachine-statemachinetype). Stacktape gives the state machine a physical name, so create a new resource with a different name and move callers to it if you already deployed the Standard workflow.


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

  return { resources: { orderWorkflow } };
});
```


Override keys are CloudFormation logical names, and each entry sets properties inside the resource's `Properties` block (do not prefix paths with `Properties.`). `StateMachineType` accepts `STANDARD` (default) or `EXPRESS`. See [overrides](/configuration/overrides-and-escape-hatches) for full syntax details.

## Referenceable parameters

State machines expose `arn` and `name` as [referenceable parameters](/configuration/referenceable-parameters) for use with [`$ResourceParam`](/configuration/directives) or `connectTo`.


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

### How do I reference Lambda functions in a state machine definition?

Put `$ResourceParam('processOrder', 'arn')` in the Task state's `Resource` field, where `processOrder` is the function's name in your config. Stacktape resolves it to the function's ARN at deploy time.

### How do I pass the state machine ARN to a Lambda function?

Add the state machine to the function's [`connectTo`](/configuration/connecting-resources) list. That grants the Step Functions IAM permissions and injects `STP_<RESOURCE_NAME>_ARN` and `STP_<RESOURCE_NAME>_NAME` automatically. If you want a custom variable name, add an `environment` entry using [`$ResourceParam`](/configuration/directives), such as `MY_WORKFLOW_ARN: "$ResourceParam('myWorkflow', 'arn')"`.

### How do I switch to an Express workflow (or change other CloudFormation settings)?

For a new workflow, override `StateMachineType` with `'EXPRESS'` as shown in [Overrides](#overrides). For an existing Standard workflow, create a separately named Express workflow and update callers to use its ARN. CloudFormation can't change the type in place.

### How much do AWS Step Functions cost?

Standard workflows bill per state transition (~$0.025 per 1,000 transitions), so cost scales with how many states each execution passes through. For simple single-step async work at high volume, a [Lambda function](/resources/compute/lambda-function) behind an [SQS queue](/resources/messaging/sqs-queue) or [SNS topic](/resources/messaging/sns-topic) is cheaper. Express workflows bill by request count and duration. See [How do I switch to an Express workflow](#how-do-i-switch-to-an-express-workflow-or-change-other-cloudformation-settings) and the [AWS Step Functions pricing page](https://aws.amazon.com/step-functions/pricing/) for current rates.

### How long can a Step Functions execution run?

Standard workflows can run for up to one year. Set top-level `TimeoutSeconds` to cap the whole workflow, `TimeoutSeconds` on individual Task states to bound a single step, and `HeartbeatSeconds` on tasks that report progress periodically.

### When should I use a state machine vs an SQS queue?

Use a state machine when you need branching, multi-step ordering, per-step retries with backoff, or execution history. Use an [SQS queue](/resources/messaging/sqs-queue) when a single consumer handles each message independently. SQS is simpler and cheaper at high throughput.

### When should I use a state machine vs direct Lambda-to-Lambda invocation?

Direct invocation works for simple two-function chains. Use a state machine when you need retries, fallbacks, branching, parallel steps, or execution history. State machines also avoid cascading timeouts: if function A calls B which calls C, A's timeout has to cover the whole chain, whereas a state machine enforces each step's timeout independently.
