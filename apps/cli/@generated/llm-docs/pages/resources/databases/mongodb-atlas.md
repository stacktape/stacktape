# MongoDB Atlas

A `MongoDbAtlasCluster` provisions and manages a MongoDB Atlas document database alongside your AWS resources. Use it for flexible or evolving schemas such as CMS content, user profiles, or product catalogs. [Dedicated clusters](https://www.mongodb.com/docs/atlas/billing/atlas-flex-costs/) start at ~$60/month.

## When to use

- **Content management:** articles and metadata whose fields vary by type.
- **User profiles and product catalogs:** nested attributes that differ per user or category.
- **Event logs and rapid prototyping:** varied payloads or fast-changing schemas without formal migrations.

Dedicated tiers (`M10+`) support VPC peering, auto-scaling, configurable backups, and custom replication; sharding requires `M30+`.

## When NOT to use

| Need | Use instead |
|---|---|
| Joins, foreign keys, SQL, or strict schemas | [Relational database](/resources/databases/relational-database) |
| Key-value lookups with pay-per-request billing | [DynamoDB](/resources/databases/dynamodb) |
| Avoiding third-party API credentials | AWS-native RDS or DynamoDB |

## Basic example

A minimal dedicated `M10` cluster (requires connecting MongoDB Atlas credentials first; see [Provider configuration](#provider-configuration)):


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M10',
    version: '7.0'
  });

  return {
    resources: {
      mainDb
    }
  };
});
```


Pick a dedicated `clusterTier` from `M10` through `M700`. `version` defaults to `7.0`; check [Atlas version availability](https://www.mongodb.com/docs/atlas/atlas-versions/) before choosing an older version.

## Provider configuration

Connect MongoDB Atlas once per AWS account in the Console so every stack in that account can deploy clusters without credentials in config:

1. Open **Third-party providers** (under **Configuration** in the Console sidebar) and pick your AWS account.
2. Click **Connect** next to **MongoDB Atlas**.
3. Enter your **Organization ID**, **Public key**, and **Private key** (from MongoDB Atlas under Organization Settings > API Keys) and click **Connect**.

Stacktape stores the credentials encrypted in AWS Systems Manager Parameter Store (Owners and Admins can view, update, or disconnect them).

To override credentials per config instead, set `publicKey`, `privateKey` (via [`$Secret()`](/configuration/secrets)), and `organizationId` under `providerConfig.mongoDbAtlas`. Never commit Atlas private keys in plain text.

Stacktape creates one Atlas project per stack, and [network access](#networking) applies to every cluster in that project.

## Connecting to other resources

Add the cluster to a workload's [`connectTo`](/configuration/connecting-resources) list to create an Atlas database user for the workload's IAM role and inject `STP_[RESOURCE_NAME]_CONNECTION_STRING`.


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
    resources: {
      mainDb,
      api
    }
  };
});
```


Configure your driver for [AWS IAM authentication](https://www.mongodb.com/docs/drivers/node/current/security/authentication/aws-iam/):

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

Workloads using `connectTo` authenticate via IAM and do not need `adminUserCredentials`. Set `adminUserCredentials` only when you want an `atlasAdmin` / `readWriteAnyDatabase` user for local admin tools (also requires `accessibility` rules that allow your IP).

Create the password secret on the **Secrets** page in the Console (**New secret**) or with [`stacktape secret set`](/cli/secret-set), then reference it with `$Secret()`:


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M10',
    adminUserCredentials: {
      userName: 'admin',
      password: $Secret('mongo-admin-password')
    }
  });

  return {
    resources: {
      mainDb
    }
  };
});
```


MongoDB Atlas clusters also work as tunnel targets in [scripts with bastion tunneling](/configuration/hooks-and-scripts).

## Cluster tiers

Atlas [retired the `M2`/`M5` shared tiers](https://www.mongodb.com/docs/atlas/flex-migration/) and no longer creates them (Stacktape has no Flex tier). Use a dedicated tier (`M10+`) for new clusters; higher tiers (`M40+`) also offer Low-CPU (such as `'M40 Low-CPU (R40)'`) and NVMe variants.


## Feature Comparison

| Feature | Shared (M2/M5) | Dedicated (M10+) |
| --- | --- | --- |
| Available for new clusters | no | yes |
| Custom disk size | no | yes |
| Auto-scaling | no | yes |
| Configurable backups | no | yes |
| Point-in-time recovery | no | yes |
| Sharding | no | M30+ |


## Scaling

On dedicated clusters, set `autoScaling.minClusterTier` and `maxClusterTier` to let Atlas resize compute within a cost ceiling (if you set one bound, the other defaults to `clusterTier`; `M400`/`M700` require a specific variant from the [API Reference](#api-reference)).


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
    resources: {
      mainDb
    }
  };
});
```


- **Disk scaling:** enabled by default on `M10+` (expands at 90% usage and never shrinks). Set `disableDiskScaling: true` to keep storage fixed, and `diskSizeGB` to set initial storage.
- **`disableScaleDown: true`:** allows scale-up only without scaling back down during quiet periods.

## Replication

Dedicated clusters default to 3 electable nodes, which covers most production workloads. Customize with `replication`:

- **`numElectableNodes`:** `3`, `5`, or `7` (default `3`).
- **`numReadOnlyNodes`:** scales read throughput without voting in elections.
- **`numAnalyticsNodes`:** isolates heavy reporting and aggregations from production traffic.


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
    resources: {
      mainDb
    }
  };
});
```


## Backups

Set `enableBackups: true` for Atlas snapshots on dedicated clusters, and add `enablePointInTimeRecovery: true` for continuous second-level recovery (Stacktape rejects PITR unless `enableBackups` is also `true`).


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
    resources: {
      mainDb
    }
  };
});
```


## Networking

Set `providerConfig.mongoDbAtlas.accessibility` at the stack level; all Atlas clusters in the stack share this mode.

| Mode | Who can connect | Use case |
|---|---|---|
| `internet` (default) | Anyone with credentials (`0.0.0.0/0`) | Dev without fixed IPs |
| `vpc` | Stack VPC resources + `whitelistedIps` | Production dedicated clusters (`M10+`) |
| `scoping-workloads-in-vpc` | Only VPC workloads connected via `connectTo` + `whitelistedIps` | Strictest isolation (`M10+`) |
| `whitelisted-ips-only` | Only listed IPs/CIDRs | Known IP allowlist |

`whitelistedIps` adds extra IPs/CIDRs in VPC modes and is ignored in `internet` mode. Lambda functions reaching a VPC-peered cluster must set `joinDefaultVpc: true`.

The cluster runs in Atlas's network, not in your AWS account. In both VPC modes, Stacktape peers that network with the stack's VPC, and Atlas checks who connects:


> Picture: In scoping-workloads-in-vpc mode, the web service api in your stack's VPC lists mainDb in connectTo and reaches the Atlas cluster through VPC peering. The worker service reports does not list it and is refused. Your office reaches the cluster over the internet because its IP address is in whitelistedIps.


## Sharding

Set `numShards` above `1` (requires `M30+`) only when a single replica set cannot keep up with writes or storage. Omit `numShards` completely on `M10` and `M20` (Stacktape rejects even `numShards: 1` on those tiers).


Example (TypeScript):

```typescript
import { defineConfig, MongoDbAtlasCluster } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new MongoDbAtlasCluster({
    clusterTier: 'M30',
    numShards: 3
  });

  return {
    resources: {
      mainDb
    }
  };
});
```


## BI Connector

Set `biConnector.enabled: true` (`M10+`) only when BI tools need SQL access to MongoDB. `readPreference` selects `'primary'`, `'secondary'`, or `'analytics'` (`'analytics'` requires `replication.numAnalyticsNodes >= 1`). BI Connector is CPU-intensive and can degrade performance on `M10`/`M20` clusters unless offloaded to analytics nodes.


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
    resources: {
      analyticsDb
    }
  };
});
```


## Referenceable parameters

Use `mainDb.connectionString` to [reference the connection string](/configuration/referenceable-parameters) in `stacktape.ts`.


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

Stacktape accepts `5.0`, `6.0`, and `7.0` (default `7.0`). Atlas controls which versions are available for new clusters.

### What's the difference between shared and dedicated MongoDB Atlas tiers?

Atlas retired `M2`/`M5` shared tiers and no longer creates them. Use a dedicated tier (`M10+`) for new clusters; dedicated tiers include VPC peering, auto-scaling, and configurable backups, with sharding starting at `M30`.

### Can I connect to my cluster from my local machine?

Yes. Configure `adminUserCredentials` for a username/password login, then allow your IP (in `vpc` or `scoping-workloads-in-vpc` mode, add it to `whitelistedIps`).

### Why does my MongoDB Atlas cluster fail to deploy without provider configuration?

Stacktape needs your Atlas Organization ID and API keys. Connect MongoDB Atlas under **Third-party providers** in the Console (or set `providerConfig.mongoDbAtlas` in your config with `$Secret()`).
