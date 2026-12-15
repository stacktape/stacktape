# AgentCore Code Interpreter

AgentCore Code Interpreter provisions an AWS-managed sandboxed code execution tool (`AWS::BedrockAgentCore::CodeInterpreterCustom`) on AWS Bedrock AgentCore. Attach it to an [AgentCore Runtime](/resources/ai/agentcore-runtime) with `useCodeInterpreter`; Stacktape injects `STP_AGENTCORE_CODE_INTERPRETER_ID` automatically. See [AWS's guide to invoking the interpreter](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/code-interpreter-using-directly.html).

## When to use

- **Use AgentCore Code Interpreter** when an agent runs model-generated or user-submitted code for data analysis, math/simulations, chart generation, or code tutoring.
- **Skip it** for calling APIs/databases (use [`connectTo`](/configuration/connecting-resources) or [AgentCore Gateway](/resources/ai/agentcore-gateway)), always-on or heavy compute (use [worker services](/resources/compute/worker-service) or [batch jobs](/resources/compute/batch-job)), or rendered web pages (use [AgentCore Browser](/resources/ai/agentcore-browser)).

## Basic example

Both `description` and `tags` on `AgentCoreCodeInterpreter` are optional:


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreCodeInterpreter } from 'stacktape';
export default defineConfig(() => {
  const codeInterpreter = new AgentCoreCodeInterpreter({
    description: 'Sandboxed runtime for data analysis and chart generation'
  });

  return {
    resources: {
      codeInterpreter
    }
  };
});
```


## Examples

### Runtime with code interpreter

Set `useCodeInterpreter` to the interpreter's key in `resources` to inject `STP_AGENTCORE_CODE_INTERPRETER_ID` automatically. Use [`$ResourceParam`](/configuration/directives) in `environment` if your code expects a custom variable name (like `CODE_INTERPRETER_ID`). AgentCore Runtime supports all four [container packaging types](/packaging/overview).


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
    useCodeInterpreter: analysisCodeInterpreter,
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

Expose the runtime over MCP (`protocol` accepts `'HTTP'`, `'MCP'`, `'A2A'`, or `'AGUI'`) with a JWT `authorizer`:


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
    useCodeInterpreter: tutorCodeInterpreter,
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


Your container must implement MCP; `protocol: 'MCP'` tells AgentCore how to route traffic to it, and `authorizer` requires a valid JWT for the `tutor-api` audience.

## Tags

Attach AWS tags (`name`: 1–128 chars, `value`: 1–256 chars) for grouping and cost attribution; Stacktape merges them with `stackConfig.tags` and its default stack tags:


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
    resources: {
      codeInterpreter
    }
  };
});
```


## Overrides

Modify the generated `AWS::BedrockAgentCore::CodeInterpreterCustom` resource or its IAM execution role with [overrides](/configuration/overrides-and-escape-hatches). Inspect logical IDs with [`stacktape synth`](/cli/synth).

## Referenceable parameters

Available via [`$ResourceParam()`](/configuration/directives) (for example `$ResourceParam('myCodeInterpreter', 'id')`):

| Parameter | Description |
|---|---|
| `id` | Provisioned code interpreter ID |
| `arn` | Code interpreter ARN |

## API Reference


### Definition: `AgentCoreCodeInterpreterProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/agentcore` with definition name `AgentCoreCodeInterpreterProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `description` | no | `string` | - |
| `tags` | no | `Array<CloudformationTag>` | - |


## FAQ

### How does the code interpreter differ from a Lambda function?

A [Lambda function](/resources/compute/lambda-function) runs your own deployed application code. AgentCore Code Interpreter is an AWS-managed sandbox that an [AgentCore Runtime](/resources/ai/agentcore-runtime) calls to run dynamic or model-generated code safely.

### Can I use the code interpreter without an AgentCore Runtime?

Yes. Provision it standalone and pass its `id` or `arn` to any resource via `$ResourceParam()`. With an [AgentCore Runtime](/resources/ai/agentcore-runtime), `useCodeInterpreter` injects `STP_AGENTCORE_CODE_INTERPRETER_ID` automatically.

### How much does AgentCore Code Interpreter cost?

See [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for Code Interpreter rates in your region.
