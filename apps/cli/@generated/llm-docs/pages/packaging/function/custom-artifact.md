# Custom Artifact

Custom artifact packaging deploys a pre-built Lambda package instead of building from source. Point `packagePath` at a `.zip` file, a directory, or a single non-zip file (Stacktape zips directories and non-zip files automatically before upload). Use it with [Lambda functions](/resources/compute/lambda-function) or [durable workflows](/resources/compute/durable-workflow).

## When to use

Choose `custom-artifact` when:

- Your CI/CD pipeline already produces a deployment zip and you want Stacktape to deploy it unchanged.
- Your build produces native binaries, pre-compiled assets, or vendored dependencies with custom tooling.
- You are migrating an existing Lambda project and want to keep its current build script.

## When NOT to use

Skip `custom-artifact` if you want Stacktape to build from source. Use [`js-bundle`](/packaging/function/js-bundle) for JavaScript and TypeScript, or [`buildpack`](/packaging/function/buildpack) for Python, Java, Go, Ruby, .NET, and Rust.

## Basic example

Specify `packagePath` and `handler` in the packaging, and `runtime` on the Lambda resource:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, CustomArtifactLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new CustomArtifactLambdaPackaging({
      packagePath: './dist/lambda.zip',
      handler: 'index.js:default'
    }),
    runtime: 'nodejs22.x'
  });

  return {
    resources: { api }
  };
});
```


## Configuration

`CustomArtifactLambdaPackaging` takes two required properties: `packagePath` and `handler`. Set `runtime` (along with `memory`, `timeout`, and environment variables) on the [`LambdaFunction`](/resources/compute/lambda-function) resource itself.

### packagePath

`packagePath` points to your pre-built artifact, relative to your Stacktape config file:

| Input type | Behavior |
|------------|----------|
| A `.zip` file | Uploaded and deployed as-is |
| A directory | Zipped automatically before deployment |
| A single non-zip file | Zipped automatically before deployment |

### handler

`handler` tells Lambda which function to invoke. For most runtimes, use `filepath:functionName`, pointing to the file inside the artifact: `index.js:default` invokes `default` from `index.js`, and `handlers/process.js:main` invokes `main` from `handlers/process.js` (Stacktape drops the file extension to produce Lambda's `handlers/process.main` format).

For Java and .NET runtimes (`runtime` starting with `java` or `dotnet`), pass Lambda's native `::` format directly: `com.example.Handler::handleRequest` for Java, or `Assembly::Namespace.Class::Method` for .NET.

Set both `handler` on packaging and `runtime` on the Lambda resource; Stacktape does not infer them from the artifact.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, CustomArtifactLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new CustomArtifactLambdaPackaging({
      packagePath: './build/output',
      handler: 'process.js:main'
    }),
    runtime: 'nodejs22.x',
    memory: 512,
    timeout: 60
  });

  return {
    resources: { processor }
  };
});
```


Stacktape zips the contents of `./build/output`. Lambda invokes `main` from `process.js` at the root of that directory.

## Using with a custom build step

Run your build step before `stacktape deploy` so `packagePath` holds the latest artifact:

```bash
npm run build
```

```bash
stacktape deploy --stage production --region eu-west-1
```

## Directory packaging example

When your build outputs a directory, point `packagePath` at the directory root:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, CustomArtifactLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const fn = new LambdaFunction({
    packaging: new CustomArtifactLambdaPackaging({
      packagePath: './lambda-build',
      handler: 'app.py:handler'
    }),
    runtime: 'python3.12',
    memory: 256,
    timeout: 30
  });

  return {
    resources: { fn }
  };
});
```


Make sure the file named in `handler` sits at that path inside the directory (here, `app.py` must be at the root of `./lambda-build`).

## Comparison with other Lambda packaging types

| | `custom-artifact` | [`js-bundle`](/packaging/function/js-bundle) | [`buildpack`](/packaging/function/buildpack) |
|---|---|---|---|
| **Build responsibility** | You build the artifact | Stacktape bundles from source | Stacktape builds from source in Docker |
| **Configuration** | `packagePath` + `handler` + resource `runtime` | `entryfilePath` + bundling options | `entryfilePath` + `runtime` + language options |
| **Supported languages** | Any language the Lambda runtime supports | JavaScript, TypeScript | Python, Java, Go, Ruby, .NET, Rust |
| **Source maps** | Your responsibility | Automatic | Not applicable |
| **Shared code between functions** | Your responsibility | Moved into a shared Lambda layer automatically | Not shared |
| **Best for** | Custom build processes, pre-built CI artifacts | Node.js functions | Other languages with standard dependency files |

## FAQ

### When should I use custom artifact instead of `js-bundle` or `buildpack`?

Use `custom-artifact` when your CI pipeline already produces a tested artifact or your build uses tools Stacktape does not run. For standard JavaScript/TypeScript or Python/Java/Go/Ruby/.NET/Rust functions, [`js-bundle`](/packaging/function/js-bundle) and [`buildpack`](/packaging/function/buildpack) require less setup.

### Do I have to zip my artifact myself?

No. A `.zip` file is uploaded as-is, and a directory or single non-zip file (such as a compiled binary) is zipped automatically before upload.

### What value do I set for the handler property?

Set `handler` to `filepath:functionName` using the file path *inside the packaged artifact*, not your source tree. If your build compiles TypeScript into `dist/index.js` exporting `handler`, set `packagePath: './dist'` and `handler: 'index.js:handler'`. For Java and .NET runtimes, use Lambda's `::` format directly.

### Why does my custom artifact deploy but fail at runtime?

Usually `handler` does not match the path inside the zip, causing a module-not-found or handler-not-found error at invocation time. Inspect the zip contents to verify the file path, and check [`stacktape logs`](/cli/logs) for the exact runtime error.


### Definition: `CustomArtifactLambdaPackagingProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `CustomArtifactLambdaPackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `handler` | yes | `string` | - |
| `packagePath` | yes | `string` | - |
