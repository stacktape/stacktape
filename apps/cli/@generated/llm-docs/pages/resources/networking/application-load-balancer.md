# Application Load Balancer

Creates an AWS Application Load Balancer (ALB) that routes HTTP and HTTPS traffic to container workloads, [Lambda functions](/resources/compute/lambda-function), and [batch jobs](/resources/compute/batch-job) by path, host, headers, query parameters, and source IPs. It starts at ~$29/month (about $18 for the load balancer, which is AWS Free Tier eligible, and $11 for its three public IPv4 addresses) plus Load Balancer Capacity Units (LCUs), and supports WebSockets, direct [WAF](/resources/security/web-application-firewall) attachment, and [gradual deployments](/deployment-and-lifecycle/gradual-deployments).

Without `customDomains`, Stacktape serves the ALB on an HTTPS `*.stacktape-app.com` domain automatically (without a Stacktape account, set `customDomains` or listener `customCertificateArns`; see [Without an account](/without-an-account/overview)).

## When to use

- **Container services**: long-running HTTP services behind one or more listeners.
- **Multi-service routing**: send `/api/*` to one service and `/admin/*` to another using priority-ordered rules.
- **Container WebSocket servers**: persistent connections and server-side state (such as Socket.IO or `ws`). For Lambda routes that scale to zero, use [WebSocket API Gateway](/resources/networking/websocket-api-gateway).
- **Direct WAF protection**: attach a regional [web application firewall](/resources/security/web-application-firewall) directly to the ALB.
- **Gradual container deployments**: canary and linear shifts for container workloads require an ALB.
- **Sustained high volume**: can cost less per request than [HTTP API Gateway](/resources/networking/http-api-gateway) when many requests share connections.

## When NOT to use

- **Low or variable Lambda traffic**: use [HTTP API Gateway](/resources/networking/http-api-gateway), which costs nothing when idle. An ALB bills ~$29/month even at zero requests.
- **Non-HTTP protocols (TCP/TLS)**: use a [Network Load Balancer](/resources/networking/network-load-balancer).
- **Single-Lambda catch-all APIs**: HTTP API Gateway is simpler and cheaper at low-to-moderate volume.


## Feature Comparison

| Feature | Application Load Balancer | HTTP API Gateway |
| --- | --- | --- |
| Pricing model | Flat ~$29/month + LCU-based | Pay-per-request |
| Best for | Container workloads | Lambda functions |
| Scales to zero cost | No | Yes |
| Routing options | Path, method, host, headers, query params, source IPs | Method + path |
| WebSocket support | Yes | No |
| Direct WAF attachment | Yes | No |
| Gradual container deployments | Yes | No |
| CDN attachable | Yes | Yes |


## Basic example

Define the load balancer, listeners, domains, CDN, or firewall on `ApplicationLoadBalancer`. Define routes on the target compute resources ([Lambda functions](/resources/compute/lambda-function), [multi-container workloads](/resources/compute/multi-container-workload), or [batch jobs](/resources/compute/batch-job)). [Web services](/resources/compute/web-service) and [private services](/resources/compute/private-service) can also create their own ALB via `loadBalancing`.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({});

  return {
    resources: {
      myAlb
    }
  };
});
```


Omitting `listeners` creates HTTPS on port 443 and HTTP on port 80 redirecting to HTTPS. Reference the deployed domain with `myAlb.domain`, or inspect it on the stage overview in the Console or via [`stacktape param get`](/cli/param-get).

## Routing

Each target integration needs a unique `priority` per listener (lowest runs first, first match wins). Leave gaps (10, 20, 30) so you can insert rules later. If you use custom listeners, set `listenerPort` on each integration; [multi-container workloads](/resources/compute/multi-container-workload) also require `containerPort`.

| Condition | Example | Behavior |
|-----------|---------|----------|
| `paths` | `['/api/*', '/health']` | URL path with `*` and `?` wildcards (case-sensitive) |
| `methods` | `['GET', 'POST']` | HTTP method |
| `hosts` | `['api.example.com', '*.myapp.com']` | `Host` header (supports wildcards) |
| `headers` | `[{ headerName: 'X-Tenant', values: ['acme'] }]` | Header name and value (case-insensitive) |
| `queryParams` | `[{ paramName: 'version', values: ['v2'] }]` | Query parameter (case-insensitive) |
| `sourceIps` | `['10.0.0.0/8']` | Client IP in CIDR format |

Conditions on one integration combine with AND; values inside one array combine with OR. See [HTTP triggers](/resources/triggers/http-triggers) for all integration options.

The load balancer checks the rules from the lowest priority number up and stops at the first that matches. Put the narrow rules first:


> Picture: The load balancer myAlb checks its rules in order of priority. Priority 10 sends requests with the header X-Tenant: acme to acmeApi. Priority 20 sends requests for admin.example.com to admin. Priority 30 sends everything under /api/ to api. A request for /api/orders with the header X-Tenant: acme goes to acmeApi, because priority 10 is checked first.


### Multi-service routing


Example (TypeScript):

```typescript
import {
  defineConfig,
  ApplicationLoadBalancer,
  LambdaFunction,
  ApplicationLoadBalancerIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({});

  const usersApi = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/users.ts'
    }),
    events: [
      new ApplicationLoadBalancerIntegration({
        loadBalancerName: myAlb,
        priority: 10,
        paths: ['/users', '/users/*']
      })
    ]
  });

  const ordersApi = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/orders.ts'
    }),
    events: [
      new ApplicationLoadBalancerIntegration({
        loadBalancerName: myAlb,
        priority: 20,
        paths: ['/orders', '/orders/*']
      })
    ]
  });

  return {
    resources: {
      myAlb,
      usersApi,
      ordersApi
    }
  };
});
```


Unmatched requests trigger the listener's `defaultAction` if set, or return `500`.

## Listeners

Add `listeners` only when you need custom ports, IP allowlisting (`whitelistIps`), or a fallback redirect (`defaultAction`). Each listener requires `protocol` (`HTTP` or `HTTPS`) and `port`.

HTTPS listeners resolve their TLS certificate in order:

1. `customCertificateArns` on the listener.
2. Certificates matching `customDomains` (`customCertificateArn` or ACM certificates set up in Route 53).
3. The default `*.stacktape-app.com` certificate.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({
    customDomains: [{ domainName: 'api.example.com' }],
    listeners: [
      {
        protocol: 'HTTPS',
        port: 443,
        whitelistIps: ['10.0.0.0/8', '192.168.1.0/24']
      },
      {
        protocol: 'HTTP',
        port: 80
      }
    ]
  });

  return {
    resources: {
      myAlb
    }
  };
});
```


- `whitelistIps`: restricts ingress at the ALB security group to the listed IPs or CIDR ranges.
- `defaultAction`: redirects unmatched requests (`HTTP_301` or `HTTP_302`), supporting `#{protocol}`, `#{host}`, `#{port}`, `#{path}`, and `#{query}` placeholders.

## Custom domains

Add your root domain under **Configuration → Domains** in the Console (or run [`stacktape domain add`](/cli/domain-add) in the CLI) and wait until its status shows **Ready** before deploying. Stacktape then attaches the issued regional certificate and creates the Route 53 alias records automatically.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({
    customDomains: [{ domainName: 'api.example.com' }, { domainName: 'api-v2.example.com' }]
  });

  return {
    resources: {
      myAlb
    }
  };
});
```


For DNS managed outside Route 53, set both `disableDnsRecordCreation: true` and `customCertificateArn` (deploy rejects `disableDnsRecordCreation` without `customCertificateArn`). See [Custom domains](/resources/networking/custom-domains) for external DNS steps and certificate rules.

## CDN

Set `cdn.enabled: true` to front the ALB with CloudFront for cacheable public responses or global latency reduction. Skip it for fully dynamic, authenticated APIs where caching doesn't apply.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({
    customDomains: [{ domainName: 'api.example.com' }],
    cdn: {
      enabled: true,
      cloudfrontPriceClass: 'PriceClass_100'
    }
  });

  return {
    resources: {
      myAlb
    }
  };
});
```


Use `cloudfrontPriceClass` to control edge regions (`PriceClass_100` for NA/Europe, `PriceClass_200` adding Asia/ME/Africa, or `PriceClass_All` default). With custom listeners, set `cdn.listenerPort` to tell CloudFront which listener to target. See [CDN](/resources/networking/cdn).

## Firewall

Attach a regional [web application firewall](/resources/security/web-application-firewall) (`scope: 'regional'`) via `useFirewall` for rate limiting, IP blocking, geo-restriction, or managed rule groups. Skip WAF on internal ALBs or dev stages to avoid per-ACL, per-rule, and per-request charges.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const apiFirewall = new WebAppFirewall({
    scope: 'regional'
  });

  const myAlb = new ApplicationLoadBalancer({
    useFirewall: apiFirewall
  });

  return {
    resources: {
      apiFirewall,
      myAlb
    }
  };
});
```


A regional firewall on `useFirewall` inspects traffic hitting the ALB directly; a `cdn`-scoped firewall on `cdn.useFirewall` inspects traffic at the CloudFront edge.

## Internal load balancer

`interface` defaults to `'internet'`. Set `interface: 'internal'` for private VPC-only access with the same routing rules, listeners, and alarms. Without `whitelistIps`, an internal listener allows the VPC CIDR in a dedicated VPC, or only the stage's security group in Stacktape's shared network.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const internalAlb = new ApplicationLoadBalancer({
    interface: 'internal'
  });

  return {
    resources: {
      internalAlb
    }
  };
});
```


## Alarms

Define ALB alarms in config, deploy, and monitor them under **Alerting → Alarms** in the Console (configure notifications under **Alerting → Channels**):

- `application-load-balancer-error-rate`: fires when target 4xx/5xx responses cross `thresholdPercent`.
- `application-load-balancer-unhealthy-targets`: fires when the highest unhealthy target percentage across attached container target groups crosses `thresholdPercent` (filter with `onlyIncludeTargets`).
- `application-load-balancer-custom`: alarms on other ALB CloudWatch metrics.


Example (TypeScript):

```typescript
import {
  defineConfig,
  ApplicationLoadBalancer,
  Alarm,
  ApplicationLoadBalancerErrorRateTrigger,
  ApplicationLoadBalancerUnhealthyTargetsTrigger
} from 'stacktape';

export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({
    alarms: [
      new Alarm({
        trigger: new ApplicationLoadBalancerErrorRateTrigger({ thresholdPercent: 5 })
      }),
      new Alarm({
        trigger: new ApplicationLoadBalancerUnhealthyTargetsTrigger({ thresholdPercent: 50 })
      })
    ]
  });

  return {
    resources: {
      myAlb
    }
  };
});
```


All three support `comparisonOperator` (default `GreaterThanThreshold`) and `evaluation` (`period`, default 60s; `evaluationPeriods`; `breachedPeriods`). See [Alarms](/observability/alarms).

## Referenceable parameters

Use `myAlb.domain` in TypeScript or `$ResourceParam('myAlb', 'domain')` in YAML.


## Referenceable Parameters: `application-load-balancer`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | default domain name of load balancer | `$ResourceParam("<<resource-name>>", "domain")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the Load balancer (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


## API Reference


### Definition: `ApplicationLoadBalancerProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/application-load-balancer` with definition name `ApplicationLoadBalancerProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `alarms` | no | `Array<ApplicationLoadBalancerAlarm>` | - |
| `cdn` | no | `ApplicationLoadBalancerCdnConfiguration` | - |
| `customDomains` | no | `string[] \| DomainConfiguration[]` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `interface` | no | `string: "internal" \| "internet"` | `internet` |
| `listeners` | no | `Array<ApplicationLoadBalancerListener>` | - |
| `useFirewall` | no | `string` | - |


## FAQ

### How much does an Application Load Balancer cost?

A flat ~$29/month (about $18 for the load balancer and $11 for its three public IPv4 addresses, which an internal load balancer does not have) plus LCU charges based on connections, bandwidth, and rule evaluations (see [AWS pricing](https://aws.amazon.com/elasticloadbalancing/pricing/)). Because it bills even at zero traffic, [HTTP API Gateway](/resources/networking/http-api-gateway) costs less for low or spiky volume, [up to about 28 million requests a month](/resources/networking/http-api-gateway#when-not-to-use).

### When should I use an ALB vs HTTP API Gateway or NLB?

Use ALB for container services, container WebSockets, advanced HTTP routing (headers, query params, source IPs), gradual container deployments, or direct WAF. Use [HTTP API Gateway](/resources/networking/http-api-gateway) for pay-per-request Lambda APIs, and [Network Load Balancer](/resources/networking/network-load-balancer) for raw TCP/TLS protocols.

### Does an Application Load Balancer support WebSockets?

Yes. ALB upgrades WebSocket connections on HTTP/HTTPS listeners and holds persistent connections to your containers (such as Socket.IO or `ws`). For serverless Lambda WebSockets, use [WebSocket API Gateway](/resources/networking/websocket-api-gateway).

### Where do I configure health checks?

Health-check paths and thresholds live on the target [web service](/resources/compute/web-service) or [multi-container workload](/resources/compute/multi-container-workload), not on the ALB. AWS automatically removes unhealthy container targets from rotation; add an `application-load-balancer-unhealthy-targets` alarm to be notified when they fail.
