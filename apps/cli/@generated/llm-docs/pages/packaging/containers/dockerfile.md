# Dockerfile

The `dockerfile` packaging type (`DockerfilePackaging`) builds a container image from your own Dockerfile and uploads it to a managed ECR repository. It applies to [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), [batch jobs](/resources/compute/batch-job), and [AgentCore runtimes](/resources/ai/agentcore-runtime).

The container workload variant (`DockerfileCwImagePackagingProps`) exposes `buildContextPath`, `dockerfilePath`, `buildArgs`, `command`, and `entryPoint`. The batch job variant (`DockerfileBjImagePackagingProps`) exposes the same properties except `entryPoint`.

## When to use

Choose `dockerfile` packaging when:

- You need custom system dependencies or native tools (such as `ffmpeg` or `wkhtmltopdf`) in a specific base image.
- You want a multi-stage build to keep the final runtime image small.
- You already maintain a working Dockerfile.
- You need a specific base image (for example, distroless).
- [`buildpack`](/packaging/containers/buildpack) does not detect your project or its overrides do not cover what you need.

## When NOT to use

If your service is a single JavaScript or TypeScript entry file, [`js-bundle`](/packaging/containers/js-bundle) builds the image without a Dockerfile. The default Node.js image uses Alpine. For other languages and frameworks, [`buildpack`](/packaging/containers/buildpack) detects the project and builds the image for you. A Dockerfile means you own base image updates, layer ordering, and security patches.

If the image already exists in a registry, use [prebuilt image](/packaging/containers/prebuilt-image) to skip the build step.

| Type | Best for |
|------|----------|
| [`js-bundle`](/packaging/containers/js-bundle) | JavaScript and TypeScript services with one entry file |
| [`buildpack`](/packaging/containers/buildpack) | Any detected language or framework, no Dockerfile |
| **`dockerfile`** | Full control over the build |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Image already exists in a registry |

## Basic example

The only required property is `buildContextPath`, the directory sent to `docker build`, relative to your Stacktape config file. `dockerfilePath` is optional and defaults to `Dockerfile` inside `buildContextPath`. Set `resources` on the compute resource (`WebService`, `BatchJob`). See its reference for supported CPU and memory values.


Example (TypeScript):

```typescript
import { defineConfig, WebService, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: './'
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    }
  });

  return { resources: { api } };
});
```


A matching Dockerfile for a Node.js app:

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
CMD ["node", "src/server.js"]
```

## Dockerfile path

Set `dockerfilePath` (relative to `buildContextPath`) when your Dockerfile is not named `Dockerfile` at the context root, for example when you keep separate Dockerfiles in a subdirectory.


Example (TypeScript):

```typescript
import { defineConfig, WebService, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: './',
      dockerfilePath: './docker/Dockerfile.prod'
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return { resources: { api } };
});
```


In this example, `buildContextPath` is the project root (`./`) and Stacktape resolves `dockerfilePath` (`./docker/Dockerfile.prod`) relative to it.

## Build context

`buildContextPath` sets the directory sent to `docker build` as context, relative to your Stacktape config file. Docker resolves local source paths in `COPY` and `ADD` against this directory. `COPY --from` can also read files from a previous build stage.

Keep the build context narrow and add a `.dockerignore` file so Docker sends fewer files to the build daemon:

```
# .dockerignore
node_modules
.git
dist
*.md
```

For monorepos, point `buildContextPath` at the service subdirectory unless the Dockerfile needs shared workspace packages or a root lockfile. Docker cannot copy files from outside the context directory.

## Build arguments

Pass build-time variables to `docker build` with `buildArgs`. Each entry has an `argName` and a `value`. Matching `ARG` instructions in the Dockerfile receive them at build time (copy an `ARG` into `ENV` if the container also needs it at runtime).


Example (TypeScript):

```typescript
import { defineConfig, WebService, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: './',
      buildArgs: [
        { argName: 'NODE_ENV', value: 'production' },
        { argName: 'APP_VERSION', value: '2.1.0' }
      ]
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return { resources: { api } };
});
```


In the Dockerfile, declare matching `ARG` instructions to receive the values:

```dockerfile
ARG NODE_ENV=development
ARG APP_VERSION=latest

FROM node:20-alpine
ENV NODE_ENV=${NODE_ENV}
LABEL version=${APP_VERSION}
WORKDIR /app
COPY . .
RUN npm ci
CMD ["node", "src/server.js"]
```

The `ARG` instruction can provide a default value that applies when no `buildArgs` override is supplied. Use this pattern so the Dockerfile works standalone (with defaults) and in Stacktape (with overrides).


> **Warning:** Keep secrets out of `buildArgs`. [Docker build arguments](https://docs.docker.com/build/building/variables/) can appear in image history or metadata. For ECS and Batch, put runtime credentials in the container’s [`secrets`](/configuration/secrets#native-secret-injection-for-containers) list.


## Overriding CMD and ENTRYPOINT

For ECS services, you can override the Dockerfile's `CMD` and `ENTRYPOINT` in your Stacktape config. Batch jobs support only `command`. For AgentCore, set the startup instructions in the image.

- **`command`:** overrides `CMD` (default arguments passed to the entry point).
- **`entryPoint`:** overrides `ENTRYPOINT` (the executable run at container start; container workloads only, not batch jobs).


Example (TypeScript):

```typescript
import { defineConfig, WebService, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: './',
      entryPoint: ['/bin/sh', '-c'],
      command: ['node src/server.js']
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return { resources: { api } };
});
```


This lets you reuse one image with different start commands per stage or service without rebuilding.

## Multi-stage builds

Multi-stage Dockerfiles work with the same `buildContextPath` and `dockerfilePath` configuration. Copy only what the app needs from the builder stage to keep the runtime image small.

```dockerfile
# Build stage
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Production stage
FROM node:20-alpine
WORKDIR /app
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
CMD ["node", "dist/server.js"]
```

This example copies `dist` and all of `node_modules`, including any dev dependencies that `npm ci` installed. To leave those dependencies out, run `npm prune --omit=dev` after the build in the builder stage.

## Docker layer caching

Docker caches each layer and reuses it when its inputs have not changed. Order instructions from least-frequently changed to most-frequently changed:

1. Base image and system packages
2. Dependency manifests and install step
3. Application source code

```dockerfile
FROM node:20-alpine
WORKDIR /app

# Dependencies change less often than source code
COPY package*.json ./
RUN npm ci --omit=dev

# Source code — changes frequently
COPY . .
CMD ["node", "src/server.js"]
```

Copying `package*.json` and running `npm ci` before `COPY . .` lets Docker reuse the dependency layer on code-only changes.

On your machine, Stacktape uses Docker's local build cache. For CI deployments to an existing stack, Stacktape also stores the layer cache in the stack's ECR repository for reuse on later builds. Pass `--no-remote-cache` to turn the ECR cache off.

## Using with batch jobs

The batch job variant (`DockerfileBjImagePackaging`) supports `command` but does not include `entryPoint`. See [batch job](/resources/compute/batch-job) for the full resource configuration.


Example (TypeScript):

```typescript
import { defineConfig, BatchJob, Bucket, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const outputBucket = new Bucket({});

  const processor = new BatchJob({
    container: {
      packaging: new DockerfilePackaging({
        buildContextPath: './job'
      })
    },
    resources: {
      cpu: 2,
      memory: 8000
    },
    connectTo: [outputBucket]
  });

  return { resources: { outputBucket, processor } };
});
```


## Using with multi-container workloads

In a [multi-container workload](/resources/compute/multi-container-workload), each container has its own packaging. You can build separate Dockerfiles for different containers, or mix packaging types (for example, one `dockerfile` container and one [prebuilt image](/packaging/containers/prebuilt-image)).


Example (TypeScript):

```typescript
import { defineConfig, MultiContainerWorkload, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const workload = new MultiContainerWorkload({
    containers: [
      {
        name: 'api',
        packaging: new DockerfilePackaging({
          buildContextPath: './api'
        })
      },
      {
        name: 'worker',
        packaging: new DockerfilePackaging({
          buildContextPath: './worker',
          dockerfilePath: './Dockerfile.worker'
        })
      }
    ],
    resources: {
      cpu: 1,
      memory: 2048
    }
  });

  return { resources: { workload } };
});
```


## Best practices

- **Keep images small:** use Alpine or distroless base images and multi-stage builds so tasks pull faster and use less ECR storage.
- **Add `.dockerignore`:** exclude `node_modules`, `.git`, build outputs, and tests from the build context.
- **Pin base images** by [digest](https://docs.docker.com/build/building/best-practices/) if you need the exact same base on every build. Even a version tag can change.
- **Order layers by change frequency:** install dependencies before copying application code (see [Docker layer caching](#docker-layer-caching)).
- **Combine related `RUN` commands:** chain installs and cache cleanup with `&&` in one `RUN` so deleted cache files do not remain in an earlier layer.
- **Run as a non-root user:** add a `USER` instruction in the final stage:

```dockerfile
RUN addgroup -S app && adduser -S app -G app
USER app
```

## FAQ

### What base images can I use?

Any base image your build environment can pull: official images (`node:20-alpine`, `python:3.12-slim`), distroless images, or images accessible to your local or CI Docker daemon. `DockerfilePackaging` has no property for private-registry build credentials; for ECS services that pull an existing image from a private registry outside ECR, use [prebuilt image](/packaging/containers/prebuilt-image) with `repositoryCredentialsSecretArn`.

### How do I pass runtime secrets to the container?

For ECS services and Batch jobs, set `valueFrom` in the container’s [`secrets`](/configuration/secrets#native-secret-injection-for-containers) list to `$Secret(...)` or `$SsmParam(...)`. ECS or Batch fetches the value at startup, keeping it out of the task or job definition.

### How does `dockerfile` differ from `buildpack`?

[`buildpack`](/packaging/containers/buildpack) detects the language, framework, and start command from your project files without a Dockerfile. `dockerfile` gives you full control over base images, system packages, and multi-stage builds, while you own base image updates and security patching.

### What is the maximum container image size?

Amazon ECR [limits each image layer to 52,000 MiB](https://docs.aws.amazon.com/AmazonECR/latest/userguide/service-quotas.html). Larger images can slow down task startup because ECS or Batch has more data to pull.

### How do I debug a failing Docker build?

Check the failing build step in the deployment output. Run `docker build` locally with the same context directory and Dockerfile path. A common cause is a `COPY` instruction pointing outside `buildContextPath` or at a path excluded by `.dockerignore`.

### Can I override CMD or ENTRYPOINT without modifying the Dockerfile?

On ECS, use `command` to override `CMD` and `entryPoint` to override `ENTRYPOINT`. Batch jobs support only `command`. AgentCore uses the startup instructions in the image. See [Overriding CMD and ENTRYPOINT](#overriding-cmd-and-entrypoint).

The API reference below covers `DockerfileCwImagePackagingProps` (container workloads). `DockerfileBjImagePackagingProps` (batch jobs) shares the same properties except `entryPoint`.


### Definition: `DockerfileCwImagePackagingProps`

Configures an image to be built by Stacktape from a specified Dockerfile.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `DockerfileCwImagePackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `buildContextPath` | yes | `string` | - |
| `buildArgs` | no | `Array<DockerBuildArg>` | - |
| `command` | no | `Array<string>` | - |
| `dockerfilePath` | no | `string` | - |
| `entryPoint` | no | `Array<string>` | - |
