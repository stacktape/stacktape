# S3 Events

An S3 event trigger invokes a [Lambda function](/resources/compute/lambda-function), [batch job](/resources/compute/batch-job), or [durable workflow](/resources/compute/durable-workflow) when objects are created, deleted, or restored in an [S3 bucket](/resources/storage/s3-bucket). Add `S3Integration` to `events` to react to file changes without polling.


## When to use

- **Image and media processing**: resize, crop, or transcode uploads.
- **Data ingestion**: parse CSV, JSON, or Parquet files into a database.
- **File validation**: scan uploads for malware or check formats.
- **Notifications**: send an alert or webhook when a report finishes writing.

**When not to use:**

- **Batching or rate limits**: S3 triggers fire per object with no batching. Put an [SQS queue](/resources/messaging/sqs-queue) in front of your consumer to batch or buffer spikes.
- **Multiple consumers on the same bucket**: S3 rejects overlapping notification rules on the same event type and prefix/suffix. Fan out through [SNS](/resources/messaging/sns-topic) or [EventBridge](/resources/messaging/event-bus) instead.

## Basic example

Run a Lambda function whenever an object is uploaded under `uploads/`:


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


Pass `$ResourceParam('imagesBucket', 'arn')` for a bucket in the same stack (see [Directives](/configuration/directives)), or a bucket ARN string for an external bucket. `connectTo: [imagesBucket]` grants read/write IAM access and injects the bucket name as an environment variable (see [Connecting resources](/configuration/connecting-resources)).

## Event types

`s3EventType` picks which S3 operation fires the trigger. Use `s3:ObjectCreated:*` unless you need to distinguish upload methods.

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

## Filtering events

`filterRule` filters on object key `prefix`, `suffix`, or both (when both are set, an object must match both):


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


## Event payload

The handler receives AWS's S3 notification payload with a `Records` array.


> **Warning:** Object keys in S3 event payloads are URL-encoded: spaces arrive as `+` and special characters are percent-encoded. Decode `record.s3.object.key` before fetching the object.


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

S3 notifications are asynchronous and at-least-once, so duplicate deliveries happen occasionally—make handlers idempotent. `S3Integration` exposes only `bucketArn`, `s3EventType`, and `filterRule`; AWS Lambda's default asynchronous retry policy applies (two retries after an unhandled error, three attempts total).

## Avoiding infinite loops

Writing back to the same bucket under a key that matches the trigger's event type and filter re-triggers your function in a loop and can run up a large AWS bill fast. Prevent it with one of:

- **Separate output bucket** (safest—writes can never trigger the input bucket).
- **Separate prefixes**: read from `uploads/` and write to `processed/`, with `filterRule: { prefix: 'uploads/' }`.
- **Separate suffixes**: filter on `.jpg` and write `.webp`.


> **Error:** If you hit a recursive loop, remove the bucket notification or trigger immediately to stop new invocations.


## FAQ

### Can I trigger multiple Lambda functions from the same bucket?

Not with overlapping rules—S3 rejects overlapping notification rules on the same event type and prefix/suffix. Fan out through [SNS](/resources/messaging/sns-topic) or [EventBridge](/resources/messaging/event-bus) when several consumers need the same uploads.

### Is S3 event delivery guaranteed exactly once?

No. Delivery is at-least-once, so check whether output already exists or track processed keys in a database to keep handlers idempotent.

### Can I filter S3 events by object size or content type?

No. `filterRule` only matches key `prefix` and `suffix`. Check `record.s3.object.size` or object metadata inside your handler and return early.

### When should I use S3 events vs polling with SQS?

Use S3 triggers directly to process each file within seconds with no extra queue. Put [SQS](/resources/messaging/sqs-queue) in front when you need batching, a concurrency cap, or a buffer for upload spikes.

## API reference


### Definition: `S3IntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `S3IntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `bucketArn` | yes | `string` | - |
| `s3EventType` | yes | `string: "s3:ObjectCreated:*" \| "s3:ObjectCreated:CompleteMultipartUpload" \| "s3:ObjectCreated:Copy" \| "s3:ObjectCreated:Post" \| "s3:ObjectCreated:Put" \| "s3:ObjectRemoved:*" \| "s3:ObjectRemoved:Delete" \| "s3:ObjectRemoved:DeleteMarkerCreated" \| "s3:ObjectRestore:*" \| "s3:ObjectRestore:Completed" \| "s3:ObjectRestore:Post" \| "s3:ReducedRedundancyLostObject" \| "s3:Replication:*" \| "s3:Replication:OperationFailedReplication" \| "s3:Replication:OperationMissedThreshold" \| "s3:Replication:OperationNotTracked" \| "s3:Replication:OperationReplicatedAfterThreshold"` | - |
| `filterRule` | no | `S3FilterRule` | - |
