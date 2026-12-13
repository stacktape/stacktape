# AgentCore Runtime

AgentCore Runtime deploys a container-packaged AI agent on AWS Bedrock AgentCore (`AWS::BedrockAgentCore::Runtime`). You supply your agent code as a container image, choose a protocol (`HTTP`, `MCP`, `A2A`, or `AGUI`), and optionally attach [persistent memory](/resources/ai/agentcore-memory), a [tool gateway](/resources/ai/agentcore-gateway), a [browser sandbox](/resources/ai/agentcore-browser), and a [code interpreter](/resources/ai/agentcore-code-interpreter).

Stacktape creates the runtime's IAM execution role with `bedrock:*`, `bedrock-agentcore:*`, ECR pull, and CloudWatch Logs permissions, and automatically injects environment variables for any attached AgentCore tools.

## When to use

- **Multi-turn AI agents** that keep session state across requests and need idle and max-lifetime controls.
- **Tool-using agents** that need a managed browser sandbox, code interpreter, MCP gateway, or persistent memory.
- **MCP, A2A, or AGUI agents** where AWS Bedrock AgentCore handles protocol routing and endpoints for you.

## When NOT to use

- **Simple LLM API wrappers:** if your endpoint makes one model call and returns a response, a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service) may be simpler.
- **General-purpose container workloads:** use a [web service](/resources/compute/web-service), [private service](/resources/compute/private-service), or [multi-container workload](/resources/compute/multi-container-workload) instead.
- **Edge-latency inference:** use an [edge function](/resources/compute/edge-function) when responses must run at CloudFront edge locations.

## Basic example

A minimal AgentCore Runtime exposing a `chat` endpoint over HTTP:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: ['chat']
  });

  return {
    resources: { myAgent }
  };
});
```


`DockerfilePackaging` builds the image from `./agent` and pushes it to your stack's managed ECR repository. `protocol` defaults to `'HTTP'` when omitted.

## Examples

### Agent with persistent memory and lifecycle

An agent wired to [AgentCore Memory](/resources/ai/agentcore-memory) with explicit session timeouts:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreRuntime,
  AgentCoreMemory,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({
    eventRetentionDays: 30
  });

  const supportAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    useMemory: 'agentMemory',
    endpoints: ['chat'],
    lifecycle: {
      maxLifetimeSeconds: 7200,
      idleTimeoutSeconds: 300
    }
  });

  return {
    resources: { agentMemory, supportAgent }
  };
});
```


Setting `useMemory: 'agentMemory'` injects `STP_AGENTCORE_MEMORY_ID` into the container. `idleTimeoutSeconds` ends idle sessions after 5 minutes (AWS default: 15 minutes) and `maxLifetimeSeconds` caps total session length at 2 hours (AWS default: 8 hours).

### Agent with tools, authentication, and resource access

An agent with all four managed tools attached, JWT auth, and a DynamoDB table connected via `connectTo`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreRuntime,
  AgentCoreMemory,
  AgentCoreGateway,
  AgentCoreBrowser,
  AgentCoreCodeInterpreter,
  DynamoDbTable,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({
    eventRetentionDays: 60
  });

  const toolGateway = new AgentCoreGateway({
    description: 'Gateway for support operations',
    authorizer: { type: 'none' },
    supportedVersions: ['2025-03-26']
  });

  const browser = new AgentCoreBrowser({
    description: 'Sandboxed browser for web research'
  });

  const codeRunner = new AgentCoreCodeInterpreter({
    description: 'Sandboxed code execution'
  });

  const conversations = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'sessionId', type: 'string' }
    }
  });

  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './'
    }),
    protocol: 'HTTP',
    useMemory: 'agentMemory',
    useGateway: 'toolGateway',
    useBrowser: 'browser',
    useCodeInterpreter: 'codeRunner',
    endpoints: [
      {
        name: 'production',
        description: 'Main agent endpoint'
      }
    ],
    lifecycle: {
      maxLifetimeSeconds: 14400,
      idleTimeoutSeconds: 1800
    },
    connectTo: [conversations],
    authorizer: {
      discoveryUrl:
        'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_abc123/.well-known/openid-configuration',
      allowedAudience: ['my-app-client-id']
    },
    environment: { AI_MODEL: 'anthropic.claude-sonnet-4-20250514' }
  });

  return {
    resources: {
      agentMemory,
      toolGateway,
      browser,
      codeRunner,
      conversations,
      myAgent
    }
  };
});
```


`connectTo: [conversations]` grants access to the DynamoDB table and injects `STP_CONVERSATIONS_NAME` and `STP_CONVERSATIONS_ARN`. Stacktape also injects `STP_CONVERSATIONS_STREAM_ARN` if you enable streams on the table with `streamType`.

## Protocols

`protocol` defaults to `'HTTP'` and accepts four values:

| Protocol | Description |
|----------|-------------|
| `HTTP` | Standard HTTP request/response (default). |
| `MCP` | [Model Context Protocol](https://modelcontextprotocol.io/) for MCP-compliant tool servers and agents. |
| `A2A` | Agent-to-Agent protocol for structured inter-agent communication. |
| `AGUI` | [Agent User Interface (AG-UI)](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-agui.html) for streaming agent events to a user interface. |

Use `HTTP` unless your container implements the MCP, A2A, or AGUI protocol.

## Endpoints

`endpoints` defines the runtime endpoints (`AWS::BedrockAgentCore::RuntimeEndpoint`) your agent exposes. Each entry is either a string name or an object. If you omit `endpoints`, Stacktape creates one endpoint named `default`. If you set `endpoints`, include at least one entry and keep all names unique.

The `$ResourceParam()` parameters `endpointName` and `endpointArn` resolve to the endpoint named `default` if one exists, or otherwise to the first endpoint in the list. Other endpoints are still deployed but aren't exposed through those shorthand parameters.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: [
      'chat',
      {
        name: 'analyze',
        description: 'Analyze documents and return structured data'
      }
    ]
  });

  return {
    resources: { myAgent }
  };
});
```


Object entries support:

- **`name`** (required): the endpoint identifier.
- **`description`:** optional endpoint description.
- **`runtimeVersion`:** pin the endpoint to a specific runtime version instead of tracking the latest deployed version.

## Tool integrations

Attach managed AgentCore tools to a runtime by referencing their resource keys in the same stack. Stacktape automatically injects the corresponding environment variable into the runtime container:

| Property | Resource type | Injected environment variable |
|----------|--------------|-------------------------------|
| `useMemory` | [AgentCore Memory](/resources/ai/agentcore-memory) | `STP_AGENTCORE_MEMORY_ID` |
| `useGateway` | [AgentCore Gateway](/resources/ai/agentcore-gateway) | `STP_AGENTCORE_GATEWAY_URL` |
| `useBrowser` | [AgentCore Browser](/resources/ai/agentcore-browser) | `STP_AGENTCORE_BROWSER_ID` |
| `useCodeInterpreter` | [AgentCore Code Interpreter](/resources/ai/agentcore-code-interpreter) | `STP_AGENTCORE_CODE_INTERPRETER_ID` |

Your agent code uses these IDs and URLs to call the tools. You can attach any combination of the four.


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreRuntime,
  AgentCoreGateway,
  AgentCoreBrowser,
  AgentCoreCodeInterpreter,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    description: 'MCP tool gateway for support tools',
    authorizer: { type: 'none' },
    supportedVersions: ['2025-03-26']
  });

  const browser = new AgentCoreBrowser({
    description: 'Sandboxed browser for web research'
  });

  const codeRunner = new AgentCoreCodeInterpreter({
    description: 'Sandboxed code execution'
  });

  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    useGateway: 'toolGateway',
    useBrowser: 'browser',
    useCodeInterpreter: 'codeRunner',
    endpoints: ['chat']
  });

  return {
    resources: { toolGateway, browser, codeRunner, myAgent }
  };
});
```


In the example above, `toolGateway` uses `authorizer: { type: 'none' }` only to keep the snippet short; protect real gateways with a JWT authorizer and add tool definitions under `tools` (see [AgentCore Gateway](/resources/ai/agentcore-gateway)).

## Lifecycle

Use `lifecycle` to cap session duration and control session-based compute costs:

- **`maxLifetimeSeconds`:** hard limit on how long a session can live, even while active. AWS defaults to 8 hours (28,800 seconds).
- **`idleTimeoutSeconds`:** how long an idle session stays alive without requests. AWS defaults to 15 minutes (900 seconds). Lowering this reclaims idle sessions sooner.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: ['chat'],
    lifecycle: {
      maxLifetimeSeconds: 3600,
      idleTimeoutSeconds: 300
    }
  });

  return {
    resources: { myAgent }
  };
});
```


## Authentication

Protect runtime endpoints with JWT validation via `authorizer`. `discoveryUrl` is required and points to your identity provider's `.well-known/openid-configuration` document; `allowedAudience`, `allowedClients`, and `allowedScopes` are optional allow-lists:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: ['chat'],
    authorizer: {
      discoveryUrl:
        'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_abc123/.well-known/openid-configuration',
      allowedAudience: ['my-app-client-id'],
      allowedClients: ['trusted-client'],
      allowedScopes: ['agent:invoke']
    }
  });

  return {
    resources: { myAgent }
  };
});
```


| Property | Purpose |
|----------|---------|
| `discoveryUrl` | OIDC discovery endpoint URL (required) |
| `allowedAudience` | Valid `aud` claim values |
| `allowedClients` | Valid client IDs in the token |
| `allowedScopes` | Allowed token scopes |

If you omit `authorizer`, AgentCore uses [IAM authentication](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-oauth.html). Callers must sign requests with AWS Signature Version 4.

## Connecting to other resources

Use `connectTo` to inject `STP_[RESOURCE_NAME]_[PARAM]` environment variables and grant access to resources in your stack. Connecting a [relational database](/resources/databases/relational-database) or [Redis cache](/resources/databases/redis) switches the runtime from `PUBLIC` to `VPC` mode. Stacktape creates a security group and places the runtime in private subnets. Configure [`stackConfig.nat`](/configuration/connecting-resources#vpc-and-networking) unless the stack reuses a VPC.


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreRuntime,
  DynamoDbTable,
  Bucket,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const knowledgeBase = new Bucket({});

  const conversationLog = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'sessionId', type: 'string' }
    }
  });

  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: ['chat'],
    connectTo: [knowledgeBase, conversationLog]
  });

  return {
    resources: { knowledgeBase, conversationLog, myAgent }
  };
});
```


This grants read/write access to both resources and injects `STP_KNOWLEDGE_BASE_NAME` and `STP_CONVERSATION_LOG_NAME` (see [Connecting resources](/configuration/connecting-resources) for every variable per resource type).

The runtime's default execution role already includes `bedrock:*`, `bedrock-agentcore:*`, `bedrock-agentcore-control:*`, ECR pull, and CloudWatch Logs permissions. Use `iamRoleStatements` to add permissions. The `bedrock:InvokeModel` statement below illustrates the syntax. It doesn't narrow the existing `bedrock:*` permission.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: ['chat'],
    iamRoleStatements: [
      {
        Effect: 'Allow',
        Action: ['bedrock:InvokeModel'],
        Resource: ['arn:aws:bedrock:*::foundation-model/anthropic.claude-*']
      }
    ]
  });

  return {
    resources: { myAgent }
  };
});
```


## Packaging

Stacktape targets `linux/arm64` when it builds an AgentCore image. Choose from four [container packaging](/packaging/overview) types.

| Type | Class | When to use |
|------|-------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | `JsBundleImagePackaging` | A JavaScript or TypeScript agent with one entry file |
| [`buildpack`](/packaging/containers/buildpack) | `BuildpackImagePackaging` | Build from source without a Dockerfile (works well for Python agents) |
| [`dockerfile`](/packaging/containers/dockerfile) | `DockerfilePackaging` | Custom base image or specific system dependencies |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | `PrebuiltImagePackaging` | An image already in Amazon ECR that the runtime's execution role can pull |

For `prebuilt-image`, Stacktape passes `image` directly to AgentCore as `ContainerUri`. It ignores `repositoryCredentialsSecretArn`. If your image is in a private registry that requires a password, push it to Amazon ECR first.

## Environment variables

Pass runtime variables with `environment`, using [`$Secret()`](/configuration/directives) for sensitive values:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: ['chat'],
    environment: {
      AI_MODEL: 'anthropic.claude-sonnet-4-20250514',
      MAX_TOKENS: '4096',
      API_KEY: "$Secret('my-api-key')"
    }
  });

  return {
    resources: { myAgent }
  };
});
```


In TypeScript configs, pass `environment` as a `{ KEY: value }` object where values are strings, numbers, or booleans (numbers and booleans are converted to strings). These are merged with any `STP_*` variables injected by `connectTo` and attached AgentCore tools.

## Request headers

Use `requestHeaders` to allowlist HTTP headers that AgentCore forwards to your runtime container (for example tenant or trace headers):


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const myAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './agent'
    }),
    protocol: 'HTTP',
    endpoints: ['chat'],
    requestHeaders: ['X-Tenant-Id', 'X-Trace-Id']
  });

  return {
    resources: { myAgent }
  };
});
```


## FAQ

### What protocols does AgentCore Runtime support?

`HTTP` (the default), `MCP`, `A2A`, and `AGUI`, configured via `protocol`. Use `HTTP` unless your agent container specifically implements MCP, A2A, or AGUI.

### What managed tools can I attach to an agent?

Any combination of [AgentCore Memory](/resources/ai/agentcore-memory) (`useMemory`), [AgentCore Gateway](/resources/ai/agentcore-gateway) (`useGateway`), [AgentCore Browser](/resources/ai/agentcore-browser) (`useBrowser`), and [AgentCore Code Interpreter](/resources/ai/agentcore-code-interpreter) (`useCodeInterpreter`). Each attached tool automatically injects its `STP_AGENTCORE_*` ID or URL into the runtime container.

### How do I access other AWS resources from my agent?

Add resources to [`connectTo`](#connecting-to-other-resources) for their environment variables and permissions. Relational databases and Redis also put the runtime in VPC mode, which requires NAT. Use `iamRoleStatements` for additional permissions.

### When should I use AgentCore Runtime vs a Lambda function for AI?

Use AgentCore Runtime for multi-turn agents that need session timeouts (`idleTimeoutSeconds`, `maxLifetimeSeconds`), MCP/A2A/AGUI protocols, or managed browser/code-interpreter/memory tools. Use a [Lambda function](/resources/compute/lambda-function) for stateless single-request LLM calls, or a [web service](/resources/compute/web-service) for an always-on container with custom autoscaling.

### How do I secure my agent endpoints?

Set `authorizer` with your OIDC provider's `discoveryUrl` (such as Amazon Cognito or Auth0) and optional `allowedAudience`, `allowedClients`, or `allowedScopes` filters.

### How is AWS Bedrock AgentCore priced?

Lowering `idleTimeoutSeconds` releases idle sessions sooner. See [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for compute rates in your region.

### How does AgentCore Runtime handle concurrency?

AWS Bedrock AgentCore manages scaling and concurrency automatically. Stacktape exposes per-session lifecycle limits (`idleTimeoutSeconds`, `maxLifetimeSeconds`) rather than instance counts or autoscaling policies. Check the AWS Bedrock AgentCore documentation for account concurrency quotas.

## API Reference


### Definition: `AgentCoreRuntimeProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/agentcore` with definition name `AgentCoreRuntimeProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| prebuilt-image \| dockerfile \| buildpack` | - |
| `authorizer` | no | `AgentCoreJwtAuthorizerConfig` | - |
| `connectTo` | no | `Array<string>` | - |
| `description` | no | `string` | - |
| `endpoints` | no | `Array<AgentCoreRuntimeEndpoint \| option-2>` | - |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `lifecycle` | no | `AgentCoreRuntimeLifecycleConfig` | - |
| `protocol` | no | `string: "A2A" \| "AGUI" \| "HTTP" \| "MCP"` | - |
| `requestHeaders` | no | `Array<string>` | - |
| `tags` | no | `Array<CloudformationTag>` | - |
| `useBrowser` | no | `string` | - |
| `useCodeInterpreter` | no | `string` | - |
| `useGateway` | no | `string` | - |
| `useMemory` | no | `string` | - |


## Referenceable parameters

AgentCore Runtime exposes the following parameters, accessible via the [`$ResourceParam` directive](/configuration/directives):

| Parameter | Description |
|-----------|-------------|
| `id` | The runtime resource ID |
| `arn` | The runtime ARN |
| `endpointName` | The deployed endpoint name |
| `endpointArn` | The endpoint ARN |
