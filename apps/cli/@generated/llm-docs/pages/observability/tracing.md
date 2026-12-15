# Tracing

Distributed tracing shows how long each step in a request took and where it failed. Stacktape instruments supported Lambda functions with [OpenTelemetry](https://opentelemetry.io/) automatically and adds an OpenTelemetry collector sidecar to container services. Traces stay in your AWS account via X-Ray Transaction Search and render on the Console's **Traces** page.

Use tracing to pinpoint slow downstream calls or failing spans inside a request. For error-rate alerts use [alarms](/observability/alarms); for raw application output use [logs](/observability/logs).


## Viewing traces in the Console

Open **Observability -> Traces** in the Console (default window: **Last 1 hour**).

- Switch between **Operations** (grouped by operation with request count, failures, p50, and p95 latency) and **Requests** (individual traces).
- Filter by AWS account and region, project and stage, service, search text, errors only, or time range.
- Click any trace to inspect its span waterfall (per-service colors, timing, and span attributes), with direct links to **Metrics**, **Errors**, and any **Open incident**.

Because `aws/spans` mixes spans from all projects in an AWS account, viewing **Traces** requires an organization membership not limited to specific projects.

## Configuration

Enable tracing stack-wide in `stackConfig`:


Example (TypeScript):

```typescript
import { defineConfig, JsBundleLambdaPackaging, LambdaFunction } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/api.ts'
    })
  });

  return {
    resources: {
      api
    },
    stackConfig: {
      tracing: {
        enabled: true
      }
    }
  };
});
```


This instruments supported `function` resources and [container services](#container-services) (nested server functions inside web frameworks like `nextjs-web` are not instrumented yet). Override sampling or opt individual functions out with their own `tracing` property (`false`, `true`, or `{ enabled, samplingRate }`):


Example (TypeScript):

```typescript
import { defineConfig, JsBundleLambdaPackaging, LambdaFunction } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/api.ts'
    }),
    // Record every request to api.
    tracing: {
      samplingRate: 1
    }
  });

  const housekeeping = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/housekeeping.ts'
    }),
    // Opt housekeeping out of tracing.
    tracing: false
  });

  return {
    resources: {
      api,
      housekeeping
    },
    stackConfig: {
      tracing: {
        enabled: true,
        samplingRate: 0.2
      }
    }
  };
});
```


`samplingRate` sets the fraction of new traces recorded, from `0` to `1` (default `1`). Lower it as traffic grows to control span storage costs. Requests that already carry a parent trace context follow the parent's sampling decision.

## What gets instrumented

A function sends its traces to X-Ray itself. A container sends them through a collector that Stacktape adds to its task:


> Picture: Where traces go. The api function has OpenTelemetry built in and sends its spans to X-Ray over UDP. The app in the worker service sends them to a collector in the same task, on localhost:4318, and the collector sends them to X-Ray. X-Ray stores them in the aws/spans log group in your AWS account, and the Stacktape Console reads them from there.


| Workload | Instrumentation | Notes |
|---|---|---|
| Node.js 18, 20, 22, 24, 26 (`js-bundle`) | Bundled OpenTelemetry wrapper | Instruments HTTP and `fetch` for ESM and CommonJS; sends spans to X-Ray over UDP. Not added to prebuilt artifacts. |
| Python 3.10–3.13, Java 11/17/21, .NET 8 | AWS-managed OpenTelemetry layer | Skipped with a warning if runtime/region is unsupported, or if a conflicting `AWS_LAMBDA_EXEC_WRAPPER` or layer version exists. |
| Container services (Fargate) | OpenTelemetry collector sidecar | Your app emits spans via an OTel SDK to `http://localhost:4318` (configured via `OTEL_*` env vars). |

### Container services

For traced [web](/resources/compute/web-service), [private](/resources/compute/private-service), [worker](/resources/compute/worker-service), and [multi-container](/resources/compute/multi-container-workload) workloads, Stacktape adds a non-essential OpenTelemetry collector sidecar capped at **256 MB** memory and **128 CPU shares**. If the collector crashes or hits its memory cap, your application keeps running. Consider bumping 512 MB tasks up one memory tier when enabling tracing.

EC2-based container workloads (with `instanceTypes`) are skipped with a warning because bridge networking cannot reach a sidecar on `localhost`.

### Environment variables

Stacktape sets `OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG` from your config (warning on conflicting values) and merges `stacktape.project`, `stacktape.stage`, `stacktape.resource`, and `deployment.environment.name` into `OTEL_RESOURCE_ATTRIBUTES`. You can override other defaults, including `OTEL_SERVICE_NAME`.

## Account-level effects and cost

Your first deploy with tracing enabled activates **X-Ray Transaction Search** for that AWS account and region:

- Spans from **all** X-Ray-instrumented workloads in that account and region are stored in the `aws/spans` CloudWatch log group (30-day retention by default; existing setups and retentions are left untouched).
- Deleting your stack does **not** disable Transaction Search, since other workloads may depend on it.
- AWS takes several minutes to activate Transaction Search on first enablement; the deploy does not wait, so spans sent during those first minutes are not stored.
- AWS bills roughly **$0.35/GB** for span ingestion (plus CloudWatch Logs storage and Logs Insights scan fees when searching). Lower `samplingRate` on high-traffic stacks.

## Limits

- Skipped in [dev mode](/local-development/dev-mode-overview).
- The OpenTelemetry layer counts toward AWS Lambda's 5-layer limit per function.
- Very recent traces can take 1–2 minutes to appear after a request finishes.
