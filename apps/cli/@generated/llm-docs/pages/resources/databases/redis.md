# Redis

A `Redis` (`redis`) resource deploys a managed, Redis-compatible in-memory store on AWS ElastiCache inside your stack's VPC (no public endpoint, TLS always on). Choose Valkey or Redis OSS with `engine`. Both speak the Redis protocol.

## When to use

- **Application caching:** cache query results or API responses to cut latency and database load.
- **Session storage:** store expiring user sessions shared across containers or Lambda functions.
- **Rate limiting and counters:** atomic increments with key expiration.
- **Queues, pub/sub, and rich data structures:** lists, sets, sorted sets, hashes, and streams.

## When NOT to use

- **Primary persistent database:** Redis is an in-memory store, not a system of record. Use a [relational database](/resources/databases/relational-database) or [DynamoDB](/resources/databases/dynamodb).
- **Direct access outside AWS without a VPC:** ElastiCache has no public endpoint. Use [Upstash Redis](/resources/databases/upstash-redis) for internet/HTTPS access.

## Choose an engine

`engine` has no default because it changes billing, scaling, and multi-key command behavior.

| | `valkey-serverless` | `valkey` | `redis` |
|---|---|---|---|
| How it runs | Serverless, auto-scales | Fixed-size nodes | Fixed-size Redis OSS nodes |
| Billing | Per GB stored + per request | Per node-hour | Per node-hour (25% more than Valkey) |
| Smallest cost (`us-east-1`) | ~$6/month idle (100 MB min) | ~$9.40/month (`cache.t4g.micro`) | ~$11.70/month (`cache.t4g.micro`) |
| High availability | Built in, across AZs | Add replicas + automatic failover | Add replicas + automatic failover |
| Creation time | ~2 minutes | ~5 minutes | ~5 minutes |
| Multi-key commands | Keys must share a hash slot | Same slot if sharded | Same slot if sharded |
| Use for | New caches with small/spiky data | Larger datasets or unsharded multi-key commands | Existing caches only |

Store `defaultUserPassword` on the **Secrets** page in the Console (**New secret**) or with [`stacktape secret set`](/cli/secret-set), then reference it with `$Secret()`.

### Valkey Serverless


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyServerlessEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine()
  });

  return {
    resources: {
      cache
    }
  };
});
```


No instances to size. Stores up to 5,000 GB, billed by stored data (100 MB minimum, ~$61/GB-month) plus ElastiCache Processing Units (1 ECPU per `GET`/`SET` up to 1 KB). Above ~150 MB of data, a small `valkey` node costs less.


- **Cluster mode required:** AWS [requires a cluster-capable client](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/WhatIs.deployment.html). Multi-key commands (`MGET`, `MSET`, transactions, Lua scripts) fail with `CROSSSLOT` unless keys share a hash tag (for example, `{user:42}:cart` and `{user:42}:profile`, or `prefix: '{bull}'` for BullMQ). Keyspace notifications are not supported.
- **Ports:** `6379` for reads/writes; `6380` (`reader*` parameters) for lower-latency eventually consistent reads with `READONLY`.
- **Cost caps:** `maxDataGb` evicts LRU keys **that have a TTL** at the limit (if no keys have TTLs, writes fail OOM); `maxEcpuPerSecond` (min 1,000) throttles excess requests.


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyServerlessEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine({
      maxDataGb: 2,
      maxEcpuPerSecond: 5000
    })
  });

  return {
    resources: {
      cache
    }
  };
});
```


### Node-based Valkey


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyEngine({ instanceSize: 'cache.t4g.micro' })
  });

  return {
    resources: {
      cache
    }
  };
});
```


Creates a single node on the latest Valkey version with CloudWatch slow-query logging enabled. With sharding off, multi-key commands work across any keys.

### Redis OSS (existing caches)

AWS publishes no Redis OSS versions after 7.1, so use Valkey for new caches. Use `RedisOssEngine` with the current version of an existing cache.


Example (TypeScript):

```typescript
import { defineConfig, Redis, RedisOssEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new RedisOssEngine({ instanceSize: 'cache.t4g.micro', version: '6.2' })
  });

  return {
    resources: {
      cache
    }
  };
});
```


To migrate in place, replace `RedisOssEngine` with `ValkeyEngine` and omit the Redis OSS version. The switch takes about 20 minutes on a single `cache.t4g.micro` and cannot be reversed. The endpoint and data stay the same, but writes pause briefly.

### Changing engines later

| Change | Result |
|---|---|
| `redis` → `valkey` | In place; brief write pause; irreversible |
| `valkey` → `redis` | Not supported |
| Serverless ↔ node-based | Not allowed (would replace the cache with no data); create a new resource, switch apps, then remove the old one |
| Version upgrade / downgrade | Upgrade in place; downgrade not supported |

## Versions

Without an explicit `version` on the engine, new caches get the latest version and existing caches stay on theirs (Stacktape never auto-upgrades).

- `valkey-serverless`: `9`, `8`, `7`
- `valkey`: `9.1`, `9.0`, `8.2`, `8.1`, `8.0`, `7.2`
- `redis`: `7.1`, `7.0`, `6.2`, `6.0` (required)

## Instance sizing

For `valkey` and `redis`, the engine's `instanceSize` sets memory, CPU, and cost for every node (primary and replicas) and can be resized without data loss. Prefer Graviton (`g`) instances for better price-performance.

| Instance | Family | Memory | Approx. Valkey cost | Best for |
|---|---|---|---|---|
| `cache.t4g.micro` | Burstable (`t`) | 0.5 GB | ~$0.013/hr | Dev/test, low traffic |
| `cache.t4g.small` | Burstable (`t`) | 1.37 GB | ~$0.026/hr | Small production, sessions |
| `cache.m7g.large` | General purpose (`m`) | 6.38 GB | ~$0.12/hr | Steady production workloads |
| `cache.r7g.large` | Memory-optimized (`r`) | 13.07 GB | ~$0.16/hr | Large datasets, heavy caching |

## High availability (node-based)

Serverless caches replicate across AZs automatically; node-based caches start as a single primary node.

### Read replicas and automatic failover

Set `numReplicaNodes` for read replicas and `enableAutomaticFailover: true` to promote a replica if the primary fails. Each replica matches the primary's instance size (two replicas triple cost), and failover causes a brief disconnect so clients should reconnect.


> **Warning:** Deploy replicas first, then enable `enableAutomaticFailover` in a separate deployment.


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyEngine({
      instanceSize: 'cache.m7g.large',
      numReplicaNodes: 2,
      enableAutomaticFailover: true
    })
  });

  return {
    resources: {
      cache
    }
  };
});
```


### Sharding

`enableSharding: true` splits keys across `numShards` shards (requires `numReplicaNodes >= 1`, a cluster-capable client, and must be set at creation). Most teams do not need sharding; add replicas for reads or use `valkey-serverless`.


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyEngine({
      instanceSize: 'cache.r7g.large',
      enableSharding: true,
      numShards: 3,
      numReplicaNodes: 1
    })
  });

  return {
    resources: {
      cache
    }
  };
});
```


## Networking

Caches run inside your VPC with no public IPs:

- **`vpc` (default):** reachable from containers, batch jobs, and Lambda functions with `joinDefaultVpc: true`.
- **`scoping-workloads-in-vpc`:** reachable only from workloads that list this cache in `connectTo`.


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyServerlessEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine(),
    accessibility: {
      accessibilityMode: 'scoping-workloads-in-vpc'
    }
  });

  return {
    resources: {
      cache
    }
  };
});
```


To connect from your laptop, open the cache in the Console and click **Connect** (switch to **From your laptop** or **Run one query** for exact tunnel and query commands). You need a [bastion host](/resources/security/bastion-host) in the stack to use [`stacktape bastion tunnel`](/cli/bastion-tunnel) or [`stacktape query redis`](/cli/query-redis).


## Connecting from workloads

Add the cache to [`connectTo`](/configuration/connecting-resources) to open security groups (in `scoping-workloads-in-vpc` mode) and inject `STP_CACHE_HOST`, `STP_CACHE_PORT`, and `STP_CACHE_CONNECTION_STRING` (or set a custom variable like `REDIS_URL: cache.connectionString`). Lambda functions must also set `joinDefaultVpc: true`; containers and batch jobs are already in the VPC.


Example (TypeScript):

```typescript
import {
  defineConfig,
  Redis,
  ValkeyServerlessEngine,
  LambdaFunction,
  JsBundleLambdaPackaging,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine()
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    joinDefaultVpc: true,
    connectTo: [cache],
    environment: { REDIS_URL: cache.connectionString }
  });

  return {
    resources: {
      cache,
      api
    }
  };
});
```


### Example handler

```typescript
import { createClient } from 'redis';

const client = createClient({ url: process.env.REDIS_URL });
await client.connect();

export const handler = async () => {
  await client.set('key', 'value');
  const result = await client.get('key');
  return { statusCode: 200, body: JSON.stringify({ result }) };
};
```

The connection string uses `rediss://` (TLS) with the `default` user, so your client must support TLS.

## Backups

Set `automatedBackupRetentionDays` (default `0`, disabled; max `35` for serverless) to keep daily snapshots.


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyServerlessEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine(),
    automatedBackupRetentionDays: 7
  });

  return {
    resources: {
      cache
    }
  };
});
```


## Logging (node-based)

Track cache health, memory, and evictions on the resource's **Metrics** tab in the Console (or with [`stacktape metrics`](/cli/metrics)).

Node-based caches also send slow-query logs to CloudWatch (30-day default retention); view them with [`stacktape logs`](/cli/logs) and customize via `logging` on the engine (`format`, `retentionDays`, `disabled`, [log forwarding](/observability/log-forwarding)). Serverless caches have no slow-query log.

## Dev mode

During [`stacktape dev`](/local-development/dev-mode-overview), the cache runs locally in Docker (Valkey for `valkey`/`valkey-serverless`, Redis for `redis`). `valkey-serverless` runs locally in cluster mode so `CROSSSLOT` errors surface before deploy; keyspace notifications still work locally, so set `dev.remote: true` to test against the deployed cache.


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyServerlessEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine(),
    dev: {
      remote: true
    }
  });

  return {
    resources: {
      cache
    }
  };
});
```


## Migrating from `redis-cluster`

Stacktape v4 renamed `redis-cluster` to `redis`. To keep the same endpoint and data, keep the resource name and password, move `instanceSize` to `RedisOssEngine`, and set `version` to the running Redis OSS version. If you omitted `engineVersion` in v3, use `6.2`. You can switch to `ValkeyEngine` in a separate deploy.

For example, a v3 cache named `cache` with `instanceSize: cache.t4g.micro` and no `engineVersion` becomes the following v4 config.


Example (TypeScript):

```typescript
import { defineConfig, Redis, RedisOssEngine, $Secret } from 'stacktape';

export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new RedisOssEngine({
      instanceSize: 'cache.t4g.micro',
      version: '6.2'
    })
  });

  return {
    resources: {
      cache
    }
  };
});
```


## Referenceable parameters


## Referenceable Parameters: `redis`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `host` | In case of NON-sharded cluster(default), this is a hostname of the primary instance that can be used for both reads and writes. In case of sharded cluster, this is cluster's configuration endpoint that can be used for all operations. | `$ResourceParam("<<resource-name>>", "host")` |
| `readerHost` | Hostname (address) that can be used for reads only. (only available for NON-sharded clusters). If you use multiple replicas, it is advised to use readerHost for read operations to offload the primary host. ReaderHost automatically balances requests between available read replicas. | `$ResourceParam("<<resource-name>>", "readerHost")` |
| `port` | Port of the cluster. | `$ResourceParam("<<resource-name>>", "port")` |
| `sharding` | Indicates whether cluster is sharded. Available values: `enabled` or `disabled`. | `$ResourceParam("<<resource-name>>", "sharding")` |


## API Reference


### Definition: `RedisProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/redis` with definition name `RedisProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `defaultUserPassword` | yes | `string` | - |
| `engine` | yes | `valkey-serverless \| valkey \| redis` | - |
| `accessibility` | no | `RedisAccessibility` | - |
| `automatedBackupRetentionDays` | no | `number` | `0` |
| `dev` | no | `DevModeConfig` | - |


## FAQ

### Which engine should I choose?

Use `valkey-serverless` for new caches with small or spiky data (under ~150 MB) when multi-key commands can use hash tags. Use node-based `valkey` for larger datasets, predictable hourly pricing, or libraries that run unsharded multi-key commands.

### Can I connect to the cache from my local machine?

Deploy a [bastion host](/resources/security/bastion-host), then open the cache in the Console and click **Connect** (or run [`stacktape bastion tunnel`](/cli/bastion-tunnel) / [`stacktape query redis`](/cli/query-redis)). During [dev mode](/local-development/dev-mode-overview), the cache runs locally in Docker.

### Why can't my Lambda function reach the cache?

The cache runs inside your VPC, so the Lambda must set `joinDefaultVpc: true` or connections time out. With `valkey-serverless`, Stacktape automatically opens both ports `6379` and `6380` on the security group.
