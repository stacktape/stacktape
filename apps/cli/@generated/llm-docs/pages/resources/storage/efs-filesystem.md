# EFS Filesystem

A Stacktape `EfsFilesystem` creates an encrypted Amazon Elastic File System that multiple containers, Lambda functions, or durable workflows can mount concurrently over NFS. Storage scales automatically without capacity planning, and Stacktape creates one mount target per availability zone along with the NFS security group rules.

EFS Standard costs ~$0.30/GB/month (no minimum commitment) plus throughput charges based on your throughput mode.


## When to use

Use `EfsFilesystem` when your code expects a mounted POSIX directory (`fs.readFile`, `open()`) rather than an object-storage SDK:

- **Shared uploads:** user files read across multiple container replicas.
- **CMS media directories:** WordPress, Strapi, or similar tools that write to a local `/uploads` path.
- **ML model weights:** large model files shared across inference containers or Lambda functions.
- **Persistent caches:** build or application state that must survive container restarts.

## When NOT to use

EFS Standard (~$0.30/GB/month) costs roughly 13x more per GB than S3 Standard (~$0.023/GB/month). Default to an [S3 Bucket](/resources/storage/s3-bucket) unless you genuinely need a mounted filesystem.

| Use case | Better option |
|---|---|
| Files accessed via API (uploads, backups, exports) | [Bucket (S3)](/resources/storage/s3-bucket) (cheaper per GB, SDK access) |
| Static website or SPA | [HostingBucket](/resources/frontend/static-hosting) (CDN, routing, caching included) |
| Structured or queryable data | [RelationalDatabase](/resources/databases/relational-database) or [DynamoDbTable](/resources/databases/dynamodb) |

## Basic example

All `EfsFilesystem` properties are optional. By default Stacktape creates an encrypted general-purpose filesystem in `elastic` throughput mode.


Example (TypeScript):

```typescript
import { defineConfig, EfsFilesystem } from 'stacktape';
export default defineConfig(() => {
  const sharedStorage = new EfsFilesystem({});

  return {
    resources: {
      sharedStorage
    }
  };
});
```


Attach the filesystem to workloads through `volumeMounts` (see [Mounting to workloads](#mounting-to-workloads)).

## Throughput modes

| Mode | Scaling | Cost model | Best for | Default |
|---|---|---|---|---|
| `elastic` | Auto-scales with demand | Pay per GiB transferred | Spiky or unpredictable traffic | Yes |
| `provisioned` | Fixed MiB/s (`provisionedThroughputInMibps`) | Storage + provisioned throughput above baseline, even when idle | Steady high-throughput pipelines | No |
| `bursting` | 50 KiB/s baseline per GiB stored + burst credits | Included in storage price | Large filesystems (hundreds of GBs) with light traffic | No |

Keep `elastic` unless steady high throughput makes `provisioned` cheaper. Avoid `bursting` on small filesystems because burst credits exhaust quickly.


Example (TypeScript):

```typescript
import { defineConfig, EfsFilesystem } from 'stacktape';
export default defineConfig(() => {
  const videoStorage = new EfsFilesystem({
    throughputMode: 'provisioned',
    provisionedThroughputInMibps: 100
  });

  return {
    resources: {
      videoStorage
    }
  };
});
```


Setting `throughputMode: 'provisioned'` requires `provisionedThroughputInMibps`. [AWS bills](https://aws.amazon.com/efs/pricing/) for throughput above the baseline included with EFS Standard storage even while idle.

## Backups

Set `backupEnabled: true` to turn on AWS Backup's [default EFS plan](https://docs.aws.amazon.com/efs/latest/ug/awsbackup.html) (daily incremental backups retained for 35 days; billed for backup storage). Enable it for irreplaceable data like user uploads or CMS media; skip it for caches or downloadable weights.


Example (TypeScript):

```typescript
import { defineConfig, EfsFilesystem } from 'stacktape';
export default defineConfig(() => {
  const sharedStorage = new EfsFilesystem({
    backupEnabled: true
  });

  return {
    resources: {
      sharedStorage
    }
  };
});
```


`EfsFilesystemProps` exposes only `backupEnabled`; custom schedules, retention windows, and cross-region copies are not configurable on this resource.

## Mounting to workloads

Mount an EFS filesystem via `volumeMounts` on:

- **Containers:** [web service](/resources/compute/web-service), [private service](/resources/compute/private-service), [worker service](/resources/compute/worker-service), and [multi-container workload](/resources/compute/multi-container-workload) (per container).
- **Serverless:** [Lambda function](/resources/compute/lambda-function) and [durable workflow](/resources/compute/durable-workflow) (requires `joinDefaultVpc: true`).

Multiple containers and functions in the same stack can mount the same filesystem concurrently, and files persist across restarts and deployments.

## API Reference


### Definition: `EfsFilesystemProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/efs-filesystem` with definition name `EfsFilesystemProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `backupEnabled` | no | `boolean` | - |
| `provisionedThroughputInMibps` | no | `number` | - |
| `throughputMode` | no | `string: "bursting" \| "elastic" \| "provisioned"` | `elastic` |


## Referenceable parameters

| Parameter | Description | Usage |
|---|---|---|
| `arn` | ARN of the EFS filesystem | `$ResourceParam('myEfs', 'arn')` |
| `id` | AWS EFS filesystem ID | `$ResourceParam('myEfs', 'id')` |

## FAQ

### How much does Amazon EFS cost?

EFS Standard storage costs ~$0.30/GB/month with no upfront commitment, plus throughput charges (`elastic` bills per GiB transferred; `provisioned` bills for fixed MiB/s above baseline). Track actual spend under **Costs** → **AWS spend** in the Stacktape Console (see [Managing Costs](/managing-costs/overview)).

### Can multiple containers and Lambda functions share one EFS filesystem?

Yes. Multiple replicas, different container services, and VPC-connected Lambda functions (`joinDefaultVpc: true`) in the same stack can mount the same filesystem concurrently through `volumeMounts`.

### EFS vs S3 — when should I use each?

Use EFS when code requires a mounted POSIX path (`fs.readFile`, `open()`). Use an [S3 Bucket](/resources/storage/s3-bucket) for API-accessed files: S3 Standard costs ~$0.023/GB/month (vs ~$0.30/GB/month for EFS) and needs no VPC mount targets.
