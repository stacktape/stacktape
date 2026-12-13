# AgentCore Gateway

AgentCore Gateway provisions a managed MCP tool gateway (`AWS::BedrockAgentCore::Gateway`) on AWS Bedrock AgentCore. Each tool maps an input/output JSON schema to a [Lambda function](/resources/compute/lambda-function) (via `function` or `lambdaArn`), and Stacktape automatically grants the gateway's execution role `lambda:InvokeFunction` on each backing function. Attach the gateway to an [AgentCore runtime](/resources/ai/agentcore-runtime) with `useGateway`; Stacktape injects `STP_AGENTCORE_GATEWAY_URL` automatically.

Every gateway must set `authorizer` explicitly: either JWT (`{ type: 'jwt', properties: ... }`) or unauthenticated (`{ type: 'none' }`).

## When to use

Use AgentCore Gateway when agents need a centralized, schema-defined MCP endpoint for calling tools:

- **Multi-tool agents:** expose several Lambda-backed tools through one discoverable MCP endpoint instead of wiring each function separately.
- **JWT-authenticated tool access:** enforce OIDC token checks before any tool Lambda is invoked.
- **Shared team toolkits:** maintain one gateway and attach it to multiple agent runtimes.

## When NOT to use

- **One or two direct Lambda calls:** invoke the functions directly from your runtime with [`connectTo`](/configuration/connecting-resources) if you don't need MCP discovery or centralized auth.
- **Non-Lambda backends:** gateway tools must target Lambda functions. Wrap container services or external APIs in a Lambda if you want to expose them through a gateway.
- **General HTTP APIs:** use an [HTTP API Gateway](/resources/networking/http-api-gateway) or [Application Load Balancer](/resources/networking/application-load-balancer) for web or mobile clients.

## Basic example

This example lets anyone who can reach the gateway call the order lookup function. Use test data or configure [JWT authorization](#jwt-authorization) before connecting it to real orders.


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  LambdaFunction,
  JsBundleLambdaPackaging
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
    authorizer: { type: 'none' },
    description: 'Tool gateway for customer support agent',
    tools: [
      {
        name: 'orderLookup',
        description: 'Look up customer orders by ID',
        function: 'orderLookupFn',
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
    resources: { orderLookupFn, toolGateway }
  };
});
```


`function` references the Lambda by its key in `resources`, and Stacktape grants the gateway `lambda:InvokeFunction` on it automatically.

## Examples

### Multi-tool gateway with JWT authorization

An e-commerce gateway with two Lambda-backed tools protected by a JWT authorizer:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  LambdaFunction,
  JsBundleLambdaPackaging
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
    authorizer: {
      type: 'jwt',
      properties: {
        discoveryUrl:
          'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_ABC123/.well-known/openid-configuration',
        allowedAudience: ['my-app-client-id']
      }
    },
    tools: [
      {
        name: 'orders',
        description: 'Order management operations',
        function: 'orderFn',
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
              properties: {
                status: { type: 'string' },
                items: { type: 'array', items: { type: 'object' } }
              }
            }
          },
          {
            name: 'cancelOrder',
            description: 'Cancel a pending order',
            inputSchema: {
              type: 'object',
              properties: {
                orderId: { type: 'string' },
                reason: { type: 'string' }
              },
              required: ['orderId']
            }
          }
        ]
      },
      {
        name: 'inventory',
        description: 'Check product stock levels',
        function: 'inventoryFn',
        toolSchema: [
          {
            name: 'checkStock',
            inputSchema: {
              type: 'object',
              properties: {
                productId: { type: 'string' }
              },
              required: ['productId']
            }
          }
        ]
      }
    ]
  });

  return {
    resources: { orderFn, inventoryFn, toolGateway }
  };
});
```


One tool entry can declare multiple operations in `toolSchema` (`getOrder` and `cancelOrder` above both route to `orderFn`).

### Full stack: gateway with AgentCore runtime

A customer support setup with two tool Lambdas, a gateway, and an [AgentCore runtime](/resources/ai/agentcore-runtime) attached via `useGateway`. Setting `useGateway: 'supportGateway'` automatically injects `STP_AGENTCORE_GATEWAY_URL`; this example also passes `GATEWAY_URL` explicitly via `$ResourceParam('supportGateway', 'url')`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  AgentCoreRuntime,
  LambdaFunction,
  JsBundleLambdaPackaging,
  DockerfilePackaging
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
    authorizer: { type: 'none' },
    description: 'Governed tool gateway for customer support operations',
    instructions: 'Use these tools only for customer support lookup and ticket workflows.',
    tools: [
      {
        name: 'customerProfile',
        description: "Looks up a customer's support tier and account status",
        function: 'getCustomerProfile',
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
        function: 'createSupportTicket',
        toolSchema: [
          {
            name: 'create_support_ticket',
            description: 'Create a customer support ticket with priority and summary',
            inputSchema: {
              type: 'object',
              properties: {
                customerId: { type: 'string' },
                priority: { type: 'string' },
                summary: { type: 'string' }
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
    useGateway: 'supportGateway',
    environment: {
      AI_MODEL: 'eu.amazon.nova-micro-v1:0',
      AGENT_NAME: 'customer-support',
      GATEWAY_URL: "$ResourceParam('supportGateway', 'url')"
    }
  });

  return {
    resources: { getCustomerProfile, createSupportTicket, supportGateway, supportAgent }
  };
});
```


## Tools

Each entry in `tools` creates an `AWS::BedrockAgentCore::GatewayTarget` pointing to a Lambda function, with one or more operations declared in `toolSchema`.

### Referencing Lambda functions

Provide either `function` or `lambdaArn` per tool:

- **`function`:** the key of a [Lambda function](/resources/compute/lambda-function) in the same Stacktape stack.
- **`lambdaArn`:** the full ARN of an existing Lambda function in another stack or AWS account. (If it's in another AWS account, that Lambda's resource-based policy must also allow invocation from this gateway's role.)

### Tool schema

Each entry in `toolSchema` describes one operation:

| Property | Required | Description |
|---|---|---|
| `name` | Yes | Operation name (for example `lookupOrder`, `createTicket`) |
| `description` | No | Description shown to the agent (defaults to `name` if omitted) |
| `inputSchema` | Yes | JSON Schema object for the expected input |
| `outputSchema` | No | JSON Schema object for the response shape |

When compiling `inputSchema` and `outputSchema` into CloudFormation, Stacktape passes through only five JSON Schema keys: `type`, `properties`, `required`, `items`, and `description`. Any other JSON Schema keywords (such as `enum` or `minimum`) are stripped during synthesis.

## JWT authorization

`authorizer` is required on every gateway because a gateway exposes all of its configured tools to callers. Use `type: 'jwt'` for authenticated access, or `type: 'none'` only when every tool on the gateway is safe for unauthenticated callers.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreGateway } from 'stacktape';
export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    description: 'Secured tool gateway',
    authorizer: {
      type: 'jwt',
      properties: {
        discoveryUrl:
          'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_ABC123/.well-known/openid-configuration',
        allowedAudience: ['my-app-client-id'],
        allowedClients: ['agent-client-id'],
        allowedScopes: ['tools:read', 'tools:execute']
      }
    },
    tools: []
  });

  return {
    resources: { toolGateway }
  };
});
```


`discoveryUrl` must point to your identity provider's `.well-known/openid-configuration` document. For a [Stacktape user auth pool](/resources/security/user-auth-pool) (Amazon Cognito), use `https://cognito-idp.{region}.amazonaws.com/{userPoolId}/.well-known/openid-configuration`. `allowedAudience`, `allowedClients`, and `allowedScopes` are optional allow-lists.

## Connecting to an AgentCore runtime

Set `useGateway` on an [AgentCore runtime](/resources/ai/agentcore-runtime) to the gateway's resource key. Stacktape injects `STP_AGENTCORE_GATEWAY_URL` into the runtime container automatically. Your agent code uses that URL to call the gateway, regardless of the runtime's own `protocol`. You can also bind a custom environment variable name with `$ResourceParam('toolGateway', 'url')`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreGateway,
  AgentCoreRuntime,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    authorizer: { type: 'none' },
    description: 'Agent tools',
    tools: []
  });

  const agentRuntime = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'MCP',
    useGateway: 'toolGateway',
    environment: { GATEWAY_URL: "$ResourceParam('toolGateway', 'url')" }
  });

  return {
    resources: { toolGateway, agentRuntime }
  };
});
```


## MCP protocol configuration

AgentCore Gateway always uses `ProtocolType: 'MCP'` and exposes three optional MCP settings:

- **`instructions`:** guidance shown to agents at tool discovery time (for example, when to prefer one tool over another).
- **`supportedVersions`:** list of MCP protocol version strings the gateway accepts.
- **`searchType`:** set to `'SEMANTIC'` to enable semantic tool search.

## Debugging

Set `exceptionLevel: 'DEBUG'` to return detailed error messages in gateway responses during development. Omit it in production to avoid leaking internal error details.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreGateway } from 'stacktape';
export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    authorizer: { type: 'none' },
    description: 'Dev gateway with debug logging',
    exceptionLevel: 'DEBUG',
    tools: []
  });

  return {
    resources: { toolGateway }
  };
});
```


## Overrides

Use [overrides](/configuration/overrides-and-escape-hatches) to modify properties on the generated `AWS::BedrockAgentCore::Gateway`, its `GatewayTarget` resources, or its IAM role. Run [`stacktape synth`](/cli/synth) to inspect generated logical IDs.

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

Available via [`$ResourceParam()`](/configuration/directives):

| Parameter | Usage |
|---|---|
| `id` | `$ResourceParam('toolGateway', 'id')` |
| `arn` | `$ResourceParam('toolGateway', 'arn')` |
| `url` | `$ResourceParam('toolGateway', 'url')` |

## FAQ

### How does the gateway relate to the AgentCore runtime?

The gateway defines the MCP tools and their backing Lambdas; the [AgentCore runtime](/resources/ai/agentcore-runtime) calls them. Setting `useGateway: 'myGateway'` on the runtime automatically injects `STP_AGENTCORE_GATEWAY_URL` into the runtime container. You can also reference `$ResourceParam('myGateway', 'url')` in any environment variable.

### Which identity providers work with the JWT authorizer?

Any OIDC provider exposing a `.well-known/openid-configuration` discovery URL supported by AWS Bedrock AgentCore (such as Amazon Cognito or Auth0). You can further restrict tokens by `allowedAudience`, `allowedClients`, and `allowedScopes`.

### Can a single tool expose multiple operations?

Yes. Each tool's `toolSchema` is an array of operation definitions, so one Lambda function can handle multiple operations (like `getOrder` and `cancelOrder` in the multi-tool example above).

### How do I reference a Lambda function in another stack or AWS account?

Use `lambdaArn` instead of `function` with the full Lambda ARN. Stacktape adds `lambda:InvokeFunction` to the gateway's role; for a cross-account Lambda, make sure the Lambda's resource-based policy also allows invocation from that role.

### When should I use a gateway versus direct Lambda invocation?

Use a gateway when you have several tools, want MCP schema-based tool discovery, or need centralized JWT authorization. If your agent only calls one or two Lambdas in the same stack, connect directly with `connectTo` instead.

### How much does an AgentCore Gateway cost?

See [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for gateway rates in your region. AWS also charges for each backing Lambda's invocations and execution time.
