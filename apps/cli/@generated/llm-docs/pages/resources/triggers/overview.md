# Triggers Overview

Triggers define what starts a Stacktape compute resource or routes traffic to it. Add them to the `events` array of a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), [durable workflow](/resources/compute/durable-workflow), or a container in a [multi-container workload](/resources/compute/multi-container-workload).

Each entry is a typed integration (`HttpApiIntegration`, `ScheduleIntegration`, `SqsIntegration`, and so on). On deploy, Stacktape creates the underlying AWS route, listener rule, EventBridge rule, SNS subscription, S3 notification, or event-source mapping, plus the IAM permissions to invoke the target. One Lambda function can hold multiple triggers in `events`.

## Trigger categories

### Synchronous triggers

For HTTP requests, the caller waits for a response from the function or container. For a batch job, the response confirms the job's state machine started; the job runs asynchronously.

| Trigger | Type value | Works with | Dedicated page |
|---------|-----------|------------|----------------|
| HTTP API Gateway | `http-api-gateway` | Lambda functions, batch jobs, multi-container workloads | [HTTP triggers](/resources/triggers/http-triggers) |
| Application Load Balancer | `application-load-balancer` | Lambda functions, batch jobs, multi-container workloads | [HTTP triggers](/resources/triggers/http-triggers) |
| Network Load Balancer | `network-load-balancer` | Multi-container workloads only | [HTTP triggers](/resources/triggers/http-triggers) |

Use [HTTP API Gateway](/resources/networking/http-api-gateway) for most serverless APIs (per-request pricing, no idle cost, path and method routing). Use an [Application Load Balancer](/resources/networking/application-load-balancer) for header, query, hostname, or IP routing, or to share an endpoint with containers. Use a [Network Load Balancer](/resources/networking/network-load-balancer) for Layer 4 (TCP/TLS) traffic to containers.

### WebSocket and GraphQL routes

| Trigger | Type value | Works with | Dedicated page |
|---------|-----------|------------|----------------|
| WebSocket API Gateway | `websocket-api-gateway` | Lambda functions | [WebSocket API Gateway](/resources/networking/websocket-api-gateway) |
| AppSync API | `appsync-api` | Lambda functions | [AppSync API](/resources/networking/appsync-api) |

WebSocket routes invoke Lambda on `$connect`, `$disconnect`, and message routes. Messages are one-way by default unless you set `returnResponse: true` on a message route.

### Asynchronous triggers

**Push** sources invoke your target when an event happens. **Poll** sources use an AWS Lambda event-source mapping that polls the source and invokes your function with batches of records.

Four events in the same five seconds start four invocations from a push source, and one from a poll source that waits for a batch:


> Picture: Four events arrive within four seconds. A push source such as S3 or SNS invokes the function once for each event, at once. A queue with maxBatchWindowSeconds 5 collects them for five seconds and invokes the function once, with all four.


| Trigger | Type value | Delivery | Dedicated page |
|---------|-----------|----------|----------------|
| Schedule (cron/rate) | `schedule` | Push | [Schedule triggers](/resources/triggers/schedule-triggers) |
| S3 bucket events | `s3` | Push | [S3 events](/resources/triggers/s3-events) |
| SNS topic | `sns` | Push | [SNS events](/resources/triggers/sns-events) |
| EventBridge event bus | `event-bus` | Push | [Event bus events](/resources/triggers/event-bus-events) |
| CloudWatch Logs | `cloudwatch-log` | Push | [CloudWatch logs](/resources/triggers/cloudwatch-logs) |
| CloudWatch Alarm | `cloudwatch-alarm` | Push | [Alarms as triggers](/resources/triggers/alarms-as-triggers) |
| SQS queue | `sqs` | Poll | [SQS events](/resources/triggers/sqs-events) |
| Kinesis stream | `kinesis-stream` | Poll | [Kinesis events](/resources/triggers/kinesis-events) |
| DynamoDB stream | `dynamo-db-stream` | Poll | [DynamoDB streams](/resources/triggers/dynamodb-streams) |
| Kafka topic | `kafka-topic` | Poll | [Kafka topics](/resources/triggers/kafka-topics) |

Prerequisites to keep in mind: S3 triggers require `s3EventType` (such as `s3:ObjectCreated:*`); DynamoDB stream triggers require `streaming` enabled on the table; Kafka triggers accept a Stacktape `kafka-cluster`, a same-account and same-region MSK ARN with IAM auth, or self-managed brokers with SASL or mTLS credentials.

## Container networking integrations

Containers in a [multi-container workload](/resources/compute/multi-container-workload) also accept two networking integrations in `events`. They open container ports for internal traffic instead of firing on events. ([Web services](/resources/compute/web-service) and [private services](/resources/compute/private-service) use `loadBalancing` and `port` instead; [worker services](/resources/compute/worker-service) expose no ports.)

| Integration | Type value | Use when |
|-------------|-----------|----------|
| Workload Internal | `workload-internal` | Containers in the same workload talk to each other (for example a sidecar proxy calling an app container) |
| Service Connect | `service-connect` | Separate workloads in the same stack call each other by alias (for example `http://my-service:8080`) |

Service Connect takes an optional `alias` (derived from the resource and container names if omitted) and `protocol` (`http`, `http2`, or `grpc`) so AWS captures protocol metrics like HTTP 5xx counts.

## Which resources support which triggers

The container column applies to `events` on containers in a multi-container workload.


## Feature Comparison

| Feature | Lambda function | Container workloads |
| --- | --- | --- |
| HTTP API Gateway | yes | yes |
| Application Load Balancer | yes | yes |
| Network Load Balancer | no | yes |
| WebSocket API Gateway | yes | no |
| AppSync API | yes | no |
| Schedule | yes | no |
| S3 events | yes | no |
| SQS queue | yes | no |
| SNS topic | yes | no |
| DynamoDB stream | yes | no |
| Kinesis stream | yes | no |
| EventBridge event bus | yes | no |
| CloudWatch Logs | yes | no |
| CloudWatch Alarm | yes | no |
| Kafka topic | yes | no |
| Workload Internal | no | yes |
| Service Connect | no | yes |


Other resources with an `events` array:

- **[Batch jobs](/resources/compute/batch-job)**: HTTP API Gateway, ALB, schedule, S3, SQS, SNS, DynamoDB stream, Kinesis stream, CloudWatch Logs, and EventBridge event bus.
- **[Durable workflows](/resources/compute/durable-workflow)**: the 10 asynchronous triggers above. Queue and stream triggers require `runTimeout` of 1,800 seconds or less. HTTP, WebSocket, and AppSync aren't supported.
- **[SQS queues](/resources/messaging/sqs-queue)**: EventBridge event bus rules targeting the queue.

## Basic example

Attach an HTTP API Gateway route and an hourly schedule to the same Lambda function:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  HttpApiIntegration,
  ScheduleIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({});

  const processOrders = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: myApi,
        method: 'POST',
        path: '/orders'
      }),
      new ScheduleIntegration({
        scheduleRate: 'rate(1 hour)'
      })
    ]
  });

  return {
    resources: {
      myApi,
      processOrders
    }
  };
});
```


Each trigger passes its own AWS event shape to the handler, so inspect the incoming event before routing inside your function.

## Choosing the right trigger

| What starts the work | Trigger |
|----------------------|---------|
| HTTP request | [HTTP API Gateway](/resources/triggers/http-triggers) (per-request pricing) or [ALB](/resources/triggers/http-triggers) (header/query/IP routing) |
| Recurring time | [Schedule trigger](/resources/triggers/schedule-triggers) (`rate()` or `cron()`) |
| File upload or change in S3 | [S3 events](/resources/triggers/s3-events) with optional key prefix/suffix filter |
| Message from another service | [SQS](/resources/triggers/sqs-events) (one consumer), [SNS](/resources/triggers/sns-events) (fan-out), or [EventBridge](/resources/triggers/event-bus-events) (payload routing) |
| Database change | [DynamoDB streams](/resources/triggers/dynamodb-streams) |
| High-throughput ordered stream | [Kinesis events](/resources/triggers/kinesis-events) |
| Log line or alarm state change | [CloudWatch Logs](/resources/triggers/cloudwatch-logs) or [Alarms as triggers](/resources/triggers/alarms-as-triggers) |

## Batching and throughput

Poll-based triggers (SQS, Kinesis, DynamoDB streams, Kafka) invoke your function with a batch of records controlled by two properties:

- **`batchSize`**: max records per invocation. [Lambda defaults](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-eventsourcemapping.html) are 10 for SQS and 100 for Kinesis, DynamoDB streams, and Kafka. Maximum is 10,000, except FIFO SQS queues (max 10).
- **`maxBatchWindowSeconds`**: how long Lambda waits to fill a batch (up to 300 seconds; Kafka defaults to 500 ms). For standard SQS queues, set at least 1 second when `batchSize` is over 10. Omit it for FIFO SQS queues.

For SQS, Lambda invokes as soon as `batchSize`, `maxBatchWindowSeconds`, or the 6 MB payload limit is reached. If your handler throws, Lambda retries the whole batch—including records that succeeded—so keep handlers idempotent even with `reportBatchItemFailures` enabled.

Kinesis polls each shard roughly once per second in direct mode (default) and shares read throughput across consumers. Set `autoCreateConsumer: true` for a dedicated consumer with higher throughput and lower latency (cannot be combined with `consumerArn`).

## Error handling and retries

Kinesis and DynamoDB stream triggers expose batch retry controls on the integration:

- **`maximumRetryAttempts`**: cap on retries for a failed batch.
- **`onFailure`**: sends failed invocation metadata to an SQS queue or SNS topic (`arn` and `type: 'sqs' | 'sns'`). Read the original records from the stream using the sequence numbers in the [failure metadata](https://docs.aws.amazon.com/lambda/latest/dg/kinesis-on-failure-destination.html) before they expire.
- **`bisectBatchOnFunctionError`**: splits a failed batch in half before retrying to isolate a bad record.
- **`parallelizationFactor`**: runs multiple batches per shard concurrently (higher throughput, relaxes strict shard-wide order).
- **`reportBatchItemFailures`**: handler returns `{ batchItemFailures: [{ itemIdentifier }] }`. [Kinesis](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-batchfailurereporting.html) and [DynamoDB streams](https://docs.aws.amazon.com/lambda/latest/dg/services-ddb-batchfailurereporting.html) retry from the lowest reported sequence number; SQS retries only the reported message IDs.

For push delivery failures, SNS and EventBridge triggers accept `onDeliveryFailure` (`sqsQueueName` or `sqsQueueArn`). That queue catches events AWS couldn't deliver to the target, not errors thrown inside your handler. For SQS triggers, set dead-letter routing in the queue's redrive policy.

## Event filtering

Four triggers filter server-side before invoking your function:

| Trigger | Property | Filters on |
|---------|----------|------------|
| S3 | `filterRule` | Object key `prefix` and/or `suffix` |
| SNS | `filterPolicy` | Message attributes (not JSON body; use EventBridge for body fields) |
| EventBridge | `eventPattern` | Event fields (`source`, `detail-type`, `detail`, `account`, `region`, `resources`) |
| CloudWatch Logs | `filter` | Log line content using CloudWatch filter pattern syntax |

## FAQ

### What is the difference between SQS, SNS, and EventBridge triggers?

[SQS](/resources/triggers/sqs-events) is a work queue where consumers compete for messages. [SNS](/resources/triggers/sns-events) fans out a copy of each message to every matching subscriber. [EventBridge](/resources/triggers/event-bus-events) routes on fields inside the JSON payload; pair SNS or EventBridge with separate SQS queues when you need both fan-out and durable per-consumer queues.

### Why can't container workloads use queue or stream triggers?

Containers run continuously and manage their own event loops, while AWS Lambda event-source mappings only invoke Lambda functions. For a container worker, poll SQS directly from your app using the AWS SDK.

### What happens if my function fails while processing a batch?

By default, Lambda retries the entire batch including records that already succeeded, so make handlers idempotent. Enable `reportBatchItemFailures: true` to return failed IDs (SQS retries only those IDs; [Kinesis](/resources/triggers/kinesis-events) and [DynamoDB streams](/resources/triggers/dynamodb-streams) retry from the earliest reported failure).

### When should I use HTTP API Gateway versus an Application Load Balancer?

Use [HTTP API Gateway](/resources/networking/http-api-gateway) for most Lambda APIs because it bills per request with no idle hourly fee. Use an [Application Load Balancer](/resources/networking/application-load-balancer) when you need header, query, or IP routing, or want Lambda routes behind an ALB you already run for containers.
