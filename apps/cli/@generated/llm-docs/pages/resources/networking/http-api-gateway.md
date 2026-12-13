# HTTP API Gateway

A Stacktape HTTP API Gateway creates an AWS API Gateway V2 (HTTP API) endpoint that routes HTTP requests to [Lambda functions](/resources/compute/lambda-function), [multi-container workloads](/resources/compute/multi-container-workload), and [batch jobs](/resources/compute/batch-job). It includes automatic TLS, access logging, built-in throttling, and pay-per-request pricing at ~$1 per million requests with no idle charge.

Without `customDomains`, Stacktape serves the gateway on a `*.stacktape-app.com` default domain when connected to the Console, or on AWS's generated API Gateway URL when deploying without the Console.

## When to use

Use HTTP API Gateway for serverless HTTP APIs with variable or low-to-moderate traffic:

- **Per-route Lambda APIs**: map each method and path to a dedicated Lambda function.
- **Single-Lambda catch-all**: route `/{proxy+}` to one Lambda running Hono, Express, or FastAPI.
- **Mixed backends**: route some paths to Lambda functions and others to container workloads behind one URL.
- **Spiky traffic**: scales from zero to thousands of requests per second and costs nothing when idle.

## When NOT to use

- **Always-on container services**: an [Application Load Balancer](/resources/networking/application-load-balancer) fits [web services](/resources/compute/web-service) better and adds routing by headers, query params, and source IPs.
- **Sustained high volume**: compare API Gateway request charges with the ALB's hourly fee and usage charges. The break-even point depends on connections, traffic volume, and rule evaluations.
- **WebSockets**: HTTP API Gateway handles request-response HTTP only. Use a [WebSocket API Gateway](/resources/networking/websocket-api-gateway) for Lambda-backed WebSocket routes, or an [Application Load Balancer](/resources/networking/application-load-balancer) for a persistent container server.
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


## Basic example

An `HttpApiGateway` resource defines the gateway itself. Routes live on the compute resources ([Lambda functions](/resources/compute/lambda-function), [multi-container workloads](/resources/compute/multi-container-workload), or [batch jobs](/resources/compute/batch-job)) that attach via [HTTP triggers](/resources/triggers/http-triggers).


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
        httpApiGatewayName: 'myApi',
        method: 'GET',
        path: '/users'
      })
    ]
  });

  return {
    resources: { myApi, getUsers }
  };
});
```


The gateway needs no properties because TLS and JSON access logging are on by default. The `getUsers` function registers `GET /users` through its `HttpApiIntegration` event.

Reference the deployed URL with `$ResourceParam('myApi', 'url')`, or expose it in `stackConfig.outputs` to print it after every deploy.

## Routing

Each target resource declares the gateway name, HTTP `method` (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, or `*` for any method), and `path`:

| Pattern | Example | Behavior |
|---------|---------|----------|
| Exact path | `/users` | Matches only `/users` |
| Path parameter | `/users/{id}` | Matches `/users/123`; `id` available in `event.pathParameters` |
| Greedy (catch-all) | `/api/{proxy+}` | Matches any path starting with `/api/` |

Exact paths take precedence over wildcards. For [multi-container workloads](/resources/compute/multi-container-workload), the integration also requires `containerPort` (Stacktape creates a VPC Link automatically when a container attaches). See [HTTP triggers](/resources/triggers/http-triggers) for the full integration API.

### Catch-all pattern

For frameworks like Hono, Express, or FastAPI that handle routing internally, use a single Lambda with a greedy path:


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
        httpApiGatewayName: 'myApi',
        method: '*',
        path: '/{proxy+}'
      })
    ]
  });

  return {
    resources: { myApi, api }
  };
});
```


`/{proxy+}` sends non-root paths to the framework in your Lambda. To catch unmatched requests including `/`, use `path: '*'` with `method: '*'`. Stacktape creates API Gateway's `$default` route for that combination.

### Route authorization

Each HTTP API integration can define an authorizer that runs before the target is invoked. Rejection status depends on the authorizer type and failure (for example, IAM authorizers return `403 Forbidden`, not `401`). Authorization is configured per route on the integration, not on the gateway. See [HTTP triggers](/resources/triggers/http-triggers) for supported authorizers.

## CORS

Enable `cors` when browser frontends call the API from another origin. When enabled, API Gateway answers preflight `OPTIONS` requests itself and overrides any CORS headers set by your application code. Skip this if your API is called only by servers, mobile apps, or same-origin pages.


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
    resources: { myApi }
  };
});
```


With only `enabled: true`, Stacktape defaults to `allowedOrigins: ['*']`, standard AWS/JSON headers (`Content-Type`, `X-Amz-Date`, `Authorization`, `X-Api-Key`, `X-Amz-Security-Token`, `X-Amz-User-Agent`), and `allowedMethods` inferred from your attached routes plus `OPTIONS`.

Set `allowCredentials: true` for credentialed cross-origin requests, such as requests that include cookies. List explicit `allowedOrigins` in that case. `maxAge` (seconds) controls how long browsers cache preflight responses (`86400` = 24 hours).

## Custom domains

Attach your own domain (such as `api.example.com`) with `customDomains`. For Route 53 DNS, run [`stacktape domain add`](/cli/domain-add) to create the [Route 53 hosted zone](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zones-working-with.html) and request certificates. If you just created the zone, run the command again once your nameservers point to Route 53. Wait until ACM shows **Issued** before deploying. Stacktape creates the API Gateway custom domain, maps it to the gateway, attaches the issued certificate, and creates the Route 53 alias record.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    customDomains: [{ domainName: 'api.example.com' }]
  });

  return {
    resources: { myApi }
  };
});
```


You can attach multiple domains to one gateway. To use your own ACM certificate (from the stack's region), pass `customCertificateArn`. If you manage DNS outside Route 53, set both `disableDnsRecordCreation: true` and `customCertificateArn`, then point a CNAME at the gateway's regional domain name (`canonicalDomain`). Setting `disableDnsRecordCreation: true` alone only skips creating the Route 53 record; it still requires an issued certificate from Route 53 setup.

See [Custom domains](/resources/networking/custom-domains) for the full external DNS procedure and certificate rules.

## CDN

Set `cdn.enabled: true` to put CloudFront in front of the HTTP API Gateway. Enable it for cacheable public responses or global latency reduction; skip it for fully dynamic, user-specific APIs where CloudFront adds request and transfer charges without caching benefit.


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
    resources: { myApi }
  };
});
```


`cloudfrontPriceClass` controls edge coverage: `PriceClass_100` (North America and Europe, lowest cost), `PriceClass_200` (adds Asia, Middle East, and Africa), or `PriceClass_All` (default, worldwide). WAF protection for an HTTP API Gateway is attached on the CDN (`cdn.useFirewall`). See [CDN](/resources/networking/cdn) for caching, custom domains, edge functions, and route rewrites.

## Access logging

Access logging is on by default and records request ID, client IP, request time, HTTP method, route key, status code, protocol, and response length. View logs with [`stacktape logs`](/cli/logs) or in the Stacktape Console.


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
    resources: { myApi }
  };
});
```


`format` accepts `JSON` (default), `CLF`, `XML`, or `CSV`. `retentionDays` defaults to `30` (allowed values: 1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1827, or 3653).

Access logs support [log forwarding](/observability/log-forwarding) and `logClass` (`infrequent-access` cannot be combined with log forwarding). Set `logging.disabled: true` to turn access logging off.

## Payload format

`payloadFormat` selects the event shape sent to Lambda integrations:

| Version | Best for |
|---------|----------|
| `1.0` | Existing code expecting the v1 API Gateway event shape |
| `2.0` | New projects: flatter event structure with less parsing code |

When omitted on the gateway, integrations default to `1.0` unless overridden per route. Setting `payloadFormat` on the gateway applies to every route that does not set its own. All HTTP API events on the same Lambda must resolve to the same payload format. Hono's AWS Lambda adapter accepts both versions.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    payloadFormat: '2.0'
  });

  return {
    resources: { myApi }
  };
});
```


## Alarms

HTTP API Gateway supports two alarm trigger types: **error rate** (`http-api-gateway-error-rate`, percentage of 4xx/5xx responses) and **latency** (`http-api-gateway-latency`, request-to-response time). Configure notification channels (Slack, Microsoft Teams, email, Discord, webhook, or Console channels) per alarm in config and deploy to apply changes. [Export legacy Console rules](/observability/alarms#migrating-legacy-console-alarm-rules) into config.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    alarms: [
      {
        trigger: {
          type: 'http-api-gateway-error-rate',
          properties: { thresholdPercent: 5 }
        }
      },
      {
        trigger: {
          type: 'http-api-gateway-latency',
          properties: {
            thresholdMilliseconds: 3000,
            statistic: 'p95'
          }
        }
      }
    ]
  });

  return {
    resources: { myApi }
  };
});
```


With the default `comparisonOperator` (`GreaterThanThreshold`), the example alarms fire when 4xx/5xx errors exceed 5% or p95 latency exceeds 3000 ms. `http-api-gateway-latency` supports `statistic` (`avg` default, `p90`, `p95`, `p99`, `min`, `max`, `sum`); `http-api-gateway-error-rate` does not. Both support `comparisonOperator` (`GreaterThanThreshold`, `GreaterThanOrEqualToThreshold`, `LessThanThreshold`, `LessThanOrEqualToThreshold`) and `evaluation` (`period`, default 60 seconds; `evaluationPeriods`; `breachedPeriods`).

List named legacy Console rules in `disabledGlobalAlarms` to exclude them during migration. See [Alarms](/observability/alarms) for full details.

## Referenceable parameters

Use `$ResourceParam('myApi', 'paramName')` in your config to reference gateway values after deployment.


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

### How much does AWS API Gateway HTTP API cost?

~$1 per million requests with no hourly base fee, plus standard AWS data-transfer-out charges. Check [API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/) for the free tier or credits that apply to your account.

### How do I add routes to my HTTP API Gateway?

Add `http-api-gateway` (`HttpApiIntegration`) events to your [Lambda functions](/resources/compute/lambda-function), [multi-container workloads](/resources/compute/multi-container-workload), or [batch jobs](/resources/compute/batch-job), referencing the gateway by name with `method` and `path` (and `containerPort` for container workloads). See [HTTP triggers](/resources/triggers/http-triggers).

### When should I use HTTP API Gateway vs an Application Load Balancer?

Use HTTP API Gateway for Lambda APIs with low or variable traffic so you pay nothing when idle. Use an [Application Load Balancer](/resources/networking/application-load-balancer) for always-on container services, richer routing (headers, query params, source IPs), gradual container deployments, or direct WAF attachment.

### Does HTTP API Gateway support WebSockets?

No. Use a [WebSocket API Gateway](/resources/networking/websocket-api-gateway) for Lambda-backed WebSocket routes, or an [Application Load Balancer](/resources/networking/application-load-balancer) for a persistent container WebSocket server such as Socket.IO or `ws`.

### What is the maximum payload size for HTTP API Gateway?

[HTTP API Gateway](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html) limits payloads to 10 MB. For [synchronous Lambda invocations](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html), the request event and buffered response each have a 6 MB limit, including the JSON wrapper. For larger transfers, use S3 presigned URLs or a container behind an [Application Load Balancer](/resources/networking/application-load-balancer).

### Can I protect my API Gateway with a firewall?

Not directly on `HttpApiGateway`. Enable `cdn` on the gateway and attach a `cdn`-scoped [WebAppFirewall](/resources/security/web-application-firewall) via `cdn.useFirewall`. See [CDN](/resources/networking/cdn) and [Web Application Firewall](/resources/security/web-application-firewall).
