# AgentCore Browser

AgentCore Browser provisions a managed, sandboxed browser (`AWS::BedrockAgentCore::BrowserCustom`) on AWS Bedrock AgentCore. Attach it to an [AgentCore Runtime](/resources/ai/agentcore-runtime) with `useBrowser`; Stacktape injects `STP_AGENTCORE_BROWSER_ID` automatically. Optional S3 session recording saves browser sessions to a bucket.

## When to use

- **Use AgentCore Browser** when an [AgentCore Runtime](/resources/ai/agentcore-runtime) must load rendered web pages (JavaScript-heavy sites, forms, DOM interaction, screenshots).
- **Skip it** for REST/GraphQL APIs (use direct HTTP or [AgentCore Gateway](/resources/ai/agentcore-gateway)), SSR apps (use [Next.js](/resources/frontend/nextjs) or [Astro](/resources/frontend/astro)), or CI browser tests (use Playwright/Cypress).

## Basic example

All `AgentCoreBrowser` properties are optional. Attach it by setting `useBrowser` to the browser's key in `resources`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreBrowser,
  AgentCoreRuntime,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const browser = new AgentCoreBrowser({
    description: 'Browser for web research and citation gathering.'
  });

  const agent = new AgentCoreRuntime({
    description: 'Research agent with browser access.',
    packaging: new DockerfilePackaging({
      buildContextPath: './'
    }),
    useBrowser: browser,
    endpoints: [{ name: 'default' }]
  });

  return {
    resources: {
      browser,
      agent
    }
  };
});
```


`useBrowser: 'browser'` injects `STP_AGENTCORE_BROWSER_ID` into the runtime container; its execution role already includes `bedrock-agentcore:*`. AgentCore Runtime accepts all four [container packaging](/packaging/overview) types (`js-bundle`, `buildpack`, `dockerfile`, `prebuilt-image`).

## Examples

### Session recording

Set `recording.enabled: true` with `bucketName` and an optional `prefix` to save sessions to S3. Stacktape grants the browser role S3 read/write/multipart permissions on that bucket and prefix automatically (you still configure retention policies and pay standard S3 storage rates):


Example (TypeScript):

```typescript
import { defineConfig, AgentCoreBrowser, Bucket } from 'stacktape';
export default defineConfig(() => {
  const recordingsBucket = new Bucket({});

  const browser = new AgentCoreBrowser({
    description: 'Browser with session recording enabled.',
    recording: {
      enabled: true,
      bucketName: '$ResourceParam("recordingsBucket", "name")',
      prefix: 'sessions/'
    }
  });

  return {
    resources: {
      recordingsBucket,
      browser
    }
  };
});
```


`recording.bucketName` takes a [`$ResourceParam()`](/configuration/directives) reference or a literal bucket name. Cross-account buckets must also allow the browser execution role in their bucket policy.

### Full agent with memory and browser

Combining [AgentCore Memory](/resources/ai/agentcore-memory) and AgentCore Browser on one runtime:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AgentCoreBrowser,
  AgentCoreMemory,
  AgentCoreRuntime,
  DockerfilePackaging
} from 'stacktape';
export default defineConfig(() => {
  const researchMemory = new AgentCoreMemory({
    description: 'Stores prior research briefs and follow-up context.',
    eventRetentionDays: 45
  });

  const researchBrowser = new AgentCoreBrowser({
    description: 'Managed browser for source discovery and citation gathering.'
  });

  const researchAgent = new AgentCoreRuntime({
    description: 'Research agent with browser and persistent memory.',
    packaging: new DockerfilePackaging({
      buildContextPath: './'
    }),
    useMemory: researchMemory,
    useBrowser: researchBrowser,
    endpoints: [{ name: 'production', description: 'Main research assistant endpoint.' }],
    lifecycle: {
      idleTimeoutSeconds: 3600,
      maxLifetimeSeconds: 28800
    },
    environment: { AI_MODEL: 'eu.amazon.nova-micro-v1:0' }
  });

  return {
    resources: {
      researchAgent,
      researchMemory,
      researchBrowser
    }
  };
});
```


`useMemory` and `useBrowser` inject `STP_AGENTCORE_MEMORY_ID` and `STP_AGENTCORE_BROWSER_ID`. `eventRetentionDays` defaults to 30 (7–365 days), and `lifecycle` ends sessions after 1 hour idle or 8 hours total.

## Overrides and tags

- **Overrides:** modify the generated `AWS::BedrockAgentCore::BrowserCustom` resource or its IAM role via [overrides](/configuration/overrides-and-escape-hatches). Inspect logical IDs with [`stacktape synth`](/cli/synth).
- **Tags:** pass `tags` (`{ name, value }[]`) to attach AWS tags alongside `stackConfig.tags` and Stacktape's default stack tags.

## Referenceable parameters

Available via [`$ResourceParam()`](/configuration/directives):

| Parameter | Description |
|---|---|
| `id` | AWS Bedrock AgentCore browser ID |
| `arn` | AWS Bedrock AgentCore browser ARN |

## API Reference


### Definition: `AgentCoreBrowserProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/agentcore` with definition name `AgentCoreBrowserProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `description` | no | `string` | - |
| `recording` | no | `unknown` | - |
| `tags` | no | `Array<CloudformationTag>` | - |


## FAQ

### How do I connect the browser to my agent runtime?

Set `useBrowser` on your [AgentCore Runtime](/resources/ai/agentcore-runtime) to the browser's resource key. Stacktape injects `STP_AGENTCORE_BROWSER_ID` into the runtime container automatically.

### AgentCore Browser vs AgentCore Code Interpreter — which do I need?

Use AgentCore Browser for rendered web pages and screenshots; use [AgentCore Code Interpreter](/resources/ai/agentcore-code-interpreter) to run scripts and compute. One runtime can attach both at the same time via `useBrowser` and `useCodeInterpreter`.

### How much does AgentCore Browser cost?

See [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for browser rates in your region, plus standard S3 storage costs if `recording` is enabled.
