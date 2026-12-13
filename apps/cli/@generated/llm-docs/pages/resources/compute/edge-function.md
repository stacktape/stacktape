# Edge Function

An `EdgeLambdaFunction` deploys AWS Lambda@Edge code (created in `us-east-1` and replicated to CloudFront edge locations) to run on CloudFront viewer or origin events. Use it for small request or response decisions close to users: rewriting URLs, adjusting headers, running A/B routing, or rejecting invalid requests before traffic reaches an origin.

## When to use

Use an edge function when the decision belongs at the CDN layer rather than in your origin application:

- **Header changes:** add, remove, or normalize request and response headers before CloudFront forwards traffic.
- **URL rewrites:** route legacy paths, locale prefixes, or experiment paths without changing the origin application.
- **A/B routing:** choose an origin path or variant at the edge before the request reaches your backend.
- **Lightweight authorization checks:** reject clearly invalid requests before they consume origin capacity.

## When NOT to use

Edge functions run on Lambda@Edge and cannot use environment variables or connect to VPC resources. Use a regional [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), or CDN configuration when the work does not need to run on CloudFront edge events:

- **General API logic:** use a [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service) for business logic, database access, and larger handlers.
- **VPC resource access:** edge functions cannot connect to VPC resources such as relational databases, Redis, or VPC-scoped OpenSearch.
- **Environment-based configuration:** Lambda@Edge does not support environment variables. Keep config in code or use a regional compute resource.
- **Static caching rules:** use [CDN](/resources/networking/cdn) configuration when routing or caching needs no custom code.

## Basic example

Define an edge function as a standalone resource, then attach it through `edgeFunctions` on a [CDN](/resources/networking/cdn) (or a [static hosting](/resources/frontend/static-hosting) bucket).


Example (TypeScript):

```typescript
import { defineConfig, EdgeLambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const edgeAuth = new EdgeLambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/edge-auth.ts',
      handlerFunction: 'handler'
    }),
    runtime: 'nodejs22.x'
  });

  return {
    resources: { edgeAuth }
  };
});
```


`runtime` is optional with source packaging because Stacktape detects the runtime from the file extension. `EdgeLambdaFunction` accepts Node.js (`nodejs24.x`, `nodejs22.x`, `nodejs20.x`, `nodejs18.x`) and Python (`python3.14` through `python3.8`). At deploy time, Stacktape caps Node.js edge functions at `nodejs22.x` (including when `nodejs24.x` is set or auto-detected) to avoid Node.js 24 CommonJS export issues on Lambda@Edge.

## CDN attachment

Define the `EdgeLambdaFunction` under `resources`, then reference its name from the [CDN](/resources/networking/cdn) `edgeFunctions` configuration (`onRequest`, `onResponse`, `onOriginRequest`, `onOriginResponse`). The CloudFront event you choose sets the function's memory limit. Keep cache rules, origins, and custom domains on the CDN resource.

## Runtime limits

Stacktape defaults to `128` MB of memory and a `3`-second timeout. [Lambda@Edge limits](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/edge-functions-choosing.html) allow up to `30` seconds for both event types. Viewer events are limited to `128` MB of memory and origin events to `10,240` MB.

Use `onRequest` to check headers or rewrite a URL before CloudFront looks in the cache. Use `onOriginRequest` to change the request on a cache miss, or `onOriginResponse` to modify the response before CloudFront caches it.


Example (TypeScript):

```typescript
import { defineConfig, EdgeLambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const edgeRewrite = new EdgeLambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/edge-rewrite.ts',
      handlerFunction: 'handler'
    }),
    memory: 128,
    timeout: 3
  });

  return { resources: { edgeRewrite } };
});
```


Set `timeout` explicitly if the function needs more than 3 seconds. You can also increase `memory` for origin events.

## Packaging

Edge functions use Lambda packaging for Node.js or Python: `js-bundle` for JavaScript and TypeScript, `buildpack` for Python, or `custom-artifact` for a pre-built deployment package.

| Type | When to use |
|------|-------------|
| [`js-bundle`](/packaging/function/js-bundle) | Bundle a JavaScript or TypeScript entry file |
| [`buildpack`](/packaging/function/buildpack) | Package a Python entry file and its dependencies |
| [`custom-artifact`](/packaging/function/custom-artifact) | Provide a pre-built Lambda zip, directory, or file from your own build process |

With `js-bundle`, point `entryfilePath` at your source file and optionally set `handlerFunction` to name the exported handler. Stacktape bundles and uploads the package automatically.


Example (TypeScript):

```typescript
import { defineConfig, EdgeLambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const edgeRewrite = new EdgeLambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/edge-rewrite.ts',
      handlerFunction: 'handler'
    })
  });

  return { resources: { edgeRewrite } };
});
```


Use `CustomArtifactLambdaPackaging` when your own build already produces the Lambda package. Point `packagePath` at the zip or directory and set `handler` as `filepath:functionName` (for example, `index.js:handler`). Because there is no source file to inspect, set `runtime` on the resource as well.


Example (TypeScript):

```typescript
import { defineConfig, EdgeLambdaFunction, CustomArtifactLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const edgeRewrite = new EdgeLambdaFunction({
    runtime: 'nodejs22.x',
    packaging: new CustomArtifactLambdaPackaging({
      packagePath: './dist/edge-rewrite.zip',
      handler: 'index.js:handler'
    })
  });

  return { resources: { edgeRewrite } };
});
```


## Permissions

`connectTo` on an edge function grants IAM permissions only: it does not inject environment variables and cannot open VPC security-group access. Stacktape rejects connecting an edge function to MongoDB Atlas or any VPC-backed resource that requires security-group rules (such as relational databases or Redis). Use `connectTo` for IAM-authorized resources such as S3 buckets, DynamoDB tables, or SES, and `iamRoleStatements` for any other AWS permissions.


Example (TypeScript):

```typescript
import {
  defineConfig,
  Bucket,
  EdgeLambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const assets = new Bucket({});

  const edgeRewrite = new EdgeLambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/edge-rewrite.ts',
      handlerFunction: 'handler'
    }),
    connectTo: ['assets'],
    iamRoleStatements: [
      {
        Action: ['ses:SendEmail'],
        Resource: ['*']
      }
    ]
  });

  return { resources: { assets, edgeRewrite } };
});
```


The `assets` entry grants IAM access to the bucket without injecting environment variables. Code that needs injected connection strings or VPC security-group access belongs in a regional [Lambda function](/resources/compute/lambda-function) or container resource.

## Logging

Lambda@Edge writes logs in the AWS region where the function ran, which can differ from your stack’s region. By default, Stacktape creates regional CloudWatch log groups with `180` days of retention. Configure `logging.retentionDays`, `logging.logClass`, or `logging.disabled` on the resource. AWS does not let you change the class of an existing log group.

`stacktape logs` does not fetch edge function logs. In CloudWatch Logs, look for `/aws/lambda/us-east-1.<function-name>` in the execution region. For a stack connected to the Console, [`stacktape status --agent`](/cli/info-stack) includes regional `logs-<region>` links in the resource’s stack info.

CloudFront replicas can remain for a few hours after you delete a distribution. If AWS refuses to delete a function because replicas still exist, Stacktape removes its log groups and IAM role and lets stack deletion proceed. A later deployment with the same stack and function names can reuse the remaining function.

## FAQ

### How do I attach an edge function to CloudFront?

Define the `EdgeLambdaFunction` under `resources`, then reference it from `edgeFunctions` on your [CDN](/resources/networking/cdn) or [static hosting](/resources/frontend/static-hosting) resource. The event hook you pick (viewer or origin) determines the memory limit.

### Why can't my edge function use environment variables or reach my database?

Lambda@Edge does not support environment variables or VPC attachment, so edge functions cannot reach VPC-only databases or Redis and `connectTo` grants IAM permissions only. Move code that needs injected config values or VPC access to a regional [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), or [private service](/resources/compute/private-service).

### Which runtimes can Stacktape edge functions use?

Stacktape accepts Node.js (`nodejs24.x`, `nodejs22.x`, `nodejs20.x`, `nodejs18.x`, capped at `nodejs22.x` at deploy time) and Python (`python3.14` through `python3.8`). For other runtimes, use a regional [Lambda function](/resources/compute/lambda-function).

### What are the memory and timeout limits for an edge function?

Stacktape defaults to `128` MB and `3` seconds. The timeout limit is `30` seconds for both viewer and origin events. Viewer events allow `128` MB of memory and origin events up to `10,240` MB. If a handler outgrows these limits, move it behind the CDN into a [web service](/resources/compute/web-service) or [Lambda function](/resources/compute/lambda-function).

### Why can't I find my edge function's logs in my stack's region?

Check CloudWatch Logs in the region where the request ran. `stacktape logs` skips edge functions. For stacks connected to the Console, you can also find the regional log links in [`stacktape status --agent`](/cli/info-stack).

### Edge function vs Lambda function vs CDN config: which should I use?

Use [CDN](/resources/networking/cdn) configuration when caching, origin routing, or custom domains can be configured without code. Use an edge function when CloudFront needs custom request or response code (conditional rewrites, header logic, A/B routing). Use a regional [Lambda function](/resources/compute/lambda-function) for application logic, environment variables, event triggers, or VPC access.

## API Reference


### Definition: `EdgeLambdaFunctionProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/edge-lambda-function` with definition name `EdgeLambdaFunctionProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packaging` | yes | `js-bundle \| buildpack \| custom-artifact` | - |
| `connectTo` | no | `Array<string>` | - |
| `iamRoleStatements` | no | `Array<StpIamRoleStatement>` | - |
| `logging` | no | `LambdaFunctionLogging` | - |
| `memory` | no | `number` | `128` |
| `runtime` | no | `string: "nodejs18.x" \| "nodejs20.x" \| "nodejs22.x" \| "nodejs24.x" \| "python3.10" \| "python3.11" \| "python3.12" \| "python3.13" \| "python3.14" \| "python3.8" \| "python3.9"` | - |
| `timeout` | no | `number` | `3` |


## Referenceable parameters

Edge functions expose `arn`, the published Lambda@Edge version ARN. Access it with `$ResourceParam('edgeAuth', 'arn')` where `edgeAuth` is the resource name in your config.


## Referenceable Parameters: `edge-lambda-function`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
