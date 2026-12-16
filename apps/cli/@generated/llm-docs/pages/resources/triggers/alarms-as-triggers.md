# Alarms as Triggers

A `cloudwatch-alarm` trigger invokes a [Lambda function](/resources/compute/lambda-function) or [durable workflow](/resources/compute/durable-workflow) whenever a Stacktape alarm enters the `ALARM` state. Use it to run automated remediation, custom escalation, or correlation logic instead of only sending a notification.


## When to use

- **Automated remediation:** clear a cache, rotate credentials, or adjust state when CPU or error rates spike.
- **Custom escalation:** open a Jira ticket, page an external on-call tool, or call an internal API not covered by built-in channels.
- **Signal correlation:** query logs, metrics, or external APIs before deciding whether to page someone.
- **Multi-step recovery:** start a [state machine](/resources/orchestration/state-machine) or recovery sequence from one alarm.

## When NOT to use

If you only need a person to see the alert, route the alarm to a channel under **Alerting** → **Channels** in the Stacktape Console, or set `notificationChannels` (`slack`, `ms-teams`, `discord`, `email`, `webhook`, `slack-app`, or `console-channel`) directly on the alarm, with no Lambda function needed. See [Alert channels](/observability/alert-channels).

## Configuration

Here `api.alarms.0` references the first alarm on `api`. When the error rate exceeds 5% and the alarm enters `ALARM`, EventBridge invokes `alarmHandler`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  Alarm,
  LambdaErrorRateTrigger,
  AlarmIntegration
} from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    alarms: [
      new Alarm({ trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }) })
    ]
  });

  const alarmHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/alarm-handler.ts'
    }),
    events: [
      new AlarmIntegration({
        alarmName: 'api.alarms.0'
      })
    ]
  });

  return {
    resources: {
      api,
      alarmHandler
    }
  };
});
```


Monitor alarm states and firing history under **Alerting** → **Alarms** in the Stacktape Console.

### Alarm naming

`alarmName` uses dot notation to target an alarm in the same stack:

| Alarm source | `alarmName` format | Example |
|---|---|---|
| Inline resource alarm | `<resourceName>.alarms.<index>` (0-based) | `api.alarms.0` |
| Organization-wide Console alarm | `<resourceName>.alarms.<globalAlarmName>` | `api.alarms.highErrorRate` |
| Built-in durable workflow alarm | `<workflowName>.alarms.built-in.<triggerType>` | `orderFlow.alarms.built-in.durable-workflow-failed-runs` |
| Child resource (web service / Convex) | `<resourceName>.<child>.alarms.<index>` | `api.httpApiGateway.alarms.0`, `api.loadBalancer.alarms.0` |

- Defining the same trigger inline on a durable workflow replaces the built-in alarm; reference the inline alarm's index instead.
- For Convex, use `database` or `loadBalancer` and count only alarms forwarded to that child.
- In `stacktape dev`, alarms are not deployed to the dev stack, so `cloudwatch-alarm` triggers are skipped automatically.

See [Alarms](/observability/alarms) for thresholds, evaluation windows, and notification channels.

## Handling alarm events

Stacktape creates an EventBridge rule matching `CloudWatch Alarm State Change` events (`state.value: 'ALARM'`) for that alarm's ARN. Your handler receives the standard AWS EventBridge alarm payload:

```typescript
export const handler = async (event: any) => {
  const alarmName = event?.detail?.alarmName;
  const newState = event?.detail?.state?.value;
  const reason = event?.detail?.state?.reason;

  console.info(`Alarm ${alarmName} entered ${newState}: ${reason}`);

  // Your remediation or notification logic here
};
```

Make your handler idempotent if it has side effects, because EventBridge delivers events at least once. See [AWS CloudWatch alarm events](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch-and-eventbridge.html) for the full payload schema.

## Supported alarm types

`alarmName` works with any Stacktape alarm trigger type in the stack (including [web services](/resources/compute/web-service) and [Convex](/resources/compute/convex), which forward alarms to their load balancer, API gateway, or database):

| Resource | Alarm trigger types |
|---|---|
| [Lambda function](/resources/compute/lambda-function) | `lambda-error-rate`, `lambda-duration` |
| [Durable workflow](/resources/compute/durable-workflow) | `durable-workflow-failed-runs`, `durable-workflow-timed-out-runs`, `lambda-error-rate`, `lambda-duration` |
| [Relational database](/resources/databases/relational-database) | `database-read-latency`, `database-write-latency`, `database-cpu-utilization`, `database-free-storage`, `database-free-memory`, `database-connection-count` |
| [HTTP API Gateway](/resources/networking/http-api-gateway) | `http-api-gateway-error-rate`, `http-api-gateway-latency` |
| [Application Load Balancer](/resources/networking/application-load-balancer) | `application-load-balancer-error-rate`, `application-load-balancer-unhealthy-targets`, `application-load-balancer-custom` |
| [SQS queue](/resources/messaging/sqs-queue) | `sqs-queue-received-messages-count`, `sqs-queue-not-empty` |

`sqs-queue-not-empty` sums visible, in-flight, received, and sent message counts. Durable workflow run alarms count failed or timed-out runs, so multiple failures before recovery trigger one `ALARM` transition.

## Limitations

- **Targets:** supported on [Lambda functions](/resources/compute/lambda-function) and [durable workflows](/resources/compute/durable-workflow) only.
- **`alarmName` only:** `AlarmIntegrationProps` has no `input`, `inputPath`, `inputTransformer`, batching, or retry settings.
- **Same stack only:** `alarmName` cannot reference an external alarm ARN.
- **`ALARM` transitions only:** the rule ignores transitions to `OK` or `INSUFFICIENT_DATA`.


### Definition: `AlarmIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `AlarmIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `alarmName` | yes | `string` | - |


## FAQ

### Can I trigger multiple Lambda functions from the same alarm?

Yes. Add a `cloudwatch-alarm` event with the same `alarmName` to each function; Stacktape creates an independent EventBridge rule and invoke permission for each.

### What happens if my handler fails when triggered by an alarm?

EventBridge retries failed deliveries, and once Lambda accepts the event, [Lambda handles async retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html) if your handler throws. Inspect errors on the function's **Logs** tab in the Stacktape Console (or with [`stacktape logs`](/cli/logs)).

### Can I react to alarms in another stack or AWS account?

Not with `alarmName` (same stack only). For another stack in the same account and region, add an [event bus trigger](/resources/triggers/event-bus-events) with `useDefaultBus: true` matching `source: ['aws.cloudwatch']`, `'detail-type': ['CloudWatch Alarm State Change']`, the alarm ARN in `resources`, and `detail: { state: { value: ['ALARM'] } }`.
