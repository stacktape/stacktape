# Alarms as Triggers

A `cloudwatch-alarm` event triggers a [Lambda function](/resources/compute/lambda-function) or [durable workflow](/resources/compute/durable-workflow) whenever a Stacktape alarm enters the `ALARM` state. Use it when you need to run custom remediation, escalation, or notification code instead of sending a standard alert through [`notificationChannels`](/observability/alert-channels).

## When to use

Use an alarm trigger when crossing an operational threshold should run code rather than only notify a person:

- **Automated remediation:** clear a cache, rotate credentials, or adjust state when CPU or error rates spike.
- **Custom escalation:** page an external on-call tool, open a Jira ticket, or call an internal API not covered by built-in channels.
- **Signal correlation:** query logs, metrics, or external APIs before deciding whether to page someone.
- **Multi-step recovery:** start a [state machine](/resources/orchestration/state-machine) or recovery sequence from one alarm.

## When NOT to use

If you only need a person to see the alert, configure `notificationChannels` on the alarm itself. Stacktape supports inline `slack`, `ms-teams`, `discord`, `email`, and `webhook` channels (delivered from your AWS account), plus `slack-app` and `console-channel` (delivered through the Stacktape Console) with no Lambda function required. See [Alert channels](/observability/alert-channels).

## Configuration

In this example, `api.alarms.0` refers to the first alarm on `api`. When the error rate exceeds 5% and the alarm enters `ALARM`, Stacktape's EventBridge rule invokes `alarmHandler`.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    alarms: [
      { trigger: { type: 'lambda-error-rate', properties: { thresholdPercent: 5 } } }
    ]
  });

  const alarmHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/alarm-handler.ts'
    }),
    events: [
      {
        type: 'cloudwatch-alarm',
        properties: {
          alarmName: 'api.alarms.0'
        }
      }
    ]
  });

  return {
    resources: { api, alarmHandler }
  };
});
```


### Alarm naming

`alarmName` uses dot notation to reference an alarm attached to a resource in the same stack:

- **Inline resource alarm:** `<resourceName>.alarms.<index>` (zero-based index in that resource's `alarms` array, such as `api.alarms.0`).
- **Organization-wide Console alarm:** `<resourceName>.alarms.<globalAlarmName>`.
- **Built-in durable workflow alarm:** `<workflowName>.alarms.built-in.<triggerType>` for `durable-workflow-failed-runs` or `durable-workflow-timed-out-runs`. If you define the same trigger on the workflow, it replaces the built-in alarm. Use the inline alarm's index instead.

For a web service, include the child resource in the path, for example `api.httpApiGateway.alarms.0` or `api.loadBalancer.alarms.0`. For Convex, use `database` or `loadBalancer` and count only alarms forwarded to that child.

In `stacktape dev`, alarms are not deployed to the dev stack, so `cloudwatch-alarm` triggers are skipped automatically.

For defining alarms, thresholds, evaluation windows, and notification channels, see [Alarms](/observability/alarms).

## Handling alarm events

Stacktape creates an EventBridge rule matching `CloudWatch Alarm State Change` events (`state.value: 'ALARM'`) for that alarm's ARN. Your handler receives the standard AWS EventBridge alarm state-change payload:

```typescript
export const handler = async (event: any) => {
  const alarmName = event?.detail?.alarmName;
  const newState = event?.detail?.state?.value;
  const reason = event?.detail?.state?.reason;

  console.info(`Alarm ${alarmName} entered ${newState}: ${reason}`);

  // Your remediation or notification logic here
};
```

`detail.alarmName`, `detail.state.value`, and `detail.state.reason` follow the standard AWS CloudWatch Alarm State Change schema (see the [AWS documentation](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch-and-eventbridge.html)). Make your handler idempotent if it has side effects, since EventBridge delivers events at least once.

## Supported alarm types

`alarmName` can reference any Stacktape alarm trigger type defined on a resource in the stack (including [web services](/resources/compute/web-service) and [Convex](/resources/compute/convex), which forward alarms to their underlying load balancer, API gateway, or database):

| Resource | Alarm trigger types |
|----------|-------------------|
| [Lambda function](/resources/compute/lambda-function) | `lambda-error-rate`, `lambda-duration` |
| [Durable workflow](/resources/compute/durable-workflow) | `durable-workflow-failed-runs`, `durable-workflow-timed-out-runs`, `lambda-error-rate`, `lambda-duration` |
| [Relational database](/resources/databases/relational-database) | `database-read-latency`, `database-write-latency`, `database-cpu-utilization`, `database-free-storage`, `database-free-memory`, `database-connection-count` |
| [HTTP API Gateway](/resources/networking/http-api-gateway) | `http-api-gateway-error-rate`, `http-api-gateway-latency` |
| [Application Load Balancer](/resources/networking/application-load-balancer) | `application-load-balancer-error-rate`, `application-load-balancer-unhealthy-targets`, `application-load-balancer-custom` |
| [SQS queue](/resources/messaging/sqs-queue) | `sqs-queue-received-messages-count`, `sqs-queue-not-empty` |

`sqs-queue-not-empty` checks the sum of visible, in-flight, received, and sent message counts. The durable workflow run alarms count failed or timed-out runs. The handler runs when the alarm enters `ALARM`, so several failures can produce a single invocation. See [Alarms](/observability/alarms) for evaluation periods and options.

## Limitations

- **Supported targets:** `cloudwatch-alarm` events are supported on [Lambda functions](/resources/compute/lambda-function) and [durable workflows](/resources/compute/durable-workflow).
- **`alarmName` only:** `AlarmIntegrationProps` exposes only `alarmName` (no `input`, `inputPath`, `inputTransformer`, batching, or retry properties).
- **Same stack only:** `alarmName` must resolve to an alarm in the same stack. It does not accept external alarm ARNs.
- **Fires on `ALARM` state only:** the generated EventBridge rule matches transitions to `ALARM` (not `OK` or `INSUFFICIENT_DATA`).


### Definition: `AlarmIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `AlarmIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `alarmName` | yes | `string` | - |


## FAQ

### Can I trigger multiple Lambda functions from the same alarm?

Yes. Add a `cloudwatch-alarm` event with the same `alarmName` to each Lambda function. Stacktape creates an independent EventBridge rule and invoke permission for each function.

### How is an alarm trigger different from notification targets?

[`notificationChannels`](/observability/alert-channels) deliver alerts to Slack, MS Teams, Discord, email, webhooks, or Console channels with no code. An alarm trigger invokes your Lambda function when the alarm enters `ALARM` state so you can run custom remediation, API calls, or workflows.

### Can I customize the event payload sent to my function?

No. `AlarmIntegrationProps` does not expose `input`, `inputPath`, or `inputTransformer`. Your handler receives the AWS EventBridge alarm state-change payload and can reshape it in code.

### What happens if my Lambda function fails when triggered by an alarm?

EventBridge retries failed deliveries. Once Lambda accepts the event, [Lambda handles retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html) if the handler throws. `AlarmIntegrationProps` has no retry or dead-letter settings. Inspect invocation errors with [`stacktape logs`](/cli/logs).

### Can I reference alarms from a different Stacktape stack or AWS account?

No. `alarmName` must match an alarm in the same stack. For another stack in the same account and region, use an [event bus trigger](/resources/triggers/event-bus-events) on the default bus. Match `source: ['aws.cloudwatch']`, `'detail-type': ['CloudWatch Alarm State Change']`, the alarm ARN in `resources`, and `detail: { state: { value: ['ALARM'] } }`. For another account, first forward the events to a bus your stack can read.
