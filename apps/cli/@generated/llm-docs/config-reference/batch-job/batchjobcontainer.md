# BatchJobContainer API Reference

Resource type: `batch-job`

## TypeScript definition

```typescript
import type { BuildpackBjImagePackaging, DockerfileBjImagePackaging, EnvironmentVar, JsBundleBjImagePackaging, PrebuiltBjImagePackaging, SecretEnvironmentVar } from 'stacktape';

type BatchJobContainer = {
  /** How to build or specify the container image for this job. */
  packaging: BatchJobContainerPackaging;
  /** Environment variables injected into the container at runtime. */
  environment?: Array<EnvironmentVar>;
  /** Sensitive environment variables fetched by AWS Batch instead of stored in the job definition.

Each `valueFrom` must be an exact `$SsmParam(...)` or `$Secret(...)` directive. */
  secrets?: Array<SecretEnvironmentVar>;
};

/** Union choices used by the properties above. */
type BatchJobContainerPackaging =
  | JsBundleBjImagePackaging
  | PrebuiltBjImagePackaging
  | DockerfileBjImagePackaging
  | BuildpackBjImagePackaging;
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | prebuilt-image | dockerfile | buildpack`

How to build or specify the container image for this job.

Choices:
- `js-bundle` (`JsBundleBjImagePackaging`) — Builds a container image from a bundled JavaScript or TypeScript entry file.. Properties: `requiresGlibcBinaries?: boolean`, `customDockerBuildCommands?: Array<string>`, `runtime?: string: "bun" | "deno" | "node"`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `prebuilt-image` (`PrebuiltBjImagePackaging`). Properties: `image: string`, `command?: Array<string>`.
- `dockerfile` (`DockerfileBjImagePackaging`). Properties: `dockerfilePath?: string`, `buildContextPath: string`, `buildArgs?: Array<DockerBuildArg>`, `command?: Array<string>`.
- `buildpack` (`BuildpackBjImagePackaging`) — Builds a container image from a project directory without a Dockerfile.. Properties: `sourceDirectoryPath?: string`, `startCommand?: string`, `buildCommand?: string`, `installCommand?: string`, `packages?: unknown`, `aptPackages?: Array<string>`, `buildEnvironment?: Array<EnvironmentVar>`, `railpackConfig?: unknown`.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables injected into the container at runtime.

Use `$ResourceParam()` or `$Secret()` to inject database URLs, API keys, etc.

## Property: `secrets`

- Required: no
- Type: `Array<SecretEnvironmentVar>`

Sensitive environment variables fetched by AWS Batch instead of stored in the job definition.

Each `valueFrom` must be an exact `$SsmParam(...)` or `$Secret(...)` directive.
