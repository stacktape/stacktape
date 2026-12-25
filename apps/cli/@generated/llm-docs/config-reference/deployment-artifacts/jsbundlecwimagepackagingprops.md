# JsBundleCwImagePackagingProps API Reference

Bundles a JavaScript or TypeScript entry file and builds a container image from it.

## TypeScript definition

```typescript
type JsBundleCwImagePackagingProps = {
  /** Path to your app's entry point, relative to the Stacktape config file. */
  entryfilePath: string;
  /** Whether a Lambda function bundles the AWS SDK or uses the copy the Lambda runtime provides. */
  bundleAwsSdk?: boolean;
  /** A list of commands to be executed during the `docker build` process. */
  customDockerBuildCommands?: Array<string>;
  /** A list of dependencies to exclude from the main bundle. */
  dependenciesToExcludeFromBundle?: Array<string>;
  /** A list of dependencies to exclude from the deployment package. */
  dependenciesToExcludeFromDeploymentPackage?: Array<string>;
  /** Skip generating source maps. */
  disableSourceMaps?: boolean;
  /** Emit TypeScript decorator metadata. Required by NestJS, TypeORM, and similar frameworks.

Source maps are disabled for this artifact because the decorator transform and bundler cannot yet compose their
mappings accurately. Emitting a map would give production stack traces incorrect line numbers. */
  emitTsDecoratorMetadata?: boolean;
  /** A list of dependencies to exclude from the deployment package. */
  excludeDependencies?: Array<string>;
  /** A glob pattern of files to explicitly exclude from the deployment package. */
  excludeFiles?: Array<string>;
  /** A glob pattern of files to explicitly include in the deployment package. */
  includeFiles?: Array<string>;
  /** Minify the bundled code. Local names are kept, so stack traces stay readable. */
  minify?: boolean;
  /** Also shorten local variable and function names when minifying. */
  minifyIdentifiers?: boolean;
  /** The major version of Node.js the buildpack uses to create the artifact. For Lambda packaging, keep the function's `runtime` aligned with this value. */
  nodeVersion?: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26;
  /** Output module format: `cjs` (CommonJS) or `esm` (ES Modules, enables top-level `await`). */
  outputModuleFormat?: "cjs" | "esm";
  /** Also save complete source maps to a local directory. */
  outputSourceMapsTo?: string;
  /** Use glibc instead of musl (Alpine default). Enable if native dependencies require glibc. */
  requiresGlibcBinaries?: boolean;
  /** The JavaScript runtime the container runs the bundle with: `node` (default), `bun` or `deno`. */
  runtime?: "bun" | "deno" | "node";
  /** The path to the `tsconfig.json` file. */
  tsConfigPath?: string;
};
```

## Property: `entryfilePath`

- Required: yes
- Type: `string`

Path to your app's entry point, relative to the Stacktape config file.

The file and everything it imports are bundled into a single file. Dependencies with native binaries are
installed separately into the artifact.

## Property: `bundleAwsSdk`

- Required: no
- Type: `boolean`

Whether a Lambda function bundles the AWS SDK or uses the copy the Lambda runtime provides.

By default, a function bundles the `@aws-sdk/client-*` and `@aws-sdk/lib-*` packages installed in your
`node_modules`. It starts faster than with the runtime's copy and runs the SDK version you develop and test with.
If the function imports one of these packages that your project doesn't have installed, or you exclude one from
the bundle, all of them come from the runtime, because the Node.js 18+ Lambda runtimes ship the AWS SDK v3.

AWS doesn't update a bundled SDK: update the packages in your project and deploy again.

`false`: always use the runtime's copy. The deployment package is smaller, and AWS updates the SDK for you. Set
this if you use OpenTelemetry's own AWS SDK plugin (`@opentelemetry/instrumentation-aws-sdk`). With a bundled
SDK, it stops recording AWS calls without any error.
`true`: always bundle the SDK. Packaging fails if a package isn't installed.

Container workloads have no runtime-provided SDK and always bundle it.

## Property: `customDockerBuildCommands`

- Required: no
- Type: `Array<string>`

A list of commands to be executed during the `docker build` process.

These commands are executed using the `RUN` directive in the Dockerfile.
This is useful for installing additional system dependencies in your container.

## Property: `dependenciesToExcludeFromBundle`

- Required: no
- Type: `Array<string>`

A list of dependencies to exclude from the main bundle.

These dependencies will be treated as "external" and will not be bundled directly into your application's code.
Instead, they will be installed separately in the deployment package.
Use `*` to exclude all dependencies from the bundle.

## Property: `dependenciesToExcludeFromDeploymentPackage`

- Required: no
- Type: `Array<string>`

A list of dependencies to exclude from the deployment package.

This only applies to dependencies that are not statically bundled.
To exclude a dependency from the static bundle, use `dependenciesToExcludeFromBundle`.
Use `*` to exclude all non-bundled dependencies.

## Property: `disableSourceMaps`

- Required: no
- Type: `boolean`

Skip generating source maps.

Without source maps, error locations in the Stacktape Console and in your logs point into the bundled code
instead of your source files.

## Property: `emitTsDecoratorMetadata`

- Required: no
- Type: `boolean`

Emit TypeScript decorator metadata. Required by NestJS, TypeORM, and similar frameworks.

Source maps are disabled for this artifact because the decorator transform and bundler cannot yet compose their
mappings accurately. Emitting a map would give production stack traces incorrect line numbers.

## Property: `excludeDependencies`

- Required: no
- Type: `Array<string>`

A list of dependencies to exclude from the deployment package.

## Property: `excludeFiles`

- Required: no
- Type: `Array<string>`

A glob pattern of files to explicitly exclude from the deployment package.

## Property: `includeFiles`

- Required: no
- Type: `Array<string>`

A glob pattern of files to explicitly include in the deployment package.

The path is relative to your Stacktape configuration file.

## Property: `minify`

- Required: no
- Type: `boolean`
- Default: `true`

Minify the bundled code. Local names are kept, so stack traces stay readable.

Whitespace is removed and syntax is shortened. Local variable and function names are kept, so stack traces and
error messages read as your source does. Shortening the names as well is a separate opt-in, `minifyIdentifiers`.
Set `minify: false` to deploy the bundle as written.

## Property: `minifyIdentifiers`

- Required: no
- Type: `boolean`
- Default: `false`

Also shorten local variable and function names when minifying.

Produces a slightly smaller bundle, but local names disappear from stack traces and from error messages
(`TypeError: Ln is not a function`), and the short names change with every build. Stacktape Console groups
runtime errors by message and function name, so the same error would open a new issue after each deployment.
Has no effect when `minify` is `false`.

## Property: `nodeVersion`

- Required: no
- Type: `number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`

The major version of Node.js the buildpack uses to create the artifact. For Lambda packaging, keep the function's `runtime` aligned with this value.

When omitted, image buildpacks use Node.js 24. Lambda buildpacks use the function's `runtime`, falling back to
Node.js 24 when neither setting is present. An explicit `nodeVersion` takes precedence over both.

## Property: `outputModuleFormat`

- Required: no
- Type: `string: "cjs" | "esm"`

Output module format: `cjs` (CommonJS) or `esm` (ES Modules, enables top-level `await`).

**Note:** Some npm packages don't support ESM. ESM may also produce less readable stack traces.

When omitted, Node.js 23 and earlier use CommonJS output, while Node.js 24 and later use ESM output.
The default is selected by the packaging runtime after resolving `nodeVersion`.

## Property: `outputSourceMapsTo`

- Required: no
- Type: `string`

Also save complete source maps to a local directory.

Useful for uploading to external error tracking (Sentry, Datadog, etc.). The saved maps include your original
source code (`sourcesContent`); the maps Stacktape deploys never do. A Lambda function's maps still go to the
stack's deployment bucket for the Stacktape Console. A container image ships without maps, so its logged stack
traces point into the bundled code.

## Property: `requiresGlibcBinaries`

- Required: no
- Type: `boolean`

Use glibc instead of musl (Alpine default). Enable if native dependencies require glibc.

Results in a larger image. Common packages needing this: `sharp`, `canvas`, `bcrypt`, `puppeteer`.

## Property: `runtime`

- Required: no
- Type: `string: "bun" | "deno" | "node"`

The JavaScript runtime the container runs the bundle with: `node` (default), `bun` or `deno`.

With `bun`, the bundle targets Bun and runs on the official `oven/bun:1` image; with `deno`, the bundle runs on
the pinned `denoland/deno` 2.9 image. Dependencies that cannot be bundled are installed with the same runtime's package manager.
`nodeVersion` applies only to `node`.

## Property: `tsConfigPath`

- Required: no
- Type: `string`

The path to the `tsconfig.json` file.

This is primarily used to resolve path aliases during the build process.
