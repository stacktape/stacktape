# Dockerfile

`dockerfile` packaging (`DockerfilePackaging`) builds a container image from your own Dockerfile and uploads it to a managed ECR repository. It applies to [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), [batch jobs](/resources/compute/batch-job), and [AgentCore runtimes](/resources/ai/agentcore-runtime).

| Packaging type | Best for |
|---|---|
| [`js-bundle`](/packaging/containers/js-bundle) | JavaScript/TypeScript service with one entry file |
| [`buildpack`](/packaging/containers/buildpack) | Any detected language or framework without a Dockerfile |
| **`dockerfile`** (this page) | Custom base images, multi-stage builds, native tools, or existing Dockerfiles |
| [`prebuilt-image`](/packaging/containers/prebuilt-image) | Image already pushed to a registry |

Choose `dockerfile` when you need full control over the image (and are ready to own base-image updates and patching).

## Basic example

`buildContextPath` (relative to your Stacktape config file) is the only required property. `dockerfilePath` defaults to `Dockerfile` inside `buildContextPath`.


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

  return {
    resources: {
      api
    }
  };
});
```


A matching Dockerfile:

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
CMD ["node", "src/server.js"]
```

## Build context and Dockerfile path

Docker resolves `COPY` and `ADD` paths relative to `buildContextPath` and cannot copy files outside it. Point `dockerfilePath` (relative to `buildContextPath`) to a custom filename or subdirectory when needed:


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

  return {
    resources: {
      api
    }
  };
});
```


Keep `buildContextPath` narrow (in monorepos, point to the service directory unless you need shared workspace files) and add a `.dockerignore` file to exclude local artifacts:

```
# .dockerignore
node_modules
.git
dist
*.md
```

## Build arguments

Pass build-time `ARG` values via `buildArgs` (`argName` and `value`). Copy an `ARG` into `ENV` in the Dockerfile if the container also needs it at runtime:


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

  return {
    resources: {
      api
    }
  };
});
```


Declare matching `ARG` instructions (with defaults so standalone `docker build` works too):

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


> **Warning:** Keep secrets out of `buildArgs`. [Docker build arguments](https://docs.docker.com/build/building/variables/) can appear in image history or metadata. For ECS and Batch, put runtime credentials in the container's [`secrets`](/configuration/secrets#native-secret-injection-for-containers) list.


## Overriding CMD and ENTRYPOINT

Override container startup instructions without rebuilding the image:

- **ECS services:** support both `command` (overrides `CMD`) and `entryPoint` (overrides `ENTRYPOINT`).
- **Batch jobs (`DockerfileBjImagePackaging`):** support `command` only.
- **AgentCore runtimes:** use the image's own startup instructions.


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

  return {
    resources: {
      api
    }
  };
});
```


## Multi-stage builds and layer caching

Order instructions from least-frequently changed to most-frequently changed so Docker reuses the dependency layer on code-only edits:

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

If the source is copied before `npm ci`, every edit installs the dependencies again:


For smaller production images, use a multi-stage build (run `npm prune --omit=dev` in the builder stage if you want to strip dev dependencies before copying `node_modules`):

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

Locally, Stacktape uses Docker's local build cache. In CI deployments to an existing stack, Stacktape also caches layers in the stack's ECR repository (pass `--no-remote-cache` to disable it).

Quick hardening checklist: use Alpine or distroless bases, pin base images by digest when builds must be reproducible, combine installs and cache cleanup in one `RUN`, and run as a non-root user:

```dockerfile
RUN addgroup -S app && adduser -S app -G app
USER app
```

## Batch jobs and multi-container workloads

Batch jobs use `DockerfilePackaging` inside `container.packaging` (without `entryPoint`):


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

  return {
    resources: {
      outputBucket,
      processor
    }
  };
});
```


In a [multi-container workload](/resources/compute/multi-container-workload), each container defines its own packaging and can mix `dockerfile` with [`prebuilt-image`](/packaging/containers/prebuilt-image) or other types:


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

  return {
    resources: {
      workload
    }
  };
});
```


## FAQ

### What base images can I use?

Any image your local or CI Docker daemon can pull (official images, distroless, or private bases your Docker daemon is logged into). To pull a prebuilt image from a non-ECR private registry at runtime on ECS, use [`prebuilt-image`](/packaging/containers/prebuilt-image) with `repositoryCredentialsSecretArn`.

### How do I pass runtime secrets to the container?

For ECS services and Batch jobs, reference `$Secret(...)` or `$SsmParam(...)` in the container's [`secrets`](/configuration/secrets#native-secret-injection-for-containers) list. AWS injects the value at startup without baking it into the image or task definition.

### How do I debug a failing Docker build?

Check the failing step in the deploy output and reproduce locally with `docker build` using the same context and Dockerfile path. Most failures come from a `COPY` path outside `buildContextPath` or excluded by `.dockerignore`.

## API reference

The reference below covers `DockerfileCwImagePackagingProps` (container workloads). `DockerfileBjImagePackagingProps` (batch jobs) shares the same properties except `entryPoint`.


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
