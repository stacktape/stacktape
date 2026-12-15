# AgentCore Runtime

AgentCore Runtime deploys a container-packaged AI agent on AWS Bedrock AgentCore (`AWS::BedrockAgentCore::Runtime`). Pick a protocol (`HTTP`, `MCP`, `A2A`, or `AGUI`), and optionally attach [memory](/resources/ai/agentcore-memory), a [tool gateway](/resources/ai/agentcore-gateway), a [browser sandbox](/resources/ai/agentcore-browser), and a [code interpreter](/resources/ai/agentcore-code-interpreter).

Stacktape provisions the IAM execution role (`bedrock:*`, `bedrock-agentcore:*`, `bedrock-agentcore-control:*`, ECR pull, CloudWatch Logs) and injects environment variables for attached tools automatically.


## When to use

- **Use AgentCore Runtime** for multi-turn agents needing session lifecycle controls, managed AgentCore tools, or MCP/A2A/AGUI protocol routing.
- **Skip it** for stateless single-request LLM wrappers (use a [Lambda function](/resources/compute/lambda-function)), general-purpose containers (use [web](/resources/compute/web-service), [private](/resources/compute/private-service), or [multi-container](/resources/compute/multi-container-workload) services), or CloudFront edge inference (use an [edge function](/resources/compute/edge-function)).

## Basic example

A minimal runtime exposing a `chat` endpoint over HTTP (`protocol` defaults to `'HTTP'`; `DockerfilePackaging` builds for `linux/arm64` and pushes to managed ECR):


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
    resources: {
      myAgent
    }
  };
});
```


## Examples

### Agent with persistent memory and lifecycle

Attaching [AgentCore Memory](/resources/ai/agentcore-memory) (`STP_AGENTCORE_MEMORY_ID`) with a 5-minute idle timeout (AWS default: 15 min) and 2-hour max lifetime (AWS default: 8 hr):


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
    useMemory: agentMemory,
    endpoints: ['chat'],
    lifecycle: {
      maxLifetimeSeconds: 7200,
      idleTimeoutSeconds: 300
    }
  });

  return {
    resources: {
      agentMemory,
      supportAgent
    }
  };
});
```


### Agent with tools, authentication, and resource access

All four managed tools, JWT auth, and a DynamoDB table via `connectTo` (injecting `STP_CONVERSATIONS_NAME` and `STP_CONVERSATIONS_ARN`, plus `STP_CONVERSATIONS_STREAM_ARN` when `streamType` is enabled):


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
  DockerfilePackaging,
  AgentCoreGatewayNoAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({
    eventRetentionDays: 60
  });

  const toolGateway = new AgentCoreGateway({
    description: 'Gateway for support operations',
    authorizer: new AgentCoreGatewayNoAuthorizer(),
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
    useMemory: agentMemory,
    useGateway: toolGateway,
    useBrowser: browser,
    useCodeInterpreter: codeRunner,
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


## Protocols

`protocol` defaults to `'HTTP'`. Keep `'HTTP'` unless your container implements MCP, A2A, or AGUI:

| Protocol | Description |
|----------|-------------|
| `HTTP` | Standard HTTP request/response (default) |
| `MCP` | [Model Context Protocol](https://modelcontextprotocol.io/) for MCP tool servers and agents |
| `A2A` | Agent-to-Agent protocol for structured inter-agent calls |
| `AGUI` | [Agent User Interface (AG-UI)](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-agui.html) for streaming UI events |

## Endpoints

Each item in `endpoints` creates an `AWS::BedrockAgentCore::RuntimeEndpoint` (pass a string name or an object with `name`, optional `description`, and optional `runtimeVersion` to pin a version). Omitting `endpoints` creates one `default` endpoint; when set, include at least one unique name.

`myAgent.endpointName` and `myAgent.endpointArn` resolve to the `default` endpoint if present, otherwise to the first entry in `endpoints`.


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
    resources: {
      myAgent
    }
  };
});
```


## Tool integrations

Pass each managed tool to the runtime using its resource variable. Stacktape injects the corresponding environment variable automatically.

| Property | Resource | Injected variable |
|----------|----------|-------------------|
| `useMemory` | [AgentCore Memory](/resources/ai/agentcore-memory) | `STP_AGENTCORE_MEMORY_ID` |
| `useGateway` | [AgentCore Gateway](/resources/ai/agentcore-gateway) | `STP_AGENTCORE_GATEWAY_URL` |
| `useBrowser` | [AgentCore Browser](/resources/ai/agentcore-browser) | `STP_AGENTCORE_BROWSER_ID` |
| `useCodeInterpreter` | [AgentCore Code Interpreter](/resources/ai/agentcore-code-interpreter) | `STP_AGENTCORE_CODE_INTERPRETER_ID` |


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreRuntime,
  AgentCoreGateway,
  AgentCoreBrowser,
  AgentCoreCodeInterpreter,
  DockerfilePackaging,
  AgentCoreGatewayNoAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const toolGateway = new AgentCoreGateway({
    description: 'MCP tool gateway for support tools',
    authorizer: new AgentCoreGatewayNoAuthorizer(),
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
    useGateway: toolGateway,
    useBrowser: browser,
    useCodeInterpreter: codeRunner,
    endpoints: ['chat']
  });

  return {
    resources: {
      toolGateway,
      browser,
      codeRunner,
      myAgent
    }
  };
});
```


`toolGateway` uses `new AgentCoreGatewayNoAuthorizer()` here only for brevity. Use JWT auth and define `tools` in production (see [AgentCore Gateway](/resources/ai/agentcore-gateway)).

## Lifecycle

Cap session duration and compute cost with `lifecycle`:

- **`idleTimeoutSeconds`:** ends idle sessions after inactivity (AWS default: 900s / 15 min). Lowering this reclaims idle sessions sooner.
- **`maxLifetimeSeconds`:** hard cap on total session duration even while active (AWS default: 28,800s / 8 hr).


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
    resources: {
      myAgent
    }
  };
});
```


## Authentication

Without `authorizer`, AgentCore requires [AWS IAM (SigV4)](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-oauth.html). Set `authorizer` to enforce OIDC JWT validation (`discoveryUrl` is required; `allowedAudience`, `allowedClients`, and `allowedScopes` are optional allow-lists):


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
    resources: {
      myAgent
    }
  };
});
```


## Connecting to other resources

Use `connectTo` to grant access and inject `STP_[RESOURCE_NAME]_[PARAM]` variables (see [Connecting resources](/configuration/connecting-resources)). Connecting a [relational database](/resources/databases/relational-database) or [Redis cache](/resources/databases/redis) switches the runtime from `PUBLIC` to `VPC` mode in private subnets, which requires [`stackConfig.nat`](/configuration/connecting-resources#vpc-and-networking) unless reusing an existing VPC.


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
    resources: {
      knowledgeBase,
      conversationLog,
      myAgent
    }
  };
});
```


Add extra permissions with `iamRoleStatements` (note: the default role already includes `bedrock:*`, `bedrock-agentcore:*`, `bedrock-agentcore-control:*`, ECR pull, and CloudWatch Logs, so the example below adds syntax without narrowing `bedrock:*`):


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
    resources: {
      myAgent
    }
  };
});
```


## Packaging

Stacktape builds AgentCore images for `linux/arm64` across all four [container packaging](/packaging/overview) types:

| Type | Class | When to use |
|------|-------|-------------|
| [`js-bundle`](/packaging/containers/js-bundle) | `JsBundleImagePackaging` | Single-entry JS/TS agent |
| [`buildpack`](/packaging/containers/buildpack) | `BuildpackImagePackaging` | Build from source without a Dockerfile (great for Python agents) |
| [`dockerfile`](/packaging/containers/dockerfile) | `DockerfilePackaging` | Custom base image or system dependencies |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | `PrebuiltImagePackaging` | Existing Amazon ECR image readable by the runtime role (`repositoryCredentialsSecretArn` is ignored; push private images to ECR first) |

## Environment variables

Pass runtime variables in `environment` (merged with `STP_*` variables from `connectTo` and attached tools). Use [`$Secret()`](/configuration/directives) for sensitive values:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreRuntime, DockerfilePackaging, $Secret } from 'stacktape';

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
      API_KEY: $Secret('my-api-key')
    }
  });

  return {
    resources: {
      myAgent
    }
  };
});
```


## Request headers

Allowlist HTTP headers that AgentCore forwards to your container (for example tenant or trace IDs) with `requestHeaders`:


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
    resources: {
      myAgent
    }
  };
});
```


## FAQ

### When should I use AgentCore Runtime vs a Lambda function for AI?

Use AgentCore Runtime for multi-turn agents needing session timeouts, MCP/A2A/AGUI routing, or managed memory/browser/code-interpreter tools. Use a [Lambda function](/resources/compute/lambda-function) for stateless single-request LLM calls, or a [web service](/resources/compute/web-service) for an always-on container with custom autoscaling.

### How do I secure my agent endpoints?

Add `authorizer` with your OIDC `discoveryUrl` (Cognito, Auth0, etc.) and optional `allowedAudience`, `allowedClients`, or `allowedScopes`. Without `authorizer`, AgentCore requires AWS IAM (SigV4) authentication.

### How does AgentCore Runtime handle scaling and concurrency?

AWS Bedrock AgentCore manages scaling and concurrency automatically. You control per-session lifetime with `idleTimeoutSeconds` and `maxLifetimeSeconds` rather than instance counts; check AWS Bedrock AgentCore docs for account concurrency quotas.

### How is AWS Bedrock AgentCore priced?

See [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for compute rates in your region. Lowering `idleTimeoutSeconds` reclaims idle sessions sooner and cuts idle session charges.

## API Reference


### Definition: `AgentCoreRuntimeProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/agentcore` with definition name `AgentCoreRuntimeProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| prebuilt-image \| dockerfile \| buildpack` | - |
| `authorizer` | no | `AgentCoreJwtAuthorizerConfig` | - |
| `connectTo` | no | `Array<string>` | - |
| `description` | no | `string` | - |
| `endpoints` | no | `Array<AgentCoreRuntimeEndpoint \| string>` | - |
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

Use `myAgent.id` in TypeScript or [`$ResourceParam('myAgent', 'id')`](/configuration/directives) in YAML.

| Parameter | Description |
|-----------|-------------|
| `id` | Runtime resource ID |
| `arn` | Runtime ARN |
| `endpointName` | Deployed endpoint name (`default` or first endpoint) |
| `endpointArn` | Deployed endpoint ARN |
