# MongoDB Atlas

A `MongoDbAtlasCluster` provisions and manages a MongoDB Atlas document database as part of your Stacktape stack. Use it when your data has flexible or evolving schemas, such as content management, user profiles, or product catalogs. [Dedicated clusters](https://www.mongodb.com/docs/atlas/billing/atlas-flex-costs/) start at about $60/month.

## When to use

Use MongoDB Atlas when records have varying shapes, schemas change often, or deeply nested documents would require complex SQL joins:

- **Content management:** pages, articles, and media metadata whose fields vary by content type.
- **User profiles and preferences:** nested objects that differ per user or feature set.
- **Product catalogs:** items with different attribute sets per category.
- **Event logs and analytics:** append-heavy workloads with varied payloads.
- **Prototyping:** iterating on an evolving data model without schema migrations.

Choose a dedicated tier (`M10` or higher) for VPC peering, auto-scaling, configurable backups, or custom replication. Sharding requires `M30` or higher.

## When NOT to use

Use a [relational database](/resources/databases/relational-database) when your data relies on joins, foreign keys, or SQL, or when financial/audit workloads benefit from a strict schema.

Use [DynamoDB](/resources/databases/dynamodb) when you want key-value storage with on-demand billing for reads and writes.

MongoDB Atlas also requires third-party API credentials, unlike AWS-native databases such as RDS or DynamoDB.

## Basic example

A minimal MongoDB Atlas cluster using a dedicated M10 tier:


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M10',
    version: '7.0'
  });

  return {
    resources: { mainDb }
  };
});
```


Choose a dedicated `clusterTier` from `M10` through `M700`. Stacktape defaults `version` to `7.0`. Check [Atlas version availability](https://www.mongodb.com/docs/atlas/atlas-versions/) before deploying an older version.


> **Info:** This example omits `providerConfig.mongoDbAtlas` for brevity. See [Provider configuration](#provider-configuration) for where to supply credentials.


## Provider configuration

Set `publicKey`, `privateKey`, and `organizationId` under `providerConfig.mongoDbAtlas` at the top level of your config. If you omit `privateKey`, Stacktape looks for default Atlas credentials in AWS Systems Manager Parameter Store. Stacktape creates one Atlas project per stack. [Network access](#networking) applies to all clusters in that project.


> **Warning:** Store `privateKey` as a [secret](/configuration/secrets) and reference it with [`$Secret()`](/configuration/directives). Never commit Atlas API keys in plain text.


## Connecting to other resources

Stacktape workloads connect to a MongoDB Atlas cluster through the [`connectTo`](/configuration/connecting-resources) mechanism. Adding the cluster's resource name to a workload's `connectTo` list injects the `STP_[RESOURCE_NAME]_CONNECTION_STRING` environment variable with the MongoDB connection URI.


Example (TypeScript):

```typescript
import {
  defineConfig,
  MongoDbAtlasCluster,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M10'
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [mainDb]
  });

  return {
    resources: { mainDb, api }
  };
});
```


In this example, the [Lambda function](/resources/compute/lambda-function) receives `STP_MAIN_DB_CONNECTION_STRING` as an environment variable. Configure your driver for [AWS IAM authentication](https://www.mongodb.com/docs/drivers/node/current/security/authentication/aws-iam/) with the workload’s role.

```typescript
import { MongoClient } from 'mongodb';

const client = new MongoClient(process.env.STP_MAIN_DB_CONNECTION_STRING!, {
  authMechanism: 'MONGODB-AWS',
  authSource: '$external'
});
const db = client.db('myapp');
const users = db.collection('users');
```

### Admin credentials

Set `adminUserCredentials` to create an admin database user (`atlasAdmin` and `readWriteAnyDatabase`) for direct access from your local machine or admin tools. Direct access also requires network reachability through your configured `accessibility` mode or a [bastion tunnel](/resources/security/bastion-host). `connectTo` creates an Atlas database user for the workload’s IAM role, so the workload does not need `adminUserCredentials`.

Store the password as a [secret](/configuration/secrets):


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M10',
    adminUserCredentials: {
      userName: 'admin',
      password: "$Secret('mongo-admin-password')"
    }
  });

  return {
    resources: { mainDb }
  };
});
```


You can also tunnel to the cluster through a [bastion host](/resources/security/bastion-host) for secure local access. MongoDB Atlas clusters are supported as tunnel targets in [scripts with bastion tunneling](/configuration/hooks-and-scripts).

## Cluster tiers

Atlas [retired the shared tiers](https://www.mongodb.com/docs/atlas/flex-migration/) and migrated existing `M2` and `M5` clusters to Flex. Stacktape still accepts the old tier names in config, but Atlas no longer creates those clusters. Stacktape has no Flex tier.


## Feature Comparison

| Feature | Shared (M2/M5) | Dedicated (M10+) |
| --- | --- | --- |
| Available for new clusters | no | yes |
| Custom disk size | no | yes |
| Auto-scaling | no | yes |
| Configurable backups | no | yes |
| Point-in-time recovery | no | yes |
| Sharding | no | M30+ |


**Dedicated tiers (`M10+`)** support VPC peering, auto-scaling, configurable backups, custom disk sizing, point-in-time recovery, custom replication, and BI Connector. Sharding starts at `M30`. Higher tiers (`M40+`) also offer Low-CPU (for example, `'M40 Low-CPU (R40)'`) and NVMe (for example, `'M40_NVME'`) variants. Start with `M10` for production and enable auto-scaling if load varies.

## Scaling

On dedicated clusters, Atlas can change the compute tier as CPU and memory usage change. Disk scaling is enabled by default, even if you leave compute scaling off.


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M10',
    autoScaling: {
      minClusterTier: 'M10',
      maxClusterTier: 'M40'
    }
  });

  return {
    resources: { mainDb }
  };
});
```


Set `minClusterTier` and `maxClusterTier` to enable compute auto-scaling and bound costs (if you set only one bound, the other defaults to `clusterTier`). The bounds accept `M300`, but for `M400` and `M700` you must choose one of the variants listed in the [API Reference](#api-reference).

- **`disableDiskScaling`:** on dedicated tiers (`M10+`), disk storage expands automatically at 90% usage by default and never shrinks. Set `disableDiskScaling: true` to keep storage fixed.
- **`disableScaleDown`:** allows scale-up only and prevents scaling back down to a smaller tier during quiet periods.

Set `diskSizeGB` to choose the initial storage size on dedicated tiers (`M10+`).

## Replication

Dedicated tiers (`M10+`) default to 3 electable nodes. Customize the replica set with `replication`:

- **Electable nodes (`numElectableNodes`):** nodes that can become primary (`3`, `5`, or `7`; default `3`).
- **Read-only nodes (`numReadOnlyNodes`):** scale read throughput without voting in elections.
- **Analytics nodes (`numAnalyticsNodes`):** isolate heavy reporting or aggregation queries from production traffic.


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M30',
    replication: {
      numElectableNodes: 5,
      numReadOnlyNodes: 2,
      numAnalyticsNodes: 1
    }
  });

  return {
    resources: { mainDb }
  };
});
```


For most production workloads, the default 3 electable nodes provide sufficient redundancy. Add read-only nodes when read throughput, not write throughput, is the bottleneck and you're seeing latency on the primary. Add analytics nodes when you run reports or aggregation pipelines that would otherwise slow down production queries.

## Backups

Set `enableBackups: true` to enable Atlas backups on a dedicated cluster. Check the snapshot schedule and retention in Atlas.

For point-in-time recovery, set `enablePointInTimeRecovery: true` as well. Stacktape rejects this setting unless `enableBackups` is also true.


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M10',
    enableBackups: true,
    enablePointInTimeRecovery: true
  });

  return {
    resources: { mainDb }
  };
});
```


Enable both `enableBackups` and `enablePointInTimeRecovery` for any production cluster where data loss is unacceptable. The daily snapshot alone gives you coarse recovery points (once per day); PITR fills the gaps with continuous, second-level granularity.

## Networking

Network access is configured at the stack's Atlas project level under `providerConfig.mongoDbAtlas.accessibility` (not on individual clusters), so all MongoDB Atlas clusters in the stack share the same access mode:

| Mode | Who can connect | Use case |
|------|----------------|----------|
| `internet` (default) | Anyone with credentials (`0.0.0.0/0`) | Development when clients have no fixed IP |
| `vpc` | Resources in your stack's VPC + `whitelistedIps` | Production dedicated clusters (`M10+`) needing VPC isolation |
| `scoping-workloads-in-vpc` | Security groups of VPC workloads connected to any cluster in this project via `connectTo` + `whitelistedIps` | Strictest isolation for dedicated clusters (`M10+`) |
| `whitelisted-ips-only` | Only listed IP addresses/CIDRs | Admin-only access from known IPs |

`whitelistedIps` adds extra IP addresses or CIDR ranges (for example, your office IP). It has no effect in `internet` mode, adds access outside the VPC in `vpc` and `scoping-workloads-in-vpc` modes, and is the sole allowlist in `whitelisted-ips-only` mode.

For a Lambda function to use the VPC connection, set `joinDefaultVpc: true`.

## Sharding

Set `numShards` greater than `1` (default `1`) to enable sharded mode for horizontal write scaling. Sharding requires `M30` or higher. On `M10` and `M20`, omit `numShards` entirely. Stacktape rejects even `numShards: 1` on these tiers.


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M30',
    numShards: 3
  });

  return {
    resources: { mainDb }
  };
});
```


The `numShards` property defaults to 1 (no sharding). In this example, the cluster distributes data across 3 shards.

Most applications do not need sharding. Consider it only when one replica set cannot keep up with write throughput or storage limits, because sharding requires choosing a shard key and can cause scatter-gather queries.

## BI Connector

Set `biConnector.enabled: true` on a dedicated tier (`M10+`) when BI or reporting tools need SQL access to MongoDB data. `readPreference` chooses which nodes serve BI queries (`'primary'`, `'secondary'`, or `'analytics'`). Setting `readPreference: 'analytics'` requires `replication.numAnalyticsNodes >= 1` or validation fails.


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const analyticsDb = new MongoDbAtlasCluster({
    clusterTier: 'M30',
    biConnector: {
      enabled: true,
      readPreference: 'analytics'
    },
    replication: {
      numAnalyticsNodes: 1
    }
  });

  return {
    resources: { analyticsDb }
  };
});
```


> **Warning:** The BI Connector is CPU-intensive and may degrade performance on M10 and M20 clusters. Consider a higher tier or configure analytics nodes via `replication.numAnalyticsNodes` and set `readPreference: 'analytics'` to offload BI queries.


Most teams skip this feature unless they have BI tooling that requires SQL access. If your analytics needs are served by MongoDB's aggregation framework or by exporting data to a data warehouse, you don't need the BI Connector.

## Referenceable parameters

Use [`$ResourceParam()`](/configuration/referenceable-parameters) to reference MongoDB Atlas cluster parameters in your configuration. For example, `$ResourceParam('mainDb', 'connectionString')` resolves to the cluster's connection URI at deploy time.


## Referenceable Parameters: `mongo-db-atlas-cluster`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `connectionString` | Connection string (URL) that allows connecting to the cluster. | `$ResourceParam("<<resource-name>>", "connectionString")` |


## API Reference


### Definition: `MongoDbAtlasClusterProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/mongo-db-atlas-cluster` with definition name `MongoDbAtlasClusterProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `clusterTier` | yes | `string: "M10" \| "M100" \| "M140" \| "M2" \| "M20" \| "M200" \| "M200 Low-CPU (R200)" \| "M200_NVME" \| "M30" \| "M300" \| "M300 Low-CPU (R300)" \| "M40" \| "M40 Low-CPU (R40)" \| "M400" \| "M400 Low-CPU (R400)" \| "M400_NVME" \| "M40_NVME" \| "M5" \| "M50" \| "M50 Low-CPU (R50)" \| "M50_NVME" \| "M60" \| "M60 Low-CPU (R60)" \| "M60_NVME" \| "M700" \| "M700 Low-CPU (R700)" \| "M80" \| "M80 Low-CPU (R80)" \| "M80_NVME"` | - |
| `adminUserCredentials` | no | `MongoDbAdminUserCredentials` | - |
| `autoScaling` | no | `MongoDbAutoScaling` | - |
| `biConnector` | no | `MongoDbBiConnector` | - |
| `diskSizeGB` | no | `number` | - |
| `enableBackups` | no | `boolean` | - |
| `enablePointInTimeRecovery` | no | `boolean` | - |
| `numShards` | no | `number` | `1` |
| `replication` | no | `MongoDbReplication` | - |
| `version` | no | `string: "5.0" \| "6.0" \| "7.0"` | `7.0` |


## FAQ

### What MongoDB versions does Stacktape support?

Stacktape accepts `5.0`, `6.0`, and `7.0` and defaults to `7.0`. Atlas determines which versions you can deploy.

### What's the difference between shared and dedicated MongoDB Atlas tiers?

Atlas no longer creates `M2` or `M5` shared clusters. Use a dedicated tier starting at `M10` for a new Stacktape deployment. Dedicated tiers support auto-scaling, custom disk sizing, and configurable backups. Sharding starts at `M30`.

### When should I use MongoDB Atlas vs a relational database?

Use MongoDB Atlas when your data has variable schemas, deeply nested structures, or when your model evolves frequently without formal migrations. Use a [relational database](/resources/databases/relational-database) when your data has strong relationships relying on joins and foreign keys, you need multi-table ACID transactions, or when SQL is a requirement. For most CRUD APIs with a stable schema, a relational database is simpler to reason about and has lower setup overhead.

### How does my application connect to the MongoDB Atlas cluster?

Add the cluster's resource name to your workload's [`connectTo`](/configuration/connecting-resources) list. Stacktape injects the `STP_[RESOURCE_NAME]_CONNECTION_STRING` environment variable with the MongoDB connection URI. Use a driver that supports `MONGODB-AWS` and enable it as shown in [Connecting to other resources](#connecting-to-other-resources).

### How do I back up my MongoDB Atlas cluster?

Set `enableBackups: true` for snapshots. To restore to a specific time within your Atlas recovery window, also set `enablePointInTimeRecovery: true`.

### Can I connect to my cluster from my local machine?

Set `adminUserCredentials` with a username and password to create an admin user for direct access. Local access also depends on `providerConfig.mongoDbAtlas.accessibility`: in `vpc` or `scoping-workloads-in-vpc` mode, tunnel through a [bastion host](/resources/security/bastion-host) (supported in [scripts with bastion tunneling](/configuration/hooks-and-scripts)). Workloads using `connectTo` do not need admin credentials.

### Why does my MongoDB Atlas cluster fail to deploy without provider configuration?

Stacktape needs Atlas API credentials and an organization ID. If you haven’t stored default credentials in Parameter Store, set `publicKey`, `privateKey`, and `organizationId` under `providerConfig.mongoDbAtlas`. Reference the private key with [`$Secret()`](/configuration/secrets).
