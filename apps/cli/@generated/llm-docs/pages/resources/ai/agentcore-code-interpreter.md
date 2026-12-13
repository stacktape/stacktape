# AgentCore Code Interpreter

AgentCore Code Interpreter provisions a sandboxed code execution tool (`AWS::BedrockAgentCore::CodeInterpreterCustom`) on AWS Bedrock AgentCore. Attach it to an [AgentCore Runtime](/resources/ai/agentcore-runtime) with `useCodeInterpreter`; Stacktape automatically injects `STP_AGENTCORE_CODE_INTERPRETER_ID` into the runtime container. See [how to use the interpreter](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/code-interpreter-using-directly.html) from your code.

## When to use

Use AgentCore Code Interpreter when an [AgentCore Runtime](/resources/ai/agentcore-runtime) needs to run model-generated or user-submitted code inside an AWS-managed sandbox:

- **Data analysis agents** that process datasets and compute metrics.
- **Math and science assistants** that run calculations or simulations.
- **Report generation agents** that transform raw data into charts or files.
- **Code tutoring agents** that execute student submissions safely.

## When NOT to use

- **Calling APIs or querying databases:** use [`connectTo`](/configuration/connecting-resources) or an [AgentCore Gateway](/resources/ai/agentcore-gateway) instead.
- **Long-running or always-on compute:** use a [worker service](/resources/compute/worker-service) or [batch job](/resources/compute/batch-job).
- **Web page interaction and screenshots:** use [AgentCore Browser](/resources/ai/agentcore-browser).

## Basic example

All properties on `AgentCoreCodeInterpreter` (`description` and `tags`) are optional:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreCodeInterpreter } from 'stacktape';
export default defineConfig(() => {
  const codeInterpreter = new AgentCoreCodeInterpreter({
    description: 'Sandboxed runtime for data analysis and chart generation'
  });

  return {
    resources: { codeInterpreter }
  };
});
```


## Examples

### Runtime with code interpreter

Set `useCodeInterpreter` on an [AgentCore Runtime](/resources/ai/agentcore-runtime) to the key of your `AgentCoreCodeInterpreter` in `resources`. Stacktape injects `STP_AGENTCORE_CODE_INTERPRETER_ID` automatically. If your code expects a different variable name (like `CODE_INTERPRETER_ID` below), pass it via `environment` with [`$ResourceParam`](/configuration/directives).

AgentCore Runtime supports all four [container packaging types](/packaging/overview) (`js-bundle`, `buildpack`, `dockerfile`, and `prebuilt-image`). The examples below use `DockerfilePackaging`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreCodeInterpreter,
  AgentCoreRuntime,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const analysisCodeInterpreter = new AgentCoreCodeInterpreter({
    description: 'Sandboxed code execution for data analysis'
  });

  const analystAgent = new AgentCoreRuntime({
    description: 'Data analyst agent that explores datasets and generates reports.',
    packaging: new DockerfilePackaging({
      buildContextPath: './'
    }),
    useCodeInterpreter: 'analysisCodeInterpreter',
    endpoints: [{ name: 'production', description: 'Main analyst endpoint.' }],
    environment: {
      AI_MODEL: 'eu.amazon.nova-micro-v1:0',
      CODE_INTERPRETER_ID: "$ResourceParam('analysisCodeInterpreter', 'id')"
    }
  });

  return {
    resources: {
      analysisCodeInterpreter,
      analystAgent
    }
  };
});
```


### MCP code tutoring agent with JWT auth

This example exposes a code tutoring agent over the MCP protocol (`protocol` accepts `'HTTP'`, `'MCP'`, `'A2A'`, or `'AGUI'`) and restricts callers with a JWT `authorizer`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreCodeInterpreter,
  AgentCoreRuntime,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const tutorCodeInterpreter = new AgentCoreCodeInterpreter({
    description: 'Sandboxed execution for student code submissions',
    tags: [{ name: 'team', value: 'education' }]
  });

  const tutorAgent = new AgentCoreRuntime({
    description: 'Code tutoring agent that runs student submissions and explains results.',
    packaging: new DockerfilePackaging({
      buildContextPath: './'
    }),
    protocol: 'MCP',
    useCodeInterpreter: 'tutorCodeInterpreter',
    authorizer: {
      discoveryUrl: 'https://auth.example.com/.well-known/openid-configuration',
      allowedAudience: ['tutor-api']
    },
    endpoints: [{ name: 'tutor', description: 'MCP endpoint for coding assistants.' }],
    environment: { AI_MODEL: 'eu.amazon.nova-micro-v1:0' }
  });

  return {
    resources: {
      tutorCodeInterpreter,
      tutorAgent
    }
  };
});
```


Your container must implement MCP. `protocol: 'MCP'` tells AgentCore how to route requests to it. In this example, `authorizer` requires a valid JWT from the configured provider with `tutor-api` as its audience.

## Tags

Use `tags` to attach AWS tags for grouping and cost attribution:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreCodeInterpreter } from 'stacktape';
export default defineConfig(() => {
  const codeInterpreter = new AgentCoreCodeInterpreter({
    description: 'Production code interpreter for analyst agents',
    tags: [
      { name: 'team', value: 'ai-platform' },
      { name: 'cost-center', value: 'data-analytics' }
    ]
  });

  return {
    resources: { codeInterpreter }
  };
});
```


Each tag has a `name` (1–128 characters) and a `value` (1–256 characters). Stacktape merges these with any `stackConfig.tags` and its own default stack tags (including `stp:project-name`, `stp:stage`, and `stp:stack-name`).

## Overrides

Use [overrides](/configuration/overrides-and-escape-hatches) to modify properties on the generated `AWS::BedrockAgentCore::CodeInterpreterCustom` resource or its IAM execution role. Inspect generated logical IDs with [`stacktape synth`](/cli/synth).

## Referenceable parameters

Available via [`$ResourceParam()`](/configuration/directives):

| Parameter | Description |
|---|---|
| `id` | The provisioned code interpreter ID |
| `arn` | The code interpreter ARN |

```
$ResourceParam('myCodeInterpreter', 'id')
```

## API Reference


### Definition: `AgentCoreCodeInterpreterProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/agentcore` with definition name `AgentCoreCodeInterpreterProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `description` | no | `string` | - |
| `tags` | no | `Array<CloudformationTag>` | - |


## FAQ

### How does the code interpreter differ from a Lambda function?

A [Lambda function](/resources/compute/lambda-function) runs your own application code. AgentCore Code Interpreter is an AWS-managed sandbox tool on Bedrock AgentCore that an [AgentCore Runtime](/resources/ai/agentcore-runtime) invokes to run dynamic or model-generated code safely.

### Can I use the code interpreter without an AgentCore Runtime?

Yes, you can provision it standalone and pass its `id` or `arn` to other resources with `$ResourceParam()`. For an [AgentCore Runtime](/resources/ai/agentcore-runtime), attach it with `useCodeInterpreter` so Stacktape injects `STP_AGENTCORE_CODE_INTERPRETER_ID` automatically.

### How much does AgentCore Code Interpreter cost?

See [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for Code Interpreter rates in your region.

### How do I access the code interpreter's ID in my agent code?

When you set `useCodeInterpreter` on your [AgentCore Runtime](/resources/ai/agentcore-runtime), Stacktape injects the ID into `STP_AGENTCORE_CODE_INTERPRETER_ID` automatically. In Node.js, read `process.env.STP_AGENTCORE_CODE_INTERPRETER_ID`. If you want a custom environment variable name, add `environment: { CODE_INTERPRETER_ID: "$ResourceParam('myInterpreter', 'id')" }` on the runtime.

### What other tools can I attach to an AgentCore Runtime?

An [AgentCore Runtime](/resources/ai/agentcore-runtime) can attach [AgentCore Memory](/resources/ai/agentcore-memory) (`useMemory`), [AgentCore Gateway](/resources/ai/agentcore-gateway) (`useGateway`), [AgentCore Browser](/resources/ai/agentcore-browser) (`useBrowser`), and AgentCore Code Interpreter (`useCodeInterpreter`).
