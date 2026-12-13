# JS Bundle for Lambda

The `js-bundle` packaging type (`JsBundleLambdaPackaging`) packages a JavaScript or TypeScript [Lambda function](/resources/compute/lambda-function) from its entry file. Stacktape bundles the entry file and everything it imports into one minified file, installs the dependencies that cannot be bundled, and uploads the result. The bundle's source maps are stored in the stack's deployment bucket, outside the package.

`js-bundle` supports JavaScript and TypeScript only. For Python, Java, Go, Ruby, .NET and Rust functions, use [`buildpack`](/packaging/function/buildpack).

## When to use

Use `js-bundle` for every JavaScript or TypeScript Lambda function unless you already build the deployment package yourself: API handlers, event processors, scheduled tasks and webhooks.

Use [`custom-artifact`](/packaging/function/custom-artifact) instead when:

- You have a pre-built zip from a separate CI pipeline or build tool.
- Your build needs steps that the bundler does not support.
- You need to include artifacts generated outside your project tree.

For container resources ([web services](/resources/compute/web-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), [batch jobs](/resources/compute/batch-job)), see [container `js-bundle`](/packaging/containers/js-bundle).

## Basic example

`entryfilePath` is the only required property. It is relative to the Stacktape configuration file.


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
    resources: { api }
  };
});
```


If your entry file exports `handler` and has no default export, Stacktape also exposes `handler` as the bundle's default export.

```typescript
export const handler = async (event: any) => {
  return {
    statusCode: 200,
    body: JSON.stringify({ message: 'Hello from Lambda' })
  };
};
```

## Entry file

`entryfilePath` points to the entry file relative to the Stacktape configuration file. Stacktape bundles the file and its imports into one output file. Use `dependenciesToExcludeFromBundle` for packages that should be installed separately in the deployment package instead of bundled (such as APM agents or native add-ons).

## Handler function

`handlerFunction` defaults to `'default'`, so Lambda invokes the bundle's default export. To use a different named export, set `handlerFunction` to its name.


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
    resources: { processOrder }
  };
});
```


`memory` and `timeout` are [`LambdaFunction`](/resources/compute/lambda-function) settings, not packaging options.

The matching entry file exports `processOrder`:

```typescript
export const processOrder = async (event: any) => {
  // process the order
  return { statusCode: 200, body: 'Order processed' };
};
```

## Including and excluding files

Use `includeFiles`, `excludeFiles`, and `excludeDependencies` when your function reads files from disk at runtime (templates, config JSON, data files) or when you want to trim unused files or packages from the zip.

### Including additional files

`includeFiles` adds files matched by glob patterns (relative to your Stacktape config file) to the deployment package. Use it for files read through `fs` rather than `import`.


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
    resources: { emailSender }
  };
});
```


### Excluding files

`excludeFiles` removes files matched by glob patterns from the deployment package (for example, test fixtures or docs matched by a broader `includeFiles` glob).

### Excluding dependencies

`excludeDependencies` omits the named packages from the deployment package. Only list packages your function can run without.

## Bundling options

All options are properties of `JsBundleLambdaPackaging` next to `entryfilePath`. See the [API reference](#api-reference) for the complete list.

### How the bundle is built

Stacktape bundles your code starting from the entry file into a single output file. The bundle is minified (whitespace and syntax only, so function names stay readable in stack traces), and on Node.js 18 and later, imports of `@aws-sdk/client-*` and `@aws-sdk/lib-*` are left out of the package because the Lambda runtime provides them. Source maps are generated automatically and kept outside the package; see [Source maps](#source-maps).

### Source maps

Each deployment stores the function's source maps in the stack's deployment bucket instead of the deployment package, so the package carries code only. The maps contain no source code. When the [Stacktape Console](/observability/error-tracking) first sees an error from the function, it uses the maps of the code that threw to show the stack trace with the original file, line and function. Stack traces in CloudWatch logs point into the bundled code.

The deployment bucket keeps a function's maps as long as it keeps a deployment package that uses them, so the maps of every release you can [roll back](/cli/rollback) to stay available.

- **`keepSourceMapsInPackage: true`** ships the maps in the package and turns on Node.js `--enable-source-maps`, so CloudWatch stack traces are mapped too. The package gets larger, and Node.js reads the maps on every cold start.
- **`outputSourceMapsTo`** also saves complete maps, original source included, to a local directory, for uploading to Sentry, Datadog or another tool.
- **`disableSourceMaps: true`** generates no maps; error locations then point into the bundled code everywhere.

Key options:

- **`nodeVersion`:** major Node.js version used to build the bundle (`16` to `26`). When omitted, Stacktape inherits the version from the function's `runtime` (for example `nodejs22.x` targets Node 22) and falls back to `24`. Setting `nodeVersion` does not change the AWS Lambda `runtime`.
- **`outputModuleFormat`:** `'cjs'` (CommonJS) or `'esm'` (ES Modules, enables top-level `await`). Individual builds use ESM on Node.js 24 and later and default to CommonJS on earlier versions. [Shared builds](#shared-code-between-functions) use ESM. Edge functions use CommonJS. Some npm packages do not support ESM, and ESM stack traces can be less readable.
- **`tsConfigPath`:** path to your `tsconfig.json`, used to resolve path aliases during bundling.
- **`emitTsDecoratorMetadata`:** enable for frameworks that rely on TypeScript decorator metadata reflection (NestJS, TypeORM). Disables source maps for that artifact because the decorator transform and bundler cannot compose mappings accurately.
- **`dependenciesToExcludeFromBundle`:** packages treated as external (installed separately in the deployment package instead of bundled). Set `['*']` to keep all dependencies out of the bundle.
- **`dependenciesToExcludeFromDeploymentPackage`:** removes non-bundled dependencies from the final package. Applies only to dependencies already excluded from the bundle. Set `['*']` to exclude all non-bundled dependencies.
- **`disableSourceMaps`:** skips source map generation; error locations then point into the bundled code.
- **`keepSourceMapsInPackage`:** keeps source maps in the deployment package and maps CloudWatch stack traces. Default: `false`. See [Source maps](#source-maps).
- **`outputSourceMapsTo`:** saves complete source maps to a local directory for external error trackers such as Sentry or Datadog.
- **`minify`:** minifies whitespace and syntax while keeping local function and variable names so stack traces stay readable. Default: `true`.
- **`minifyIdentifiers`:** also shortens local variable and function names. Slightly smaller bundle, but names disappear from stack traces and change on every build, so the Console cannot group the same error across deployments. Default: `false`.
- **`bundleAwsSdk`:** bundles `@aws-sdk/*` from your `node_modules` instead of relying on the copy in the Lambda runtime. Default: `false`.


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
    resources: { api }
  };
});
```


Here `runtime: 'nodejs22.x'` selects the AWS Lambda runtime, `nodeVersion: 22` pins the bundle target explicitly (omitting `nodeVersion` would already inherit `22` from `runtime`), and `outputModuleFormat: 'esm'` selects ESM even when the function is built individually. Keep the bundle target aligned with the Lambda runtime. `dependenciesToExcludeFromBundle` installs `dd-trace` separately in `node_modules` so it can instrument modules as they load, and `tsConfigPath` resolves TypeScript path aliases.

## Build caching

Stacktape reuses a cached deployment package when its input checksum matches. Pass `--no-cache` to `stacktape deploy` to rebuild.

## Shared code between functions

When a stack has two or more JavaScript or TypeScript Lambda functions that can be packaged together, it builds them in a single pass and moves the npm dependencies they have in common into [Lambda layers](https://docs.aws.amazon.com/lambda/latest/dg/chapter-layers.html) that those functions share. Your own shared modules stay in each function's package while they total 2 MB or less, so editing them deploys as a code update, as fast as editing a handler, without publishing a new layer version. When a shared module runs setup code as it loads (for example, it sets `process.env` or starts tracing) before packages load, the packages and your modules stay in the shared layers together, so they still load in the original order. Nothing needs to be configured, and your imports do not change.

The effect grows with the number of functions. Twenty-five functions that share a library and the AWS SDK produce twenty-five small packages plus one layer, instead of twenty-five packages that each carry a full copy of the shared code.

Stacktape creates at most three layers, leaving two of Lambda's five layer slots for layers you attach yourself. Code that only one function uses is never moved into a layer.

### When a function is packaged on its own

Stacktape builds functions individually in dev mode and when you pass `--no-layer-optimization`. Edge functions are always built individually. These settings also keep a function out of a shared build.

- [tracing](/observability/tracing) is enabled for it (its handler is wrapped at the bundle entry)
- `outputModuleFormat: 'cjs'`
- `emitTsDecoratorMetadata: true`
- `outputSourceMapsTo`
- `dependenciesToExcludeFromDeploymentPackage`
- `includeFiles` or `excludeFiles`
- a `nodeVersion` other than 18, 20, 22, 24 or 26

Functions also have to agree with each other to share a build. Architecture, `nodeVersion`, `tsConfigPath`, `disableSourceMaps`, `keepSourceMapsInPackage`, `minify`, `minifyIdentifiers`, `bundleAwsSdk`, `dependenciesToExcludeFromBundle` and `excludeDependencies` must match; functions that differ are grouped separately. The largest group shares a build and the rest are packaged individually, so one unusual function no longer costs the others their shared layer.


> **Info:** Changing your own shared code changes the package of every function that uses it, and the layers stay as they are. Changing one handler's own code changes only that one package. Changing a shared npm dependency publishes a new layer version.


## Processor architecture

`JsBundleLambdaPackaging` does not expose an architecture setting. Configure architecture on the [Lambda function resource](/resources/compute/lambda-function); see that page for details. If your function uses native binary dependencies, verify they ship builds compatible with your chosen architecture before switching.

## API reference


### Definition: `JsBundleLambdaPackagingProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `JsBundleLambdaPackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `entryfilePath` | yes | `string` | - |
| `bundleAwsSdk` | no | `boolean` | `false` |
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

### Should I use `js-bundle` or a custom artifact?

Use `js-bundle` for most projects. It handles bundling and artifact creation with minimal configuration. Use [custom artifact packaging](/packaging/function/custom-artifact) when you already have a pre-built zip from an external build pipeline, need a custom toolchain the bundler doesn't support, or want full control over the deployment package contents.

### Can I use ES Modules (ESM)?

Yes. Shared builds and Node.js 24 and later use ES Module output automatically. For an individual build targeting an earlier Node.js version, set `outputModuleFormat: 'esm'` to enable ESM and top-level `await`. Edge functions remain CommonJS. Some npm packages do not support ESM, and ESM can produce less readable stack traces, so test after switching.

### What is the maximum Lambda deployment package size?

AWS Lambda allows 250 MB unzipped for a function and all its layers together. Its 50 MB zipped limit applies only to direct uploads; Stacktape deploys code through S3, so it doesn't apply. `js-bundle` keeps packages small on its own: it bundles to a single minified file, leaves the runtime-provided AWS SDK out, and moves code shared between functions into [a shared layer](#shared-code-between-functions). `excludeFiles` and `excludeDependencies` trim further. If your dependencies still cannot fit, consider moving the workload to a container resource such as a [web service](/resources/compute/web-service), [worker service](/resources/compute/worker-service), or [batch job](/resources/compute/batch-job).

### How do I handle native binary dependencies like sharp or Prisma?

Usually you don't need to do anything. Stacktape detects packages that load native binaries or read their own files at run time, keeps them out of the bundle and installs them for the function's platform. Prisma's client is bundled, and the function gets the query engine for its architecture. With Prisma 5 or 6, add `rhel-openssl-3.0.x` (x86_64) or `linux-arm64-openssl-3.0.x` (arm64) to `binaryTargets` in `schema.prisma`; Prisma 7 needs no engine. If a dependency still works locally but fails in Lambda, add it to `dependenciesToExcludeFromBundle` to install it beside the bundle.

### My function runs an older AWS SDK than the one in my package.json — why?

On Node.js 18 and later, the Lambda runtime ships the AWS SDK v3, and `js-bundle` leaves `@aws-sdk/client-*` and `@aws-sdk/lib-*` imports out of the package so they resolve from the runtime. The runtime's copy can lag behind npm. If your code needs a newer SDK, set `bundleAwsSdk: true` to bundle the version from your `node_modules`.

### Why does my stack contain Lambda layers I did not configure?

When several functions can be packaged together, Stacktape moves the code they share into layers so each package carries only its own code. This is automatic. See [shared code between functions](#shared-code-between-functions) for what goes into a layer and which options keep a function off that path.

### How do I debug a function packaged with `js-bundle`?

The Stacktape Console shows each runtime error with the original file, line and function, read from the source maps the deployment stored in your deployment bucket. CloudWatch logs show positions in the bundled code; set `keepSourceMapsInPackage: true` to have Node.js map them as well. For rapid iteration without a full redeploy, use [dev mode](/local-development/dev-mode-overview) with Lambda functions.
