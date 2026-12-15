# Edge Function

An `EdgeLambdaFunction` deploys AWS Lambda@Edge code (created in `us-east-1` and replicated to CloudFront edge locations) to run on CloudFront viewer or origin events. Use it for small request and response decisions close to users: URL rewrites, header changes, A/B routing, or rejecting invalid requests before traffic hits your origin.

## When to use

- **Header changes:** add, remove, or normalize request and response headers before CloudFront forwards traffic.
- **URL rewrites:** route legacy paths, locale prefixes, or experiment paths without touching your origin app.
- **A/B routing:** pick an origin path or variant at the edge before the request reaches your backend.
- **Lightweight auth checks:** reject invalid requests before they use origin capacity.

## When NOT to use

Lambda@Edge does not support environment variables or VPC access. Use another option when work does not need custom code on CloudFront events:

| Need | Use instead |
|---|---|
| Business logic, database access, larger handlers | [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service) |
| Access to VPC databases, Redis, or VPC OpenSearch | Regional [Lambda function](/resources/compute/lambda-function) or [private service](/resources/compute/private-service) |
| Environment-based configuration | Regional compute resource (Lambda@Edge has no env vars) |
| Static caching or routing rules without custom code | [CDN](/resources/networking/cdn) configuration |

## Basic example

Define the edge function as a standalone resource, then attach it through `edgeFunctions` on a [CDN](/resources/networking/cdn) or [static hosting](/resources/frontend/static-hosting) bucket.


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
    resources: {
      edgeAuth
    }
  };
});
```


`runtime` is optional with source packaging because Stacktape detects it from the file extension. `EdgeLambdaFunction` accepts Node.js (`nodejs24.x`, `nodejs22.x`, `nodejs20.x`, `nodejs18.x`) and Python (`python3.14` through `python3.8`). At deploy time, Stacktape caps Node.js edge functions at `nodejs22.x` (even when `nodejs24.x` is set or auto-detected) to avoid Node.js 24 CommonJS export issues on Lambda@Edge.

## CDN attachment

Reference the resource name under `edgeFunctions` on your [CDN](/resources/networking/cdn) (`onRequest`, `onResponse`, `onOriginRequest`, `onOriginResponse`). Keep cache rules, origins, and custom domains on the CDN resource.

The viewer hooks run on every request. The origin hooks run only when CloudFront has no cached copy:


> Picture: The first visitor requests /pricing. onRequest runs, CloudFront has no copy, onOriginRequest runs before the request goes to the origin, onOriginResponse before the response is cached, and onResponse before the visitor gets it. The next visitor requests the same page: onRequest runs, CloudFront answers from its cache, and onResponse runs. The origin hooks do not run.


## Runtime limits

Stacktape defaults to `128` MB of memory and a `3`-second timeout. The CloudFront event you attach to determines the memory ceiling under [Lambda@Edge limits](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/edge-functions-choosing.html):

| Event hook | When it runs | Default | Max memory | Max timeout |
|---|---|---|---|---|
| `onRequest` / `onResponse` (viewer) | Every request/response, before/after cache | 128 MB, 3s | 128 MB | 30s |
| `onOriginRequest` / `onOriginResponse` (origin) | Cache misses only, before/after origin | 128 MB, 3s | 10,240 MB | 30s |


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

  return {
    resources: {
      edgeRewrite
    }
  };
});
```


## Packaging

Edge functions support three Lambda packaging types for Node.js and Python:

| Type | When to use |
|---|---|
| [`js-bundle`](/packaging/function/js-bundle) | Bundle a JavaScript or TypeScript entry file |
| [`buildpack`](/packaging/function/buildpack) | Package a Python entry file and its dependencies |
| [`custom-artifact`](/packaging/function/custom-artifact) | Upload a pre-built Lambda zip, directory, or file from your own build |

With `js-bundle`, point `entryfilePath` at your source file and set `handlerFunction` if the export is not the default name.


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

  return {
    resources: {
      edgeRewrite
    }
  };
});
```


With `CustomArtifactLambdaPackaging`, point `packagePath` at your zip or directory, set `handler` as `filepath:functionName`, and set `runtime` explicitly because there is no source file to inspect.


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

  return {
    resources: {
      edgeRewrite
    }
  };
});
```


## Permissions

`connectTo` on an edge function grants IAM permissions only. It does not inject environment variables and cannot open VPC security-group rules. Stacktape rejects connecting an edge function to MongoDB Atlas or any VPC-backed resource that requires security-group rules (such as relational databases or Redis).

Use `connectTo` for IAM-authorized resources (S3 buckets, DynamoDB tables, SES) and `iamRoleStatements` for other AWS actions.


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
    connectTo: [assets],
    iamRoleStatements: [
      {
        Action: ['ses:SendEmail'],
        Resource: ['*']
      }
    ]
  });

  return {
    resources: {
      assets,
      edgeRewrite
    }
  };
});
```


## Logging

Lambda@Edge writes logs in the AWS region where each request ran, not necessarily your stack's region. By default, Stacktape creates regional CloudWatch log groups with `180` days of retention. Configure `logging.retentionDays`, `logging.logClass`, or `logging.disabled` on the resource (AWS does not allow changing the log class of an existing group).

To read logs in the Console, open the edge function, go to its **Logs** tab, and pick the execution region from the **Source** selector (switch between **History** and **Live tail**).

From the CLI, `stacktape logs` skips edge functions. Run [`stacktape status --agent`](/cli/info-stack) for the regional `logs-<region>` CloudWatch links, or check `/aws/lambda/us-east-1.<function-name>` in CloudWatch Logs in the execution region.

CloudFront replicas can linger for a few hours after you delete a distribution. If AWS refuses to delete the function because replicas remain, Stacktape deletes its log groups and IAM role so stack deletion completes; a later deploy with the same stack and function names can reuse the function.

## FAQ

### Why can't my edge function use environment variables or reach my database?

Lambda@Edge does not support environment variables or VPC attachment, so `connectTo` grants IAM permissions only and cannot reach VPC-only databases or Redis. Move code that needs injected config or VPC access to a regional [Lambda function](/resources/compute/lambda-function), [web service](/resources/compute/web-service), or [private service](/resources/compute/private-service).

### What are the memory and timeout limits for an edge function?

Stacktape defaults to `128` MB and `3` seconds. Both viewer and origin hooks support timeouts up to `30` seconds; viewer hooks cap memory at `128` MB while origin hooks allow up to `10,240` MB.

### Why can't I find my edge function's logs in my stack's region?

Lambda@Edge writes logs in the region closest to the user who made the request. Open the function's **Logs** tab in the Console and pick that region in the **Source** selector, or get the regional CloudWatch links from [`stacktape status --agent`](/cli/info-stack).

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

Edge functions expose `arn`, the published Lambda@Edge version ARN. Reference it with `edgeAuth.arn`.


## Referenceable Parameters: `edge-lambda-function`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
