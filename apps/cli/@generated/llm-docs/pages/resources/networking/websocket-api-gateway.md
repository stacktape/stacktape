# WebSocket API Gateway

Creates a managed, pay-per-use AWS WebSocket API backed by Lambda functions. Define the gateway once and attach routes (`$connect`, `$disconnect`, `$default`, and custom action routes) on your functions. Stacktape sets up the API, integrations, stage, access logs, and `execute-api:ManageConnections` permissions.

The default route selection expression is `$request.body.action`, so sending `{ "action": "sendMessage", "text": "hello" }` invokes the function owning `sendMessage`.

A function can't hold the open connection, so the gateway does, and your functions keep a list of who is connected:


> Picture: Two browsers are connected to the WebSocket API realtime, and $connect stored the ID of each connection in a DynamoDB table. Browser A sends a sendMessage action. The gateway invokes the function messages, which reads the connection IDs from the table and calls PostToConnection, and the gateway pushes the text to browser B.


## When to use

Use WebSocket API Gateway for Lambda-backed real-time features with no idle server cost:

- chat, live collaboration, and presence
- job-progress, notification, and deployment feeds
- live dashboards with spiky or modest connection counts

Use an [Application Load Balancer](/resources/networking/application-load-balancer) instead if you already run a persistent container WebSocket server (such as Socket.IO with server-side state).

## Basic example

Routes live on Lambda functions, not on the gateway. Route handlers receive the gateway environment variables and scoped `execute-api:ManageConnections` permission automatically (no `connectTo` needed on route handlers):


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  WebSocketApiGateway,
  WebSocketApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const realtime = new WebSocketApiGateway({});

  const connections = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/connections.ts'
    }),
    events: [
      new WebSocketApiIntegration({
        websocketApiGatewayName: realtime,
        routeKey: '$connect'
      }),
      new WebSocketApiIntegration({
        websocketApiGatewayName: realtime,
        routeKey: '$disconnect'
      })
    ]
  });

  const messages = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/messages.ts'
    }),
    events: [
      new WebSocketApiIntegration({
        websocketApiGatewayName: realtime,
        routeKey: 'sendMessage'
      }),
      new WebSocketApiIntegration({
        websocketApiGatewayName: realtime,
        routeKey: '$default'
      })
    ]
  });

  return {
    resources: {
      realtime,
      connections,
      messages
    }
  };
});
```


Stacktape manages one internal API Gateway stage and deploys route changes automatically.

## Route behavior

| Route | When it runs |
|---|---|
| `$connect` | Opening handshake. Returning an error rejects the connection. |
| `$disconnect` | After close. Delivery is best-effort and not guaranteed. |
| `$default` | When no custom route matches (including non-JSON or missing `action`). |
| Custom key | When `$request.body.action` matches that key. |

Route handlers are one-way by default. Use `returnResponse: true` to reply straight to the caller, or use the Management API to broadcast, reply later, or message another connection.

## Sending a message to a connection

For a gateway named `realtime`, route handlers (and any other workload with `connectTo: [realtime]`) receive `execute-api:ManageConnections` (`PostToConnection`, `GetConnection`, `DeleteConnection`) scoped to this gateway's stage plus these variables:

| Environment variable | Description |
|---|---|
| `STP_REALTIME_URL` | Public `wss://` client URL |
| `STP_REALTIME_MANAGEMENT_ENDPOINT` | HTTPS endpoint for `ApiGatewayManagementApiClient` |
| `STP_REALTIME_API_ID` | API Gateway ID |
| `STP_REALTIME_CANONICAL_DOMAIN` | AWS DNS target |

```ts
import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand
} from '@aws-sdk/client-apigatewaymanagementapi';

const client = new ApiGatewayManagementApiClient({
  endpoint: process.env.STP_REALTIME_MANAGEMENT_ENDPOINT
});

export default async (event) => {
  await client.send(
    new PostToConnectionCommand({
      ConnectionId: event.requestContext.connectionId,
      Data: Buffer.from(JSON.stringify({ type: 'ack' }))
    })
  );

  return { statusCode: 200 };
};
```

Never call `PostToConnection` inside `$connect` (the connection doesn't exist until `$connect` succeeds), and catch `GoneException` for closed connections.

## Connection storage and broadcasts

Stacktape doesn't create a connection table automatically because broadcasts, rooms, and user lookups each need a different schema. When you need lookup or broadcast:

1. Add a [DynamoDB table](/resources/databases/dynamodb) for your schema.
2. Add the table to `connectTo` on your `$connect`, `$disconnect`, and broadcaster workloads.
3. Save connection IDs with a TTL (because `$disconnect` is best-effort and may not fire).
4. Delete stale rows when `PostToConnection` throws `GoneException`.

## Authorization

API Gateway authorizes WebSocket connections only during `$connect`, so configure optional `authorizer` on the `$connect` integration:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  WebSocketApiGateway,
  WebSocketApiIntegration,
  JsBundleLambdaPackaging,
  WebSocketLambdaAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const realtime = new WebSocketApiGateway({});
  const authorizeConnection = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/authorize-connection.ts'
    })
  });
  const connect = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/connect.ts'
    }),
    events: [
      new WebSocketApiIntegration({
        websocketApiGatewayName: realtime,
        routeKey: '$connect',
        authorizer: new WebSocketLambdaAuthorizer({
          functionName: authorizeConnection
        })
      })
    ]
  });

  return {
    resources: {
      realtime,
      authorizeConnection,
      connect
    }
  };
});
```


- **Lambda authorizer**: defaults to identity source `route.request.header.Authorization` (you can also use headers or query strings like `route.request.querystring.token`). Must return an IAM policy response (HTTP API simple responses and JWT/Cognito authorizers don't apply to WebSockets).
- **IAM (`new WebSocketIamAuthorizer()`)**: for clients that sign the opening request with AWS SigV4 (not ordinary browser clients).

## Return a response to the calling client

For a simple request-response on `$default` or a custom route, set `returnResponse: true` and return a `body` from the handler in `./src/get-status.ts`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  WebSocketApiGateway,
  WebSocketApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const realtime = new WebSocketApiGateway({});

  const statusHandler = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/get-status.ts'
    }),
    events: [
      new WebSocketApiIntegration({
        websocketApiGatewayName: realtime,
        routeKey: 'getStatus',
        returnResponse: true
      })
    ]
  });

  return {
    resources: {
      realtime,
      statusHandler
    }
  };
});
```


```ts
export default async () => ({
  statusCode: 200,
  body: JSON.stringify({ status: 'ready' })
});
```

Only the calling client receives the body. `$connect` and `$disconnect` can't use `returnResponse`; use the Management API for broadcasts, delayed replies, or messages to other connections.

## Custom domains

Add your root domain under **Configuration → Domains** in the Console (or run [`stacktape domain add`](/cli/domain-add) in the CLI), wait until status shows **Ready**, and list the hostname in `customDomains`:


Example (TypeScript):

```typescript
import { defineConfig, WebSocketApiGateway } from 'stacktape';

export default defineConfig(() => {
  const realtime = new WebSocketApiGateway({
    customDomains: [{ domainName: 'realtime.example.com' }]
  });

  return {
    resources: {
      realtime
    }
  };
});
```


Stacktape creates the regional domain mapping, attaches the regional ACM certificate, and adds the Route 53 alias record. For external DNS, set both `disableDnsRecordCreation: true` and a regional `customCertificateArn` (see [Custom domains](/resources/networking/custom-domains#external-dns)).

AWS doesn't allow mixing HTTP and WebSocket mappings on one API Gateway custom domain; Stacktape rejects duplicate attachment before deploy.

## Logs

JSON access logs are enabled by default (connection ID, event type, route, status, source IP, request time, integration error context; message payloads aren't logged). View logs under **Observability → Logs** (or the gateway's **Logs** tab) in the Console, or tail them with [`stacktape logs`](/cli/logs).

- **Account logging role**: API Gateway requires a CloudWatch Logs role once per AWS account and region. If none is configured, Stacktape creates `stacktape-api-gateway-cloudwatch-logs` with `AmazonAPIGatewayPushToCloudWatchLogs` and registers it automatically without replacing any existing role (if deploying with custom IAM credentials without an account, see [Without an account](/without-an-account/overview)).
- **Cost and forwarding**: configure `logging.retentionDays`, [log forwarding](/observability/log-forwarding), `logging.logClass: 'infrequent-access'` (new log groups only; incompatible with log forwarding), or `logging.disabled: true`.

## Dev mode

`stacktape dev` deploys the WebSocket gateway to your dev stage (without access logs), displays the live `wss://` URL, and hot-swaps your Lambda handlers as you edit code. API Gateway's connection lifecycle isn't emulated locally, so point test clients at the deployed `wss://` endpoint.

## AWS limits to design around

| Limit | Value |
|---|---|
| Connection lifetime | 2 hours max |
| Idle timeout | 10 minutes |
| Frame / message size | 32 KB frame / 128 KB message (text only; no binary frames) |
| Integration timeout | 29 seconds max |

Split large payloads and make clients reconnect automatically.

## Referenceable parameters

Use `realtime.url` in TypeScript or `$ResourceParam('realtime', 'url')` in YAML. You can also let `connectTo` inject these parameters automatically.


## Referenceable Parameters: `websocket-api-gateway`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `apiId` | API Gateway ID | `$ResourceParam("<<resource-name>>", "apiId")` |
| `url` | WebSocket client URL | `$ResourceParam("<<resource-name>>", "url")` |
| `managementEndpoint` | HTTPS endpoint for sending messages to connected clients | `$ResourceParam("<<resource-name>>", "managementEndpoint")` |
| `canonicalDomain` | AWS DNS target | `$ResourceParam("<<resource-name>>", "canonicalDomain")` |
| `customDomains` | Comma-separated list of custom domain names | `$ResourceParam("<<resource-name>>", "customDomains")` |
| `customDomainUrls` | Comma-separated list of custom domain URLs | `$ResourceParam("<<resource-name>>", "customDomainUrls")` |
| `customDomainUrl` | URL of the first custom domain | `$ResourceParam("<<resource-name>>", "customDomainUrl")` |


## API Reference


### Definition: `WebSocketApiGatewayProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/websocket-api-gateways` with definition name `WebSocketApiGatewayProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `customDomains` | no | `Array<DomainConfiguration>` | - |
| `logging` | no | `WebSocketApiAccessLogsConfig` | - |
| `routeSelectionExpression` | no | `string` | `$request.body.action` |


### Definition: `WebSocketApiIntegrationProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `WebSocketApiIntegrationProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `routeKey` | yes | `string` | - |
| `websocketApiGatewayName` | yes | `string` | - |
| `authorizer` | no | `aws-iam \| lambda` | - |
| `returnResponse` | no | `boolean` | `false` |
