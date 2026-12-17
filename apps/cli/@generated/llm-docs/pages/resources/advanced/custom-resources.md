# Custom Resources

A Stacktape custom resource runs a Lambda function during CloudFormation create, update, and delete operations to manage external resources that CloudFormation doesn't support natively. You pair one `CustomResourceDefinition` (the backing Lambda) with one or more `CustomResourceInstance` resources (the invocations).

## When to use

Use custom resources when an external resource should be created, updated, and deleted in lockstep with your stack: third-party webhooks or API keys (Stripe, PagerDuty, Cloudflare), SaaS monitors or flags (Datadog, LaunchDarkly), or non-Route53 DNS records. Handlers run during rollbacks too, so make them idempotent.

Skip custom resources when a simpler option fits:

| | Custom resource | [Deployment script](/resources/advanced/deployment-scripts) | [Raw CloudFormation](/resources/advanced/raw-cloudformation-resources) | [CDK construct](/resources/advanced/aws-cdk-constructs) |
|---|---|---|---|---|
| Best for | External resources tied to stack lifecycle | One-shot tasks (migrations, seeding, warming) | Standalone AWS resources | Multi-resource AWS patterns |
| Runs Lambda during deploy | Yes | Yes | No | No (synthesizes at build time) |
| Lifecycle hooks | Create / Update / Delete | After deploy / before delete | Declarative | Declarative |
| CloudFormation `ResponseURL` protocol | Required | Not needed | N/A | N/A |

## How it works

- **`CustomResourceDefinition`** configures the backing Lambda (packaging, timeout, memory, environment, permissions). On its own, it never runs.
- **`CustomResourceInstance`** points to a definition by name and passes `resourceProperties` to it. Each instance creates an `AWS::CloudFormation::CustomResource` that invokes the Lambda with `RequestType` set to `Create`, `Update`, or `Delete`. Multiple instances can share one definition.


> Picture: During a deploy CloudFormation invokes the Lambda function webhookProvider with RequestType Create, your resourceProperties and a ResponseURL. The function creates the webhook with the external API, then sends SUCCESS, the webhook's ID and its Data to the ResponseURL. CloudFormation waits for that answer. When resourceProperties change it sends Update, and when the instance is removed, Delete.


## Basic example

This config defines a backing Lambda for external webhooks and one instance registering a callback URL.

**Stacktape configuration:**


Example (TypeScript):

```typescript
import {
  defineConfig,
  CustomResourceDefinition,
  CustomResourceInstance,
  JsBundleLambdaPackaging,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const webhookProvider = new CustomResourceDefinition({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/webhook-provider.ts',
      handlerFunction: 'handler'
    }),
    timeout: 30,
    environment: { EXTERNAL_API_KEY: $Secret('external-api-key') }
  });

  const apiWebhook = new CustomResourceInstance({
    definitionName: webhookProvider,
    resourceProperties: {
      callbackUrl: 'https://myapp.example.com/webhook'
    }
  });

  return {
    resources: {
      webhookProvider,
      apiWebhook
    }
  };
});
```


`handlerFunction` selects the named `handler` export below. [Lambda defaults](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html) to a 3-second timeout and 128 MB memory, so set `timeout` explicitly for external API calls.

**Lambda handler** (`src/webhook-provider.ts`):

```typescript
export const handler = async (event: any) => {
  const { RequestType, ResourceProperties, ResponseURL, StackId, RequestId, LogicalResourceId } = event;

  let status = 'SUCCESS';
  let reason = '';
  let data: Record<string, string> = {};
  let physicalResourceId = event.PhysicalResourceId || `webhook-${Date.now()}`;

  try {
    switch (RequestType) {
      case 'Create': {
        const response = await fetch('https://api.example.com/webhooks', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.EXTERNAL_API_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ url: ResourceProperties.callbackUrl })
        });
        const webhook = await response.json();
        physicalResourceId = webhook.id;
        data = { webhookId: webhook.id };
        break;
      }
      case 'Update': {
        await fetch(`https://api.example.com/webhooks/${event.PhysicalResourceId}`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${process.env.EXTERNAL_API_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ url: ResourceProperties.callbackUrl })
        });
        data = { webhookId: event.PhysicalResourceId };
        break;
      }
      case 'Delete': {
        await fetch(`https://api.example.com/webhooks/${event.PhysicalResourceId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${process.env.EXTERNAL_API_KEY}` }
        });
        break;
      }
    }
  } catch (err: any) {
    status = 'FAILED';
    reason = err.message;
  }

  // Send response back to CloudFormation via the pre-signed URL
  await fetch(ResponseURL, {
    method: 'PUT',
    body: JSON.stringify({
      Status: status,
      Reason: reason,
      PhysicalResourceId: physicalResourceId,
      StackId,
      RequestId,
      LogicalResourceId,
      Data: data
    })
  });
};
```


> **Warning:** Always PUT a response to `ResponseURL` on both success and failure, or CloudFormation stalls until its own timeout. In production code, check `response.ok` after each `fetch` because `fetch` does not throw on HTTP 4xx/5xx responses.


## Writing the handler

CloudFormation invokes your Lambda with this event shape and expects a JSON PUT to `ResponseURL`:

### Event fields

| Field | Description |
|---|---|
| `RequestType` | `Create`, `Update`, or `Delete` |
| `ResourceProperties` | The `resourceProperties` object from `CustomResourceInstance` |
| `OldResourceProperties` | Previous `resourceProperties` (present only on `Update`) |
| `PhysicalResourceId` | ID returned by the previous Create or Update (omitted on initial Create) |
| `ResponseURL` | Pre-signed S3 URL where your handler must PUT the response |
| `StackId` / `RequestId` / `LogicalResourceId` | Stack ARN, request ID, and instance logical ID (echo these back) |

### Response format

PUT this JSON body to `ResponseURL`:

```json
{
  "Status": "SUCCESS",
  "PhysicalResourceId": "my-resource-id-123",
  "StackId": "from-event",
  "RequestId": "from-event",
  "LogicalResourceId": "from-event",
  "Data": { "outputKey": "outputValue" },
  "Reason": ""
}
```

### Handler rules that prevent stuck stacks

- **Always respond:** missing the PUT to `ResponseURL` stalls CloudFormation until its internal timeout.
- **Keep `PhysicalResourceId` stable on `Update`:** returning a new ID tells CloudFormation the resource was replaced, triggering a separate `Delete` for the old ID.
- **Handle `Delete` defensively:** during a rollback, `Delete` can run for a resource that never finished creating. Return `SUCCESS` if the external resource is already gone, or the stack can end up in `DELETE_FAILED`.
- **Stay under 4,096 bytes:** the entire JSON response (including `Data`) must fit within [CloudFormation's 4,096-byte limit](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/crpg-ref.html).

## Instances

Each `CustomResourceInstance` references a `definitionName` and passes `resourceProperties` to that Lambda. Share one definition across multiple instances when managing several similar external resources (for example, multiple DNS records or webhooks):


Example (TypeScript):

```typescript
import {
  defineConfig,
  CustomResourceDefinition,
  CustomResourceInstance,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const dnsProvider = new CustomResourceDefinition({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/dns-provider.ts'
    }),
    timeout: 60
  });

  const apiDns = new CustomResourceInstance({
    definitionName: dnsProvider,
    resourceProperties: {
      subdomain: 'api',
      domain: 'example.com',
      targetIp: '203.0.113.10'
    }
  });

  const appDns = new CustomResourceInstance({
    definitionName: dnsProvider,
    resourceProperties: {
      subdomain: 'app',
      domain: 'example.com',
      targetIp: '203.0.113.20'
    }
  });

  return {
    resources: {
      dnsProvider,
      apiDns,
      appDns
    }
  };
});
```


Changing any field in `resourceProperties` sends an `Update` event; removing an instance sends a `Delete` event for that instance only.

## Packaging and runtime

`CustomResourceDefinition` uses the three [Lambda packaging](/packaging/overview) types. With [`js-bundle`](/packaging/function/js-bundle) (JS/TS) or [`buildpack`](/packaging/function/buildpack) (Python, Java, Go, Ruby, .NET, Rust), Stacktape infers `runtime` from the entry file extension unless you pin it explicitly.

### Building from source


Example (TypeScript):

```typescript
import {
  defineConfig,
  CustomResourceDefinition,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const provider = new CustomResourceDefinition({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/provider.ts'
    }),
    timeout: 60
  });

  return {
    resources: {
      provider
    }
  };
});
```


### Custom artifact

Supply a pre-built zip, file, or directory with [`custom-artifact`](/packaging/function/custom-artifact) (Stacktape zips directories and non-zip files automatically). Both `handler` (`filepath:functionName`, or native format for Java/.NET) and `runtime` are required.


Example (TypeScript):

```typescript
import { defineConfig, CustomResourceDefinition, CustomArtifactLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const provider = new CustomResourceDefinition({
    packaging: new CustomArtifactLambdaPackaging({
      packagePath: './dist/custom-resource.zip',
      handler: 'index.js:handler'
    }),
    runtime: 'nodejs22.x',
    timeout: 60,
    memory: 256
  });

  return {
    resources: {
      provider
    }
  };
});
```


`memory` defaults to 128 MB, and CPU scales proportionally (1 vCPU at 1,769 MB).

## Connecting to resources

Use [`connectTo`](/configuration/connecting-resources) on `CustomResourceDefinition` to grant IAM permissions and inject `STP_[RESOURCE_NAME]_[PARAM]` environment variables. `CustomResourceDefinition` has no `joinDefaultVpc` setting; use a [deployment script](/resources/advanced/deployment-scripts) for deploy-time work inside a VPC.


Example (TypeScript):

```typescript
import {
  defineConfig,
  CustomResourceDefinition,
  CustomResourceInstance,
  Bucket,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const configBucket = new Bucket({});

  const setupProvider = new CustomResourceDefinition({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/setup-provider.ts'
    }),
    timeout: 60,
    connectTo: [configBucket]
  });

  const setupInstance = new CustomResourceInstance({
    definitionName: setupProvider,
    resourceProperties: { configKey: 'defaults.json' }
  });

  return {
    resources: {
      configBucket,
      setupProvider,
      setupInstance
    }
  };
});
```


The Lambda receives `STP_CONFIG_BUCKET_NAME`, `STP_CONFIG_BUCKET_ARN`, and read/write/delete permissions on `configBucket`.

For AWS services outside `connectTo` (Rekognition, Textract, Bedrock), add `iamRoleStatements`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  CustomResourceDefinition,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const provider = new CustomResourceDefinition({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/provider.ts'
    }),
    timeout: 30,
    iamRoleStatements: [
      {
        Effect: 'Allow',
        Action: ['rekognition:DetectLabels', 'rekognition:DetectText'],
        Resource: ['*']
      }
    ]
  });

  return {
    resources: {
      provider
    }
  };
});
```


## Outputs

`$ResourceParam()` does not support custom resources. If another resource needs a key from the handler's `Data` response, reference it with CloudFormation `Fn::GetAtt` through [overrides](/configuration/overrides-and-escape-hatches).

## API Reference

### Custom resource definition


### Definition: `CustomResourceDefinitionProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/custom-resource` with definition name `CustomResourceDefinitionProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| buildpack \| custom-artifact` | - |
| `connectTo` | no | `Array<string>` | - |
| `environment` | no | `Array<EnvironmentVar>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `memory` | no | `number` | - |
| `runtime` | no | `string: "dotnet10" \| "dotnet6" \| "dotnet7" \| "dotnet8" \| "java11" \| "java17" \| "java21" \| "java25" \| "java8" \| "java8.al2" \| "nodejs18.x" \| "nodejs20.x" \| "nodejs22.x" \| "nodejs24.x" \| "nodejs26.x" \| "provided.al2" \| "provided.al2023" \| "python3.10" \| "python3.11" \| "python3.12" \| "python3.13" \| "python3.14" \| "python3.8" \| "python3.9" \| "ruby3.3" \| "ruby3.4" \| "ruby4.0"` | - |
| `timeout` | no | `number` | `3` |


### Custom resource instance


### Definition: `CustomResourceInstanceProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/custom-resource` with definition name `CustomResourceInstanceProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `definitionName` | yes | `string` | - |
| `resourceProperties` | yes | `unknown` | - |


## FAQ

### What happens if my custom resource Lambda fails or rolls back?

Sending `FAILED` fails the stack operation; timing out without responding stalls CloudFormation until its own timeout first. On rollback, CloudFormation may invoke `Delete` for a resource that never finished creating, so return `SUCCESS` if the external resource does not exist.

### How long can a custom resource Lambda run?

[Lambda timeout](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html#cfn-lambda-function-timeout) defaults to 3 seconds and can be set up to 1,800 seconds (30 minutes). Leave margin for the final PUT to `ResponseURL`.

### When should I use a custom resource vs a deployment script?

Use a custom resource when an external resource should be created, updated, and deleted with your stack. Use a [deployment script](/resources/advanced/deployment-scripts) for one-shot tasks like database migrations or seeding without implementing `ResponseURL`.

### Does AWS charge for custom resource Lambda invocations?

Yes, at standard AWS Lambda rates (per request plus GB-seconds). Because the Lambda only runs during stack create, update, and delete, idle cost between deploys is zero.
