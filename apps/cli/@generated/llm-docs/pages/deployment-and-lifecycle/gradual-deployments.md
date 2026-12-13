# Gradual Deployments

AWS CodeDeploy shifts traffic between versions of a [Lambda function](/resources/compute/lambda-function) through its alias. For [web services](/resources/compute/web-service) and [multi-container workloads](/resources/compute/multi-container-workload), it shifts traffic through an [application load balancer](/resources/networking/application-load-balancer).

For Lambda functions, CodeDeploy automatically restores the previous version if the deployment fails, a configured rollback alarm fires, or the deployment is stopped. For container workloads, CodeDeploy's automatic rollback is disabled; use `beforeAllowTrafficFunction` to block a broken release before traffic shifts.

## When to use

- **Production APIs serving live traffic**: a 10% canary limits the impact of a bad release before 100% of users hit it.
- **Workloads with runtime-only failure modes**: memory leaks, connection-pool exhaustion, or third-party regressions that staging tests miss.
- **Frequent deploys**: teams shipping multiple times a day who want automated pre-traffic checks and staged rollouts.

## When NOT to use

Canary and linear rollouts add a wait interval when the workload changes. Skip them when:

- **You're still iterating early**: fast deploys matter more than gradual rollouts.
- **The workload doesn't support it.** [Worker services](/resources/compute/worker-service) and [private services](/resources/compute/private-service) don't expose the `deployment` property.
- **Your container uses HTTP API Gateway or a Network Load Balancer.** Container traffic shifting requires an application load balancer.

## Lambda function strategies

[Lambda functions](/resources/compute/lambda-function) support nine AWS CodeDeploy strategies via `deployment.strategy`. CodeDeploy rolls back automatically on deployment failure (including a failed `beforeAllowTrafficFunction` hook), a configured rollback alarm, or a stop request.

### Strategy reference

| Strategy | Behavior |
|----------|----------|
| `Canary10Percent5Minutes` | 10% immediately, remaining 90% after 5 minutes |
| `Canary10Percent10Minutes` | 10% immediately, remaining 90% after 10 minutes |
| `Canary10Percent15Minutes` | 10% immediately, remaining 90% after 15 minutes |
| `Canary10Percent30Minutes` | 10% immediately, remaining 90% after 30 minutes |
| `Linear10PercentEvery1Minute` | 10% more traffic every minute (~10 minutes total) |
| `Linear10PercentEvery2Minutes` | 10% more every 2 minutes (~20 minutes total) |
| `Linear10PercentEvery3Minutes` | 10% more every 3 minutes (~30 minutes total) |
| `Linear10PercentEvery10Minutes` | 10% more every 10 minutes (~100 minutes total) |
| `AllAtOnce` | Instant switch, while still running lifecycle hooks |

**Canary** sends 10% of invocations to the new version for a fixed window, then shifts the rest at once. **Linear** ramps traffic in 10% steps to surface load-dependent bugs (memory pressure, connection limits, rate limits). **AllAtOnce** switches immediately while still running `beforeAllowTrafficFunction` and `afterTrafficShiftFunction`.

### Basic Lambda example


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    memory: 1024,
    timeout: 30,
    deployment: {
      strategy: 'Canary10Percent5Minutes'
    }
  });

  return { resources: { api } };
});
```


With `Canary10Percent5Minutes`, 10% of invocations move to the new version immediately, and the remaining 90% shift after 5 minutes unless CodeDeploy stops the rollout. Runtime errors in your handler do not trigger a rollback on their own: either validate in `beforeAllowTrafficFunction` before traffic shifts, or attach a CloudWatch alarm to the CodeDeploy deployment group with an [override](/configuration/overrides-and-escape-hatches).

### Lambda lifecycle hooks

`beforeAllowTrafficFunction` runs before CodeDeploy shifts traffic to the new version. `afterTrafficShiftFunction` runs after the shift completes. Both accept the resource name of another Lambda function in your config.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const smokeTest = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/smoke-test.ts'
    }),
    timeout: 60
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    memory: 1024,
    timeout: 30,
    deployment: {
      strategy: 'Canary10Percent10Minutes',
      beforeAllowTrafficFunction: 'smokeTest'
    }
  });

  return { resources: { smokeTest, api } };
});
```


If `smokeTest` signals failure to CodeDeploy, the deployment rolls back before any user traffic reaches the new version.

## Container workload strategies

[Web services](/resources/compute/web-service) and [multi-container workloads](/resources/compute/multi-container-workload) support five CodeDeploy blue/green strategies via `deployment.strategy`, shifting traffic through an [application load balancer](/resources/networking/application-load-balancer).


> **Warning:** For a web service, set `loadBalancing.type` to `'application-load-balancer'`. For a multi-container workload, add an `application-load-balancer` event to the container that receives traffic.


### Strategy reference

| Strategy | Behavior |
|----------|----------|
| `Canary10Percent5Minutes` | 10% immediately, remaining 90% after 5 minutes |
| `Canary10Percent15Minutes` | 10% immediately, remaining 90% after 15 minutes |
| `Linear10PercentEvery1Minutes` | 10% more every minute (~10 minutes total) |
| `Linear10PercentEvery3Minutes` | 10% more every 3 minutes (~30 minutes total) |
| `AllAtOnce` | Instant switch with no gradual shift |

Watch the plural spelling on containers: AWS names the container strategy `Linear10PercentEvery1Minutes` (with an `s`), whereas Lambda uses `Linear10PercentEvery1Minute` (singular).

### Basic web service example


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    environment: {
      PORT: '3000'
    },
    resources: { cpu: 0.25, memory: 512 },
    loadBalancing: {
      type: 'application-load-balancer'
    },
    deployment: {
      strategy: 'Canary10Percent5Minutes'
    }
  });

  return { resources: { api } };
});
```


Switching a web service from the default `http-api-gateway` to `application-load-balancer` adds the ALB base cost (~$18/month plus LCU usage).

### Container lifecycle hooks and test listener

Containers support the same `beforeAllowTrafficFunction` and `afterTrafficShiftFunction` hooks. When you configure `beforeAllowTrafficFunction` on a web service, Stacktape creates an HTTPS test listener on port 8080.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  LambdaFunction,
  JsBundleLambdaPackaging,
  JsBundleImagePackaging
} from 'stacktape';
export default defineConfig(() => {
  const validateDeploy = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/validate-deploy.ts'
    }),
    timeout: 120
  });

  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    environment: {
      PORT: '3000'
    },
    resources: { cpu: 0.5, memory: 1024 },
    loadBalancing: {
      type: 'application-load-balancer'
    },
    deployment: {
      strategy: 'Linear10PercentEvery3Minutes',
      beforeAllowTrafficFunction: 'validateDeploy'
    }
  });

  return { resources: { validateDeploy, api } };
});
```


For a multi-container workload using custom ALB listeners, set `deployment.testListenerPort` to the port of an existing test listener when you use `beforeAllowTrafficFunction`.

## Choosing a strategy


## Feature Comparison

| Feature | Canary | Linear | AllAtOnce |
| --- | --- | --- | --- |
| Blast radius | Low (10% max exposure) | Gradual increase | Full (100% immediate) |
| Best for | Most production APIs | Load-sensitive services | Hook-only validation |
| Rollback window | During wait period | At any step | Before-hook only |
| Lambda options | 4 (5/10/15/30 min) | 4 (1/2/3/10 min) | 1 |
| Container options | 2 (5/15 min) | 2 (1/3 min) | 1 |


**Start with `Canary10Percent5Minutes` for most production APIs.** It sets the initial traffic weight to 10% while adding ~5 minutes to deploy time. Choose a longer canary window (`10Minutes`, `15Minutes`, or `30Minutes` on Lambda; `15Minutes` on containers) if low traffic or delayed errors need more observation time.

Choose **linear** when issues tend to appear only under higher concurrency (connection pools, caches, memory growth). Choose **AllAtOnce** when you want `beforeAllowTrafficFunction` / `afterTrafficShiftFunction` hooks without waiting through a traffic ramp.

## Deploy time impact

Updating a function or service with traffic shifting uses CloudFormation. Changes to other workloads can still qualify for [fast deploy](/deployment-and-lifecycle/deploying-stacks#fast-deployments). For containers, allow time for startup and ALB health checks before traffic shifts.

| Strategy type | Lambda intervals | Container intervals |
|--------------|-----------------|-------------------|
| Canary | 5, 10, 15, or 30 minutes | 5 or 15 minutes |
| Linear | 1, 2, 3, or 10 minutes per step (10 steps total) | 1 or 3 minutes per step |
| AllAtOnce | Instant | Instant |

## Rollback behavior

For Lambda functions, CodeDeploy resets the alias weight back to 100% on the previous version when a deployment fails (including a failed `beforeAllowTrafficFunction`), a configured rollback alarm fires, or the deployment is stopped.

For container workloads, Stacktape creates the CodeDeploy deployment group with automatic rollback disabled. Use `beforeAllowTrafficFunction` to block bad releases before traffic shifts, and use [`stacktape rollback`](/cli/rollback) to restore an earlier release after a deployment completes.

## Writing lifecycle hook functions

CodeDeploy hook functions (`beforeAllowTrafficFunction` and `afterTrafficShiftFunction`) must call CodeDeploy's `PutLifecycleEventHookExecutionStatus` API to report `Succeeded` or `Failed`. Follow the [AWS CodeDeploy lifecycle event hooks documentation](https://docs.aws.amazon.com/codedeploy/latest/userguide/reference-appspec-file-structure-hooks.html) for the event payload and response contract, and set a `timeout` long enough for your checks to finish.

## Cost considerations

CodeDeploy traffic shifting itself adds no extra AWS fee, but indirect costs differ between Lambda and containers:

- **Application Load Balancer**: required for container gradual deployments (~$18/month plus LCU usage, compared to pay-per-request `http-api-gateway`).
- **Temporary container capacity**: during a container shift, both old and new task sets run concurrently, increasing Fargate or EC2 compute billing for the duration of the rollout.
- **Lambda functions**: no extra cost; the same invocation count simply splits across two versions.

## Lambda vs container comparison

| Aspect | Lambda functions | Web services / multi-container workloads |
|--------|-----------------|------------------------------------------|
| Strategies available | 9 (finer time granularity) | 5 |
| Load balancer required | No | Yes (`application-load-balancer`) |
| Auto-rollback | On deployment failure, configured rollback alarm or stop request | Disabled for the CodeDeploy deployment group |
| Lifecycle hooks | `beforeAllowTrafficFunction`, `afterTrafficShiftFunction` | Same, plus `testListenerPort` |
| Cost overhead | None | Temporary extra capacity during shift |
| Linear naming | `Linear10PercentEvery1Minute` (no "s") | `Linear10PercentEvery1Minutes` (with "s") |


### Definition: `LambdaDeploymentConfig`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/function` with definition name `LambdaDeploymentConfig`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `strategy` | yes | `string: "AllAtOnce" \| "Canary10Percent10Minutes" \| "Canary10Percent15Minutes" \| "Canary10Percent30Minutes" \| "Canary10Percent5Minutes" \| "Linear10PercentEvery10Minutes" \| "Linear10PercentEvery1Minute" \| "Linear10PercentEvery2Minutes" \| "Linear10PercentEvery3Minutes"` | - |
| `afterTrafficShiftFunction` | no | `string` | - |
| `beforeAllowTrafficFunction` | no | `string` | - |


The API reference above covers **Lambda deployment configuration only**. Container workloads use `ContainerWorkloadDeploymentConfig`, which has the same `strategy`, `beforeAllowTrafficFunction`, and `afterTrafficShiftFunction` properties plus `testListenerPort`. For the container deployment API reference, see the [web service](/resources/compute/web-service) and [multi-container workload](/resources/compute/multi-container-workload) pages.

## FAQ

### What happens if my deployment fails during the canary window?

For Lambda functions, CodeDeploy resets the alias weights to send 100% of traffic back to the previous version on deployment failure, a configured rollback alarm, or a stop request. For container workloads, automatic rollback is disabled on the CodeDeploy deployment group; `beforeAllowTrafficFunction` can stop a bad release before traffic shifts, or you can roll back with [`stacktape rollback`](/cli/rollback).

### Can I use gradual deployments with HTTP API Gateway?

Lambda functions can shift HTTP API Gateway traffic through a Lambda alias. Container workloads need an application load balancer for traffic shifting.

### Does AllAtOnce provide any benefit over a normal deployment?

Yes. `AllAtOnce` still runs `beforeAllowTrafficFunction` before switching traffic and `afterTrafficShiftFunction` afterward, which aren't available without a `deployment` block.

### Why are the strategy names different between Lambda and container workloads?

AWS CodeDeploy defines separate built-in deployment config names for Lambda and ECS: 9 for Lambda vs 5 for containers, including `Linear10PercentEvery1Minute` (Lambda) vs `Linear10PercentEvery1Minutes` (containers).

### Can I customize the canary percentage or timing?

No. `deployment.strategy` accepts only the fixed CodeDeploy strategies listed on this page (all canary strategies start at 10%, and all linear strategies step by 10%).

### How much does a gradual deployment cost compared to a normal deployment?

For Lambda functions, nothing extra. For container workloads, the cost comes from requiring an [application load balancer](/resources/networking/application-load-balancer) (~$18/month plus LCU charges) instead of `http-api-gateway`, plus running old and new container tasks simultaneously during the rollout.

### When should I use a longer canary window (15 or 30 minutes)?

Use a longer window when traffic is low (a 5-minute window may not collect enough requests to surface errors) or when failures take time to show up (memory leaks, connection exhaustion, or cache issues).
