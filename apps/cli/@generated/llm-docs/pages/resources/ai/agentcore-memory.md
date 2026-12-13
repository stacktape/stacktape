# AgentCore Memory

AgentCore Memory provisions a managed persistent memory store (`AWS::BedrockAgentCore::Memory`) on AWS Bedrock AgentCore. Attach it to an [AgentCore Runtime](/resources/ai/agentcore-runtime) with `useMemory`; Stacktape automatically injects `STP_AGENTCORE_MEMORY_ID` into the runtime container so your agent can store and recall conversation history, preferences, and context across sessions.

## When to use

Use AgentCore Memory when an [AgentCore Runtime](/resources/ai/agentcore-runtime) agent needs cross-session memory without running a separate database:

- **Conversational agents** recalling prior exchanges across separate sessions.
- **Support agents** tracking customer preferences, prior issues, and handoff context.
- **Knowledge-accumulating agents** building domain context over time using AgentCore memory strategies.

## When NOT to use

- **General-purpose application data:** use a [DynamoDB table](/resources/databases/dynamodb) or [relational database](/resources/databases/relational-database).
- **Files or blobs:** use an [S3 bucket](/resources/storage/s3-bucket).
- **Single-session state:** keep it in memory or pass it in the request payload instead of provisioning a memory store.

## Basic example

All properties on `AgentCoreMemory` are optional (event retention defaults to 30 days):


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreMemory } from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({});

  return {
    resources: { agentMemory }
  };
});
```


A [Lambda function](/resources/compute/lambda-function) can also use this store. Add [`connectTo: [agentMemory]`](/configuration/connecting-resources#agentcore-resources) to the function to grant access to memory events and records and inject `STP_AGENT_MEMORY_ID` and `STP_AGENT_MEMORY_ARN`.

## Connecting to an AgentCore Runtime

Set `useMemory` on an [AgentCore Runtime](/resources/ai/agentcore-runtime) to the key of your `AgentCoreMemory` resource. Stacktape automatically injects `STP_AGENTCORE_MEMORY_ID` into the runtime container. If your code expects a different variable name (such as `MEMORY_ID` below), pass it with [`$ResourceParam()`](/configuration/directives).

This example uses [`dockerfile`](/packaging/containers/dockerfile) packaging. AgentCore Runtime also accepts [`js-bundle`](/packaging/containers/js-bundle), [`buildpack`](/packaging/containers/buildpack), and [`prebuilt-image`](/packaging/containers/prebuilt-image).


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
    useMemory: 'supportMemory',
    environment: {
      AI_MODEL: 'eu.amazon.nova-micro-v1:0',
      MEMORY_ID: "$ResourceParam('supportMemory', 'id')"
    }
  });

  return {
    resources: { supportMemory, supportAgent }
  };
});
```


In a Node.js runtime, read `process.env.STP_AGENTCORE_MEMORY_ID` (injected automatically by `useMemory`) or your custom variable:

```typescript
const memoryId = process.env.MEMORY_ID;
```

## Memory expiration

`eventRetentionDays` sets how many days AgentCore keeps raw memory events before deleting them. It defaults to `30`; AWS accepts 7 to 365 days.


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreMemory } from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({
    eventRetentionDays: 90
  });

  return {
    resources: { agentMemory }
  };
});
```


## Memory strategies

`memoryStrategies` passes raw `MemoryStrategies` objects straight through to the `AWS::BedrockAgentCore::Memory` CloudFormation resource. See the [CloudFormation memory strategy reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-bedrockagentcore-memory-memorystrategy.html) for supported strategy types and their CloudFormation schema.

## Encryption

Set `encryptionKeyArn` to a customer-managed AWS KMS key ARN when your compliance policy requires key auditing or custom rotation. Omit it to use AWS's default encryption. Replace the placeholder ARN below with your own KMS key ARN:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreMemory } from 'stacktape';
export default defineConfig(() => {
  const agentMemory = new AgentCoreMemory({
    encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/your-key-id',
    eventRetentionDays: 90
  });

  return {
    resources: { agentMemory }
  };
});
```


## Examples

### Encrypted memory with custom retention

A memory store with a customer-managed KMS key, 180-day retention, and a compliance tag (replace the placeholder KMS ARN with your own):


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
    resources: { secureMemory }
  };
});
```


### AgentCore Runtime with dedicated memory

An `AgentCoreMemory` attached to a bundled TypeScript [AgentCore Runtime](/resources/ai/agentcore-runtime) via `useMemory`:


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
    useMemory: 'chatMemory',
    environment: { MEMORY_ID: "$ResourceParam('chatMemory', 'id')" }
  });

  return {
    resources: { chatMemory, chatAgent }
  };
});
```


## Referenceable parameters

Available via [`$ResourceParam()`](/configuration/directives):

| Parameter | Description |
|---|---|
| `id` | The AWS Bedrock AgentCore memory ID |
| `arn` | The full ARN of the memory resource |

For example, pass the memory ID or ARN into a workload's `environment`:

```typescript
environment: { MEMORY_ID: "$ResourceParam('myMemory', 'id')" }
```

```typescript
environment: { MEMORY_ARN: "$ResourceParam('myMemory', 'arn')" }
```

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

### How do I connect AgentCore Memory to an AgentCore Runtime?

Set `useMemory` on your [AgentCore Runtime](/resources/ai/agentcore-runtime) to the memory resource's key in `resources`. Stacktape automatically injects `STP_AGENTCORE_MEMORY_ID` into the runtime container. If your code expects a different variable name, pass `$ResourceParam('memoryResourceName', 'id')` in `environment`.

### How do I configure memory strategies?

Pass an array of CloudFormation `MemoryStrategies` objects to `memoryStrategies`. Stacktape forwards them directly to `AWS::BedrockAgentCore::Memory`. Check the [CloudFormation memory strategy reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-bedrockagentcore-memory-memorystrategy.html) for the strategy schemas AWS supports.

### Can I encrypt AgentCore Memory with my own KMS key?

Yes. Set `encryptionKeyArn` to the ARN of a customer-managed KMS key in your AWS account. When omitted, AWS handles encryption with its default key.

### AgentCore Memory vs DynamoDB for agent state — which should I use?

Use AgentCore Memory when your agent runs on [AgentCore Runtime](/resources/ai/agentcore-runtime) and you want managed session history and memory strategies without designing a table schema. Use [DynamoDB](/resources/databases/dynamodb) when you want full schema and query control.

### How do I delete or reset stored memories?

To delete the entire memory store, remove the resource from your config and redeploy, or delete the stack with [`stacktape delete`](/cli/delete). To delete individual events or memory records without deleting the store, use the AWS Bedrock AgentCore SDK or API directly.

### Can multiple AgentCore Runtimes reference the same memory resource?

Yes, Stacktape allows multiple runtimes to set `useMemory` to the same `AgentCoreMemory` resource name, injecting the same `STP_AGENTCORE_MEMORY_ID` into each. Use distinct session or actor IDs in your Bedrock AgentCore SDK calls to keep conversations separate. Enforce access to those IDs in your application.
