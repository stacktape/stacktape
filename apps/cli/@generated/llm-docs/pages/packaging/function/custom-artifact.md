# Custom Artifact

`custom-artifact` packaging (`CustomArtifactLambdaPackaging`) deploys a pre-built Lambda package instead of building from source. Point `packagePath` at a `.zip` file, a directory, or a single non-zip file (Stacktape zips directories and single files automatically). Applies to [Lambda functions](/resources/compute/lambda-function) and [durable workflows](/resources/compute/durable-workflow).

Use `custom-artifact` when your CI pipeline already builds the deployment zip or uses custom tooling. If you want Stacktape to build from source, use [`js-bundle`](/packaging/function/js-bundle) (JS/TS) or [`buildpack`](/packaging/function/buildpack) (Python, Java, Go, Ruby, .NET, Rust).


## Basic example

Set `packagePath` and `handler` in packaging, and `runtime` on the `LambdaFunction` (Stacktape does not infer them from the artifact):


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
    resources: {
      api
    }
  };
});
```


## Configuration

### packagePath

Path to the pre-built artifact, relative to your Stacktape config file:

| Input | Behavior |
|---|---|
| `.zip` file | Uploaded and deployed as-is |
| Directory | Zipped automatically before upload |
| Single non-zip file | Zipped automatically before upload |

### handler

Specifies the entry point **inside the packaged artifact** (not your source directory):

- **Node.js, Python, Ruby, and other script runtimes:** Use `filepath:functionName` (for example `index.js:default` or `handlers/process.js:main`; Stacktape strips the file extension to produce Lambda's `handlers/process.main` format).
- **Java and .NET (`runtime` starting with `java` or `dotnet`):** Use Lambda's native `::` syntax directly (`com.example.Handler::handleRequest` or `Assembly::Namespace.Class::Method`).

Directory packaging examples (Node.js and Python):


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
    resources: {
      processor
    }
  };
});
```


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
    resources: {
      fn
    }
  };
});
```


## Using with a custom build step

Run your own build command before deploying so `packagePath` is up to date:

```bash
npm run build
```

```bash
stacktape deploy --stage production --region eu-west-1
```

## Comparison with other Lambda packaging types

| | `custom-artifact` | [`js-bundle`](/packaging/function/js-bundle) | [`buildpack`](/packaging/function/buildpack) |
|---|---|---|---|
| **Who builds** | Your build script / CI | Stacktape bundler | Stacktape in Docker |
| **Required config** | `packagePath` + `handler` + `runtime` | `entryfilePath` | `entryfilePath` |
| **Languages** | Any Lambda-supported runtime | JavaScript, TypeScript | Python, Java, Go, Ruby, .NET, Rust |
| **Source maps** | Managed by you | Automatic (stored in deployment bucket) | N/A |
| **Shared layers** | Managed by you | Automatic across functions | None |

## FAQ

### Do I have to zip my artifact myself?

No. Stacktape uploads `.zip` files as-is and automatically zips directories or single non-zip files (such as compiled binaries) before upload.

### What value do I set for the handler property?

Use `filepath:functionName` relative to the root of the packaged artifact (for example, if TypeScript compiles to `dist/index.js` exporting `handler`, set `packagePath: './dist'` and `handler: 'index.js:handler'`). For Java and .NET, pass Lambda's `::` format directly.

### Why does my custom artifact deploy but fail at runtime?

Usually `handler` does not match the file path inside the zip. Inspect the zip layout and check **Observability -> Logs** in the Console (or [`stacktape logs`](/cli/logs)) for the exact module-not-found or handler error.

## API reference


### Definition: `CustomArtifactLambdaPackagingProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `CustomArtifactLambdaPackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `handler` | yes | `string` | - |
| `packagePath` | yes | `string` | - |
