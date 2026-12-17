# Cost Optimization Tips

Start in the Console before editing config:

1. Open **Costs → Savings → Suggestions** to review concrete savings opportunities Stacktape detects in nightly checks of your deployed stages (or run `stacktape cost --region <region>` locally).
2. Open **Costs → AWS spend** and each stage's **Costs** tab ([per-resource breakdown](/managing-costs/per-resource-breakdown)) to see which resources actually dominate your bill.
3. Set [budget alerts](/managing-costs/budgets) and [spend protection](/managing-costs/spend-protection) so spikes surface early.


Open a suggestion and click **How to apply** to get the config change and the deploy command for that stage:


## What each change saves

Start with what bills by the hour and nobody needs. The same change saves more on a larger resource:


## Choose the right compute model


## Feature Comparison

| Feature | Lambda function | Web service | Batch job |
| --- | --- | --- | --- |
| Pricing model | Per-invocation | Per-hour (24/7) | Per-job runtime |
| Best for traffic pattern | Bursty / low | Steady / high | Periodic tasks |


- **[Lambda functions](/resources/compute/lambda-function):** pay only for invocations and execution time, with $0 compute between requests. Avoid provisioned concurrency unless cold starts are unacceptable, because provisioned instances bill continuously.
- **Container services ([web](/resources/compute/web-service), [private](/resources/compute/private-service), [worker](/resources/compute/worker-service)):** run 24/7 and bill continuously for requested CPU and memory. For sporadic traffic, a Lambda function with an [HTTP trigger](/resources/triggers/http-triggers) is usually cheaper.
- **[Batch jobs](/resources/compute/batch-job):** pay only while finite tasks (data processing, video encoding, ML) run. Set `timeout` to cap stuck runs and `retryConfig.attempts` above `1` to retry failures or Spot interruptions.


## Stop non-production stages outside working hours

Enable [`stackConfig.sleep`](/managing-costs/sleeping-stages) on staging, dev, and preview stages to stop eligible Fargate services and databases outside working hours or when idle. Load balancers, NAT gateways, and database storage still bill while asleep.

## Use ARM/Graviton (`arm64`)

Lambda and Fargate default to `x86_64`, while AWS Graviton (`arm64`) costs roughly 20% less. Verify that your runtime, native packages, container images, and Lambda layers support `arm64`, then set:

- `architecture: 'arm64'` on [Lambda functions](/resources/compute/lambda-function).
- `resources.architecture: 'arm64'` on Fargate [web](/resources/compute/web-service), [private](/resources/compute/private-service), [worker](/resources/compute/worker-service), or [multi-container](/resources/compute/multi-container-workload) workloads (ignored when using EC2 `instanceTypes`).

## Use Spot instances

### Batch jobs

Setting `useSpotInstances: true` on a batch job cuts compute cost by up to 90%. AWS can reclaim a Spot instance with a `SIGTERM` and a 120-second shutdown window, so pair Spot with `retryConfig` and `timeout`, and skip it for strict-deadline or non-idempotent jobs (like charging cards):


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new BatchJob({
    container: {
      packaging: new DockerfilePackaging({
        buildContextPath: '.',
        dockerfilePath: './Dockerfile'
      })
    },
    resources: { cpu: 4, memory: 7680 },
    useSpotInstances: true,
    timeout: 3600,
    retryConfig: {
      attempts: 3,
      retryIntervalSeconds: 30,
      retryIntervalMultiplier: 2
    }
  });

  return {
    resources: {
      processor
    }
  };
});
```


- Requesting `7680` MB leaves room for OS overhead on an 8 GB instance (requesting `8192` MB can force a larger instance).
- `attempts: 3` allows three total runs (default `1`). Backoff multiplies `retryIntervalSeconds` (default `0`) by the failed attempt number and `retryIntervalMultiplier` (default `1`): 60 s before attempt 2, 120 s before attempt 3.

### Fargate services

Fargate services with rolling updates support [`resources.useSpotInstances`](/resources/compute/web-service#spot-instances). Use `true` on non-production stages to run entirely on Spot, or `{ onDemandInstances: 1 }` on any stage to keep one baseline task on-demand and scale extra tasks on Spot. If AWS runs out of Spot capacity, Spot tasks don't fall back to on-demand.

## Pick the right load balancer

On [web services](/resources/compute/web-service), `loadBalancing` directly affects fixed cost:

| Type | Cost | When to use |
|---|---|---|
| `http-api-gateway` (default) | ~$1 per million requests, $0 base fee | Low to moderate HTTP traffic |
| `application-load-balancer` | ~$29/month + usage | High volume (compare against API Gateway), [gradual deployments](/deployment-and-lifecycle/gradual-deployments), top-level [WAF](/resources/security/web-application-firewall), or WebSockets |
| `network-load-balancer` | Per-hour + usage | Raw TCP/TLS protocols (MQTT, game servers). No CDN, top-level WAF, or gradual deployments |

## Right-size Lambda memory

Lambda functions default to `memory: 1024` MB and `timeout: 20` seconds. Higher memory also allocates more CPU, so faster execution can offset the higher per-second rate (for example, quadrupling memory from 256 MB to 1,024 MB saves money if a 3-second invocation drops below 750 ms).

Profile realistic payloads across steps (`512`, `1024`, `2048` MB), compare `billed duration × memory`, and set `timeout` just above your maximum expected runtime so stuck invocations stop billing quickly.

## Right-size container resources

Check actual CPU and memory in **Observability → Metrics** in the Console (or [`stacktape metrics`](/cli/metrics)). If both stay below 30%, downsize the task. Container services default to `minInstances: 1` and `maxInstances: 1` (scaling at 80% CPU/memory once `maxInstances` is raised).

For variable traffic, keep a small baseline and scale horizontally with an explicit `maxInstances` cap:


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    },
    scaling: {
      minInstances: 1,
      maxInstances: 4,
      scalingPolicy: {
        keepAvgCpuUtilizationUnder: 70
      }
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


`maxInstances` caps task count (other charges like data transfer can still grow). See [Web service](/resources/compute/web-service) for valid CPU/memory pairs.

## Choose the right database engine

[Relational databases](/resources/databases/relational-database) are often the largest line item on an AWS bill:

- **Aurora Serverless v2 for variable workloads:** scales automatically and, with the default `minCapacity: 0`, pauses after ~5 idle minutes (compute billing stops; storage continues, and the next connection waits briefly to resume). Set `maxCapacity` to cap spikes.
- **Standard RDS for steady workloads:** bills hourly for a fixed instance and is usually cheaper than Aurora Serverless v2 when utilization stays high. Use burstable `t` classes for moderate traffic and `r` classes only for memory-heavy databases.
- **Skip `multiAz` outside production:** `multiAz` on standard RDS runs a standby replica and roughly doubles instance cost. Aurora already replicates storage across three Availability Zones without `multiAz`.
- **Use serverless key-value and cache stores:** [DynamoDB](/resources/databases/dynamodb) on-demand bills per read/write (storage still bills at zero traffic); switch to provisioned mode for predictable high throughput. For [Redis](/resources/databases/redis), `valkey-serverless` avoids idle node billing (note: switching in place between node-based and serverless engines is blocked because it replaces the cache and loses data). [Upstash Redis](/resources/databases/upstash-redis) also bills per request.

## Add a CDN for cacheable traffic

Adding a [CDN](/resources/networking/cdn) (CloudFront) caches static assets, public API responses, and server-rendered pages at the edge with no monthly base fee, cutting origin compute. It works with `http-api-gateway` and `application-load-balancer` (not `network-load-balancer`). Skip it for uncacheable per-user APIs, and lower the CDN price class if you don't need expensive edge regions.

## Reduce log retention

Stacktape defaults CloudWatch log retention to **90 days** (Lambda, containers, batch jobs, relational databases) and **30 days** (HTTP API gateways, node-based Redis). Lower `logging.retentionDays` on non-production stages, or [forward logs](/observability/log-forwarding) to cheaper storage for compliance:


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new BatchJob({
    container: {
      packaging: new DockerfilePackaging({
        buildContextPath: '.',
        dockerfilePath: './Dockerfile'
      })
    },
    resources: { cpu: 1, memory: 1920 },
    logging: {
      retentionDays: 14
    }
  });

  return {
    resources: {
      processor
    }
  };
});
```


## Avoid unnecessary NAT Gateways

A NAT gateway costs ~$36/month per Availability Zone plus per-GB data processing fees. Check whether private workloads actually need outbound internet access or a static IP. If they do, use [`stackConfig.nat`](/configuration/connecting-resources#vpc-and-networking) with NAT instances (no per-GB fee):

- **`ec2`:** one instance, ~$7/month (~3-minute outage if AWS replaces a failed instance).
- **`ha-ec2`:** one instance per zone, ~$7/zone/month (~1-minute failover that resets open connections).
- **[Shared non-production network](/configuration/connecting-resources#shared-network-for-non-production-stages):** shares one NAT instance across non-production stages in an account and region (~$7.70/month total across five preview stages).

## Delete unused stages and use dev mode

- **Delete abandoned stages:** any stage with containers, databases, load balancers, or node-based caches bills 24/7 even with zero traffic. Review stages on **Projects** in the Console (or [`stacktape stack list`](/cli/info-stacks)) and delete old ones (`stacktape delete --stage old-feature --region eu-west-1`). Automate PR preview cleanup as shown in [stacks-per-git-branch](/ci-cd-and-gitops/stacks-per-git-branch-pattern).
- **Use dev mode locally:** [`stacktape dev`](/local-development/dev-mode-overview) runs code and supported [local databases](/local-development/local-databases) in Docker instead of paying for dev AWS databases.

## Cost optimization checklist

- [ ] Reviewed **Costs → Savings → Suggestions** in the Console
- [ ] `arm64` enabled on compatible Lambda and Fargate workloads
- [ ] Lambda memory profiled (not left at the 1,024 MB default) and `timeout` tightened
- [ ] Container CPU/memory right-sized from observed metrics, with `maxInstances` cap
- [ ] Load balancer matches traffic (`http-api-gateway` vs `application-load-balancer`)
- [ ] Database engine matches traffic (Aurora Serverless v2 vs fixed RDS) and `multiAz` off outside prod
- [ ] `stackConfig.sleep` enabled on non-production stages
- [ ] `logging.retentionDays` reduced for dev and staging
- [ ] Unused stages deleted; NAT uses `ec2` or shared non-prod network where possible
- [ ] Spot instances enabled on safe batch jobs (with `timeout` and `retryConfig`)
- [ ] [Budgets](/managing-costs/budgets) and [spend protection](/managing-costs/spend-protection) configured

## FAQ

### Can a Stacktape web service scale to zero?

No. `scaling.minInstances` must be at least `1`, so a [web service](/resources/compute/web-service) always bills while awake. In non-production stages, [`stackConfig.sleep`](/managing-costs/sleeping-stages) stops eligible Fargate services outside working hours or when idle; for production scale-to-zero, use a [Lambda function](/resources/compute/lambda-function).

### When should I use Aurora Serverless v2 vs standard RDS?

Use Aurora Serverless v2 for variable traffic or stages with idle hours, since its default `minCapacity: 0` pauses compute when unused. Use standard RDS for steady, high-utilization workloads to avoid the per-ACU premium.

### How do I reduce Lambda cold start costs without provisioned concurrency?

Right-size Lambda memory instead: higher memory allocates more CPU, speeding up initialization without paying continuous idle charges. See [Right-size Lambda memory](#right-size-lambda-memory).

### How does DynamoDB on-demand pricing compare to provisioned?

On-demand bills per read and write with no idle throughput cost, while provisioned reserves capacity and bills even at zero traffic. Both incur storage charges; compare them once your traffic is steady and predictable.
