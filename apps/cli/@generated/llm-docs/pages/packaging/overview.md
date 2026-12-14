# Packaging Overview

Stacktape packaging turns your code into a deployable artifact: a Lambda zip for functions or an OCI container image for container workloads. Your [resource type](/configuration/resources) decides which category applies; the packaging type decides how Stacktape builds it.


## Two packaging categories

- **Function packaging** produces a Lambda deployment zip. Applies to [Lambda functions](/resources/compute/lambda-function), [edge functions](/resources/compute/edge-function), [durable workflows](/resources/compute/durable-workflow), [deployment scripts](/resources/advanced/deployment-scripts), and [custom resources](/resources/advanced/custom-resources).
- **Container packaging** builds or references an OCI container image. `js-bundle`, `buildpack`, and `dockerfile` build an image and push it to a managed ECR repository. `prebuilt-image` references an existing image (for AgentCore, use an ECR image the runtime role can pull; ECS workloads can also pull from Docker Hub or other registries). Applies to [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), [batch jobs](/resources/compute/batch-job), and [AgentCore runtimes](/resources/ai/agentcore-runtime).


## Feature Comparison

| Feature | Function packaging | Container packaging |
| --- | --- | --- |
| Artifact produced | Lambda deployment zip | OCI container image (built or referenced) |
| Packaging types | js-bundle, buildpack, custom-artifact | js-bundle, buildpack, dockerfile, prebuilt-image |
| Build from source without extra config | yes | yes |
| Bring your own build | Pre-built zip, directory, or non-zip file | Dockerfile or prebuilt image |


## Function packaging

| Type | Use when |
|------|----------|
| [**`js-bundle`**](/packaging/function/js-bundle) | JavaScript or TypeScript. Bundles your entry file into one minified file, stores source maps in the deployment bucket, uses the Lambda runtime's AWS SDK by default (durable workflows bundle it instead), moves code shared across functions into a shared layer, and installs native-binary dependencies separately. |
| [**`buildpack`**](/packaging/function/buildpack) | Python, Java, Go, Ruby, .NET, or Rust. Installs dependencies and compiles in Docker using the Lambda build image for the function's `runtime`. |
| [**`custom-artifact`**](/packaging/function/custom-artifact) | You build the package yourself (custom compiler, monorepo tool, or separate CI job). Pass a zip, directory, or file; Stacktape zips directories and non-zip files automatically. Requires `packagePath`, `handler` (`filepath:functionName`, or native format for Java/.NET), and `runtime` on the Lambda resource. |


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    })
  });

  return { resources: { api } };
});
```


Set `js-bundle` options (`nodeVersion`, `outputModuleFormat`, `keepSourceMapsInPackage`) directly next to `entryfilePath`; see [JS Bundle for Lambda](/packaging/function/js-bundle). For other languages, `runtime` on the function picks the version; see [Buildpack for Lambda](/packaging/function/buildpack).

## Container packaging

| Type | Class | Use when |
|------|-------|----------|
| [**`js-bundle`**](/packaging/containers/js-bundle) | `JsBundleImagePackaging` | Single-entry JavaScript/TypeScript services (Express, Hono, Fastify, NestJS). Produces a small Alpine image. |
| [**`buildpack`**](/packaging/containers/buildpack) | `BuildpackImagePackaging` | Python, Go, Rust, Java, PHP, Ruby, .NET, Elixir, or frameworks with their own build output (Next.js, etc.). Auto-detects language and start command via Railpack, with overrides like `buildCommand` and `startCommand`. |
| [**`dockerfile`**](/packaging/containers/dockerfile) | `DockerfilePackaging` | Specific base images, GPU drivers, system packages, multi-stage builds, or custom entrypoints. |
| [**`prebuilt-image`**](/packaging/containers/prebuilt-image) | `PrebuiltImagePackaging` | Images already built in CI or third-party images (Redis, Nginx, Prometheus) in Docker Hub, ECR, or a private registry. |


Example (TypeScript):

```typescript
import { defineConfig, WebService, BuildpackImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    resources: { cpu: 0.5, memory: 1024 },
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: './api'
    })
  });

  return { resources: { api } };
});
```


`resources` sets CPU and memory on the [web service](/resources/compute/web-service), not on packaging.

## Build caching

- **`js-bundle` and `buildpack`:** cached by a checksum of code, dependencies, and options. Unchanged inputs skip rebuilding and reuse the existing artifact. Container `buildpack` also caches dependency install layers with Docker BuildKit, so code-only edits don't reinstall packages.
- **`dockerfile`:** uses Docker's layer cache.
- **`custom-artifact` and `prebuilt-image`:** use the path or image you specify directly.


> **Tip:** Run [`stacktape package`](/cli/package) to test builds locally or split build and deploy steps in CI without touching AWS.


## FAQ

### Which languages are supported?

- **Lambda `js-bundle` / Container `js-bundle`:** JavaScript and TypeScript.
- **Lambda `buildpack`:** Python, Java, Go, Ruby, .NET, and Rust.
- **Container `buildpack`:** Node.js, Python, PHP, Ruby, Go, Rust, Java, .NET, Elixir, Deno, Gleam, C/C++, static sites, and shell scripts.
- **`dockerfile` and `prebuilt-image`:** anything that runs in a container.

### Are the Lambda `buildpack` and the container `buildpack` the same?

No. The Lambda `buildpack` builds a zip on the Lambda build image for your `runtime` using language-specific options (`python`, `java`, `dotnet`). The container `buildpack` detects the project with [Railpack](https://railpack.com) and builds an OCI image using options like `buildCommand`, `startCommand`, and `packages`.

### How large can a Lambda deployment package be?

AWS Lambda caps a function and its layers at 250 MB unzipped. `js-bundle` reduces size by minifying and moving shared code into [a shared layer](/packaging/function/js-bundle#shared-code-between-functions). If your artifact still exceeds 250 MB, switch to a container resource like a [web service](/resources/compute/web-service).

### Where does Stacktape store built container images?

`js-bundle`, `buildpack`, and `dockerfile` push images to a managed ECR repository that Stacktape creates for you. `prebuilt-image` pulls the image URL you provide without building or pushing.

### I'm upgrading from Stacktape v3. What changed?

Stacktape v4 simplifies packaging into fewer types with new names, and moves or removes some options. See [Upgrading from v3](/deployment-and-lifecycle/upgrading-from-v3) for before-and-after examples.
