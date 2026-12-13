# Custom Resources

A Stacktape custom resource runs a Lambda function during CloudFormation create, update, and delete operations to manage resources that Stacktape and CloudFormation don't support natively. You pair a `CustomResourceDefinition` (the backing Lambda) with one or more `CustomResourceInstance` resources (the invocations).

## When to use

Use custom resources when an external resource's lifecycle should stay in sync with your Stacktape stack:

- **Third-party API setup:** creating webhooks, API keys, or accounts in Stripe, PagerDuty, or Cloudflare that should be removed when the stack is deleted.
- **SaaS provisioning:** managing Datadog monitors, LaunchDarkly flags, or external databases tied to your stack lifecycle.
- **External infrastructure:** provisioning non-Route53 DNS records or external certificates that CloudFormation cannot create natively.

Because handlers run inside CloudFormation create, update, and delete operations, make them idempotent and safe to run during rollbacks.

## When NOT to use

- **Use a [deployment script](/resources/advanced/deployment-scripts)** for one-shot tasks such as database migrations, cache warming, or notifications. Deployment scripts don't require implementing the CloudFormation response protocol.
- **Use [raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources)** for standard AWS resource types that Stacktape doesn't wrap. They are declarative and need no Lambda code.
- **Use an [AWS CDK construct](/resources/advanced/aws-cdk-constructs)** to compose multiple AWS resources with CDK L2/L3 abstractions. Stacktape synthesizes the construct into a CloudFormation template before deployment.

| | Custom resource | Deployment script | Raw CloudFormation | CDK construct |
|---|---|---|---|---|
| Runs code during deploy | Yes (Lambda) | Yes (Lambda) | No | No (build-time only) |
| Manages external services | Yes | Yes | No | No |
| Stack-aware lifecycle | Create / Update / Delete | After deploy / before delete | Declarative | Declarative |
| CloudFormation response protocol | Required | Not needed | N/A | N/A |

## How it works

Custom resources split into two parts:

- **`CustomResourceDefinition`** configures the backing Lambda function (packaging, timeout, memory, environment, and permissions). On its own, it doesn't invoke anything.
- **`CustomResourceInstance`** references a definition by name and passes `resourceProperties` to the backing Lambda. Each instance is its own `AWS::CloudFormation::CustomResource`. CloudFormation invokes the backing Lambda with `RequestType` set to `Create`, `Update`, or `Delete`.

Multiple instances can share one definition. For example, one DNS-record definition can back separate instances for `api.example.com` and `app.example.com`.

1. **Deploy starts:** CloudFormation reaches a custom resource instance in the template.
2. **Lambda runs:** CloudFormation invokes the backing Lambda with `RequestType` and `ResourceProperties`.
3. **Handler acts:** Your code creates, updates, or deletes the external resource.
4. **Response sent:** Your handler PUTs `SUCCESS` or `FAILED` to the pre-signed `ResponseURL` from the event. On `FAILED`, the stack operation fails.

## Basic example

This config defines a backing Lambda that manages external webhooks and one instance that registers a callback URL. Both the definition and at least one instance are needed.

**Stacktape configuration:**


Example (TypeScript):

```typescript
import {
  defineConfig,
  CustomResourceDefinition,
  CustomResourceInstance,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const webhookProvider = new CustomResourceDefinition({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/webhook-provider.ts',
      handlerFunction: 'handler'
    }),
    timeout: 30,
    environment: { EXTERNAL_API_KEY: '$Secret(external-api-key)' }
  });

  const apiWebhook = new CustomResourceInstance({
    definitionName: 'webhookProvider',
    resourceProperties: {
      callbackUrl: 'https://myapp.example.com/webhook'
    }
  });

  return {
    resources: { webhookProvider, apiWebhook }
  };
});
```


`handlerFunction` selects the named export `handler` in the file below. `apiWebhook` passes its `resourceProperties` to `webhookProvider` as `event.ResourceProperties`. Use [`$Secret()`](/configuration/directives) to read the API key.

[Lambda defaults](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html) to a 3-second timeout and 128 MB of memory. Set `timeout` explicitly for external API calls.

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


> **Warning:** CloudFormation waits until its own timeout if your Lambda does not send a response to `ResponseURL`. Always PUT a response on both success and failure. When adapting the example, check `response.ok` on each API call. `fetch` doesn't throw on HTTP errors such as a 403 or 500.


## Writing the handler

CloudFormation invokes the backing Lambda with an event object and expects a JSON response PUT to the event's pre-signed S3 `ResponseURL`.

### Event fields

| Field | Description |
|---|---|
| `RequestType` | `Create`, `Update`, or `Delete` |
| `ResourceProperties` | The `resourceProperties` object from the `CustomResourceInstance` config |
| `OldResourceProperties` | Previous `resourceProperties` (present only on `Update`) |
| `PhysicalResourceId` | Identifier returned by the previous Create or Update (omitted on initial Create) |
| `ResponseURL` | Pre-signed S3 URL where the handler must PUT the response |
| `StackId` | CloudFormation stack ARN |
| `RequestId` | Unique request identifier |
| `LogicalResourceId` | The instance's logical name in the CloudFormation template |

### Response format

Your handler must PUT a JSON response to `ResponseURL`:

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

### Handler best practices

- **Always respond.** Without a PUT to `ResponseURL`, CloudFormation stalls until its internal timeout and fails the operation.
- **Keep `PhysicalResourceId` stable.** Returning a different `PhysicalResourceId` on `Update` tells CloudFormation the resource was replaced, so CloudFormation sends a separate `Delete` event for the old ID.
- **Handle `Delete` defensively.** `Delete` can run during a rollback for a resource that never finished creating. Check whether the external resource exists first and return `SUCCESS` if it's already gone.
- **Keep the entire response within 4,096 bytes.** The [CloudFormation limit](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/crpg-ref.html) includes the response fields alongside `Data`.

## Instances

Each `CustomResourceInstance` points to a definition by name and forwards `resourceProperties` to the backing Lambda. Every instance has its own `PhysicalResourceId` and Create/Update/Delete lifecycle.

| Property | Type | Description |
|---|---|---|
| `definitionName` | `string` | Resource key of the `CustomResourceDefinition` that provides the backing Lambda |
| `resourceProperties` | `{ [name: string]: any }` | Key-value pairs passed to the Lambda as `event.ResourceProperties` |

Share one definition across multiple instances when provisioning several similar external resources, such as DNS records for different subdomains or webhook registrations for different endpoints.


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
    definitionName: 'dnsProvider',
    resourceProperties: {
      subdomain: 'api',
      domain: 'example.com',
      targetIp: '203.0.113.10'
    }
  });

  const appDns = new CustomResourceInstance({
    definitionName: 'dnsProvider',
    resourceProperties: {
      subdomain: 'app',
      domain: 'example.com',
      targetIp: '203.0.113.20'
    }
  });

  return {
    resources: { dnsProvider, apiDns, appDns }
  };
});
```


Changing any value in `resourceProperties` triggers an `Update` event with both `ResourceProperties` and `OldResourceProperties`. Removing `apiDns` or `appDns` from the config triggers a `Delete` event for that instance only.

## Packaging

`CustomResourceDefinition` supports the three [Lambda packaging](/packaging/overview) types: `js-bundle`, `buildpack`, and `custom-artifact`.

### Building from source

[`js-bundle`](/packaging/function/js-bundle) bundles JavaScript or TypeScript handlers; [`buildpack`](/packaging/function/buildpack) builds Python, Java, Go, Ruby, .NET, and Rust handlers. Point either one at your entry file and Stacktape handles bundling, dependency installation, and upload.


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
    resources: { provider }
  };
});
```


### Custom artifact

With [custom artifact](/packaging/function/custom-artifact) packaging, you supply a pre-built zip, file, or directory and Stacktape uploads it (zipping directories and non-zip files automatically). Because you build the package yourself, this works with any Lambda runtime, though you maintain the build step and dependencies yourself.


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
    resources: { provider }
  };
});
```


Set `handler` in `filepath:functionName` format (for example `index.js:handler`, or Lambda's native format for Java and .NET) and set `runtime` on the definition. `memory` defaults to 128 MB. CPU scales proportionally, with 1,769 MB giving 1 full vCPU. See [custom artifact packaging](/packaging/function/custom-artifact) for artifact layout details.

## Runtime

When using [`js-bundle`](/packaging/function/js-bundle) or [`buildpack`](/packaging/function/buildpack), Stacktape detects `runtime` from the entry file extension. Set `runtime` explicitly when using [custom artifact](/packaging/function/custom-artifact) packaging (which has no entry file) or when you want to pin a specific version. See [Lambda buildpack runtimes](/packaging/function/buildpack#runtime-and-language-versions) for how `runtime` picks the language version.

## Connecting to resources

Use [`connectTo`](/configuration/connecting-resources) on `CustomResourceDefinition` to grant permissions and inject `STP_[RESOURCE_NAME]_[PARAM]` environment variables, for example to write to a bucket or send messages to a queue. The definition has no `joinDefaultVpc` setting, so use a [deployment script](/resources/advanced/deployment-scripts) for one-time work that requires VPC access.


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
    connectTo: ['configBucket']
  });

  const setupInstance = new CustomResourceInstance({
    definitionName: 'setupProvider',
    resourceProperties: { configKey: 'defaults.json' }
  });

  return {
    resources: { configBucket, setupProvider, setupInstance }
  };
});
```


The backing Lambda receives `STP_CONFIG_BUCKET_NAME` and `STP_CONFIG_BUCKET_ARN` and gets read/write/delete permissions on `configBucket`.

For AWS services not covered by `connectTo` (such as Rekognition, Textract, or Bedrock), add IAM policy statements with `iamRoleStatements`:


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
    resources: { provider }
  };
});
```


## Outputs

Custom resources don't expose [referenceable parameters](/configuration/referenceable-parameters), so `$ResourceParam()` cannot read values returned in the response `Data` object. If another resource in the stack needs a `Data` attribute from a custom resource, wire it at the CloudFormation layer with `Fn::GetAtt` through [overrides](/configuration/overrides-and-escape-hatches).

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

### Can I use connectTo with custom resources?

Yes. Add resources to `connectTo` on `CustomResourceDefinition` to grant IAM permissions and inject `STP_[RESOURCE_NAME]_[PARAM]` environment variables into the backing Lambda. See [connecting resources](/configuration/connecting-resources) for the variables injected per resource type.

### What happens if my custom resource Lambda fails or the stack rolls back?

If the handler sends `FAILED`, CloudFormation fails the operation. If the Lambda times out without responding, CloudFormation waits for its own timeout first. A failed deploy rolls back when automatic rollback is enabled. During rollback, CloudFormation may invoke your `Delete` handler for a resource that never finished creating. Check whether the external resource exists before deleting it and return `SUCCESS` if it's already gone, or CloudFormation can leave the resource in `DELETE_FAILED`.

### How long can a custom resource Lambda run?

The [Lambda timeout](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html#cfn-lambda-function-timeout) defaults to 3 seconds and can be set to 1,800 seconds (30 minutes). Allow enough time for the handler to send its response to CloudFormation.

### When should I use a custom resource vs a deployment script?

Use a **custom resource** when an external resource's lifecycle should track your stack (created on deploy, updated when its properties change, deleted on stack delete). Use a **[deployment script](/resources/advanced/deployment-scripts)** for one-shot tasks like database migrations, cache warming, or data seeding that don't need CloudFormation lifecycle tracking or the `ResponseURL` protocol.

### Can I create multiple instances from one definition?

Yes. Define the backing Lambda once in `CustomResourceDefinition` and create multiple `CustomResourceInstance` resources pointing to it with different `resourceProperties`. Each instance gets its own `PhysicalResourceId` and Create/Update/Delete lifecycle.

### Can custom resources return values for use elsewhere in the stack?

Your handler can return key-value pairs in the `Data` field of its CloudFormation response (up to 4,096 bytes for the entire response). `$ResourceParam()` does not support custom resources, so use CloudFormation `Fn::GetAtt` via [overrides](/configuration/overrides-and-escape-hatches) if another resource in the stack needs those values.

### Does AWS charge for custom resource Lambda invocations?

Yes, at standard AWS Lambda rates (per request plus duration in GB-seconds). Because the Lambda only runs during stack create, update, and delete operations, ongoing compute cost between deploys is zero.
