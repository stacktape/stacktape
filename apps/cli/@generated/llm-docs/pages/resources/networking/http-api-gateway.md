# HTTP API Gateway

Creates an AWS API Gateway V2 (HTTP API) endpoint that routes HTTP requests to [Lambda functions](/resources/compute/lambda-function), [multi-container workloads](/resources/compute/multi-container-workload), and [batch jobs](/resources/compute/batch-job). It includes automatic TLS, JSON access logging, built-in throttling, and pay-per-request pricing (~$1 per million requests, $0 when idle).


> Picture: One HTTP API, myApi, sends each request to the resource whose method and path match. GET /users goes to the function getUsers, anything under /shop/ to the multi-container workload shop, and POST /reports starts the batch job report.


Without `customDomains`, Stacktape serves the gateway on a `*.stacktape-app.com` domain automatically (see [Without an account](/without-an-account/overview) for account-free URLs).

## When to use

- **Per-route Lambda APIs**: map each method and path to a dedicated Lambda function.
- **Single-Lambda catch-all**: route `/{proxy+}` to one Lambda running Hono, Express, or FastAPI.
- **Mixed backends**: route some paths to Lambda and others to container workloads behind one URL.
- **Spiky or low traffic**: scales from zero to thousands of requests per second with no idle charge.

## When NOT to use

- **Always-on container services**: an [Application Load Balancer](/resources/networking/application-load-balancer) fits [web services](/resources/compute/web-service) better and adds header, query-param, and source-IP routing.
- **WebSockets**: HTTP API Gateway handles request-response HTTP only. Use [WebSocket API Gateway](/resources/networking/websocket-api-gateway) for Lambda WebSockets, or an [Application Load Balancer](/resources/networking/application-load-balancer) for container servers.
- **Non-HTTP protocols (TCP/TLS)**: use a [Network Load Balancer](/resources/networking/network-load-balancer).


## Feature Comparison

| Feature | HTTP API Gateway | Application Load Balancer |
| --- | --- | --- |
| Pricing model | ~$1/million requests | Flat hourly charge + LCU-based |
| Best for | Lambda functions | Container workloads |
| Scales to zero cost | yes | no |
| Routing options | Method + path | Method, path, headers, query params, source IPs |
| Route-level authorizers | yes | no |
| CDN attachable | yes | yes |


A load balancer bills every hour, even when nobody calls it, so it takes a lot of traffic before it costs less:


## Basic example

Declare the gateway on `HttpApiGateway` (TLS and JSON access logging are on by default) and attach routes on your compute resources via [HTTP triggers](/resources/triggers/http-triggers):


Example (TypeScript):

```typescript
import {
  defineConfig,
  HttpApiGateway,
  LambdaFunction,
  HttpApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({});

  const getUsers = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handlers/users.ts'
    }),
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: myApi,
        method: 'GET',
        path: '/users'
      })
    ]
  });

  return {
    resources: {
      myApi,
      getUsers
    }
  };
});
```


Reference the deployed URL with `myApi.url` or view it on the stage overview in the Console.

## Routing

Each target specifies the gateway name, `method` (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, or `*`), and `path`:

| Pattern | Example | Behavior |
|---------|---------|----------|
| Exact path | `/users` | Matches only `/users` |
| Path parameter | `/users/{id}` | Matches `/users/123`; `id` in `event.pathParameters` |
| Greedy (catch-all) | `/api/{proxy+}` | Matches any path starting with `/api/` |

Exact paths take priority over wildcards. For [multi-container workloads](/resources/compute/multi-container-workload), also set `containerPort` (Stacktape creates a VPC Link automatically). See [HTTP triggers](/resources/triggers/http-triggers).

### Catch-all pattern

Route an entire web framework (Hono, Express, FastAPI) to one Lambda:


Example (TypeScript):

```typescript
import {
  defineConfig,
  HttpApiGateway,
  LambdaFunction,
  HttpApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: myApi,
        method: '*',
        path: '/{proxy+}'
      })
    ]
  });

  return {
    resources: {
      myApi,
      api
    }
  };
});
```


`/{proxy+}` catches all non-root paths. To catch unmatched requests including `/`, use `path: '*'` with `method: '*'` (creates API Gateway's `$default` route).

### Route authorization

Attach authorizers per route on each `HttpApiIntegration`, not on the gateway. Rejected requests return the authorizer's status code (for example, IAM authorizers return `403`, not `401`). See [HTTP triggers](/resources/triggers/http-triggers) for supported authorizer types.

## CORS

Enable `cors` when browser frontends call the API from another origin. API Gateway then answers `OPTIONS` preflights directly and overrides any CORS headers from your code.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cors: {
      enabled: true,
      allowedOrigins: ['https://myapp.com', 'https://staging.myapp.com'],
      allowCredentials: true,
      maxAge: 86400
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


- With only `enabled: true`, Stacktape defaults to `allowedOrigins: ['*']`, standard AWS/JSON headers (`Content-Type`, `X-Amz-Date`, `Authorization`, `X-Api-Key`, `X-Amz-Security-Token`, `X-Amz-User-Agent`), and `allowedMethods` inferred from your routes plus `OPTIONS`.
- When setting `allowCredentials: true`, list explicit `allowedOrigins` instead of `'*'`.

## Custom domains

Add your root domain under **Configuration → Domains** in the Console (or run [`stacktape domain add`](/cli/domain-add) in the CLI) and wait until its status shows **Ready** before deploying. Stacktape maps the custom domain, attaches the regional ACM certificate, and creates the Route 53 alias record automatically.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    customDomains: [{ domainName: 'api.example.com' }]
  });

  return {
    resources: {
      myApi
    }
  };
});
```


For DNS outside Route 53, set both `disableDnsRecordCreation: true` and `customCertificateArn` (from the stack's region), then point a CNAME at `canonicalDomain`. See [Custom domains](/resources/networking/custom-domains).

## CDN

Set `cdn.enabled: true` to front the gateway with CloudFront for cacheable public responses, lower global latency, or `cdn`-scoped WAF (`cdn.useFirewall`). Skip it for fully dynamic, per-user APIs.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    cdn: {
      enabled: true,
      cloudfrontPriceClass: 'PriceClass_100'
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


See [CDN](/resources/networking/cdn) for price classes, caching, edge functions, and route rewrites.

## Access logging

Access logging is on by default (JSON format, 30-day retention), recording request ID, client IP, request time, method, route key, status code, protocol, and response length. View logs under **Observability → Logs** (or the gateway's **Logs** tab) in the Console, or tail them with [`stacktape logs`](/cli/logs).


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    logging: {
      format: 'JSON',
      retentionDays: 90
    }
  });

  return {
    resources: {
      myApi
    }
  };
});
```


`format` accepts `JSON` (default), `CLF`, `XML`, or `CSV`. Access logs support [log forwarding](/observability/log-forwarding) and `logClass` (`infrequent-access` cannot be combined with log forwarding). Set `logging.disabled: true` to turn logging off.

## Payload format

`payloadFormat` chooses the event shape passed to Lambda integrations:

| Version | Best for |
|---------|----------|
| `1.0` | Existing code expecting the v1 API Gateway event shape (default when omitted) |
| `2.0` | New projects: flatter event structure with less parsing |

Setting `payloadFormat` on the gateway applies to every route without its own override. All HTTP API events on the same Lambda must resolve to the same version. Hono's AWS Lambda adapter accepts both.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    payloadFormat: '2.0'
  });

  return {
    resources: {
      myApi
    }
  };
});
```


## Alarms

Define alarms in config, deploy, and monitor them under **Alerting → Alarms** in the Console (with destinations configured under **Alerting → Channels**):

- **`http-api-gateway-error-rate`**: fires when 4xx/5xx error percentage crosses `thresholdPercent`.
- **`http-api-gateway-latency`**: fires when request-to-response time crosses `thresholdMilliseconds` (supports `statistic`: `avg` default, `p90`, `p95`, `p99`, `min`, `max`, `sum`).


Example (TypeScript):

```typescript
import {
  defineConfig,
  HttpApiGateway,
  Alarm,
  HttpApiGatewayErrorRateTrigger,
  HttpApiGatewayLatencyTrigger
} from 'stacktape';

export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    alarms: [
      new Alarm({
        trigger: new HttpApiGatewayErrorRateTrigger({ thresholdPercent: 5 })
      }),
      new Alarm({
        trigger: new HttpApiGatewayLatencyTrigger({
          thresholdMilliseconds: 3000,
          statistic: 'p95'
        })
      })
    ]
  });

  return {
    resources: {
      myApi
    }
  };
});
```


Both triggers support `comparisonOperator` (default `GreaterThanThreshold`) and `evaluation` (`period`, default 60s; `evaluationPeriods`; `breachedPeriods`). See [Alarms](/observability/alarms).

## Referenceable parameters

Use `myApi.url` in TypeScript or `$ResourceParam('myApi', 'url')` in YAML.


## Referenceable Parameters: `http-api-gateway`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | Default domain name | `$ResourceParam("<<resource-name>>", "domain")` |
| `url` | Default URL | `$ResourceParam("<<resource-name>>", "url")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the HTTP Api Gateway (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |
| `customDomainUrls` | Comma-separated list of custom domain name URLs (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomainUrls")` |
| `customDomainUrl` | URL of the first custom domain name connected to this resource (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomainUrl")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


## API Reference


### Definition: `HttpApiGatewayProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/http-api-gateway` with definition name `HttpApiGatewayProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `alarms` | no | `Array<HttpApiGatewayAlarm>` | - |
| `cdn` | no | `CdnConfiguration` | - |
| `cors` | no | `HttpApiCorsConfig` | - |
| `customDomains` | no | `Array<DomainConfiguration>` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `logging` | no | `HttpApiAccessLogsConfig` | - |
| `payloadFormat` | no | `string: "1.0" \| "2.0"` | - |


## FAQ

### How much does HTTP API Gateway cost?

~$1 per million requests with no hourly base fee, plus standard AWS data-transfer-out charges ([API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/)).

### When should I use HTTP API Gateway vs an Application Load Balancer?

Use HTTP API Gateway for Lambda APIs with low or variable traffic so you pay nothing when idle. Use an [Application Load Balancer](/resources/networking/application-load-balancer) for always-on container services, richer routing (headers, query params, source IPs), gradual container deployments, or direct WAF.

### What is the maximum payload size?

[HTTP API Gateway](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html) caps payloads at 10 MB, and [synchronous Lambda invocations](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html) cap requests and buffered responses at 6 MB. For larger uploads or downloads, use S3 presigned URLs or a container behind an [Application Load Balancer](/resources/networking/application-load-balancer).

### Can I protect an HTTP API Gateway with a firewall (WAF)?

Not directly on `HttpApiGateway`. Enable `cdn` on the gateway and attach a `cdn`-scoped [WebAppFirewall](/resources/security/web-application-firewall) via `cdn.useFirewall`.
