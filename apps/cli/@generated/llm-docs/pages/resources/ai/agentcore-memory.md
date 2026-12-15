# AgentCore Memory

AgentCore Memory provisions a managed persistent memory store (`AWS::BedrockAgentCore::Memory`) on AWS Bedrock AgentCore. Attach it to an [AgentCore Runtime](/resources/ai/agentcore-runtime) with `useMemory` to inject `STP_AGENTCORE_MEMORY_ID` automatically so your agent can store and recall context across sessions.

## When to use

- **Use AgentCore Memory** when an agent needs cross-session conversation history, customer preferences, or AgentCore memory strategies without designing a database schema.
- **Skip it** for general app data (use [DynamoDB](/resources/databases/dynamodb) or a [relational database](/resources/databases/relational-database)), files (use [S3](/resources/storage/s3-bucket)), or single-session state (keep in memory or the request payload).

## Basic example

All `AgentCoreMemory` properties are optional (`eventRetentionDays` defaults to 30):


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreMemory } from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({});

  return {
    resources: {
      agentMemory
    }
  };
});
```


A [Lambda function](/resources/compute/lambda-function) can also access this store via [`connectTo: [agentMemory]`](/configuration/connecting-resources#agentcore-resources), which grants memory permissions and injects `STP_AGENT_MEMORY_ID` and `STP_AGENT_MEMORY_ARN`.

## Connecting to an AgentCore Runtime

Set `useMemory` on an [AgentCore Runtime](/resources/ai/agentcore-runtime) to inject `STP_AGENTCORE_MEMORY_ID` automatically, or pass a custom variable name via [`$ResourceParam()`](/configuration/directives). AgentCore Runtime supports all four [container packaging types](/packaging/overview).


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreMemory,
  AgentCoreRuntime,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const supportMemory = new AgentCoreMemory({
    description: 'Stores customer interaction history and preferences.',
    eventRetentionDays: 60
  });

  const supportAgent = new AgentCoreRuntime({
    packaging: new DockerfilePackaging({
      buildContextPath: './'
    }),
    useMemory: supportMemory,
    environment: {
      AI_MODEL: 'eu.amazon.nova-micro-v1:0',
      MEMORY_ID: "$ResourceParam('supportMemory', 'id')"
    }
  });

  return {
    resources: {
      supportMemory,
      supportAgent
    }
  };
});
```


Read `process.env.STP_AGENTCORE_MEMORY_ID` (injected by `useMemory`) or your custom variable in application code:

```typescript
const memoryId = process.env.MEMORY_ID;
```

## Memory expiration

`eventRetentionDays` sets how many days AWS keeps raw memory events before deleting them (7–365 days, default `30`):


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreMemory } from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({
    eventRetentionDays: 90
  });

  return {
    resources: {
      agentMemory
    }
  };
});
```


## Memory strategies

`memoryStrategies` forwards raw `MemoryStrategies` objects straight to `AWS::BedrockAgentCore::Memory`. See the [CloudFormation memory strategy reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-bedrockagentcore-memory-memorystrategy.html) for supported schemas.

## Encryption

Pass a customer-managed AWS KMS key ARN in `encryptionKeyArn` when compliance requires custom key auditing or rotation; omit it for AWS default encryption:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreMemory } from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({
    encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/your-key-id',
    eventRetentionDays: 90
  });

  return {
    resources: {
      agentMemory
    }
  };
});
```


## Examples

### Encrypted memory with custom retention

Customer-managed KMS key, 180-day retention, and a compliance tag (replace the placeholder KMS ARN):


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreMemory } from 'stacktape';
export default defineConfig(() => {
  const secureMemory = new AgentCoreMemory({
    description: 'Encrypted memory for a compliance-sensitive agent.',
    encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/your-key-id',
    eventRetentionDays: 180,
    tags: [{ name: 'compliance', value: 'hipaa' }]
  });

  return {
    resources: {
      secureMemory
    }
  };
});
```


### AgentCore Runtime with dedicated memory

Attaching `AgentCoreMemory` to a bundled TypeScript [AgentCore Runtime](/resources/ai/agentcore-runtime):


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreMemory,
  AgentCoreRuntime,
  JsBundleImagePackaging
} from 'stacktape';
export default defineConfig(() => {
  const chatMemory = new AgentCoreMemory({
    description: 'Conversation history for the chat agent.',
    eventRetentionDays: 30
  });

  const chatAgent = new AgentCoreRuntime({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/agent.ts'
    }),
    useMemory: chatMemory,
    environment: { MEMORY_ID: "$ResourceParam('chatMemory', 'id')" }
  });

  return {
    resources: {
      chatMemory,
      chatAgent
    }
  };
});
```


## Referenceable parameters

Available via [`$ResourceParam()`](/configuration/directives):

| Parameter | Usage |
|---|---|
| `id` | `$ResourceParam('myMemory', 'id')` |
| `arn` | `$ResourceParam('myMemory', 'arn')` |

## API Reference


### Definition: `AgentCoreMemoryProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/agentcore` with definition name `AgentCoreMemoryProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `description` | no | `string` | - |
| `encryptionKeyArn` | no | `string` | - |
| `eventRetentionDays` | no | `number` | `30` |
| `memoryStrategies` | no | `Array<unknown>` | - |
| `tags` | no | `Array<CloudformationTag>` | - |


## FAQ

### AgentCore Memory vs DynamoDB — which should I use?

Use AgentCore Memory for managed session history and built-in memory strategies on [AgentCore Runtime](/resources/ai/agentcore-runtime) without designing tables. Use [DynamoDB](/resources/databases/dynamodb) when you need full schema and query control.

### How do I delete or reset stored memories?

Removing the resource from config and redeploying (or deleting the stage) deletes the entire memory store and everything agents remembered. To delete individual events or records without removing the store, call the AWS Bedrock AgentCore SDK/API directly.

### Can multiple AgentCore Runtimes share one memory resource?

Yes. Multiple runtimes can set `useMemory` to the same resource key and receive the same `STP_AGENTCORE_MEMORY_ID`. Isolate conversations with distinct session or actor IDs in your SDK calls and enforce access to those IDs in your code.
