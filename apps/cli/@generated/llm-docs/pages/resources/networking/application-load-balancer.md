# Application Load Balancer

A Stacktape Application Load Balancer creates an AWS ALB that routes HTTP and HTTPS traffic to container workloads, [Lambda functions](/resources/compute/lambda-function), and [batch jobs](/resources/compute/batch-job) by path, host, headers, query parameters, and source IPs. It has a flat ~$18/month base cost (AWS Free Tier eligible) and supports WebSockets, direct [firewall](/resources/security/web-application-firewall) attachment, and [gradual deployments](/deployment-and-lifecycle/gradual-deployments).

Without `customDomains` or a listener `customCertificateArns`, the load balancer needs a Console-provided `*.stacktape-app.com` domain (except an internal ALB whose custom listeners are HTTP-only). Deploying without the Console stops with `CONFIG_NEEDS_CONSOLE`.

## When to use

Use an Application Load Balancer for advanced HTTP routing or a persistent container WebSocket server. For high traffic, compare the hourly charge and Load Balancer Capacity Units (LCUs) with [HTTP API Gateway](/resources/networking/http-api-gateway) request charges. The break-even point depends on connections, traffic volume, and rule evaluations.

Common cases:

- **Container services**: long-running HTTP services behind one or more listeners.
- **Multiple services behind one endpoint**: route `/api/*` to one service and `/admin/*` to another using priority-ordered rules.
- **Container WebSocket servers**: keep framework-managed connections and server state in containers behind the ALB. For Lambda routes that scale to zero, use a [WebSocket API Gateway](/resources/networking/websocket-api-gateway).
- **Direct WAF protection**: attach a [web application firewall](/resources/security/web-application-firewall) directly to the ALB.
- **Gradual deployments**: canary and linear deployments of container workloads require an ALB. Lambda uses an alias to shift traffic.
- **Sustained high traffic**: an ALB can cost less per request when many small requests share connections.

## When NOT to use

- **Lambda APIs with low or variable traffic**: use an [HTTP API Gateway](/resources/networking/http-api-gateway), which costs nothing when idle. An ALB bills its ~$18/month base charge even at zero requests.
- **Non-HTTP protocols (TCP/TLS)**: use a [Network Load Balancer](/resources/networking/network-load-balancer).
- **Simple single-Lambda APIs**: if one function handles `/{proxy+}`, HTTP API Gateway is simpler and cheaper at low-to-moderate volume.


## Feature Comparison

| Feature | Application Load Balancer | HTTP API Gateway |
| --- | --- | --- |
| Pricing model | Flat ~$18/month + LCU-based | Pay-per-request |
| Best for | Container workloads | Lambda functions |
| Scales to zero cost | No | Yes |
| Routing options | Path, method, host, headers, query params, source IPs | Method + path |
| WebSocket support | Yes | No |
| Direct WAF attachment | Yes | No |
| Gradual container deployments | Yes | No |
| CDN attachable | Yes | Yes |


## Basic example

An `ApplicationLoadBalancer` resource defines the load balancer, listeners, domains, and optional CDN or firewall. Routes live on the target compute resources ([Lambda functions](/resources/compute/lambda-function), [multi-container workloads](/resources/compute/multi-container-workload), and [batch jobs](/resources/compute/batch-job)) that reference the ALB by name. [Web services](/resources/compute/web-service) and [private services](/resources/compute/private-service) can create their own ALB through `loadBalancing`.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({});

  return {
    resources: { myAlb }
  };
});
```


When `listeners` is omitted, Stacktape creates HTTPS on port 443 and HTTP on port 80 redirecting to HTTPS. [Lambda functions](/resources/compute/lambda-function) attach with an `ApplicationLoadBalancerIntegration` event; [multi-container workloads](/resources/compute/multi-container-workload) use the `application-load-balancer` container event and also require `containerPort`.

Reference the deployed ALB domain with `$ResourceParam('myAlb', 'domain')` or read it after deploy with [`stacktape param get`](/cli/param-get).

## Routing

On each target, set a `priority` unique to the listener. The lowest number runs first, and the first matching rule wins. If the ALB has custom listeners, set `listenerPort` on each integration.

| Condition | Example | Behavior |
|-----------|---------|----------|
| `paths` | `['/api/*', '/health']` | Match URL path. Supports `*` and `?` wildcards. Case-sensitive. |
| `methods` | `['GET', 'POST']` | Match HTTP method |
| `hosts` | `['api.example.com', '*.myapp.com']` | Match `Host` header. Supports wildcards. |
| `headers` | `[{ headerName: 'X-Tenant', values: ['acme'] }]` | Match header name and value (case-insensitive) |
| `queryParams` | `[{ paramName: 'version', values: ['v2'] }]` | Match query parameter (case-insensitive) |
| `sourceIps` | `['10.0.0.0/8']` | Match client IP in CIDR format |

Multiple conditions on one integration use AND logic; values within one condition array use OR logic. Leave gaps between priorities (such as 10, 20, 30) so you can insert rules later without renumbering.

For [multi-container workloads](/resources/compute/multi-container-workload), the integration also requires `containerPort`. See [HTTP triggers](/resources/triggers/http-triggers) for the full integration API.

### Multi-service routing

Route different URL prefixes to separate services through one ALB:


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
        loadBalancerName: 'myAlb',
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
        loadBalancerName: 'myAlb',
        priority: 20,
        paths: ['/orders', '/orders/*']
      })
    ]
  });

  return {
    resources: { myAlb, usersApi, ordersApi }
  };
});
```


Requests to `/users/123` match `usersApi` (priority 10), and `/orders/456` match `ordersApi` (priority 20). Requests that match no rule trigger the listener's `defaultAction` if configured, or return a `500` response otherwise.

## Listeners

By default, an ALB gets two listeners: HTTPS on port 443 and HTTP on port 80 redirecting to HTTPS. Add `listeners` only when you need a non-standard port, IP allowlisting (`whitelistIps`), or a custom redirect for unmatched requests (`defaultAction`).

Each custom listener requires `protocol` (`HTTP` or `HTTPS`) and `port`. Every HTTPS listener needs a TLS certificate, resolved in this order:

1. `customCertificateArns` on the listener.
2. Each domain's `customCertificateArn` or the ACM certificate requested with [`stacktape domain add`](/cli/domain-add) when `customDomains` is set.
3. The certificate of the `*.stacktape-app.com` default domain when neither is set (requires the [Stacktape Console](/cli/open-source-cli)).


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
    resources: { myAlb }
  };
});
```


`whitelistIps` restricts listener ingress at the ALB security group to the listed IPs or CIDR ranges; all other traffic is dropped before reaching your application.

`defaultAction` configures a redirect (`HTTP_301` or `HTTP_302`) for requests that match no rule. Redirect targets can use the placeholders `#{protocol}`, `#{host}`, `#{port}`, `#{path}`, and `#{query}`.

## Custom domains

Attach your own domain (such as `api.example.com`) with `customDomains`. For Route 53 DNS, run [`stacktape domain add`](/cli/domain-add) to create the [Route 53 hosted zone](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zones-working-with.html) and request certificates, then run it again after your registrar's nameservers point to Route 53. Wait until the certificate shows **Issued** in ACM before deploying; without an issued certificate in the stack's region, the deploy fails.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({
    customDomains: [{ domainName: 'api.example.com' }, { domainName: 'api-v2.example.com' }]
  });

  return {
    resources: { myAlb }
  };
});
```


With `customDomains`, Stacktape creates the Route 53 alias records and attaches the issued certificates by default. Pass `customCertificateArn` to use your own ACM certificate instead. If you manage DNS outside Route 53, set both `disableDnsRecordCreation: true` and `customCertificateArn`; the deploy rejects `disableDnsRecordCreation` without `customCertificateArn`.

Prefer the object form (`{ domainName: 'api.example.com' }`) so you can add certificate or DNS options later; the `string[]` shorthand is still accepted. See [Custom domains](/resources/networking/custom-domains) for external DNS setup and certificate rules.

## CDN

Set `cdn.enabled: true` to put CloudFront in front of the load balancer. Enable it when your API serves cacheable public responses or has globally distributed users. Skip it for fully dynamic, authenticated APIs where CloudFront adds request and transfer charges without caching benefit.

When deploying without the Console, an ALB CDN requires `cdn.customDomains`; otherwise the deploy stops with `CONFIG_NEEDS_CONSOLE`.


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
    resources: { myAlb }
  };
});
```


`cloudfrontPriceClass` picks edge region coverage: `PriceClass_100` (North America and Europe, lowest cost), `PriceClass_200` (adds Asia, Middle East, and Africa), or `PriceClass_All` (default, worldwide). If the ALB uses custom listeners, set `listenerPort` inside `cdn` to tell CloudFront which listener to target. See [CDN](/resources/networking/cdn) for cache policies, forwarding, and route rewrites.

## Firewall

Set `useFirewall` to the resource name of a regional [web application firewall](/resources/security/web-application-firewall) (`scope: 'regional'`) to protect internet-facing ALB traffic with rate limiting, IP blocking, geo-restriction, or managed rule groups. Skip WAF for internal ALBs or dev stages where the per-ACL, per-rule, and per-request AWS charges aren't justified.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const apiFirewall = new WebAppFirewall({
    scope: 'regional'
  });

  const myAlb = new ApplicationLoadBalancer({
    useFirewall: 'apiFirewall'
  });

  return {
    resources: { apiFirewall, myAlb }
  };
});
```


The regional firewall on `useFirewall` inspects requests that reach the ALB, including direct requests that bypass CloudFront. A `cdn`-scoped firewall on `cdn.useFirewall` inspects requests at the CloudFront edge.

## Internal load balancer

An ALB defaults to `interface: 'internet'`. Set `interface: 'internal'` for private access. Internal ALBs support the same routing rules, listeners, and alarms. Without `whitelistIps`, an internal listener allows the VPC CIDR in a dedicated VPC. In Stacktape's shared network it allows only the stage's security group.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const internalAlb = new ApplicationLoadBalancer({
    interface: 'internal'
  });

  return {
    resources: { internalAlb }
  };
});
```


## Alarms

Application Load Balancers support three alarm trigger types:

- `application-load-balancer-error-rate`: fires when the percentage of 4xx/5xx responses from targets breaches `thresholdPercent`.
- `application-load-balancer-unhealthy-targets`: compares the highest percentage of unhealthy targets across container target groups with `thresholdPercent`. Use `onlyIncludeTargets` to select services. The example below requires a container workload attached to `myAlb`.
- `application-load-balancer-custom`: alarms on other ALB CloudWatch metrics (see [Alarms](/observability/alarms)).

Configure notification targets (Slack, Microsoft Teams, email, Discord, webhook, or Console channels) per alarm in config and deploy to apply changes. [Export legacy Console rules](/observability/alarms#migrating-legacy-console-alarm-rules) into config, and use `disabledGlobalAlarms` to exclude named legacy rules during migration.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({
    alarms: [
      {
        trigger: {
          type: 'application-load-balancer-error-rate',
          properties: { thresholdPercent: 5 }
        }
      },
      {
        trigger: {
          type: 'application-load-balancer-unhealthy-targets',
          properties: { thresholdPercent: 50 }
        }
      }
    ]
  });

  return {
    resources: { myAlb }
  };
});
```


All three triggers support `comparisonOperator` (`GreaterThanThreshold` by default, `GreaterThanOrEqualToThreshold`, `LessThanThreshold`, `LessThanOrEqualToThreshold`). Under `evaluation`, `period` sets the length of each interval (default 60 seconds), `evaluationPeriods` sets how many intervals to check, and `breachedPeriods` sets how many must cross the threshold. See [Alarms](/observability/alarms) for details.

## Referenceable parameters

Use `$ResourceParam('myAlb', 'paramName')` in your config to reference ALB values after deployment.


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
| `customDomains` | no | `option-1 \| option-2` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `interface` | no | `string: "internal" \| "internet"` | `internet` |
| `listeners` | no | `Array<ApplicationLoadBalancerListener>` | - |
| `useFirewall` | no | `string` | - |


## FAQ

### How much does an Application Load Balancer cost?

AWS ALB charges a flat base fee of ~$18/month plus Load Balancer Capacity Units (LCUs) based on active connections, new connections, bandwidth, and rule evaluations. Check [AWS pricing](https://aws.amazon.com/elasticloadbalancing/pricing/) for your region. Because the base fee runs even with zero traffic, [HTTP API Gateway](/resources/networking/http-api-gateway) is cheaper for low or spiky volume.

### How do I route traffic to multiple services through one ALB?

Define routes on the target resources, not on the ALB. Add an `application-load-balancer` event to each [Lambda function](/resources/compute/lambda-function), [multi-container workload](/resources/compute/multi-container-workload), or [batch job](/resources/compute/batch-job) referencing the ALB name, a `priority` (lowest runs first, first match wins), and conditions such as `paths`, `methods`, or `hosts`. Leave gaps between priorities (10, 20, 30) so you can insert rules later. See [HTTP triggers](/resources/triggers/http-triggers) for the full integration options.

### What's the difference between an Application Load Balancer and a Network Load Balancer?

An Application Load Balancer works at Layer 7 (HTTP/HTTPS) and routes by URL path, host, headers, query parameters, and source IPs. A [Network Load Balancer](/resources/networking/network-load-balancer) works at Layer 4 (TCP/TLS) for non-HTTP protocols and routes by port only.

### When should I use an ALB vs HTTP API Gateway?

Use [HTTP API Gateway](/resources/networking/http-api-gateway) for Lambda-based HTTP APIs with low or variable traffic, and [WebSocket API Gateway](/resources/networking/websocket-api-gateway) for Lambda-backed WebSocket routes that scale to zero. Use an Application Load Balancer for container services, persistent container WebSocket servers, advanced HTTP routing (headers, query params, source IPs), [gradual container deployments](/deployment-and-lifecycle/gradual-deployments), or direct [WAF attachment](/resources/security/web-application-firewall).

### Does the Application Load Balancer support WebSockets?

Yes. AWS ALB supports WebSocket upgrades on HTTP and HTTPS listeners and holds the persistent bidirectional connection to your container backend (for example, Socket.IO or `ws`). For Lambda-backed WebSocket routes billed per message and connection minute, use a [WebSocket API Gateway](/resources/networking/websocket-api-gateway).

### Why isn't my health check configured on the Application Load Balancer resource?

Health-check paths and thresholds live on the target workload, not on the ALB. AWS ALB probes registered container targets and pulls unhealthy instances out of rotation automatically. Configure health checks on your [web service](/resources/compute/web-service) or [multi-container workload](/resources/compute/multi-container-workload), and add an `application-load-balancer-unhealthy-targets` alarm to be alerted when targets fail.
