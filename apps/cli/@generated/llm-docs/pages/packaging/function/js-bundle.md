# JS Bundle for Lambda

`js-bundle` packaging (`JsBundleLambdaPackaging`) builds a JavaScript or TypeScript [Lambda function](/resources/compute/lambda-function) from one entry file. Stacktape bundles the file and its imports into a single minified output, installs dependencies that cannot be bundled, stores source maps in your stack's deployment bucket, and automatically moves common npm dependencies into shared Lambda layers when multiple functions share them.

- For **Python, Java, Go, Ruby, .NET, or Rust**, use [`buildpack`](/packaging/function/buildpack).
- For **pre-built zips or custom pipelines**, use [`custom-artifact`](/packaging/function/custom-artifact).
- For **container resources**, see [container `js-bundle`](/packaging/containers/js-bundle).

## Basic example

`entryfilePath` (relative to your Stacktape config file) is the only required property:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    })
  });

  return {
    resources: {
      api
    }
  };
});
```


If the entry file exports `handler` and has no default export, Stacktape exposes `handler` as the default export automatically:

```typescript
export const handler = async (event: any) => {
  return {
    statusCode: 200,
    body: JSON.stringify({ message: 'Hello from Lambda' })
  };
};
```

## Handler function

`handlerFunction` defaults to `'default'`. Set it to invoke a different named export:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const processOrder = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/orders.ts',
      handlerFunction: 'processOrder'
    }),
    memory: 512,
    timeout: 30
  });

  return {
    resources: {
      processOrder
    }
  };
});
```


`memory` and `timeout` belong to [`LambdaFunction`](/resources/compute/lambda-function), not packaging.

```typescript
export const processOrder = async (event: any) => {
  // process the order
  return { statusCode: 200, body: 'Order processed' };
};
```

## Including and excluding files

Use globs relative to your Stacktape config file when your function reads files from disk via `fs` or when trimming extra assets:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const emailSender = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/email-sender.ts',
      includeFiles: ['./templates/**/*.html', './config/email-config.json']
    }),
    memory: 256,
    timeout: 15
  });

  return {
    resources: {
      emailSender
    }
  };
});
```


- **`includeFiles`:** Adds non-imported runtime files (templates, JSON configs, data files).
- **`excludeFiles`:** Removes matched files from the deployment zip.
- **`excludeDependencies`:** Drops named packages from the deployment zip.

## Bundling options

The AWS SDK is bundled when that is safe, and otherwise comes from Lambda ([details](#which-aws-sdk-version-does-my-function-run)). Native packages and packages that read their own files are detected and installed beside the bundle automatically.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    runtime: 'nodejs22.x',
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts',
      nodeVersion: 22,
      outputModuleFormat: 'esm',
      dependenciesToExcludeFromBundle: ['dd-trace'],
      tsConfigPath: './tsconfig.json'
    }),
    memory: 1024,
    timeout: 30
  });

  return {
    resources: {
      api
    }
  };
});
```


| Option | Behavior |
|---|---|
| `nodeVersion` | Bundle target Node.js major version (`16`–`26`). Inherits from `runtime` (for example `nodejs22.x` -> `22`), falling back to `24`. Does not change Lambda's `runtime`. |
| `outputModuleFormat` | `'esm'` or `'cjs'`. Individual builds default to `'esm'` on Node 24+ and `'cjs'` on earlier versions; [shared builds](#shared-code-between-functions) use `'esm'`; edge functions use `'cjs'`. |
| `tsConfigPath` | `tsconfig.json` used to resolve TypeScript path aliases. |
| `emitTsDecoratorMetadata` | Enables decorator metadata for NestJS / TypeORM (`reflect-metadata`). Disables source maps for that artifact. |
| `dependenciesToExcludeFromBundle` | Installs listed packages in `node_modules` instead of bundling (for example APM agents like `dd-trace`). `['*']` excludes all dependencies. |
| `dependenciesToExcludeFromDeploymentPackage` | Drops listed non-bundled packages from the final zip (`['*']` drops all). |
| `bundleAwsSdk` | Bundles the AWS SDK when that is safe (default), always (`true`), or never (`false`, which uses Lambda's built-in copy). |
| `minify` / `minifyIdentifiers` | Minifies whitespace/syntax (`true` by default) while keeping function names readable. `minifyIdentifiers: true` renames identifiers every build and breaks Console error grouping across deploys. |

### Source maps

By default, Stacktape uploads source maps (without source code) to your stack's deployment bucket instead of shipping them inside the Lambda zip. Maps are retained for every release you can [roll back](/cli/rollback) to, and [Error tracking](/observability/error-tracking) uses them to show original file, line, and function names.

- **`keepSourceMapsInPackage: true`:** Includes maps in the zip and enables Node.js `--enable-source-maps` so raw CloudWatch logs are mapped too (larger zip and slower cold starts).
- **`outputSourceMapsTo`:** Also writes complete maps (with original source) to a local directory for uploading to Sentry or Datadog.
- **`disableSourceMaps: true`:** Skips generating maps entirely.

## Shared code between functions

When a stack has two or more compatible JS/TS Lambda functions, Stacktape builds them in one pass and moves shared npm dependencies into up to **three** [Lambda layers](https://docs.aws.amazon.com/lambda/latest/dg/chapter-layers.html) (leaving two of Lambda's five layer slots free for your own layers).

- Your own shared modules stay in each function's zip while totaling 2 MB or less, so editing shared code deploys quickly without publishing a new layer version (unless a shared module runs setup code before packages load, in which case modules and packages stay together in layers to preserve load order).
- Code used by only one function is never moved to a layer.
- Editing one handler updates only that function's zip; changing a shared npm dependency publishes a new layer version.

Because all functions are built in one pass, packaging 50 functions takes about as long as packaging one:


### When a function is packaged on its own

Functions build individually in [dev mode](/local-development/dev-mode-overview), with `--no-layer-optimization`, on edge functions, or when using any of:

- [tracing](/observability/tracing) enabled
- `outputModuleFormat: 'cjs'`
- `emitTsDecoratorMetadata: true`
- `outputSourceMapsTo`, `dependenciesToExcludeFromDeploymentPackage`, `includeFiles`, or `excludeFiles`
- a `nodeVersion` other than `18`, `20`, `22`, `24`, or `26`

To share a build, functions must also match on architecture, `nodeVersion`, `tsConfigPath`, `disableSourceMaps`, `keepSourceMapsInPackage`, `minify`, `minifyIdentifiers`, `bundleAwsSdk`, `dependenciesToExcludeFromBundle`, and `excludeDependencies`. The largest matching group shares layers while outliers build individually.

## Caching and architecture

- **Build caching:** Unchanged inputs reuse the cached zip. Pass `--no-cache` to `stacktape deploy` to force a rebuild.
- **Architecture:** Configure `architecture` (`x86_64` or `arm64`) on the [`LambdaFunction`](/resources/compute/lambda-function) resource, and verify native dependencies ship compatible binaries before switching.

## API reference


### Definition: `JsBundleLambdaPackagingProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `JsBundleLambdaPackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `entryfilePath` | yes | `string` | - |
| `bundleAwsSdk` | no | `boolean` | - |
| `dependenciesToExcludeFromBundle` | no | `Array<string>` | - |
| `dependenciesToExcludeFromDeploymentPackage` | no | `Array<string>` | - |
| `disableSourceMaps` | no | `boolean` | - |
| `emitTsDecoratorMetadata` | no | `boolean` | - |
| `excludeDependencies` | no | `Array<string>` | - |
| `excludeFiles` | no | `Array<string>` | - |
| `handlerFunction` | no | `string` | - |
| `includeFiles` | no | `Array<string>` | - |
| `keepSourceMapsInPackage` | no | `boolean` | `false` |
| `minify` | no | `boolean` | `true` |
| `minifyIdentifiers` | no | `boolean` | `false` |
| `nodeVersion` | no | `number: 16 \| 17 \| 18 \| 19 \| 20 \| 21 \| 22 \| 23 \| 24 \| 25 \| 26` | - |
| `outputModuleFormat` | no | `string: "cjs" \| "esm"` | - |
| `outputSourceMapsTo` | no | `string` | - |
| `tsConfigPath` | no | `string` | - |


## FAQ

### What is the maximum Lambda deployment package size?

AWS Lambda allows **250 MB unzipped** across a function and all its layers (the 50 MB zipped limit applies only to direct uploads, not S3 deploys used by Stacktape). If dependencies still exceed 250 MB after shared layers and `excludeFiles` / `excludeDependencies`, move the workload to a container resource such as a [web service](/resources/compute/web-service) or [worker service](/resources/compute/worker-service).

### How do I handle native binary dependencies like sharp or Prisma?

Stacktape automatically detects native packages and installs them for Lambda's platform beside the bundle. For Prisma 5 or 6, add `rhel-openssl-3.0.x` (x86_64) or `linux-arm64-openssl-3.0.x` (arm64) to `binaryTargets` in `schema.prisma` (Prisma 7 needs no engine). If a package still fails at runtime, add it to `dependenciesToExcludeFromBundle`.

### Which AWS SDK version does my function run?

By default, either the version in your `node_modules` or the one built into Lambda (Node.js 18+), never a mix of both.

`js-bundle` bundles your `@aws-sdk/client-*` and `@aws-sdk/lib-*` packages, because a bundled SDK starts faster, but only when the build shows that all of the function's SDK code is in the bundle, in one version. Your function uses Lambda's built-in copy, which can lag behind npm, when:

- code imports an SDK package that its own `package.json` (or the one at your workspace root) doesn't list.
- an SDK package isn't installed, or two versions of one are.
- the function or a package it uses loads other packages in a way the build can't follow, such as `import(name)` or `createRequire`.
- an installed package stays outside the bundle, such as `sharp` or the Prisma client, or you list any package in `dependenciesToExcludeFromBundle` or `excludeDependencies`.
- the function has its own `layers`.
- it has Stacktape's [tracing](/observability/tracing) on.
- it uses `@opentelemetry/instrumentation-aws-sdk`, which can't record a bundled SDK.

Functions that share a build make this choice together: if one of them needs Lambda's copy, all of them use it.

Set `bundleAwsSdk: true` to always bundle the version from your `node_modules`, or `false` to always use Lambda's. AWS doesn't update a bundled SDK, so to get its fixes and security updates, update the packages in your project and deploy again.

### How do I debug a function packaged with `js-bundle`?

Open **Observability -> Error tracking** in the Console to see stack traces mapped to your original source files via the deployment bucket's source maps. Set `keepSourceMapsInPackage: true` if you also want mapped traces in raw CloudWatch logs, or use [dev mode](/local-development/dev-mode-overview) to iterate without a full redeploy.
