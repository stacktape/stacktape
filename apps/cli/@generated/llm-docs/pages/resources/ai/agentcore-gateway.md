# AgentCore Gateway

AgentCore Gateway provisions a managed MCP tool gateway (`AWS::BedrockAgentCore::Gateway`) on AWS Bedrock AgentCore. Each tool maps JSON input/output schemas to a [Lambda function](/resources/compute/lambda-function) (`function` or `lambdaArn`), and Stacktape grants the gateway `lambda:InvokeFunction` automatically. Attach it to an [AgentCore runtime](/resources/ai/agentcore-runtime) with `useGateway` to inject `STP_AGENTCORE_GATEWAY_URL`.

Every gateway requires an `authorizer`. Choose `AgentCoreGatewayJwtAuthorizer` for JWT authentication or `AgentCoreGatewayNoAuthorizer` for unauthenticated access.


> Picture: An AgentCore runtime and any other MCP client call the gateway toolGateway over MCP. With a JWT authorizer the gateway checks the caller's token against your identity provider. It then invokes the Lambda function of the tool: orderFn for orders, inventoryFn for inventory.


## When to use

- **Use AgentCore Gateway** to expose multiple Lambda-backed tools through one discoverable MCP endpoint, enforce OIDC JWT auth before tool execution, or share a toolkit across multiple agent runtimes.
- **Skip it** for one or two direct Lambda calls in the same stack (use [`connectTo`](/configuration/connecting-resources)), non-Lambda backends (wrap them in a Lambda first), or regular web/mobile APIs (use [HTTP API Gateway](/resources/networking/http-api-gateway) or [ALB](/resources/networking/application-load-balancer)).

## Basic example

This example uses `new AgentCoreGatewayNoAuthorizer()`, which lets anyone who reaches the URL invoke `orderLookupFn`. Use test data or add [JWT authorization](#jwt-authorization) before connecting real data:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  LambdaFunction,
  JsBundleLambdaPackaging,
  AgentCoreGatewayNoAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const orderLookupFn = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/order-lookup.ts'
    }),
    memory: 512,
    timeout: 30
  });

  const toolGateway = new AgentCoreGateway({
    authorizer: new AgentCoreGatewayNoAuthorizer(),
    description: 'Tool gateway for customer support agent',
    tools: [
      {
        name: 'orderLookup',
        description: 'Look up customer orders by ID',
        function: orderLookupFn,
        toolSchema: [
          {
            name: 'lookupOrder',
            description: 'Find an order by order ID',
            inputSchema: {
              type: 'object',
              properties: {
                orderId: { type: 'string', description: 'The order ID to look up' }
              },
              required: ['orderId']
            }
          }
        ]
      }
    ]
  });

  return {
    resources: {
      orderLookupFn,
      toolGateway
    }
  };
});
```


Pass the Lambda function as `function`. Stacktape grants the gateway `lambda:InvokeFunction` automatically.

## Examples

### Multi-tool gateway with JWT authorization

Two Lambda-backed tools behind a JWT authorizer (one tool entry can declare multiple operations in `toolSchema`, as `orders` does for `getOrder` and `cancelOrder`):


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  LambdaFunction,
  JsBundleLambdaPackaging,
  AgentCoreGatewayJwtAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const orderFn = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/orders.ts' }),
    memory: 512,
    timeout: 30
  });

  const inventoryFn = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/inventory.ts' }),
    memory: 256,
    timeout: 15
  });

  const toolGateway = new AgentCoreGateway({
    description: 'E-commerce agent tools',
    authorizer: new AgentCoreGatewayJwtAuthorizer({
      discoveryUrl:
        'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_ABC123/.well-known/openid-configuration',
      allowedAudience: ['my-app-client-id']
    }),
    tools: [
      {
        name: 'orders',
        description: 'Order management operations',
        function: orderFn,
        toolSchema: [
          {
            name: 'getOrder',
            description: 'Retrieve order details by ID',
            inputSchema: {
              type: 'object',
              properties: {
                orderId: { type: 'string', description: 'Order identifier' }
              },
              required: ['orderId']
            },
            outputSchema: {
              type: 'object',
              description: 'Order details for the requested ID',
              properties: {
                status: { type: 'string', description: 'Current order status' },
                items: {
                  type: 'array',
                  items: { type: 'object', description: 'A line item in the order' }
                }
              }
            }
          },
          {
            name: 'cancelOrder',
            description: 'Cancel a pending order',
            inputSchema: {
              type: 'object',
              properties: {
                orderId: { type: 'string', description: 'ID of the order to cancel' },
                reason: { type: 'string', description: 'Reason for cancellation' }
              },
              required: ['orderId']
            }
          }
        ]
      },
      {
        name: 'inventory',
        description: 'Check product stock levels',
        function: inventoryFn,
        toolSchema: [
          {
            name: 'checkStock',
            inputSchema: {
              type: 'object',
              properties: {
                productId: { type: 'string', description: 'ID of the product to check' }
              },
              required: ['productId']
            }
          }
        ]
      }
    ]
  });

  return {
    resources: {
      orderFn,
      inventoryFn,
      toolGateway
    }
  };
});
```


### Full stack: gateway with AgentCore runtime

Two tool Lambdas, a gateway, and an [AgentCore runtime](/resources/ai/agentcore-runtime) attached via `useGateway` (which injects `STP_AGENTCORE_GATEWAY_URL`, alongside an optional custom `GATEWAY_URL` via `supportGateway.url`):


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  AgentCoreRuntime,
  LambdaFunction,
  JsBundleLambdaPackaging,
  DockerfilePackaging,
  AgentCoreGatewayNoAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const getCustomerProfile = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/get-customer-profile.ts'
    }),
    memory: 512,
    timeout: 30
  });

  const createSupportTicket = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/create-support-ticket.ts'
    }),
    memory: 512,
    timeout: 30
  });

  const supportGateway = new AgentCoreGateway({
    authorizer: new AgentCoreGatewayNoAuthorizer(),
    description: 'Governed tool gateway for customer support operations',
    instructions: 'Use these tools only for customer support lookup and ticket workflows.',
    tools: [
      {
        name: 'customerProfile',
        description: "Looks up a customer's support tier and account status",
        function: getCustomerProfile,
        toolSchema: [
          {
            name: 'get_customer_profile',
            description: 'Get customer status, plan, support tier, and recent cases',
            inputSchema: {
              type: 'object',
              properties: {
                customerId: { type: 'string', description: 'Customer account identifier' }
              },
              required: ['customerId']
            }
          }
        ]
      },
      {
        name: 'supportTicket',
        description: 'Creates a support ticket for follow-up',
        function: createSupportTicket,
        toolSchema: [
          {
            name: 'create_support_ticket',
            description: 'Create a customer support ticket with priority and summary',
            inputSchema: {
              type: 'object',
              properties: {
                customerId: { type: 'string', description: 'Customer account identifier' },
                priority: { type: 'string', description: 'Urgency of the support request' },
                summary: { type: 'string', description: 'Brief description of the issue' }
              },
              required: ['customerId', 'priority', 'summary']
            }
          }
        ]
      }
    ]
  });

  const supportAgent = new AgentCoreRuntime({
    description: 'Customer support agent with governed business tools',
    packaging: new DockerfilePackaging({ buildContextPath: './agent' }),
    useGateway: supportGateway,
    environment: {
      AI_MODEL: 'eu.amazon.nova-micro-v1:0',
      AGENT_NAME: 'customer-support',
      GATEWAY_URL: supportGateway.url
    }
  });

  return {
    resources: {
      getCustomerProfile,
      createSupportTicket,
      supportGateway,
      supportAgent
    }
  };
});
```


## Tools

Each entry in `tools` creates an `AWS::BedrockAgentCore::GatewayTarget` targeting a Lambda function:

- **`function`:** a [Lambda function](/resources/compute/lambda-function) in the same stack.
- **`lambdaArn`:** full ARN of a Lambda in another stack or account (cross-account Lambdas also need a resource-based policy allowing this gateway's role).

### Tool schema

| Property | Required | Description |
|---|---|---|
| `name` | Yes | Operation name (`lookupOrder`, `createTicket`) |
| `description` | No | Shown to the agent (defaults to `name`) |
| `inputSchema` | Yes | JSON Schema object for expected input |
| `outputSchema` | No | JSON Schema object for response shape |

Only five JSON Schema keys pass through to CloudFormation: `type`, `properties`, `required`, `items`, and `description`. Other keywords (such as `enum` or `minimum`) are stripped during synthesis.

## JWT authorization

`authorizer` is required because a gateway exposes every configured tool to callers. Use `AgentCoreGatewayJwtAuthorizer` for authenticated access. Only use `AgentCoreGatewayNoAuthorizer` when every tool is safe to expose publicly.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreGateway, AgentCoreGatewayJwtAuthorizer } from 'stacktape';

export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    description: 'Secured tool gateway',
    authorizer: new AgentCoreGatewayJwtAuthorizer({
      discoveryUrl:
        'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_ABC123/.well-known/openid-configuration',
      allowedAudience: ['my-app-client-id'],
      allowedClients: ['agent-client-id'],
      allowedScopes: ['tools:read', 'tools:execute']
    }),
    tools: []
  });

  return {
    resources: {
      toolGateway
    }
  };
});
```


`discoveryUrl` points to your OIDC provider's `.well-known/openid-configuration` (for [User Auth Pool](/resources/security/user-auth-pool) / Cognito: `https://cognito-idp.{region}.amazonaws.com/{userPoolId}/.well-known/openid-configuration`). `allowedAudience`, `allowedClients`, and `allowedScopes` are optional allow-lists.

## Connecting to an AgentCore runtime

Set `useGateway` on an [AgentCore runtime](/resources/ai/agentcore-runtime) to inject `STP_AGENTCORE_GATEWAY_URL` automatically (works regardless of the runtime's own `protocol`):


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  AgentCoreRuntime,
  DockerfilePackaging,
  AgentCoreGatewayNoAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    authorizer: new AgentCoreGatewayNoAuthorizer(),
    description: 'Agent tools',
    tools: []
  });

  const agentRuntime = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'MCP',
    useGateway: toolGateway,
    environment: { GATEWAY_URL: toolGateway.url }
  });

  return {
    resources: {
      toolGateway,
      agentRuntime
    }
  };
});
```


## MCP protocol configuration

AgentCore Gateway always uses `ProtocolType: 'MCP'` and supports three optional fields:

- **`instructions`:** guidance shown to agents during tool discovery.
- **`supportedVersions`:** allowed MCP protocol version strings.
- **`searchType`:** set to `'SEMANTIC'` for semantic tool search.

## Debugging

Set `exceptionLevel: 'DEBUG'` in development to return detailed gateway errors. Omit it in production so internal error details aren't exposed to callers.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreGateway, AgentCoreGatewayNoAuthorizer } from 'stacktape';

export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    authorizer: new AgentCoreGatewayNoAuthorizer(),
    description: 'Dev gateway with debug logging',
    exceptionLevel: 'DEBUG',
    tools: []
  });

  return {
    resources: {
      toolGateway
    }
  };
});
```


## Overrides

Use [overrides](/configuration/overrides-and-escape-hatches) to modify the generated `AWS::BedrockAgentCore::Gateway`, its `GatewayTarget` resources, or its IAM role. Inspect logical IDs with [`stacktape synth`](/cli/synth).

## API Reference


### Definition: `AgentCoreGatewayProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/agentcore` with definition name `AgentCoreGatewayProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `authorizer` | yes | `jwt \| none` | - |
| `description` | no | `string` | - |
| `exceptionLevel` | no | `string = "DEBUG"` | - |
| `instructions` | no | `string` | - |
| `searchType` | no | `string = "SEMANTIC"` | - |
| `supportedVersions` | no | `Array<string>` | - |
| `tags` | no | `Array<CloudformationTag>` | - |
| `tools` | no | `Array<AgentCoreGatewayTool>` | - |


## Referenceable parameters

In YAML, use [`$ResourceParam()`](/configuration/directives) to read these parameters.

| Parameter | TypeScript |
|---|---|
| `id` | `toolGateway.id` |
| `arn` | `toolGateway.arn` |
| `url` | `toolGateway.url` |

## FAQ

### Which identity providers work with the JWT authorizer?

Any OIDC provider exposing a `.well-known/openid-configuration` URL supported by AWS Bedrock AgentCore (Amazon Cognito, Auth0, etc.). You can further restrict tokens with `allowedAudience`, `allowedClients`, and `allowedScopes`.

### Can I target a Lambda in another stack or AWS account?

Yes. Set `lambdaArn` instead of `function`. Stacktape adds `lambda:InvokeFunction` to the gateway role; for cross-account Lambdas, also allow that role in the Lambda's resource-based policy.

### How much does an AgentCore Gateway cost?

See [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for gateway rates in your region, plus standard AWS Lambda charges for each tool invocation.
