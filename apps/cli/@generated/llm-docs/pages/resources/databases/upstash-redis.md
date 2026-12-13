# Upstash Redis

`upstash-redis` provisions a serverless Redis database managed by Upstash as part of your stack. You can connect over HTTPS (REST API) or the standard Redis protocol without setting up a VPC. On the [pay-as-you-go plan](https://upstash.com/pricing/redis), you pay per command and for stored data.

## When to use

Use Upstash Redis for caching, sessions, or rate limiting in bursty or low-volume serverless apps:

- Your compute is mostly [Lambda functions](/resources/compute/lambda-function): the HTTPS REST API avoids TCP connection-pooling issues across ephemeral invocations.
- Traffic is uneven or low: on the pay-as-you-go plan, you pay per command instead of paying hourly for an idle [Redis](/resources/databases/redis) cluster.
- You want minimal config: `UpstashRedisProps` exposes only `enableEviction` (default `false`). Upstash handles sizing, patching, and replication.
- You don't want to place Lambda functions in a VPC just to reach Redis.

## When NOT to use

Prefer AWS ElastiCache ([Redis](/resources/databases/redis)) when:

- You need low latency over a direct connection inside your VPC.
- You run containers ([web services](/resources/compute/web-service), [worker services](/resources/compute/worker-service)) at sustained high request rates where per-request pricing costs more than an hourly node.
- You rely on Redis commands that Upstash doesn't support (check Upstash's command compatibility docs first).

| Criteria | Upstash Redis | Redis (ElastiCache) |
|---|---|---|
| Pricing model | Per command plus storage on pay-as-you-go | Per-hour per-node |
| Connection model | HTTPS REST API or standard Redis protocol | Standard Redis protocol (TCP) |
| VPC required | No | Yes |
| Stacktape configuration surface | Only `enableEviction` | Instance sizing, patching, failover config |
| Best for | Serverless / bursty workloads | High-throughput container workloads |

## Provider configuration

Set `providerConfig.upstash` once per stack with your Upstash `accountEmail` and `apiKey` (created under Account > API Keys in the Upstash console). All `upstash-redis` resources in the stack share these credentials. If you omit the block, Stacktape looks for default Upstash credentials in AWS Systems Manager Parameter Store in `eu-west-1`.

Store `apiKey` as a secret with [`stacktape secret set`](/cli/secret-set) and reference it via [`$Secret()`](/configuration/directives) instead of committing it to config.

## Basic example

`new UpstashRedis({})` uses the default `enableEviction: false`. This example supplies the provider credentials and connects a Lambda function with [`connectTo`](/configuration/connecting-resources).


Example (TypeScript):

```typescript
import {
  defineConfig,
  UpstashRedis,
  LambdaFunction,
  JsBundleLambdaPackaging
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
        apiKey: '$Secret(upstash-api-key)'
      }
    },
    resources: { cache, api }
  };
});
```


Adding `cache` to `connectTo` injects its connection environment variables into `api` (listed under [Connecting from workloads](#connecting-from-workloads)).

## Eviction

By default (`enableEviction: false`), Upstash rejects writes once the database reaches its size limit. With `enableEviction: true`, Upstash [prioritizes keys with a TTL](https://upstash.com/docs/redis/features/eviction) but can also evict other keys if it still needs space.


Example (TypeScript):

```typescript
import { defineConfig, UpstashRedis } from 'stacktape';
export default defineConfig(() => {
  const cache = new UpstashRedis({
    enableEviction: true
  });

  return {
    providerConfig: {
      upstash: {
        accountEmail: 'you@company.com',
        apiKey: '$Secret(upstash-api-key)'
      }
    },
    resources: { cache }
  };
});
```


- **Enable eviction** for caches and rate-limit counters where losing entries is acceptable, and set TTLs on entries so Upstash knows what to remove first.
- **Leave it off (default)** for queues, locks, or persistent sessions where silently dropping a key would break the app.

## Connecting from workloads

List the Upstash Redis resource in [`connectTo`](/configuration/connecting-resources) on any workload that supports it, such as [Lambda functions](/resources/compute/lambda-function), [web services](/resources/compute/web-service), [worker services](/resources/compute/worker-service), or [multi-container workloads](/resources/compute/multi-container-workload).

For a resource named `cache`, Stacktape injects:

| Environment variable | Description |
|---|---|
| `STP_CACHE_HOST` | Redis host endpoint |
| `STP_CACHE_PORT` | Redis port |
| `STP_CACHE_PASSWORD` | Database password |
| `STP_CACHE_REST_TOKEN` | Read-write token for the Upstash REST API |
| `STP_CACHE_READ_ONLY_REST_TOKEN` | Read-only token for the Upstash REST API |
| `STP_CACHE_REST_URL` | URL for the Upstash REST API |
| `STP_CACHE_REDIS_URL` | TLS Redis connection URL (`rediss://...`) |

Names follow `STP_<RESOURCE_NAME>_<PARAM>` in `SCREAMING_SNAKE_CASE` (for example, `sessionStore` gives you `STP_SESSION_STORE_HOST` and `STP_SESSION_STORE_REST_URL`).

### Using the REST API

The REST API runs Redis commands over HTTPS without requiring a persistent Redis connection. Prefer it in [Lambda functions](/resources/compute/lambda-function), where traditional TCP clients can exhaust connection limits under high concurrency.

You can call the REST API directly with `fetch()`:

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

The `@upstash/redis` npm package wraps the REST API with a Redis-like TypeScript interface:

```typescript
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

Upstash Redis also supports the standard Redis protocol. Use the `STP_CACHE_REDIS_URL` environment variable with any Redis client library like `ioredis`:

```typescript
import { Redis } from 'ioredis';

const redis = new Redis(process.env.STP_CACHE_REDIS_URL!);

export const handler = async () => {
  await redis.set('key', 'value');
  const result = await redis.get('key');
  return { statusCode: 200, body: JSON.stringify({ result }) };
};
```

For Lambda functions, prefer the REST API or `@upstash/redis` over `ioredis` to avoid holding TCP connections open across concurrent invocations.

## Referenceable parameters

Use [`$ResourceParam()`](/configuration/referenceable-parameters) to pass Upstash Redis values to other parts of your config or to resources that don't support `connectTo`.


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

Use Upstash Redis for bursty or low-volume serverless workloads (especially [Lambda functions](/resources/compute/lambda-function)) where pay-per-request pricing and zero VPC setup matter. Use [Redis](/resources/databases/redis) (ElastiCache) for container workloads with sustained high throughput or when you need direct in-VPC latency.

### What does Upstash Redis cost?

On the pay-as-you-go plan, you pay per command. Storage charges can continue even when the database is idle. See [Upstash pricing](https://upstash.com/pricing/redis) for rates and plan limits.

### How do I connect to Upstash Redis from a Lambda function?

Add the resource to the function's [`connectTo`](/configuration/connecting-resources) list. Stacktape injects `STP_<RESOURCE_NAME>_REST_URL` and `STP_<RESOURCE_NAME>_REST_TOKEN`, which work directly with `@upstash/redis` or `fetch()`.

### Does Upstash Redis run inside my VPC?

No. Upstash runs outside your AWS VPC, so Lambda functions can reach it without setting `joinDefaultVpc: true`.

### Should I use the REST API or the Redis protocol?

Use the REST API (`@upstash/redis` or `fetch()`) in Lambda functions to avoid TCP connection limits under concurrency. In long-lived containers, either works, and `ioredis` with `STP_<NAME>_REDIS_URL` fits existing Redis codebases.

### Why does my deploy fail without providerConfig.upstash?

If you omit [`providerConfig.upstash`](#provider-configuration) and there are no default Upstash credentials in Parameter Store, Stacktape can't provision the database. Set `accountEmail` and `apiKey` once for the stack. Reference the API key with `$Secret()`.
