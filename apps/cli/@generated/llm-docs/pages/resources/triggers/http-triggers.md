# HTTP Triggers

HTTP triggers route incoming web requests to [Lambda functions](/resources/compute/lambda-function), [container workloads](/resources/compute/multi-container-workload), and [batch jobs](/resources/compute/batch-job) through either an [HTTP API Gateway](/resources/networking/http-api-gateway) or an [Application Load Balancer](/resources/networking/application-load-balancer). ([Web services](/resources/compute/web-service) and [private services](/resources/compute/private-service) configure HTTP routing directly on the resource.)

Each HTTP request triggers one invocation. For a batch job, the response confirms the job's state machine started and does not wait for completion. After deploying, inspect routes, target health, and traffic on the gateway or load balancer's **Routes** tab in the Stacktape Console.


## Choosing a trigger type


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


Pick **HTTP API Gateway** for method-and-path APIs with zero idle cost. Pick **Application Load Balancer** for header/host/query/IP routing, steady container traffic, or mixing Lambda and containers behind one endpoint. For Layer 4 TCP/TLS traffic on containers, see [Network Load Balancers](/resources/networking/network-load-balancer).

## HTTP API Gateway integration

Define an [HTTP API Gateway](/resources/networking/http-api-gateway) resource and reference it with `httpApiGatewayName`. Stacktape caps the API Gateway Lambda integration timeout at 29 seconds.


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
        httpApiGatewayName: apiGateway,
        method: '*',
        path: '/{proxy+}'
      })
    ]
  });

  return {
    resources: {
      apiGateway,
      api
    }
  };
});
```


`method: '*'` with `path: '/{proxy+}'` catches every non-root path; add a separate `/` route (or set both `method` and `path` to `'*'` for the default catch-all route) to handle the root path.

### Route matching

HTTP API Gateway selects the most specific match:

1. **Exact paths** (`/users`)
2. **Parameterized paths** (`/users/{id}`): captured in `event.pathParameters.id`.
3. **Greedy paths** (`/users/{proxy+}`): matches `/users/123` and any deeper path.

`method` accepts `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, or `*`.

### Payload format

- **`'1.0'` (default):** legacy envelope with `requestContext`, `headers`, `multiValueHeaders`, and `queryStringParameters`.
- **`'2.0'`:** flatter event with a dedicated `cookies` array and simplified headers/query strings.

If omitted on the event, Stacktape inherits the gateway's `payloadFormat` or falls back to `'1.0'`. Mixing `'1.0'` and `'2.0'` across events on the same Lambda function fails config validation. See [AWS HTTP API payload formats](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html).

### Authorization

Optional `authorizer` types on HTTP API Gateway integrations (ALBs have no built-in authorizer; handle auth in app middleware):

- **`cognito`:** validates JWTs from a [user auth pool](/resources/security/user-auth-pool); rejects unauthorized requests with `401`.
- **`lambda`:** runs a custom Lambda authorizer function.
- **`aws-iam`:** requires AWS Signature Version 4 signed by credentials allowed to call `execute-api:Invoke`.

## ALB integration

An [Application Load Balancer](/resources/networking/application-load-balancer) evaluates rules from lowest numeric `priority` to highest and routes to the first match. Lambda functions use `ApplicationLoadBalancerIntegration`. Multi-container workloads use `MultiContainerWorkloadLoadBalancerIntegration` with a required `containerPort`.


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
        loadBalancerName: alb,
        priority: 10,
        paths: ['/users', '/users/*'],
        methods: ['GET', 'POST', 'PUT']
      })
    ]
  });

  return {
    resources: {
      alb,
      usersApi
    }
  };
});
```


The example above uses all five [match evaluations allowed per ALB rule](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/rule-condition-types.html) (2 paths + 3 methods). Omit `methods` to allow all HTTP methods.

### Routing conditions

Configured conditions on one rule combine with **AND**; values inside a single list combine with **OR**:

| Condition | Description | Matching |
|---|---|---|
| `paths` | URL paths (`/users`, `/api/*`) | Case-sensitive; `*` and `?` wildcards |
| `methods` | HTTP methods (`GET`, `POST`) | Exact match |
| `hosts` | `Host` header (`*.example.com`) | `*` and `?` wildcards |
| `headers` | `headerName` + `values` | Case-insensitive values |
| `queryParams` | `paramName` + `values` | Case-insensitive values |
| `sourceIps` | Client CIDR blocks | Matches the proxy IP behind a proxy |

### Rule priority

`priority` is required and unique per listener (lowest runs first). Space values out (`10`, `20`, `30`) so you can insert rules later without renumbering. Set `listenerPort` only when the ALB defines custom listeners.

## Container workloads

[Multi-container workloads](/resources/compute/multi-container-workload) declare `http-api-gateway` and `application-load-balancer` events inside each container's `events` array with a required `containerPort`. They also support three internal / Layer 4 event types:

- **`service-connect`:** exposes a port to other stack workloads as `protocol://alias:port` (`http`, `http2`, or `grpc`).
- **`workload-internal`:** opens a port only to sibling containers in the same workload.
- **`network-load-balancer`:** routes Layer 4 TCP/TLS traffic from a [Network Load Balancer](/resources/networking/network-load-balancer).


### Definition: `HttpApiIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `HttpApiIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `httpApiGatewayName` | yes | `string` | - |
| `method` | yes | `string: "*" \| "DELETE" \| "GET" \| "HEAD" \| "OPTIONS" \| "PATCH" \| "POST" \| "PUT"` | - |
| `path` | yes | `string` | - |
| `authorizer` | no | `cognito \| lambda \| aws-iam` | - |
| `payloadFormat` | no | `string: "1.0" \| "2.0"` | `1.0` |


For `ApplicationLoadBalancerIntegrationProps`, see [Application Load Balancer](/resources/networking/application-load-balancer).

## FAQ

### Can I use both HTTP API Gateway and ALB in the same stack?

Yes. They are independent resources, so you can serve serverless endpoints via HTTP API Gateway and container or header-routed traffic via an ALB in the same stack.

### What is the difference between payload format 1.0 and 2.0?

`'1.0'` (default) uses the legacy envelope with `multiValueHeaders` and `queryStringParameters`, while `'2.0'` flattens headers/query strings and adds a dedicated `cookies` array. Every HTTP API event on a single Lambda function must use the same format.

### How much does AWS HTTP API Gateway cost?

HTTP API Gateway bills per request with no hourly idle charge and includes an AWS free tier. Check [AWS API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/) for regional rates.

### Why isn't my ALB rule matching even though the path is correct?

ALB stops at the first matching rule in ascending `priority` order. A broad lower-numbered rule (such as `paths: ['*']`) will intercept traffic before a more specific higher-numbered rule is reached.
