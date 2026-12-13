# Cost Optimization Tips

AWS bills your account directly; Stacktape's subscription fee is separate. Before changing config, check the [cost dashboards](/managing-costs/dashboards) and [per-resource breakdown](/managing-costs/per-resource-breakdown) to see which resources drive your bill, and set up [budget alerts](/managing-costs/budgets) so cost spikes surface early.

## Choose the right compute model

[Lambda functions](/resources/compute/lambda-function), container services, and [batch jobs](/resources/compute/batch-job) bill differently, and picking the wrong model for your traffic pattern can multiply your compute bill.

### Lambda functions: pay-per-invocation

With on-demand [Lambda functions](/resources/compute/lambda-function), you pay for invocations and execution time. You pay no compute charges between requests. For steady high traffic, compare that cost with an always-on container service.

Provisioned concurrency reduces cold starts, but every provisioned instance bills continuously. Use it only on latency-sensitive endpoints where cold starts are unacceptable.

### Container services: always-on cost

A [web service](/resources/compute/web-service) runs containers 24/7 behind a public HTTPS URL and bills continuously. [Private services](/resources/compute/private-service) and [worker services](/resources/compute/worker-service) also run always-on containers. If traffic is sporadic, a Lambda function with an [HTTP trigger](/resources/triggers/http-triggers) is usually cheaper.

For Fargate containers, AWS bills for the CPU and memory you request. Start with the smallest `resources` combination that keeps the service responsive, and scale up only when metrics show pressure.

### Batch jobs: pay only for runtime

[Batch jobs](/resources/compute/batch-job) run containerized tasks to completion. Use them for data processing, ML training, video encoding, or other finite jobs. Set `timeout` to cap each attempt. Set `retryConfig.attempts` above `1` to retry after failure, timeout, or Spot interruption.


## Feature Comparison

| Feature | Lambda function | Web service | Batch job |
| --- | --- | --- | --- |
| Pricing model | Per-invocation | Per-hour (24/7) | Per-job runtime |
| Best for traffic pattern | Bursty / low | Steady / high | Periodic tasks |


## Stop non-production stages outside working hours

Use [`stackConfig.sleep`](/managing-costs/sleeping-stages) to stop eligible Fargate services and databases outside working hours in non-production stages. Load balancers, NAT gateways, and database storage keep billing while the stage sleeps.

## Use ARM/Graviton architecture

Lambda and Fargate default to `x86_64`. AWS Graviton (`arm64`) compute costs roughly 20% less. Check that your runtime, native dependencies, prebuilt container images, and Lambda layers support `arm64`.

Set `architecture: 'arm64'` on [Lambda functions](/resources/compute/lambda-function). For Fargate, set `resources.architecture` to `arm64` on a [web service](/resources/compute/web-service), [private service](/resources/compute/private-service), [worker service](/resources/compute/worker-service), or [multi-container workload](/resources/compute/multi-container-workload). Stacktape ignores that setting with EC2 `instanceTypes`.

## Use spot instances for batch jobs

Batch jobs support `useSpotInstances: true`, which uses spare AWS capacity at up to 90% off on-demand prices. AWS can reclaim a Spot instance with a `SIGTERM` and a 120-second shutdown window, so combine it with `retryConfig` and `timeout` for jobs that can safely restart:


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

  return { resources: { processor } };
});
```


`resources.cpu` sets vCPUs and `resources.memory` sets memory in MB. Requesting `7680` MB leaves room for system processes on an 8 GB instance. Requesting the full `8192` MB can require a larger instance.

`attempts: 3` allows three attempts in total, including the first run. The default is one attempt. Stacktape multiplies `retryIntervalSeconds` (default `0`) by the failed attempt number and `retryIntervalMultiplier` (default `1`). This example waits 60 seconds before the second attempt and 120 seconds before the third. `timeout: 3600` limits each attempt to one hour.

Skip Spot for jobs with strict deadlines or side effects that can't safely repeat, such as charging a card.

Fargate services with rolling updates also support [`resources.useSpotInstances`](/resources/compute/web-service#spot-instances). Set it to `true` on a non-production stage to run entirely on Spot. Use `{ onDemandInstances: 1 }` on any stage to keep one instance on normal capacity and run extra instances on Spot. If Spot capacity runs out, those extra instances don't fall back to on-demand capacity.

## Pick the right load balancing

For [web services](/resources/compute/web-service), `loadBalancing` changes your fixed monthly cost:

- **`http-api-gateway` (default)** costs about $1 per million requests with no monthly base fee. Start here for low to moderate traffic.
- **`application-load-balancer`** costs about $18 per month plus usage. At higher volumes, compare that with your API Gateway request bill. Choose it for [gradual deployments](/deployment-and-lifecycle/gradual-deployments), a top-level [web application firewall](/resources/security/web-application-firewall), or WebSockets.
- **`network-load-balancer`:** for raw TCP/TLS protocols (MQTT, game servers, custom protocols). Does not support CDN, top-level firewall, or gradual deployments.

## Right-size Lambda memory

Lambda functions default to `memory: 1024` MB and `timeout: 20` seconds. More memory also gives the function more CPU. If you increase memory from 256 MB to 1,024 MB, a 3-second invocation needs to finish in under 750 ms to reduce its compute cost at the same rate per GB-second.

Test with realistic payloads across memory steps (512, 1,024, 2,048 MB) and compare `billed duration × memory`. Set `timeout` just above the maximum expected runtime so stuck invocations stop billing quickly.

## Right-size container resources

Fargate bills continuously for requested CPU and memory. Check actual usage in the Console [metrics view](/observability/metrics) or with [`stacktape metrics`](/cli/metrics): if CPU and memory stay below 30%, downsize the task. Container services default to `minInstances: 1` and `maxInstances: 1` (with 80% CPU and memory auto-scaling targets when you raise `maxInstances`).

For variable traffic, keep a small baseline and scale horizontally instead of over-provisioning one large instance:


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

  return { resources: { api } };
});
```


Each task requests half a vCPU and 1,024 MB of memory. The service scales between one and four tasks and targets 70% average CPU utilization. `maxInstances` limits the number of tasks the scaling policy requests. Other charges, such as data transfer, can still grow. See [Web service](/resources/compute/web-service) for valid CPU and memory combinations.

## Choose the right database engine

[Relational databases](/resources/databases/relational-database) are often the largest line item on an AWS bill.

### Aurora Serverless v2 for variable workloads

Aurora Serverless v2 scales capacity automatically. With the default `minCapacity: 0`, it can pause after about five idle minutes. Compute charges stop while paused, but storage still costs money and the next connection waits for the database to resume. Set `maxCapacity` to limit compute capacity during spikes.

### Standard RDS for predictable workloads

Standard RDS bills hourly for a fixed instance class. When traffic is steady and utilization stays high, a right-sized RDS instance is usually cheaper than Aurora Serverless v2 because it avoids the per-ACU premium. Use burstable `t` instances for moderate workloads with occasional spikes, and memory-optimized `r` instances only for steady, memory-heavy databases.

### Avoid over-provisioning high availability

Enabling `multiAz` on standard RDS runs a synchronous standby replica and roughly doubles instance cost. Leave it off in development and staging; enable it in production only when uptime requirements justify the cost. Aurora clusters already replicate storage across three Availability Zones without `multiAz`.

## Use serverless databases where possible

[DynamoDB](/resources/databases/dynamodb) on-demand bills for reads and writes as they happen. Storage can still cost money at zero traffic. Consider provisioned throughput when demand is predictable.

For caching, [Redis](/resources/databases/redis) supports `valkey-serverless`, which bills for storage and request processing with no nodes to size. Node-based Valkey and legacy Redis OSS clusters bill hourly even when idle. Stacktape refuses an in-place switch between node-based and serverless engines because it would replace the cache and lose its data. [Upstash Redis](/resources/databases/upstash-redis) also offers pay-per-request pricing.

## Add a CDN for cacheable traffic

A [CDN](/resources/networking/cdn) (CloudFront) caches responses at edge locations and reduces origin compute. CloudFront charges per request and data transfer, with no monthly base fee.

Enable a CDN on a [web service](/resources/compute/web-service) (with `http-api-gateway` or `application-load-balancer`; `network-load-balancer` does not support CDN) when it serves cacheable static assets, public API responses, or server-rendered pages. Skip it for APIs where every response is user-specific and uncacheable. Lowering the CDN price class cuts per-request costs in expensive edge regions at the cost of higher latency for users there.

## Reduce log retention

For CloudWatch log groups Stacktape creates, the default retention is **90 days** for Lambda functions, container services, batch jobs, and relational databases, and **30 days** for HTTP API gateways and node-based Redis caches. View the logs with [`stacktape logs`](/cli/logs).

Set `logging.retentionDays` to match how far back you need to investigate issues. This batch job keeps logs for 14 days.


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

  return { resources: { processor } };
});
```


If you need long-term log retention for compliance, [forward logs](/observability/log-forwarding) to cheaper external storage instead of keeping them in CloudWatch.

## Delete unused stages

Every deployed [stage](/configuration/stages-and-environments) with always-on resources (containers, databases, node-based caches, load balancers) bills continuously, even at zero traffic. List deployed stacks in the Console or with [`stacktape stack list`](/cli/info-stacks), and delete old feature or test stages:

```bash
stacktape delete --stage old-feature --region eu-west-1
```

For PR-preview workflows, automate cleanup on branch merge as shown in [stacks-per-git-branch](/ci-cd-and-gitops/stacks-per-git-branch-pattern).

## Avoid unnecessary NAT Gateways

A NAT gateway costs about $32 per month per Availability Zone plus data processing fees. Check whether private workloads need outbound internet access or a static outbound IP. If they do, [`stackConfig.nat`](/configuration/connecting-resources#vpc-and-networking) can use NAT instances without the gateway's per-GB fee.

- `ec2` runs one instance for about $7 per month. If it fails, outbound access can stop for about three minutes while AWS replaces it.
- `ha-ec2` runs one instance per zone for about $7 per zone per month. Failover to another zone takes about a minute and resets open connections.

Stages in the same [shared non-production network](/configuration/connecting-resources#shared-network-for-non-production-stages) use one NAT instance per account and region when they need NAT. Five preview stages in that network pay about $7.70 per month in total for NAT.

## Use dev mode during development

[`stacktape dev`](/local-development/dev-mode-overview) runs code changes locally without redeploying and runs supported [local databases](/local-development/local-databases) in Docker, avoiding AWS database charges while you iterate.

## Set up budget alerts

Create a [budget](/managing-costs/budgets) for each AWS account with the monthly limit set to your expected bill. Keep the default alerts at 80% and 100%. For separate production and staging limits in one account, choose **One stage** for each budget. Pair budgets with [spend protection](/managing-costs/spend-protection) to detect spikes on individual resources.

## Cost optimization checklist

- [ ] `arm64` architecture enabled on Lambda and Fargate services
- [ ] Lambda memory profiled and right-sized (not left at the 1,024 MB default)
- [ ] Container CPU and memory match observed metrics
- [ ] Auto-scaling configured with `maxInstances` cap for variable traffic
- [ ] Load balancing matches traffic volume (`http-api-gateway` vs `application-load-balancer`)
- [ ] Database engine matches traffic (Aurora Serverless v2 vs fixed RDS)
- [ ] Database `multiAz` disabled on non-production stages
- [ ] `stackConfig.sleep` enabled on non-production stages
- [ ] Log retention reduced for dev and staging stages
- [ ] Unused stages deleted
- [ ] Budget alerts and spend protection configured
- [ ] CDN enabled for cacheable responses
- [ ] Batch jobs use Spot instances where safe and set `timeout`
- [ ] No unnecessary NAT Gateways (`nat: ec2` where NAT is needed)

## FAQ

### How do I see what each resource costs?

Open the [per-resource breakdown](/managing-costs/per-resource-breakdown) in the Stacktape Console to see daily AWS spend per resource in a stage, or check the [cost dashboards](/managing-costs/dashboards) for account and project totals.

### Does Stacktape add cost on top of AWS?

No. AWS bills your AWS account directly; Stacktape's subscription fee is billed separately. See [Billing and subscription](/stacktape-console/billing-and-subscription).

### Can a Stacktape web service scale to zero?

No. `scaling.minInstances` must be at least `1`, so a [web service](/resources/compute/web-service) always bills while awake. In non-production stages, [`stackConfig.sleep`](/managing-costs/sleeping-stages) can stop Fargate services with rolling updates outside working hours or when idle. For production workloads with zero-traffic periods, use a [Lambda function](/resources/compute/lambda-function).

### When should I use Aurora Serverless v2 vs standard RDS?

Use Aurora Serverless v2 for variable traffic or stages with idle hours (its default `minCapacity: 0` pauses when unused). Use standard RDS for steady, high-utilization workloads where a fixed instance avoids the per-ACU premium.

### How do I reduce Lambda cold start costs without provisioned concurrency?

Right-size Lambda memory instead: more memory allocates more CPU, speeding up initialization without continuous idle charges (see [Right-size Lambda memory](#right-size-lambda-memory)).

### How does DynamoDB on-demand pricing compare to provisioned?

On-demand capacity bills per read and write. Provisioned mode reserves throughput and bills for that capacity even at zero traffic. Compare the two for steady, predictable workloads. Both can incur storage charges.

### How do I prevent unexpected cost spikes?

Set [budget alerts](/managing-costs/budgets) at 80% and 100%, turn on [spend protection](/managing-costs/spend-protection), cap scaling with `maxInstances` and `maxCapacity`, set `timeout` on batch jobs, review your [per-resource breakdown](/managing-costs/per-resource-breakdown), and delete unused [stages](/configuration/stages-and-environments).
