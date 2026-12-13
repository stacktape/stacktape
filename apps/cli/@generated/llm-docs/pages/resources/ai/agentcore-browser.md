# AgentCore Browser

AgentCore Browser provisions a managed, sandboxed browser (`AWS::BedrockAgentCore::BrowserCustom`) on AWS Bedrock AgentCore. Attach it to an [AgentCore Runtime](/resources/ai/agentcore-runtime) with `useBrowser`; Stacktape injects `STP_AGENTCORE_BROWSER_ID` into the runtime container automatically. An optional `recording` object saves browser sessions to an S3 bucket.

## When to use

Use AgentCore Browser when an [AgentCore Runtime](/resources/ai/agentcore-runtime) needs to interact with rendered web pages (JavaScript-heavy sites, forms, screenshots, web research) rather than calling structured APIs.

## When NOT to use

- **Structured API calls:** if the agent only fetches JSON from REST or GraphQL endpoints, call them directly over HTTP or expose them through an [AgentCore Gateway](/resources/ai/agentcore-gateway). A browser adds unnecessary latency and cost.
- **Server-side rendering for your own app:** use [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), or another frontend resource.
- **CI browser tests:** use Playwright or Cypress in your test suite instead.

## Basic example

All properties on `AgentCoreBrowser` are optional. Attach it to an [AgentCore Runtime](/resources/ai/agentcore-runtime) by setting `useBrowser` to the browser's resource name:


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
    useBrowser: 'browser',
    endpoints: [{ name: 'default' }]
  });

  return {
    resources: { browser, agent }
  };
});
```


Setting `useBrowser: 'browser'` matches the `browser` key returned in `resources` and automatically injects `STP_AGENTCORE_BROWSER_ID` into the runtime container. The runtime's execution role already includes `bedrock-agentcore:*` permissions.

AgentCore Runtime supports all four [container packaging](/packaging/overview) types (`js-bundle`, `buildpack`, `dockerfile`, and `prebuilt-image`). The examples here use `DockerfilePackaging`, which is common when agent containers need custom system dependencies.

## Examples

### Session recording

Set `recording.enabled: true` and supply `recording.bucketName` and an optional `prefix` to save browser sessions to S3. When `recording.bucketName` is set, Stacktape automatically grants the browser's execution role S3 read/write/multipart permissions on that bucket and prefix. You still manage retention rules on the bucket itself, and recordings incur standard S3 storage charges.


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
    resources: { recordingsBucket, browser }
  };
});
```


`recording.bucketName` accepts either a `$ResourceParam()` reference to a Stacktape [Bucket](/resources/storage/s3-bucket) or a literal bucket name. If the target bucket lives in a different AWS account, its bucket policy must also allow access from this stack's browser execution role. See [directives](/configuration/directives) for `$ResourceParam()` syntax.

### Full agent with memory and browser

A research agent combining [AgentCore Memory](/resources/ai/agentcore-memory) for cross-session context with AgentCore Browser for web research:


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
    useMemory: 'researchMemory',
    useBrowser: 'researchBrowser',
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


Setting `useMemory: 'researchMemory'` and `useBrowser: 'researchBrowser'` injects `STP_AGENTCORE_MEMORY_ID` and `STP_AGENTCORE_BROWSER_ID` into `researchAgent`. `eventRetentionDays` sets how long raw memory events are kept (7–365 days, default 30). In this example, AgentCore keeps events for 45 days. Sessions end after one hour of inactivity or eight hours in total.

## Overrides

Use [overrides](/configuration/overrides-and-escape-hatches) to modify properties on the generated `AWS::BedrockAgentCore::BrowserCustom` resource or its IAM execution role. Inspect generated logical IDs with [`stacktape synth`](/cli/synth).

## Tags

Pass `tags` (`{ name, value }[]`) to attach AWS tags alongside Stacktape's default stack tags and any `stackConfig.tags`.

## Referenceable parameters

Use [`$ResourceParam()`](/configuration/directives) to reference browser values elsewhere in your config:

| Parameter | Description |
|---|---|
| `id` | The AWS Bedrock AgentCore browser ID |
| `arn` | The AWS Bedrock AgentCore browser ARN |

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

Set `useBrowser` on your [AgentCore Runtime](/resources/ai/agentcore-runtime) to the browser's resource key (for example `useBrowser: 'researchBrowser'`). Stacktape automatically injects `STP_AGENTCORE_BROWSER_ID` into the runtime container.

### Where are session recordings stored?

In the S3 bucket and optional `prefix` configured under `recording`. Stacktape grants the browser's execution role S3 permissions for that bucket and prefix automatically; manage bucket lifecycle and retention policies on the [Bucket](/resources/storage/s3-bucket) resource itself.

### AgentCore Browser vs AgentCore Code Interpreter — which do I need?

Use AgentCore Browser when the agent needs to load and interact with rendered web pages. Use [AgentCore Code Interpreter](/resources/ai/agentcore-code-interpreter) when the agent needs to run scripts, compute, or transform files. A single runtime can attach both at the same time via `useBrowser` and `useCodeInterpreter`.

### How much does AgentCore Browser cost?

Check [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/) for browser rates in your region. If you enable `recording`, include S3 storage costs.

### When should I use a browser instead of HTTP calls in my agent?

Use a browser only when the target requires a rendered page (JavaScript execution, login flows, DOM interaction, screenshots). For REST or GraphQL APIs, direct HTTP calls or an [AgentCore Gateway](/resources/ai/agentcore-gateway) avoid starting a browser session.
