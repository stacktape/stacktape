# Gradual Deployments

AWS CodeDeploy shifts traffic gradually between releases for [Lambda functions](/resources/compute/lambda-function) (via an alias) and for [web services](/resources/compute/web-service) and [multi-container workloads](/resources/compute/multi-container-workload) behind an [application load balancer](/resources/networking/application-load-balancer).

- **Lambda functions**: CodeDeploy automatically rolls back to 100% on the previous version if the deploy fails (including a failed `beforeAllowTrafficFunction`), a configured rollback alarm fires, or the deploy is stopped.
- **Container workloads**: CodeDeploy automatic rollback is disabled; use `beforeAllowTrafficFunction` to block a broken release before traffic shifts, and roll back afterward from the stage's **Activity** tab (**Roll back to this**) or with [`stacktape rollback`](/cli/rollback).

A canary strategy waits once and then moves everything. A linear one moves a little every minute:


> Picture: The share of traffic on the new version over ten minutes. Canary10Percent5Minutes sends 10% at once and the rest after 5 minutes. Linear10PercentEvery1Minute adds 10% every minute, until all traffic is on the new version after 9 minutes.


Use gradual deployments for production APIs where runtime-only bugs (memory leaks, connection-pool exhaustion, upstream regressions) slip past staging. Skip them in early dev where fast deploys matter more. [Worker services](/resources/compute/worker-service), [private services](/resources/compute/private-service), HTTP API Gateway containers, and Network Load Balancer containers don't support gradual deployments.

## Lambda function strategies

Configure `deployment.strategy` on a [Lambda function](/resources/compute/lambda-function) with one of nine CodeDeploy strategies:

| Strategy | Behavior |
|----------|----------|
| `Canary10Percent5Minutes` | 10% immediately, remaining 90% after 5 minutes |
| `Canary10Percent10Minutes` | 10% immediately, remaining 90% after 10 minutes |
| `Canary10Percent15Minutes` | 10% immediately, remaining 90% after 15 minutes |
| `Canary10Percent30Minutes` | 10% immediately, remaining 90% after 30 minutes |
| `Linear10PercentEvery1Minute` | 10% more every minute (~10 minutes total) |
| `Linear10PercentEvery2Minutes` | 10% more every 2 minutes (~20 minutes total) |
| `Linear10PercentEvery3Minutes` | 10% more every 3 minutes (~30 minutes total) |
| `Linear10PercentEvery10Minutes` | 10% more every 10 minutes (~100 minutes total) |
| `AllAtOnce` | Instant switch, while still running lifecycle hooks |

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

  return {
    resources: {
      api
    }
  };
});
```


Runtime errors in your handler don't trigger a CodeDeploy rollback on their own. Validate beforehand in `beforeAllowTrafficFunction`, or attach a CloudWatch alarm to the CodeDeploy deployment group via an [override](/configuration/overrides-and-escape-hatches).

### Lambda lifecycle hooks

`beforeAllowTrafficFunction` runs before traffic shifts (a failure rolls back before users hit the new version); `afterTrafficShiftFunction` runs after the shift completes. Both take the resource name of another Lambda function in your config:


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
      beforeAllowTrafficFunction: smokeTest
    }
  });

  return {
    resources: {
      smokeTest,
      api
    }
  };
});
```


> Picture: 1: CodeDeploy invokes smokeTest while all requests still go to the old version of api. 2: smokeTest reports that it passed. 3: CodeDeploy sends 10% of requests to the new version. Ten minutes later, 4: it sends all of them. If smokeTest fails, no request reaches the new version.


## Container workload strategies

[Web services](/resources/compute/web-service) and [multi-container workloads](/resources/compute/multi-container-workload) support five CodeDeploy blue/green strategies.


> **Warning:** Container traffic shifting requires an application load balancer: set `loadBalancing` to `new WebServiceAlbLoadBalancing({})` on a web service (adding the ~$29/month ALB base cost plus LCU usage), or attach an `application-load-balancer` event on a multi-container workload.


| Strategy | Behavior |
|----------|----------|
| `Canary10Percent5Minutes` | 10% immediately, remaining 90% after 5 minutes |
| `Canary10Percent15Minutes` | 10% immediately, remaining 90% after 15 minutes |
| `Linear10PercentEvery1Minutes` | 10% more every minute (~10 minutes total) |
| `Linear10PercentEvery3Minutes` | 10% more every 3 minutes (~30 minutes total) |
| `AllAtOnce` | Instant switch, while still running lifecycle hooks |

Note AWS's spelling difference: containers use `Linear10PercentEvery1Minutes` (plural), while Lambda uses `Linear10PercentEvery1Minute` (singular).

### Basic web service example


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  WebServiceAlbLoadBalancing
} from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    environment: {
      PORT: '3000'
    },
    resources: { cpu: 0.25, memory: 512 },
    loadBalancing: new WebServiceAlbLoadBalancing({}),
    deployment: {
      strategy: 'Canary10Percent5Minutes'
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


### Container lifecycle hooks and test listener

When you configure `beforeAllowTrafficFunction` on a web service, Stacktape creates an HTTPS test listener on port `8080`. On a multi-container workload with custom ALB listeners, set `deployment.testListenerPort` to an existing test listener's port.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  LambdaFunction,
  JsBundleLambdaPackaging,
  JsBundleImagePackaging,
  WebServiceAlbLoadBalancing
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
    loadBalancing: new WebServiceAlbLoadBalancing({}),
    deployment: {
      strategy: 'Linear10PercentEvery3Minutes',
      beforeAllowTrafficFunction: validateDeploy
    }
  });

  return {
    resources: {
      validateDeploy,
      api
    }
  };
});
```


## Choosing a strategy


## Feature Comparison

| Feature | Canary | Linear | AllAtOnce |
| --- | --- | --- | --- |
| Blast radius | Low (10% max exposure) | Gradual increase | Full (100% immediate) |
| Best for | Most production APIs | Load-sensitive services | Hook-only validation |
| Rollback window | During wait period | At any step | Before-hook only |
| Lambda options | 4 (5/10/15/30 min) | 4 (1/2/3/10 min) | 1 |
| Container options | 2 (5/15 min) | 2 (1/3 min) | 1 |


- Start with **`Canary10Percent5Minutes`** for most production APIs.
- Use **Linear** when bugs only appear under higher load (connection pools, caches, memory growth).
- Use **`AllAtOnce`** when you only want `beforeAllowTrafficFunction` / `afterTrafficShiftFunction` without a ramp delay.

## Writing lifecycle hook functions

Hook functions (`beforeAllowTrafficFunction` and `afterTrafficShiftFunction`) must call CodeDeploy's `PutLifecycleEventHookExecutionStatus` API to report `Succeeded` or `Failed`. See the [AWS CodeDeploy lifecycle event hooks docs](https://docs.aws.amazon.com/codedeploy/latest/userguide/reference-appspec-file-structure-hooks.html) for the payload contract, and set a `timeout` long enough for your checks.

## Deploy time, cost, and comparison

Updating a workload with traffic shifting goes through CloudFormation (unchanged or non-shifting workloads still qualify for [fast deploy](/deployment-and-lifecycle/deploying-stacks#fast-deployments)). CodeDeploy adds no AWS fee itself; container costs come from the ALB (~$29/month plus LCU usage) and running old and new tasks simultaneously during the rollout.

| Aspect | Lambda functions | Web services / multi-container workloads |
|--------|-----------------|------------------------------------------|
| Strategies | 9 | 5 |
| Load balancer required | No | Yes (`application-load-balancer`) |
| Auto-rollback | On failure, configured rollback alarm, or stop | Disabled on the CodeDeploy group |
| Lifecycle hooks | `beforeAllowTrafficFunction`, `afterTrafficShiftFunction` | Same, plus `testListenerPort` |
| Extra cost | None | ALB + temporary duplicate tasks during shift |
| Linear 1-min name | `Linear10PercentEvery1Minute` | `Linear10PercentEvery1Minutes` |


### Definition: `LambdaDeploymentConfig`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/function` with definition name `LambdaDeploymentConfig`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `strategy` | yes | `string: "AllAtOnce" \| "Canary10Percent10Minutes" \| "Canary10Percent15Minutes" \| "Canary10Percent30Minutes" \| "Canary10Percent5Minutes" \| "Linear10PercentEvery10Minutes" \| "Linear10PercentEvery1Minute" \| "Linear10PercentEvery2Minutes" \| "Linear10PercentEvery3Minutes"` | - |
| `afterTrafficShiftFunction` | no | `string` | - |
| `beforeAllowTrafficFunction` | no | `string` | - |


The API reference above is for Lambda functions (`LambdaDeploymentConfig`). Container workloads use `ContainerWorkloadDeploymentConfig` (the same properties plus `testListenerPort`); see [Web service](/resources/compute/web-service) and [Multi-container workload](/resources/compute/multi-container-workload).

## FAQ

### What happens if my deployment fails during the canary window?

For Lambda functions, CodeDeploy sends 100% of traffic back to the previous version on failure, a configured rollback alarm, or a stop request. For containers, automatic rollback is disabled on the CodeDeploy group; use `beforeAllowTrafficFunction` to block bad releases before traffic shifts, or roll back from the Console (**Activity → Roll back to this**) or `stacktape rollback`.

### Can I use gradual deployments with HTTP API Gateway?

Lambda functions can shift HTTP API Gateway traffic through a Lambda alias. Container workloads require an application load balancer.

### Can I customize the canary percentage or timing?

No. `deployment.strategy` only accepts AWS CodeDeploy's fixed built-in strategies (all canary strategies start at 10%, and all linear strategies ramp in 10% steps).

### When should I use a longer canary window (15 or 30 minutes)?

When traffic is low (5 minutes may not collect enough requests to surface errors) or failures take time to build up (memory leaks, cache issues, connection exhaustion).
