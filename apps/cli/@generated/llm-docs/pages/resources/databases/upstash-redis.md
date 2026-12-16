# Upstash Redis

`upstash-redis` provisions a serverless Redis database managed by Upstash as part of your stack. Workloads connect over HTTPS (REST API) or the standard Redis protocol without a VPC, and the [pay-as-you-go plan](https://upstash.com/pricing/redis) bills per command and stored data.

## When to use

- **Lambda-heavy apps**: the HTTPS REST API avoids TCP connection-pooling issues across ephemeral [Lambda invocations](/resources/compute/lambda-function), with no VPC setup.
- **Bursty or low traffic**: pay per command instead of paying hourly for an idle [Redis](/resources/databases/redis) cluster.
- **Minimal config**: `UpstashRedisProps` exposes only `enableEviction` (default `false`); Upstash manages sizing, patching, and replication.

## When NOT to use

Prefer AWS ElastiCache ([Redis](/resources/databases/redis)) when you need single-digit-millisecond in-VPC latency, run always-on containers ([web services](/resources/compute/web-service), [worker services](/resources/compute/worker-service)) at sustained high request volume where per-command pricing costs more than an hourly node, or need Redis commands Upstash doesn't support.

| Criteria | Upstash Redis | Redis (ElastiCache) |
|---|---|---|
| Pricing model | Per command + storage (pay-as-you-go) | Per-hour per-node |
| Connection model | HTTPS REST API or Redis protocol (TLS) | Redis protocol (TCP) |
| VPC required | No | Yes |
| Stacktape config | Only `enableEviction` | Instance sizing, patching, failover |
| Best for | Serverless / bursty workloads | High-throughput container workloads |

The smallest ElastiCache node costs as much as about 5 million Upstash commands:


## Provider configuration

Connect Upstash once per AWS account in the Stacktape Console:

1. Open **Configuration → Third-party providers** and select your AWS account.
2. Click **Connect** on the **Upstash** row.
3. Enter your **Account email** and **API key** (from **Account > API Keys** in the Upstash console) and click **Connect**.

Stacktape stores the credentials encrypted in AWS Systems Manager Parameter Store in `eu-west-1`. Every stack deployed to that AWS account uses them automatically, so you can omit `providerConfig.upstash` from `stacktape.ts`.

To override credentials per stack (or configure them in code without the Console), add `providerConfig.upstash` to `stacktape.ts` with `apiKey` stored as a [secret](/configuration/secrets) (via **Configuration → Secrets → New secret** or [`stacktape secret set`](/cli/secret-set)) and referenced with `$Secret()`.

## Basic example

`new UpstashRedis({})` uses `enableEviction: false`. This example supplies per-stack credentials and wires a Lambda function with [`connectTo`](/configuration/connecting-resources):


Example (TypeScript):

```typescript
import {
  defineConfig,
  UpstashRedis,
  LambdaFunction,
  JsBundleLambdaPackaging,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const cache = new UpstashRedis({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [cache]
  });

  return {
    providerConfig: {
      upstash: {
        accountEmail: 'you@company.com',
        apiKey: $Secret('upstash-api-key')
      }
    },
    resources: {
      cache,
      api
    }
  };
});
```


If you connected Upstash in **Configuration → Third-party providers**, omit the `providerConfig` block.

## Eviction

By default (`enableEviction: false`), Upstash rejects writes once the database hits its size limit. With `enableEviction: true`, Upstash [prioritizes keys with a TTL](https://upstash.com/docs/redis/features/eviction) and evicts other keys if it still needs space.

- **Enable eviction** for caches and rate-limit counters (set TTLs so Upstash evicts expiring entries first).
- **Keep it off (default)** for queues, locks, or sessions where dropping a key breaks app behavior.


Example (TypeScript):

```typescript
import { defineConfig, UpstashRedis, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new UpstashRedis({
    enableEviction: true
  });

  return {
    providerConfig: {
      upstash: {
        accountEmail: 'you@company.com',
        apiKey: $Secret('upstash-api-key')
      }
    },
    resources: {
      cache
    }
  };
});
```


## Connecting from workloads

Add the resource to [`connectTo`](/configuration/connecting-resources) on any workload that supports it ([Lambda functions](/resources/compute/lambda-function), [web services](/resources/compute/web-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload)). For a resource named `cache`, Stacktape injects:

| Environment variable | Description |
|---|---|
| `STP_CACHE_HOST` | Redis host endpoint |
| `STP_CACHE_PORT` | Redis port |
| `STP_CACHE_PASSWORD` | Database password |
| `STP_CACHE_REST_TOKEN` | Read-write token for the Upstash REST API |
| `STP_CACHE_READ_ONLY_REST_TOKEN` | Read-only token for the Upstash REST API |
| `STP_CACHE_REST_URL` | URL for the Upstash REST API |
| `STP_CACHE_REDIS_URL` | TLS Redis connection URL (`rediss://...`) |

Names follow `STP_<RESOURCE_NAME>_<PARAM>` in `SCREAMING_SNAKE_CASE`.

### Using the REST API

Prefer the HTTPS REST API in [Lambda functions](/resources/compute/lambda-function) so concurrent invocations don't exhaust TCP connection limits.

With `fetch()`:

```typescript
export const handler = async () => {
  const restUrl = process.env.STP_CACHE_REST_URL;
  const restToken = process.env.STP_CACHE_REST_TOKEN;

  await fetch(`${restUrl}/set/greeting/hello`, {
    headers: { Authorization: `Bearer ${restToken}` }
  });

  const response = await fetch(`${restUrl}/get/greeting`, {
    headers: { Authorization: `Bearer ${restToken}` }
  });

  const data = await response.json();
  return { statusCode: 200, body: JSON.stringify(data) };
};
```

With `@upstash/redis`:

```typescript configExample="fragment"
import { Redis } from '@upstash/redis';

const redis = new Redis({
  url: process.env.STP_CACHE_REST_URL!,
  token: process.env.STP_CACHE_REST_TOKEN!
});

export const handler = async () => {
  await redis.set('greeting', 'hello');
  const value = await redis.get('greeting');
  return { statusCode: 200, body: JSON.stringify({ value }) };
};
```

### Using the Redis protocol

For long-lived containers or existing Redis clients like `ioredis`, connect with `STP_CACHE_REDIS_URL`:

```typescript configExample="fragment"
import { Redis } from 'ioredis';

const redis = new Redis(process.env.STP_CACHE_REDIS_URL!);

export const handler = async () => {
  await redis.set('key', 'value');
  const result = await redis.get('key');
  return { statusCode: 200, body: JSON.stringify({ result }) };
};
```

## Referenceable parameters

Use [resource parameters](/configuration/referenceable-parameters) such as `cache.restUrl` and `cache.redisUrl` elsewhere in `stacktape.ts`.


## Referenceable Parameters: `upstash-redis`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `host` | Hostname (address) of the Upstash Redis database. | `$ResourceParam("<<resource-name>>", "host")` |
| `port` | Port of the Upstash Redis database. | `$ResourceParam("<<resource-name>>", "port")` |
| `password` | Autogenerated password that can be used to authenticate towards the database. | `$ResourceParam("<<resource-name>>", "password")` |
| `restToken` | Rest token which can be used when reading/writing from/to the database using the REST API | `$ResourceParam("<<resource-name>>", "restToken")` |
| `readOnlyRestToken` | Rest token which can be used only for reading from the database using the REST API | `$ResourceParam("<<resource-name>>", "readOnlyRestToken")` |
| `restUrl` | Rest URL which can be used when communicating with the database using the REST API | `$ResourceParam("<<resource-name>>", "restUrl")` |
| `redisUrl` | Standard redis url (including password) which can be used for connecting using cli. | `$ResourceParam("<<resource-name>>", "redisUrl")` |


## API Reference


### Definition: `UpstashRedisProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/upstash-redis` with definition name `UpstashRedisProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `enableEviction` | no | `boolean` | `false` |


## FAQ

### When should I use Upstash Redis vs a Redis (ElastiCache)?

Use Upstash Redis for bursty or low-volume serverless workloads (especially Lambda) where pay-per-command pricing and zero VPC setup matter. Use [Redis](/resources/databases/redis) (ElastiCache) for high-throughput containers or direct in-VPC latency.

### Should I use the REST API or the Redis protocol?

Use the REST API (`@upstash/redis` or `fetch()`) in Lambda functions to avoid holding TCP connections across concurrent invocations. In long-lived containers, either works, and `ioredis` with `STP_<NAME>_REDIS_URL` fits existing Redis codebases.

### Why does my deploy fail without providerConfig.upstash?

Connect Upstash once in the Console under **Configuration → Third-party providers** (which stores encrypted credentials in SSM Parameter Store in `eu-west-1`), or set `providerConfig.upstash` with `accountEmail` and `apiKey: $Secret('upstash-api-key')` in `stacktape.ts`.
