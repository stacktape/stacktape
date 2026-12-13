# EFS Filesystem

A Stacktape `EfsFilesystem` creates an encrypted Amazon Elastic File System that multiple containers, Lambda functions, or durable workflows can read and write at the same time. EFS grows and shrinks automatically with no capacity planning, and Stacktape creates one mount target in each availability zone used by your workloads along with the NFS security group rules.

EFS Standard storage costs ~$0.30/GB/month with no minimum commitment. You pay for stored data plus throughput charges depending on the throughput mode.

## When to use

Use an `EfsFilesystem` when workloads need a mounted POSIX directory using standard file calls (`fs.readFile`, `open()`) rather than an object-storage SDK:

- **Shared uploads:** user-uploaded files accessed across multiple container replicas.
- **CMS media directories:** WordPress, Strapi, or similar tools that expect a local `/uploads` directory.
- **ML model weights:** large model files shared across inference containers or Lambda functions.
- **Shared config and persistent caches:** build caches or state that must survive container restarts.

## When NOT to use

| Use case | Better option |
|---|---|
| Storing files accessed via API (uploads, backups, exports) | [Bucket (S3)](/resources/storage/s3-bucket) (cheaper per GB, SDK-based access) |
| Hosting a static website or SPA | [HostingBucket](/resources/frontend/static-hosting) (includes CDN, routing, and caching) |
| Structured or queryable data | [RelationalDatabase](/resources/databases/relational-database) or [DynamoDbTable](/resources/databases/dynamodb) |

EFS Standard storage (~$0.30/GB/month) is roughly 13x more expensive per GB than S3 Standard (~$0.023/GB/month). Default to an [S3 Bucket](/resources/storage/s3-bucket) unless your code genuinely needs a mounted filesystem.

## Basic example

All `EfsFilesystem` properties are optional. By default, Stacktape creates an encrypted general-purpose filesystem in `elastic` throughput mode. If you set `throughputMode: 'provisioned'`, you must also set `provisionedThroughputInMibps`.


Example (TypeScript):

```typescript
import { defineConfig, EfsFilesystem } from 'stacktape';
export default defineConfig(() => {
  const sharedStorage = new EfsFilesystem({});

  return {
    resources: { sharedStorage }
  };
});
```


This creates an EFS filesystem with elastic throughput. To use it from a workload, attach it through `volumeMounts` (see [Mounting to workloads](#mounting-to-workloads)).

## Throughput modes

`throughputMode` controls how EFS scales read and write throughput:

| Mode | How throughput scales | Cost model | Best for | Default |
|---|---|---|---|---|
| `elastic` | Auto-scales up and down with demand | Pay per GiB transferred | Spiky or unpredictable workloads | Yes |
| `provisioned` | Fixed throughput you configure | Pay for storage and provisioned throughput above the included baseline | Steady high-throughput workloads | No |
| `bursting` | Scales with storage size (50 KiB/s per GiB stored) | Included in storage price | Large filesystems with low throughput needs | No |

### Elastic (default)

Elastic mode scales throughput automatically as workloads read and write, and bills per GiB transferred. Keep this default unless you have a steady, high-throughput workload where provisioned MiB/s works out cheaper.

### Provisioned

Provisioned mode lets you set throughput independently of storage size with `provisionedThroughputInMibps`. Use it for steady high-throughput pipelines (such as continuous video processing or large dataset scans).


Example (TypeScript):

```typescript
import { defineConfig, EfsFilesystem } from 'stacktape';
export default defineConfig(() => {
  const videoStorage = new EfsFilesystem({
    throughputMode: 'provisioned',
    provisionedThroughputInMibps: 100
  });

  return {
    resources: { videoStorage }
  };
});
```


`provisionedThroughputInMibps: 100` provisions 100 MiB/s. [AWS bills](https://aws.amazon.com/efs/pricing/) for the amount above the baseline included with EFS Standard storage, even when your workload is idle.

### Bursting

Bursting mode ties baseline throughput to stored data (50 KiB/s per GiB), with burst credits for short spikes. On small filesystems, burst credits run out quickly and throughput drops to the baseline, so `elastic` is usually safer unless you store hundreds of GBs with light traffic.

## Backups

Set `backupEnabled: true` to enable AWS Backup. The [default EFS plan](https://docs.aws.amazon.com/efs/latest/ug/awsbackup.html) runs daily and retains backups for 35 days. The first backup copies the whole filesystem. Later backups are incremental.


Example (TypeScript):

```typescript
import { defineConfig, EfsFilesystem } from 'stacktape';
export default defineConfig(() => {
  const sharedStorage = new EfsFilesystem({
    backupEnabled: true
  });

  return {
    resources: { sharedStorage }
  };
});
```


Enable backups for data you cannot regenerate (user uploads, CMS media, application state). Skip them for temporary files or downloadable model weights. AWS Backup bills for stored backup data.

`EfsFilesystemProps` only exposes `backupEnabled`; custom schedules, retention windows, and cross-region copies are not modeled on this resource.

## Mounting to workloads

Mount an EFS filesystem through `volumeMounts` on:

- Container workloads: [web service](/resources/compute/web-service), [private service](/resources/compute/private-service), [worker service](/resources/compute/worker-service), and [multi-container workload](/resources/compute/multi-container-workload). On a multi-container workload, set `volumeMounts` on each container that needs the filesystem.
- Serverless workloads: [Lambda function](/resources/compute/lambda-function) and [durable workflow](/resources/compute/durable-workflow) (requires `joinDefaultVpc: true` on the function or workflow).

See each workload's API reference for the exact `volumeMounts` entry shape. Multiple containers and functions in the same stack can mount the same filesystem concurrently, and data persists across container restarts and deployments.

## API Reference


### Definition: `EfsFilesystemProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/efs-filesystem` with definition name `EfsFilesystemProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `backupEnabled` | no | `boolean` | - |
| `provisionedThroughputInMibps` | no | `number` | - |
| `throughputMode` | no | `string: "bursting" \| "elastic" \| "provisioned"` | `elastic` |


## Referenceable parameters

EFS filesystems expose `arn` and `id` for use with [`$ResourceParam`](/configuration/referenceable-parameters):

| Parameter | Description | Usage |
|---|---|---|
| `arn` | ARN of the EFS filesystem | `$ResourceParam('myEfs', 'arn')` |
| `id` | AWS EFS filesystem ID | `$ResourceParam('myEfs', 'id')` |

## FAQ

### How do I mount an EFS volume to a workload?

Define an `EfsFilesystem` resource, then add an entry to `volumeMounts` on your container workload, [Lambda function](/resources/compute/lambda-function), or [durable workflow](/resources/compute/durable-workflow) (Lambda and durable workflows also require `joinDefaultVpc: true`). Your code reads and writes the mounted path using standard file I/O.

### How much does Amazon EFS cost?

EFS Standard storage costs ~$0.30/GB/month with no upfront commitment. Additional charges depend on `throughputMode`: `elastic` bills per GiB transferred, while `provisioned` bills for throughput above the included baseline. See [Managing Costs](/managing-costs/overview) for monitoring AWS spend.

### Can multiple containers access the same EFS filesystem?

Yes. Multiple replicas and different workloads (containers and Lambda functions) in the same stack can mount the same EFS filesystem at the same time.

### EFS vs S3 — when should I use each?

Use EFS when your code needs a mounted POSIX directory (`fs.readFile`, `open()`), especially for shared access across workloads. Use an [S3 Bucket](/resources/storage/s3-bucket) when accessing files through an API: S3 Standard costs ~$0.023/GB/month (vs ~$0.30/GB/month for EFS), needs no VPC mount targets, and scales without filesystem overhead.

### What throughput mode should I choose?

Start with `elastic` (the default). Switch to `provisioned` only if you have steady high throughput where fixed MiB/s is cheaper or required. Avoid `bursting` on small filesystems because burst credits run out quickly.

### How do I back up an EFS filesystem?

Set `backupEnabled: true` to turn on AWS Backup's automatic backups. Its default EFS plan runs daily with 35-day retention. Custom backup schedules, retention periods, and cross-region copies are not exposed on `EfsFilesystemProps`.
