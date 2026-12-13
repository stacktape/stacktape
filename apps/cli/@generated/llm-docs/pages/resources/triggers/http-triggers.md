# HTTP Triggers

HTTP triggers route incoming web requests to [Lambda functions](/resources/compute/lambda-function), [container workloads](/resources/compute/multi-container-workload), and [batch jobs](/resources/compute/batch-job). Two integration types are available: [HTTP API Gateway](/resources/networking/http-api-gateway) for routing by method and path, and [Application Load Balancer](/resources/networking/application-load-balancer) for routing by paths, methods, hosts, headers, query parameters, and source IP addresses. [Web services](/resources/compute/web-service) and [private services](/resources/compute/private-service) configure HTTP routing directly on the resource instead of using event triggers.

HTTP requests are handled individually. For a batch job, the HTTP response confirms that the job's state machine started. It doesn't wait for completion. For other event sources, see [Triggers overview](/resources/triggers/overview).

## Choosing a trigger type

Pick between HTTP API Gateway and Application Load Balancer based on routing rules, traffic pattern, and whether you want gateway-level authorization:


## Feature Comparison

| Feature | HTTP API Gateway | Application Load Balancer |
| --- | --- | --- |
| Best for | Serverless APIs, simple routing | Complex routing, container workloads |
| Route dimensions | Method + path | Method, path, headers, query params, hosts, source IPs |
| Route evaluation | Specificity-based (most specific wins) | Priority-based (lowest number wins) |
| Built-in authorization | yes | no |
| Payload format options | 1.0 and 2.0 | ALB event format only |
| Works with Lambda functions | yes | yes |
| Works with container workloads | yes | yes |
| Pricing model | Per-request, no idle cost | Hourly + capacity units |


**Use HTTP API Gateway** when you route only by method and path and want per-request pricing with zero idle cost.

**Use an Application Load Balancer** when you need routing by headers, query parameters, hostnames, or source IPs, or when you want to serve Lambda functions and container workloads behind one endpoint. ALBs bill hourly regardless of traffic, so they make more sense for steady traffic.

For Layer 4 TCP/TLS traffic on container workloads, see [Network Load Balancers](/resources/networking/network-load-balancer).

## HTTP API Gateway integration

An HTTP API Gateway integration routes requests matching a `method` and `path` to a [Lambda function](/resources/compute/lambda-function), [container workload](/resources/compute/multi-container-workload), or [batch job](/resources/compute/batch-job). Define the [HTTP API Gateway](/resources/networking/http-api-gateway) as its own resource and reference it by `httpApiGatewayName`. Routes match by specificity, so exact paths take priority over wildcards. Stacktape caps the API Gateway Lambda integration timeout at 29 seconds.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: 'apiGateway',
        method: '*',
        path: '/{proxy+}'
      })
    ]
  });

  return {
    resources: { apiGateway, api }
  };
});
```


Here `method: '*'` and `path: '/{proxy+}'` route all methods on non-root paths to one Lambda function. Add a separate route for `/` if your app serves the root path.

### Route matching

HTTP API Gateway matches three path shapes (most specific wins):

1. **Exact paths** (`/users`): match one URL exactly.
2. **Parameterized paths** (`/users/{id}`): capture a segment in `event.pathParameters.id`.
3. **Greedy paths** (`/users/{proxy+}`): match `/users/123`, `/users/123/posts`, and any deeper path.

`method` accepts `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, or `*` (any method). You can bind separate functions to `GET /users` and `POST /users` on the same gateway, or set both `method` and `path` to `'*'` for the default route, which handles unmatched requests including `/`.

### Payload format

`payloadFormat` selects the API Gateway event format passed to a Lambda function:

- **`'1.0'` (default):** the v1 event envelope with `requestContext`, `headers`, `multiValueHeaders`, and `queryStringParameters`.
- **`'2.0'`:** a flatter format with a dedicated `cookies` field and simplified headers and query parameters.

If omitted on the event, Stacktape uses the referenced `http-api-gateway`'s `payloadFormat` or falls back to `'1.0'`. Every `http-api-gateway` event on the same Lambda function must use the same `payloadFormat`; mixing `'1.0'` and `'2.0'` on one function fails config validation. See the [AWS HTTP API payload format docs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html) for the full field comparison.

### Authorization

HTTP API Gateway integrations accept an optional `authorizer`:

- **`cognito`:** validates JWTs issued by a [user auth pool](/resources/security/user-auth-pool); rejects unauthorized requests with `401`.
- **`lambda`:** runs a custom Lambda authorizer function.
- **`aws-iam`:** requires callers to sign requests with AWS Signature Version 4 using credentials allowed to call `execute-api:Invoke`.

Application Load Balancer integrations do not support built-in authorizers; handle auth in your application middleware instead.

## ALB integration

An [Application Load Balancer](/resources/networking/application-load-balancer) integration routes requests that match a combination of paths, methods, hostnames, headers, query parameters, and source IPs. Rules are evaluated by numeric `priority` from lowest to highest, and the first match handles the request. Lambda functions use `ApplicationLoadBalancerIntegration`; container workloads use `ContainerWorkloadLoadBalancerIntegration` (`type: 'application-load-balancer'`), which adds a required `containerPort`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  ApplicationLoadBalancer,
  ApplicationLoadBalancerIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const alb = new ApplicationLoadBalancer({});

  const usersApi = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/users.ts'
    }),
    events: [
      new ApplicationLoadBalancerIntegration({
        loadBalancerName: 'alb',
        priority: 10,
        paths: ['/users', '/users/*'],
        methods: ['GET', 'POST', 'PUT']
      })
    ]
  });

  return {
    resources: { alb, usersApi }
  };
});
```


Here `usersApi` handles GET, POST, and PUT on `/users` and `/users/*` at `priority: 10`. This uses all five [match evaluations allowed per ALB rule](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/rule-condition-types.html). Omit `methods` to match all HTTP methods.

### Routing conditions

All configured conditions on a rule must match (AND). Within a single list condition (`paths`, `methods`, `hosts`, `sourceIps`, or a header/query `values` list), any listed value satisfies that condition (OR):

| Condition | Description | Matching behavior |
|-----------|-------------|-------------------|
| `paths` | URL paths (e.g., `/users`, `/api/*`) | Case-sensitive; supports `*` and `?` wildcards |
| `methods` | HTTP methods (e.g., `GET`, `POST`) | Exact match |
| `hosts` | Hostnames from the `Host` header | Supports `*` and `?` wildcards (e.g., `*.example.com`) |
| `headers` | `headerName` + `values` | Case-insensitive value comparison |
| `queryParams` | `paramName` + `values` | Case-insensitive value comparison |
| `sourceIps` | Client CIDR blocks | Matches the proxy IP if the client sits behind a proxy |

### Rule priority

`priority` is required and must be unique across all rules on the same listener. The lowest number runs first, and the first matching rule handles the request. Leave gaps between numbers (10, 20, 30) so you can insert rules later without renumbering. If the load balancer defines custom listeners, you must set `listenerPort`. Otherwise, omit it.

## Container workloads

[Multi-container workloads](/resources/compute/multi-container-workload) attach `http-api-gateway` and `application-load-balancer` events inside each container's `events` array, using the same routing properties as Lambda functions plus a required `containerPort`. ([Web services](/resources/compute/web-service) and [private services](/resources/compute/private-service) configure HTTP networking on the resource directly.)

Container workloads also support three non-HTTP / internal event types:

- **`service-connect`:** exposes a container port to other compute resources in the same stack as `protocol://alias:port` (for example, `http://my-service:8080`). Supports `protocol` (`http`, `http2`, or `grpc`) for protocol-specific metrics.
- **`workload-internal`:** opens a port only to other containers inside the same workload.
- **`network-load-balancer`:** routes Layer 4 TCP/TLS traffic from a [Network Load Balancer](/resources/networking/network-load-balancer) to a container port.


### Definition: `HttpApiIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `HttpApiIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `httpApiGatewayName` | yes | `string` | - |
| `method` | yes | `string: "*" \| "DELETE" \| "GET" \| "HEAD" \| "OPTIONS" \| "PATCH" \| "POST" \| "PUT"` | - |
| `path` | yes | `string` | - |
| `authorizer` | no | `cognito \| lambda \| aws-iam` | - |
| `payloadFormat` | no | `string: "1.0" \| "2.0"` | `1.0` |


For ALB integration properties (`ApplicationLoadBalancerIntegrationProps`), see [Application Load Balancer](/resources/networking/application-load-balancer).

## FAQ

### Can I use both HTTP API Gateway and ALB in the same stack?

Yes. They are independent resources, so you can route low-traffic serverless endpoints through an HTTP API Gateway and steady or header-routed workloads through an ALB in the same stack.

### What is the difference between payload format 1.0 and 2.0?

`'1.0'` (default) uses the legacy event envelope with `multiValueHeaders` and `queryStringParameters`. `'2.0'` uses a flatter event with a dedicated `cookies` array and simpler headers and query strings. Check which format your framework's Lambda adapter expects. Every HTTP API event on a single Lambda function must use the same `payloadFormat`.

### How much does AWS HTTP API Gateway cost?

HTTP API Gateway bills per request with no hourly idle cost and includes an AWS free tier. Check the [AWS API Gateway pricing page](https://aws.amazon.com/api-gateway/pricing/) for regional rates.

### When should I use HTTP API Gateway instead of an Application Load Balancer?

Use HTTP API Gateway for method-and-path serverless APIs where pay-per-request pricing with zero idle cost matters. Use an ALB when you need routing by headers, query params, hostnames, or source IPs, or when you run steady container traffic where hourly pricing is cheaper than per-request billing.

### Can I add authentication to my HTTP trigger routes?

Yes, on HTTP API Gateway via `authorizer` (`cognito`, `lambda`, or `aws-iam`). ALB integrations have no built-in authorizer, so handle authentication in application middleware instead.

### Why isn't my ALB rule matching even though the path is correct?

ALB evaluates rules from lowest `priority` to highest and stops at the first match. A broader rule with a lower priority number (such as `paths: ['*']`) will intercept requests before a more specific higher-numbered rule is reached. Priority values must also be unique per listener.
