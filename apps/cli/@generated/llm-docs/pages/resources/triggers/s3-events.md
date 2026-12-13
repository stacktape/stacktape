# S3 Events

An S3 event trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) when objects are created, deleted, or restored in an [S3 bucket](/resources/storage/s3-bucket). Add an `S3Integration` to the resource's `events` array to react to file changes without polling the bucket.

## When to use

- **Image processing**: resize, crop, or convert images on upload.
- **Data ingestion**: parse CSV, JSON, or Parquet files into a database.
- **File validation**: scan uploads for malware or check formats.
- **Notifications**: send an alert or webhook when a report finishes writing.

## When not to use

- **Batched processing or rate-limited consumers.** S3 triggers fire per object event and have no batching controls. Put an [SQS queue](/resources/messaging/sqs-queue) between S3 and your consumer when you need batching or a buffer against upload bursts.
- **Multiple consumers on the same bucket.** S3 rejects overlapping bucket notification rules on the same event type and prefix/suffix. Fan out through [SNS](/resources/messaging/sns-topic) or [EventBridge](/resources/messaging/event-bus) when several independent services need the same uploads.

## Basic example

This example creates a bucket and a Lambda function that runs whenever a new object is uploaded under `uploads/`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  Bucket,
  LambdaFunction,
  S3Integration,
  $ResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const imagesBucket = new Bucket({});

  const processImage = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process-image.ts'
    }),
    memory: 1024,
    timeout: 60,
    connectTo: [imagesBucket],
    events: [
      new S3Integration({
        bucketArn: $ResourceParam('imagesBucket', 'arn'),
        s3EventType: 's3:ObjectCreated:*',
        filterRule: {
          prefix: 'uploads/'
        }
      })
    ]
  });

  return {
    resources: { imagesBucket, processImage }
  };
});
```


`bucketArn` is the ARN of the bucket to watch. For a bucket in the same stack, pass `$ResourceParam('imagesBucket', 'arn')` (see [Directives](/configuration/directives)). For a bucket managed outside the stack, pass its ARN string directly.

`connectTo: [imagesBucket]` grants the function IAM access to read and write the bucket and injects its name as an environment variable. See [Connecting resources](/configuration/connecting-resources).

## Event types

`s3EventType` sets which S3 operation fires the trigger:

| Event type | Fires when |
|---|---|
| `s3:ObjectCreated:*` | Any object creation (Put, Post, Copy, multipart upload) |
| `s3:ObjectCreated:Put` | Object created via PUT |
| `s3:ObjectCreated:Post` | Object created via POST |
| `s3:ObjectCreated:Copy` | Object created via COPY |
| `s3:ObjectCreated:CompleteMultipartUpload` | Multipart upload completed |
| `s3:ObjectRemoved:*` | Any object deletion |
| `s3:ObjectRemoved:Delete` | Object permanently deleted |
| `s3:ObjectRemoved:DeleteMarkerCreated` | Delete marker created (versioned bucket) |
| `s3:ObjectRestore:*` | Any Glacier restore operation |
| `s3:ObjectRestore:Post` | Glacier restore initiated |
| `s3:ObjectRestore:Completed` | Glacier restore completed |
| `s3:Replication:*` | Any replication event |
| `s3:Replication:OperationFailedReplication` | Replication failed |
| `s3:Replication:OperationNotTracked` | Object not tracked by replication |
| `s3:Replication:OperationMissedThreshold` | Replication exceeded the time threshold |
| `s3:Replication:OperationReplicatedAfterThreshold` | Object replicated after time threshold |
| `s3:ReducedRedundancyLostObject` | Object in Reduced Redundancy storage lost |

Use `s3:ObjectCreated:*` unless you need to distinguish between upload methods (for example, `Put` vs multipart upload).

## Filtering events

`filterRule` narrows which objects fire the trigger by key `prefix`, `suffix`, or both. When both are set, an object must match both.


Example (TypeScript):

```typescript
import {
  defineConfig,
  Bucket,
  LambdaFunction,
  S3Integration,
  $ResourceParam,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const dataBucket = new Bucket({});

  const csvProcessor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process-csv.ts'
    }),
    memory: 512,
    connectTo: [dataBucket],
    events: [
      new S3Integration({
        bucketArn: $ResourceParam('dataBucket', 'arn'),
        s3EventType: 's3:ObjectCreated:*',
        filterRule: {
          prefix: 'imports/',
          suffix: '.csv'
        }
      })
    ]
  });

  return {
    resources: { dataBucket, csvProcessor }
  };
});
```


Here only keys that start with `imports/` and end with `.csv` trigger `csvProcessor`.

## Event payload

The function receives the standard AWS S3 notification payload with a `Records` array. For uploads, each record includes the bucket name, object key, event name, and object size.


> **Warning:** Object keys in S3 event payloads are URL-encoded: spaces arrive as `+` and special characters are percent-encoded. Decode `record.s3.object.key` before fetching the object from S3.


```typescript
const handler = async (event: {
  Records: Array<{
    eventName: string;
    s3: {
      bucket: { name: string };
      object: { key: string; size: number };
    };
  }>;
}) => {
  for (const record of event.Records) {
    const bucketName = record.s3.bucket.name;
    const objectKey = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    // Fetch and process the object using the AWS SDK
  }
};

export default handler;
```

## Delivery and retries

S3 delivers notifications asynchronously. `S3Integration` has three properties (`bucketArn`, `s3EventType`, and `filterRule`) and does not expose batching, retry, or dead-letter settings.

Under AWS Lambda's default asynchronous invocation behavior, an unhandled error is retried twice (three attempts total). S3 notifications also provide at-least-once delivery, so the same event can occasionally arrive more than once. Write handlers to be idempotent.

## Avoiding infinite loops

If your function writes to the same bucket and the new object matches the trigger's event type and filters, the write triggers the function again. That loop can generate thousands of invocations per second and a large AWS bill.

Prevent it in one of three ways:

- **Write to a separate bucket.** Safest option because writes can never re-trigger the input bucket.
- **Separate prefixes.** Read from `uploads/` and write to `processed/`, with `filterRule: { prefix: 'uploads/' }`.
- **Filter by suffix.** If input files are `.jpg` and outputs are `.webp`, set `filterRule: { suffix: '.jpg' }`.


> **Error:** If you hit a recursive loop, remove the bucket notification or the trigger immediately to stop new invocations.


## FAQ

### Can I trigger multiple Lambda functions from the same bucket?

S3 rejects overlapping notification rules on the same bucket when event types and prefix/suffix filters intersect. If multiple consumers need the same uploads, route notifications through [SNS](/resources/messaging/sns-topic) or [EventBridge](/resources/messaging/event-bus) instead.

### Is S3 event delivery guaranteed exactly once?

No. S3 notifications are at-least-once, so rare duplicates happen. Make your handler idempotent, for example by checking if the output already exists or recording processed keys in a database.

### What happens if my Lambda function fails processing an S3 event?

`S3Integration` does not configure retries or a dead-letter destination. AWS Lambda's default asynchronous retry policy applies: two retries after the initial failure (three attempts total).

### Can I filter S3 events by object size or content type?

No. `filterRule` only matches key `prefix` and `suffix`. Check `record.s3.object.size` or object metadata inside your handler and return early when an object doesn't match.

### When should I use S3 events vs polling with SQS?

Use S3 triggers directly when you want each file processed within seconds with no extra queue. Put [SQS](/resources/messaging/sqs-queue) in front of your consumer when you want batching, a concurrency cap, or a buffer between upload spikes and a slower downstream service.

### How much does S3 event-driven processing cost?

You pay for the Lambda invocations and duration plus the S3 API requests your handler makes (`GetObject`, `PutObject`). S3 bucket notifications have no separate charge. If you enable `provisionedConcurrency`, you also pay for warm Lambda instances between invocations.

## API reference


### Definition: `S3IntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `S3IntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `bucketArn` | yes | `string` | - |
| `s3EventType` | yes | `string: "s3:ObjectCreated:*" \| "s3:ObjectCreated:CompleteMultipartUpload" \| "s3:ObjectCreated:Copy" \| "s3:ObjectCreated:Post" \| "s3:ObjectCreated:Put" \| "s3:ObjectRemoved:*" \| "s3:ObjectRemoved:Delete" \| "s3:ObjectRemoved:DeleteMarkerCreated" \| "s3:ObjectRestore:*" \| "s3:ObjectRestore:Completed" \| "s3:ObjectRestore:Post" \| "s3:ReducedRedundancyLostObject" \| "s3:Replication:*" \| "s3:Replication:OperationFailedReplication" \| "s3:Replication:OperationMissedThreshold" \| "s3:Replication:OperationNotTracked" \| "s3:Replication:OperationReplicatedAfterThreshold"` | - |
| `filterRule` | no | `S3FilterRule` | - |
