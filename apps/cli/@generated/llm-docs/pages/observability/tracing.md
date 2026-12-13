# Tracing

Tracing shows how long each instrumented operation in a request took and where it failed. Stacktape instruments supported Lambda functions with [OpenTelemetry](https://opentelemetry.io/) automatically. Container apps need an OpenTelemetry SDK. Traces are stored in your own AWS account using X-Ray Transaction Search and explored on the Console's **Traces** page.

## When to use

Use tracing to find which service slowed down a request or where it failed. Lower the sampling rate to control how much trace data you store in production.

## When NOT to use

- **Counting and alerting on failures:** use [alarms](/observability/alarms) on error-rate metrics; traces explain individual requests, they don't aggregate.
- **Reading application output:** use [logs](/observability/logs). Spans record timing and structure, not your log lines.

## Configuration

Enable tracing stack-wide in `stackConfig`:

```yaml
stackConfig:
  tracing:
    enabled: true
resources:
  api:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/api.ts
```

This enables tracing for supported `function` resources and [container services](#container-services) (server functions nested inside web-framework resources like `nextjs-web` are not instrumented yet). Individual functions can override the stack default with their own `tracing` property:

```yaml
stackConfig:
  tracing:
    enabled: true
    samplingRate: 0.2
resources:
  api:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/api.ts
      # this function records every request regardless of the stack-wide sampling
      tracing:
        samplingRate: 1
  housekeeping:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/housekeeping.ts
      # opt this function out entirely
      tracing: false
```

`tracing` on a function accepts `false` (opt out), `true` (opt in with stack-wide sampling), or an object with its own `enabled` and `samplingRate`. A function without the property inherits the stack default.

### Sampling

`samplingRate` sets the fraction of new traces to sample, between 0 and 1 (default `1`). Lower it as traffic grows to control span storage costs. When a request carries a parent trace context, the default sampler follows the parent’s sampling decision.

## What gets instrumented

For Node.js 18, 20, 22, 24 and 26 functions packaged with [`js-bundle`](/packaging/function/js-bundle), Stacktape bundles an OpenTelemetry runtime and wraps the handler. It instruments HTTP and `fetch` calls for both ESM and CommonJS bundles and sends spans to the X-Ray daemon over UDP. Stacktape does not add this wrapper to prebuilt Node.js artifacts.

Python 3.10–3.13, Java 11/17/21, and .NET 8 functions use the AWS-managed OpenTelemetry layer. Stacktape skips tracing with a deploy-time warning for unsupported runtimes or if the layer is unavailable in your region. It also skips layer instrumentation if the function uses a conflicting `AWS_LAMBDA_EXEC_WRAPPER` or a different AWS OpenTelemetry layer version.

### Container services

For a traced [web service](/resources/compute/web-service), private service, worker service, or multi-container workload, Stacktape adds an OpenTelemetry collector to the task. Configure your app to emit spans with an OpenTelemetry SDK. By default, Stacktape sets `OTEL_*` variables so the SDK sends spans to the collector over HTTP at `http://localhost:4318`.

The collector is non-essential, hard-capped at 256 MB of the task's memory, and given a low CPU weight (128 shares): if it fails or exceeds its memory limit, it is killed and the application keeps running with tracing degraded. Small tasks (512 MB) get noticeably tighter with tracing enabled, so consider one memory size up. EC2-based workloads (with `instanceTypes`) are not supported because their bridge networking cannot reach a sidecar on localhost; they are skipped with a warning.

### Environment variables

Stacktape sets `OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG` from your tracing configuration and warns if you supply conflicting values. In `OTEL_RESOURCE_ATTRIBUTES`, Stacktape sets `stacktape.project`, `stacktape.stage`, `stacktape.resource`, and `deployment.environment.name` and keeps your other attributes. You can override other defaults, including `OTEL_SERVICE_NAME`, which names the service in trace views.

## Account-level effects

The first deploy with tracing enabled switches on **X-Ray Transaction Search** for the whole AWS account and region. This is an account-level AWS setting, not a per-stack one:

- Spans from **all** X-Ray-instrumented workloads in the account (Stacktape-managed or not) are then stored in the `aws/spans` CloudWatch Logs log group.
- X-Ray creates the `aws/spans` log group with a 30-day retention, so spans are kept for 30 days. Stacktape does not change a retention that is already set; you can change it in CloudWatch Logs. Should X-Ray create the group without a retention, Stacktape sets the same 30 days instead of CloudWatch's default of keeping logs forever. An already-enabled Transaction Search setup is left exactly as found.
- Deleting the stack does **not** switch Transaction Search back off, because other workloads may rely on it.
- AWS takes several minutes to activate Transaction Search. The first deploy does not wait for it, so spans sent in those first minutes are not stored.

Span storage is priced by AWS at roughly $0.35 per GB ingested (plus CloudWatch Logs storage), and searching traces runs CloudWatch Logs Insights queries, which AWS bills by data scanned. With sampling and typical span sizes this is small; watch it on high-traffic stacks with `samplingRate: 1`.

## Viewing traces

The Console's **Traces** page searches recent traces per AWS account and region: filter by operation or service name, errors only, and time window. Opening a trace shows the waterfall (every span with per-service colors and timing) and each span's full attributes.

Because the `aws/spans` log group mixes spans from every project in the account, the Traces page requires an organization membership that is not limited to specific projects.

## Limits

- Tracing is skipped in [dev mode](/local-development/dev-mode-overview).
- AWS Lambda allows at most 5 layers per function; the tracing layer counts toward that limit.
- Very recent traces can take a minute or two to appear after the request runs.
