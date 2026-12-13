# Triggers Overview

Triggers define what starts a Stacktape compute resource or routes traffic to it. You declare triggers in the `events` array of a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), [durable workflow](/resources/compute/durable-workflow), or a container inside a [multi-container workload](/resources/compute/multi-container-workload).

## Why triggers exist

An event integration tells AWS when to invoke a function or start a job or workflow. For containers, `events` configures traffic routing or internal networking.

Each entry in `events` is a typed integration object such as `HttpApiIntegration`, `ScheduleIntegration`, or `SqsIntegration`. During deployment, Stacktape turns each entry into the underlying AWS route, listener rule, EventBridge rule, SNS subscription, S3 bucket notification, or Lambda event-source mapping, along with the IAM permissions needed to invoke the target. One Lambda function can have multiple entries in its `events` array.

## Trigger categories

Trigger integrations fall into synchronous HTTP/API routes, WebSocket/GraphQL routes, and asynchronous event sources.

### Synchronous triggers

For HTTP requests, the caller waits for a response from the function or container. For a batch job, the response confirms that the job's state machine started. The job runs asynchronously.

| Trigger | Type value | Works with | Dedicated page |
|---------|-----------|------------|----------------|
| HTTP API Gateway | `http-api-gateway` | Lambda functions, batch jobs, multi-container workloads | [HTTP triggers](/resources/triggers/http-triggers) |
| Application Load Balancer | `application-load-balancer` | Lambda functions, batch jobs, multi-container workloads | [HTTP triggers](/resources/triggers/http-triggers) |
| Network Load Balancer | `network-load-balancer` | Multi-container workloads only | [HTTP triggers](/resources/triggers/http-triggers) |

[HTTP API Gateway](/resources/networking/http-api-gateway) is the simplest option for serverless APIs: per-request pricing, no idle cost, and automatic path and method routing. An [Application Load Balancer](/resources/networking/application-load-balancer) adds routing on headers, query parameters, hostnames, and source IPs, and fits well when you already run an ALB for containers. A [Network Load Balancer](/resources/networking/network-load-balancer) operates at Layer 4 (TCP/TLS) and only targets containers.

### WebSocket and GraphQL routes

| Trigger | Type value | Works with | Dedicated page |
|---------|-----------|------------|----------------|
| WebSocket API Gateway | `websocket-api-gateway` | Lambda functions | [WebSocket API Gateway](/resources/networking/websocket-api-gateway) |
| AppSync API | `appsync-api` | Lambda functions | [AppSync API](/resources/networking/appsync-api) |

A WebSocket gateway invokes Lambda functions for connection lifecycle (`$connect`, `$disconnect`) and message routes. Messages are one-way by default: handlers send replies through the API Gateway Management API unless you set `returnResponse: true` on a message route.

### Asynchronous triggers

Asynchronous triggers use two delivery models. **Push-based** sources (S3, SNS, schedules, EventBridge, CloudWatch Logs, and alarms) push events to your target when they occur. **Poll-based** sources (SQS, Kinesis, DynamoDB streams, and Kafka) use AWS Lambda event-source mappings that continuously poll the source and invoke your function with batches of records.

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


> **Warning:** **S3 triggers** require `s3EventType` (for example, `s3:ObjectCreated:*` or `s3:ObjectRemoved:*`). **DynamoDB stream triggers** require `streaming` to be enabled on the table before the trigger can attach. **Kafka triggers** accept a Stacktape `kafka-cluster`, a same-account and same-region Amazon MSK ARN using IAM authentication, or self-managed broker details with SASL or mTLS credentials.


## Container networking integrations

Containers in a [multi-container workload](/resources/compute/multi-container-workload) also accept two networking integrations in their `events` array. These open container ports for internal communication rather than firing on events. ([Web services](/resources/compute/web-service) and [private services](/resources/compute/private-service) configure networking through `loadBalancing` and `port` instead of `events`; [worker services](/resources/compute/worker-service) do not expose ports.)

| Integration | Type value | Purpose |
|-------------|-----------|---------|
| Workload Internal | `workload-internal` | Opens a container port for other containers in the same workload |
| Service Connect | `service-connect` | Opens a container port and registers a service-discovery alias so other compute resources in the stack can reach it (e.g. `http://my-service:8080`) |

Service Connect accepts an optional `alias` and a `protocol` (`http`, `http2`, or `grpc`) so AWS can capture protocol-specific metrics like HTTP 5xx counts. If you omit `alias`, Stacktape derives one from the resource and container names.

Use `workload-internal` when containers in the same task talk to each other (such as a sidecar proxy forwarding to an app container). Use `service-connect` when separate workloads in the same stack need to discover and call each other.

## Which resources support which triggers

The container column applies to `events` on individual containers in a multi-container workload.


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

- **[Batch jobs](/resources/compute/batch-job)** support HTTP API Gateway, ALB, schedule, S3, SQS, SNS, DynamoDB stream, Kinesis stream, CloudWatch Logs, and EventBridge event bus triggers.
- **[Durable workflows](/resources/compute/durable-workflow)** support the 10 asynchronous triggers above. Queue and stream triggers require `runTimeout` of 1,800 seconds or less. HTTP, WebSocket, and AppSync triggers aren't supported.
- **[SQS queues](/resources/messaging/sqs-queue)** support EventBridge event bus rules targeting the queue.

## Basic example

This example attaches both an HTTP API Gateway route and an hourly schedule to one Lambda function:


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
        httpApiGatewayName: 'myApi',
        method: 'POST',
        path: '/orders'
      }),
      new ScheduleIntegration({
        scheduleRate: 'rate(1 hour)'
      })
    ]
  });

  return {
    resources: { myApi, processOrders }
  };
});
```


`processOrders` handles `POST /orders` through `myApi` and also runs once every hour on an EventBridge schedule rule.

## How triggers work

**HTTP triggers.** HTTP API Gateway matches routes by path specificity, so exact paths win over wildcard paths. Application Load Balancer matches listener rules by conditions (paths, methods, hostnames, headers, query parameters, source IPs) in priority order, lowest number first.

**Poll-based triggers.** SQS, Kinesis, DynamoDB streams, and Kafka create AWS Lambda event-source mappings that poll the source and invoke your function with batches of records. You tune throughput and latency with `batchSize` and `maxBatchWindowSeconds`. For SQS, the function runs when `batchSize` is reached, `maxBatchWindowSeconds` expires, or the batch hits the 6 MB payload limit. For Kafka, omitting `maxBatchWindowSeconds` keeps AWS Lambda's 500 ms default. Smaller batches react faster; larger batches reduce invocation count.

**Push-based triggers.** S3, SNS, and CloudWatch Logs send matching events to Lambda. EventBridge rules handle schedules, event bus messages, and CloudWatch alarm state changes.

## Choosing the right trigger

| When this starts the work | Use this trigger | Dedicated page |
|---------------------------|-----------------|----------------|
| An HTTP request from a client | [HTTP API Gateway](/resources/triggers/http-triggers) (per-request pricing, no idle cost) or [Application Load Balancer](/resources/triggers/http-triggers) (header/query/IP routing) | [HTTP triggers](/resources/triggers/http-triggers) |
| A recurring schedule | [Schedule trigger](/resources/triggers/schedule-triggers) with a `rate()` or `cron()` expression | [Schedule triggers](/resources/triggers/schedule-triggers) |
| A file upload or change in S3 | [S3 event trigger](/resources/triggers/s3-events) with optional key prefix/suffix filtering | [S3 events](/resources/triggers/s3-events) |
| A message from another service | [SQS](/resources/triggers/sqs-events) for one consumer, [SNS](/resources/triggers/sns-events) for fan-out, or [EventBridge](/resources/triggers/event-bus-events) for content-based routing | — |
| A database change | [DynamoDB stream trigger](/resources/triggers/dynamodb-streams) for item creates, updates, and deletes | [DynamoDB streams](/resources/triggers/dynamodb-streams) |
| A real-time data stream | [Kinesis trigger](/resources/triggers/kinesis-events) for high-throughput ordered data | [Kinesis events](/resources/triggers/kinesis-events) |
| A log event or alarm state change | [CloudWatch Logs trigger](/resources/triggers/cloudwatch-logs) or [CloudWatch Alarm trigger](/resources/triggers/alarms-as-triggers) | — |

## Batching and throughput

Poll-based triggers (SQS, Kinesis, DynamoDB streams, Kafka) deliver records in batches controlled by two properties:

- **`batchSize`** sets the maximum records per invocation. [Lambda defaults](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-eventsourcemapping.html) are 10 for SQS and 100 for Kinesis, DynamoDB streams, and Kafka. The maximum is 10,000, except for FIFO SQS queues, where Stacktape's mapping accepts up to 10.
- **`maxBatchWindowSeconds`** sets how long Lambda can wait to collect a batch, up to 300 seconds. Kafka defaults to 500 ms. For standard SQS queues, set a window of at least 1 second if `batchSize` exceeds 10. Omit the window for FIFO queues.

Your function receives the whole batch in one event. By default, if the handler throws an error, the entire batch is retried, including records that already succeeded. Make handlers idempotent even when you enable partial failure reporting.

Kinesis supports two consumption modes. Direct mode (the default) polls each shard roughly once per second and shares read throughput with other consumers on the stream. Setting `autoCreateConsumer: true` creates a dedicated stream consumer for higher throughput and lower latency (cannot be combined with `consumerArn`).


> **Tip:** Start with the default batch size and raise it only if invocation count becomes a cost factor. Larger batches cut invocation overhead, but without `reportBatchItemFailures` one bad record forces the entire batch to retry.


## Error handling and retries

Kinesis and DynamoDB stream integrations expose batch retry controls directly on the trigger:

- **`maximumRetryAttempts`** limits how many times Lambda retries a failed batch before giving up.
- **`onFailure`** sends metadata about a failed invocation to an SQS queue or SNS topic (specified with `arn` and `type: 'sqs' | 'sns'`). To recover the original records, use the stream and sequence numbers in the [failure metadata](https://docs.aws.amazon.com/lambda/latest/dg/kinesis-on-failure-destination.html) before the records expire.
- **`bisectBatchOnFunctionError`** splits a failed batch in half before retrying, which isolates a single bad record inside a large batch.
- **`parallelizationFactor`** processes multiple batches from the same shard concurrently, increasing throughput while relaxing strict shard-wide ordering.
- **`reportBatchItemFailures`** lets your handler return `{ batchItemFailures: [{ itemIdentifier }] }`. For [Kinesis](https://docs.aws.amazon.com/lambda/latest/dg/services-kinesis-batchfailurereporting.html) and [DynamoDB streams](https://docs.aws.amazon.com/lambda/latest/dg/services-ddb-batchfailurereporting.html), Lambda retries from the lowest reported sequence number, including later records that succeeded. For SQS, it retries only the reported message IDs.

For push-based delivery failures, SNS and EventBridge integrations accept `onDeliveryFailure` pointing to an SQS queue (`sqsQueueName` or `sqsQueueArn`). The queue receives events the service couldn't deliver to the target. Errors in the handler after Lambda accepts the event are handled separately.

For SQS triggers, dead-letter handling lives on the queue's redrive policy rather than on `SqsIntegration`.

## Event filtering

Four trigger types support server-side filtering so AWS discards irrelevant events before invoking your function:

| Trigger | Filter property | What it filters |
|---------|----------------|-----------------|
| S3 | `filterRule` | Object key `prefix` and/or `suffix` |
| SNS | `filterPolicy` | Message attributes using SNS subscription filter policy syntax |
| EventBridge | `eventPattern` | Event fields (`source`, `detail-type`, `detail`, `account`, `region`, `resources`) |
| CloudWatch Logs | `filter` | Log record content using CloudWatch filter pattern syntax |

S3 filtering uses key prefixes and suffixes (for example `prefix: 'uploads/'` and `suffix: '.jpg'`). SNS filters match message attributes set by the publisher, not fields inside the message body; for filtering on payload content, use EventBridge. For trigger types without a filter property, filter inside your handler.

## Multiple triggers on one resource

One Lambda function can listen to several triggers in its `events` array. Common setups:

- **API + schedule**: an API handler that also runs hourly for maintenance or cache warming.
- **Multiple S3 sources**: one processor watching several buckets or prefixes with separate `filterRule` settings.
- **Queue + SNS**: one worker handling both direct SQS jobs and SNS fan-out messages.

Each trigger delivers its own AWS event shape to the handler, so inspect the incoming event shape before routing inside your function.

## FAQ

### Can a single function have multiple triggers?

Yes. `events` is an array and can mix any trigger types supported by Lambda (for example, an HTTP API route, an SQS queue, and a schedule on the same function). Stacktape creates the AWS binding for each entry. Your handler receives a different event shape depending on which trigger fired.

### What is the difference between SQS, SNS, and EventBridge triggers?

[SQS](/resources/triggers/sqs-events) distributes messages among competing consumers. Use it for work queues, buffering spikes, and decoupling services. [SNS](/resources/triggers/sns-events) is fan-out: each subscription that matches the message gets a copy. [EventBridge](/resources/triggers/event-bus-events) adds content-based routing with pattern matching on event fields. When you need fan-out and durable per-consumer queues, publish to SNS or EventBridge and subscribe separate SQS queues.

### Why can't container workloads use queue or stream triggers?

Container workloads ([web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), and [multi-container workloads](/resources/compute/multi-container-workload)) run continuously and manage their own event loops. AWS Lambda event-source mappings only invoke Lambda functions. For a container worker that consumes SQS messages, poll the queue from your application code with the AWS SDK.

### When should I use HTTP API Gateway versus an Application Load Balancer?

Use [HTTP API Gateway](/resources/networking/http-api-gateway) for most Lambda APIs: you pay per request with no idle hourly fee, and setup is minimal. Use an [Application Load Balancer](/resources/networking/application-load-balancer) when you need routing on headers, query parameters, or source IPs, or when you already run an ALB for containers and want Lambda routes behind the same endpoint.

### What happens if my function fails while processing a batch?

By default, Lambda retries the whole batch, including records that already succeeded, so handlers should be idempotent. With `reportBatchItemFailures: true`, return the failed message IDs for SQS. For [Kinesis](/resources/triggers/kinesis-events) and [DynamoDB streams](/resources/triggers/dynamodb-streams), retries begin at the first reported failure. You can also set `maximumRetryAttempts`, send failure metadata to an SQS queue or SNS topic with `onFailure`, and split failing batches with `bisectBatchOnFunctionError`.

### What is the default batch size for event-source triggers?

Lambda defaults to 10 messages for SQS and 100 records for Kinesis, DynamoDB streams, and Kafka. See [Batching and throughput](#batching-and-throughput) for limits.

### What is Service Connect and when should I use it?

Service Connect (`service-connect`) opens a container port on a [multi-container workload](/resources/compute/multi-container-workload) and registers a service-discovery alias so other compute resources in the stack can reach it at `protocol://alias:port` (for example `http://my-service:8080`). Setting `protocol` (`http`, `http2`, or `grpc`) lets AWS record protocol metrics such as HTTP 5xx counts. Use `service-connect` between separate workloads in a stack, and `workload-internal` when containers inside the same workload talk to each other.
