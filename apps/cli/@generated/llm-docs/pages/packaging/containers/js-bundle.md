# JS Bundle for Containers

`js-bundle` packaging (`JsBundleImagePackaging`) builds a container image directly from a JavaScript or TypeScript entry file with no Dockerfile. Stacktape bundles the entry file and its imports into one file, installs only dependencies that cannot be bundled, and uploads the image to a managed ECR repository.

Applies to [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), [multi-container workloads](/resources/compute/multi-container-workload), [batch jobs](/resources/compute/batch-job), and [AgentCore runtimes](/resources/ai/agentcore-runtime).


## When to use

- **Use `js-bundle`** for single-entry Node.js, Bun, or Deno services (Express, Hono, Fastify, NestJS, workers).
- **Use [`buildpack`](/packaging/containers/buildpack)** for frameworks with their own build output (Next.js, Nuxt, Remix) or non-JS languages (Python, Go, Rust, Java, PHP, Ruby, .NET).
- **Use [`dockerfile`](/packaging/containers/dockerfile)** for custom base images, multi-stage builds, or custom entrypoints.
- **Use [`prebuilt-image`](/packaging/containers/prebuilt-image)** when the image already exists in a registry.

## Basic example

`entryfilePath` (relative to your Stacktape config file) is the only required property:


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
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


Example (YAML):

```yaml
resources:
  api:
    type: web-service
    properties:
      # stp-focus
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./src/server.ts
      # stp-end-focus
      resources:
        cpu: 0.25
        memory: 512
```


`cpu` and `memory` belong to the compute resource, not packaging. See [web service](/resources/compute/web-service) for valid values.

## What goes into the image

1. Stacktape bundles `entryfilePath` and its imports into one minified file with source maps.
2. Packages with native binaries (or listed in `dependenciesToExcludeFromBundle`) are installed inside Docker.
3. The bundle and external packages are placed in a minimal runtime image (Node.js on Alpine by default) and pushed to a managed ECR repository. Unchanged inputs reuse the cached image.

Minimal-image details:

- **Init process:** ECS and AWS Batch provide PID 1 (`initProcessEnabled`); AgentCore images include `tini`.
- **`curl`:** Installed only when the container's `internalHealthCheck` calls `curl` (BusyBox `wget` is always present on Alpine).
- **OpenSSL and Prisma:** Alpine includes OpenSSL 3 libraries (plus the `openssl` CLI when Prisma is detected); glibc images (`requiresGlibcBinaries: true`) include `openssl`. Prisma's client is bundled and only the target query engine is kept: for Prisma 5/6, add `linux-musl-openssl-3.0.x` (Alpine), `debian-openssl-3.0.x` (glibc/Bun/Deno), or the `arm64` variant to `binaryTargets` in `schema.prisma` (Prisma 7 needs no engine).

## Bundling options


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts',
      nodeVersion: 22,
      outputModuleFormat: 'esm',
      emitTsDecoratorMetadata: true,
      dependenciesToExcludeFromBundle: ['dd-trace']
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


| Option | Behavior |
|---|---|
| `nodeVersion` | Node.js major version (`16`–`26`, default `24`). Does not select the Bun or Deno image. |
| `outputModuleFormat` | `'esm'` or `'cjs'`. Defaults to `'esm'` on Node.js 24+ and `'cjs'` on earlier versions. |
| `tsConfigPath` | `tsconfig.json` used to resolve TypeScript path aliases (such as `@/lib/db`). |
| `emitTsDecoratorMetadata` | Enables decorator metadata for NestJS / TypeORM (`reflect-metadata`). Disables source maps. |
| `dependenciesToExcludeFromBundle` | Installs listed packages in `node_modules` instead of bundling (use for APM agents like `dd-trace`, dynamic-import ORMs, or `__dirname` readers; native packages and Prisma work without it). `['*']` excludes all dependencies. |
| `dependenciesToExcludeFromDeploymentPackage` | Drops listed non-bundled packages from the image (`['*']` drops all). |
| `disableSourceMaps` / `outputSourceMapsTo` | Source maps are enabled by default. `disableSourceMaps: true` omits them; `outputSourceMapsTo` writes them to a local directory for Sentry/external tools (CloudWatch stack traces then stay unmapped). |
| `minify` / `minifyIdentifiers` | Minifies whitespace/syntax by default while preserving function names. Setting `minifyIdentifiers: true` renames identifiers every build and breaks Console error grouping across deploys. |

### Bun and Deno

Set `runtime` to `'bun'` or `'deno'` (default `'node'`):

- **`bun`:** Installs non-bundled dependencies on `oven/bun:1` with `bun add` and runs on `oven/bun:1-slim` (`bun index.js`).
- **`deno`:** Runs on `denoland/deno:debian-2.9.7` (`deno run --allow-all index.js`) and installs non-bundled packages with `deno add npm:`.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts',
      runtime: 'bun'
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


## Image customization and files

### Using glibc instead of Alpine musl

If native packages (`sharp`, `canvas`, `bcrypt`, `puppeteer`) fail with `GLIBC_X.XX not found` or `Error loading shared library`, switch to the Debian glibc image:


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const imageService = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/processor.ts',
      requiresGlibcBinaries: true
    }),
    resources: {
      cpu: 0.5,
      memory: 1024
    }
  });

  return {
    resources: {
      imageService
    }
  };
});
```


### Custom Docker build commands

Run extra `RUN` instructions during the image build (use `apk add` on Alpine, or `apt-get` with `requiresGlibcBinaries: true`, `bun`, or `deno`):


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts',
      customDockerBuildCommands: ['apk add --no-cache ffmpeg', 'apk add --no-cache imagemagick']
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


### File inclusion and exclusion

Use `includeFiles` (files read at runtime via `fs`), `excludeFiles` (tests/dev files), and `excludeDependencies` (packages unused at runtime), with globs relative to your config file:


Example (TypeScript):

```typescript
import { defineConfig, WorkerService, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/worker.ts',
      includeFiles: ['./config/**', './templates/**'],
      excludeFiles: ['./tests/**', './**/*.test.ts'],
      excludeDependencies: ['jest', '@types/jest']
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    }
  });

  return {
    resources: {
      worker
    }
  };
});
```


## Comparison with other container packaging types

| | `js-bundle` | [`buildpack`](/packaging/containers/buildpack) | [`dockerfile`](/packaging/containers/dockerfile) | [`prebuilt-image`](/packaging/containers/prebuilt-image) |
|---|---|---|---|---|
| Languages | JavaScript, TypeScript | Node.js, Python, Go, Rust, Java, PHP, Ruby, .NET, and more | Any | Any |
| Dockerfile needed | No | No | Yes | No |
| Input | Entry file | Project directory | Dockerfile + context | Image reference |
| Start command | Generated from bundle | Detected or `startCommand` | `command`, `entryPoint` | `command`, `entryPoint` |
| Base image | Alpine (or Debian glibc/Bun/Deno) | Debian | Your choice | Your choice |

## FAQ

### Where are built images stored, and what does it cost?

Stacktape uploads images to a managed Amazon ECR repository automatically. ECR bills for image storage and data transfer out, so keeping the default Alpine image and trimming unused files with `excludeFiles` keeps costs low.

### Can I set a custom start command?

No. The container always runs the bundled entry file. Use [`buildpack`](/packaging/containers/buildpack) (`startCommand`) or [`dockerfile`](/packaging/containers/dockerfile) (`command` / `entryPoint`) if you need a custom start command.

## API reference


### Definition: `JsBundleCwImagePackagingProps`

Bundles a JavaScript or TypeScript entry file and builds a container image from it.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `JsBundleCwImagePackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `entryfilePath` | yes | `string` | - |
| `bundleAwsSdk` | no | `boolean` | `false` |
| `customDockerBuildCommands` | no | `Array<string>` | - |
| `dependenciesToExcludeFromBundle` | no | `Array<string>` | - |
| `dependenciesToExcludeFromDeploymentPackage` | no | `Array<string>` | - |
| `disableSourceMaps` | no | `boolean` | - |
| `emitTsDecoratorMetadata` | no | `boolean` | - |
| `excludeDependencies` | no | `Array<string>` | - |
| `excludeFiles` | no | `Array<string>` | - |
| `includeFiles` | no | `Array<string>` | - |
| `minify` | no | `boolean` | `true` |
| `minifyIdentifiers` | no | `boolean` | `false` |
| `nodeVersion` | no | `number: 16 \| 17 \| 18 \| 19 \| 20 \| 21 \| 22 \| 23 \| 24 \| 25 \| 26` | - |
| `outputModuleFormat` | no | `string: "cjs" \| "esm"` | - |
| `outputSourceMapsTo` | no | `string` | - |
| `requiresGlibcBinaries` | no | `boolean` | - |
| `runtime` | no | `string: "bun" \| "deno" \| "node"` | - |
| `tsConfigPath` | no | `string` | - |
