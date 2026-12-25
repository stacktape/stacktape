import type { EnvironmentVar } from './shared';

export interface DockerBuildArg {
  /**
   * #### Argument name
   */
  argName: string;
  /**
   * #### Argument value
   */
  value: string;
}


/**
 * #### Bundles a JavaScript or TypeScript entry file with Stacktape's bundler.
 *
 * ---
 *
 * The entry file and everything it imports become one file. Dependencies that cannot be bundled (native add-ons,
 * packages excluded with `dependenciesToExcludeFromBundle`) are installed separately. Artifacts are cached by a
 * checksum of their inputs, so unchanged code is not built again.
 */
export interface JsBundleSharedProps {
  /**
   * #### Path to your app's entry point, relative to the Stacktape config file.
   *
   * ---
   *
   * The file and everything it imports are bundled into a single file. Dependencies with native binaries are
   * installed separately into the artifact.
   */
  entryfilePath: string;
  /**
   * #### A glob pattern of files to explicitly include in the deployment package.
   *
   * ---
   *
   * The path is relative to your Stacktape configuration file.
   */
  includeFiles?: string[];
  /**
   * #### A glob pattern of files to explicitly exclude from the deployment package.
   */
  excludeFiles?: string[];
  /**
   * #### A list of dependencies to exclude from the deployment package.
   */
  excludeDependencies?: string[];
  /**
   * #### The path to the `tsconfig.json` file.
   *
   * ---
   *
   * This is primarily used to resolve path aliases during the build process.
   */
  tsConfigPath?: string;
  /**
   * #### Emit TypeScript decorator metadata. Required by NestJS, TypeORM, and similar frameworks.
   *
   * Source maps are disabled for this artifact because the decorator transform and bundler cannot yet compose their
   * mappings accurately. Emitting a map would give production stack traces incorrect line numbers.
   */
  emitTsDecoratorMetadata?: boolean;
  /**
   * #### A list of dependencies to exclude from the main bundle.
   *
   * ---
   *
   * These dependencies will be treated as "external" and will not be bundled directly into your application's code.
   * Instead, they will be installed separately in the deployment package.
   * Use `*` to exclude all dependencies from the bundle.
   */
  dependenciesToExcludeFromBundle?: string[];
  /**
   * #### A list of dependencies to exclude from the deployment package.
   *
   * ---
   *
   * This only applies to dependencies that are not statically bundled.
   * To exclude a dependency from the static bundle, use `dependenciesToExcludeFromBundle`.
   * Use `*` to exclude all non-bundled dependencies.
   */
  dependenciesToExcludeFromDeploymentPackage?: string[];
  /**
   * #### Output module format: `cjs` (CommonJS) or `esm` (ES Modules, enables top-level `await`).
   *
   * ---
   *
   * **Note:** Some npm packages don't support ESM. ESM may also produce less readable stack traces.
   *
   * When omitted, Node.js 23 and earlier use CommonJS output, while Node.js 24 and later use ESM output.
   * The default is selected by the packaging runtime after resolving `nodeVersion`.
   */
  outputModuleFormat?: 'cjs' | 'esm';
  /**
   * #### The major version of Node.js the buildpack uses to create the artifact. For Lambda packaging, keep the function's `runtime` aligned with this value.
   *
  *
  * ---
   *
   * When omitted, image buildpacks use Node.js 24. Lambda buildpacks use the function's `runtime`, falling back to
   * Node.js 24 when neither setting is present. An explicit `nodeVersion` takes precedence over both.
   */
  nodeVersion?: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26;
  /**
   * #### Skip generating source maps.
   *
   * ---
   *
   * Without source maps, error locations in the Stacktape Console and in your logs point into the bundled code
   * instead of your source files.
   */
  disableSourceMaps?: boolean;
  /**
   * #### Also save complete source maps to a local directory.
   *
   * ---
   *
   * Useful for uploading to external error tracking (Sentry, Datadog, etc.). The saved maps include your original
   * source code (`sourcesContent`); the maps Stacktape deploys never do. A Lambda function's maps still go to the
   * stack's deployment bucket for the Stacktape Console. A container image ships without maps, so its logged stack
   * traces point into the bundled code.
   */
  outputSourceMapsTo?: string;
  /**
   * #### Minify the bundled code. Local names are kept, so stack traces stay readable.
   *
   * ---
   *
   * Whitespace is removed and syntax is shortened. Local variable and function names are kept, so stack traces and
   * error messages read as your source does. Shortening the names as well is a separate opt-in, `minifyIdentifiers`.
   * Set `minify: false` to deploy the bundle as written.
   *
   * @default true
   */
  minify?: boolean;
  /**
   * #### Also shorten local variable and function names when minifying.
   *
   * ---
   *
   * Produces a slightly smaller bundle, but local names disappear from stack traces and from error messages
   * (`TypeError: Ln is not a function`), and the short names change with every build. Stacktape Console groups
   * runtime errors by message and function name, so the same error would open a new issue after each deployment.
   * Has no effect when `minify` is `false`.
   *
   * @default false
   */
  minifyIdentifiers?: boolean;
  /**
   * #### Whether a Lambda function bundles the AWS SDK or uses the copy the Lambda runtime provides.
   *
   * ---
   *
   * By default, a function bundles the `@aws-sdk/client-*` and `@aws-sdk/lib-*` packages installed in your
   * `node_modules`. It starts faster than with the runtime's copy and runs the SDK version you develop and test with.
   * If the function imports one of these packages that your project doesn't have installed, or you exclude one from
   * the bundle, all of them come from the runtime, because the Node.js 18+ Lambda runtimes ship the AWS SDK v3.
   *
   * AWS doesn't update a bundled SDK: update the packages in your project and deploy again.
   *
   * - `false`: always use the runtime's copy. The deployment package is smaller, and AWS updates the SDK for you. Set
   *   this if you use OpenTelemetry's own AWS SDK plugin (`@opentelemetry/instrumentation-aws-sdk`). With a bundled
   *   SDK, it stops recording AWS calls without any error.
   * - `true`: always bundle the SDK. Packaging fails if a package isn't installed.
   *
   * Container workloads have no runtime-provided SDK and always bundle it.
   */
  bundleAwsSdk?: boolean;
}


export interface JsBundleLambdaPackagingProps extends JsBundleSharedProps {
  /**
   * #### The name of the handler function to be executed when the Lambda is invoked.
   *
   * ---
   *
   * For example, if your entry file declares `export async function processOrder(event)`, use the export name
   * `processOrder` as the handler.
   */
  handlerFunction?: string;
  /**
   * #### Keep source maps inside the deployment package.
   *
   * ---
   *
   * By default, Stacktape stores a function's source maps in the stack's deployment bucket, outside the package. The
   * Stacktape Console uses them to show each error at the original file, line and function, while stack traces in
   * CloudWatch logs point into the bundled code. Set this to `true` to ship the maps in the package and turn on
   * Node.js `--enable-source-maps`, so logged stack traces are mapped too. The package gets larger, and Node.js reads
   * the maps on every cold start.
   *
   * @default false
   */
  keepSourceMapsInPackage?: boolean;
}


/**
 * #### Bundles a JavaScript or TypeScript Lambda function with Stacktape's bundler.
 *
 * ---
 *
 * The entry file is bundled into a single file. Its source maps are stored in the stack's deployment bucket, outside
 * the package. Shared code of several functions can become a Lambda layer automatically.
 */
export interface JsBundleLambdaPackaging {
  type: 'js-bundle';
  properties: JsBundleLambdaPackagingProps;
}


/**
 * #### Bundles a JavaScript or TypeScript entry file and builds a container image from it.
 */
export interface JsBundleBjImagePackagingProps extends JsBundleSharedProps {
  /**
   * #### Use glibc instead of musl (Alpine default). Enable if native dependencies require glibc.
   *
   * ---
   *
   * Results in a larger image. Common packages needing this: `sharp`, `canvas`, `bcrypt`, `puppeteer`.
   */
  requiresGlibcBinaries?: boolean;
  /**
   * #### A list of commands to be executed during the `docker build` process.
   *
   * ---
   *
   * These commands are executed using the `RUN` directive in the Dockerfile.
   * This is useful for installing additional system dependencies in your container.
   */
  customDockerBuildCommands?: string[];
  /**
   * #### The JavaScript runtime the container runs the bundle with: `node` (default), `bun` or `deno`.
   *
   * ---
   *
   * With `bun`, the bundle targets Bun and runs on the official `oven/bun:1` image; with `deno`, the bundle runs on
   * the pinned `denoland/deno` 2.9 image. Dependencies that cannot be bundled are installed with the same runtime's package manager.
   * `nodeVersion` applies only to `node`.
   */
  runtime?: JsBundleImageRuntime;
}

export type JsBundleImageRuntime = 'node' | 'bun' | 'deno';


/**
 * #### Bundles a JavaScript or TypeScript entry file and builds a container image from it.
 */
export interface JsBundleCwImagePackagingProps extends JsBundleBjImagePackagingProps {}


/**
 * #### Builds a container image from a bundled JavaScript or TypeScript entry file.
 *
 * ---
 *
 * The entry file is bundled into a single file with source maps. Only dependencies that cannot be bundled are installed
 * in the image. The resulting image is uploaded to a managed ECR repository.
 */
export interface JsBundleBjImagePackaging {
  type: 'js-bundle';
  properties: JsBundleBjImagePackagingProps;
}


/**
 * #### Builds a container image from a bundled JavaScript or TypeScript entry file.
 *
 * ---
 *
 * The entry file is bundled into a single file with source maps. Only dependencies that cannot be bundled are installed
 * in the image. The resulting image is uploaded to a managed ECR repository.
 */
export interface JsBundleCwImagePackaging {
  type: 'js-bundle';
  properties: JsBundleCwImagePackagingProps;
}


/**
 * #### Python options of the Lambda buildpack.
 *
 * ---
 *
 * Applies when `entryfilePath` is a `.py` file. The Python version comes from the function's `runtime`.
 */
export interface PythonBuildpackConfig {
  /**
   * #### The path to your project's dependency file.
   *
   * ---
   *
   * This can be a `requirements.txt`, `Pipfile`, `pyproject.toml`, or `uv.lock` file. When both
   * `pyproject.toml` and `uv.lock` exist, Stacktape uses the lock file by default.
   */
  packageManagerFile?: string;
  /**
   * #### Optional dependency extras to include from `pyproject.toml`.
   *
   * ---
   *
   * Each value is passed to `uv pip compile` as `--extra <name>`.
   */
  uvOptionalDependencies?: string[];
  /**
   * #### Dependency groups to include from `pyproject.toml`.
   *
   * ---
   *
   * Each value is passed to `uv pip compile` as `--group <name>`.
   */
  uvWithGroups?: string[];
  /**
   * #### Dependency groups to exclude from `pyproject.toml`.
   *
   * ---
   *
   * Each value is passed to `uv pip compile` as `--no-group <name>`.
   */
  uvWithoutGroups?: string[];
  /**
   * #### Only include these dependency groups from `pyproject.toml`.
   *
   * ---
   *
   * Each value is passed to `uv pip compile` as `--only-group <name>`.
   * This omits the project dependencies and default groups, matching `uv` behavior.
   */
  uvOnlyGroups?: string[];
}


export type SupportedPythonVersion = 2.7 | 3.6 | 3.7 | 3.8 | 3.9 | '3.10' | 3.11 | 3.12 | 3.13 | 3.14;


/**
 * #### Java options of the Lambda buildpack.
 *
 * ---
 *
 * Applies when `entryfilePath` is a `.java` file. The Java version comes from the function's `runtime`.
 */
export interface JavaBuildpackConfig {
  /**
   * #### Specifies whether to use Maven instead of Gradle.
   *
   * ---
   *
   * By default, Stacktape uses Maven when the project's nearest build file is a `pom.xml`, and Gradle otherwise.
   */
  useMaven?: boolean;
  /**
   * #### The path to your project's build file (`pom.xml` for Maven or `build.gradle` for Gradle).
   */
  packageManagerFile?: string;
}


export type SupportedJavaVersion = 8 | 11 | 17 | 19 | 21 | 25;


export type SupportedRubyVersion = 3.2 | 3.3 | 3.4 | 4;


/**
 * #### .NET options of the Lambda buildpack.
 *
 * ---
 *
 * Applies when `entryfilePath` is a `.cs` file. The .NET version comes from the function's `runtime`.
 */
export interface DotnetBuildpackConfig {
  /**
   * #### The path to your .NET project file (.csproj).
   */
  projectFile?: string;
}


export type SupportedDotnetVersion = 6 | 7 | 8 | 10;


/**
 * #### Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.
 *
 * ---
 *
 * The language is chosen from the entry file's extension and the toolchain version from the function's `runtime`.
 * Dependencies are installed and the code is compiled in Docker, then zipped into the deployment package.
 */
export interface BuildpackLambdaPackagingProps {
  /**
   * #### Path to your app's entry point, relative to the Stacktape config file.
   *
   * ---
   *
   * The file extension selects the language: `.py`, `.java`, `.go`, `.rb`, `.cs` or `.rs`. Dependencies are
   * installed from the nearest dependency file (`pyproject.toml`, `requirements.txt`, `pom.xml`, `build.gradle`,
   * `go.mod`, `Gemfile`, `*.csproj`, `Cargo.toml`) and the build runs in Docker on the Lambda build image of the
   * function's `runtime`.
   */
  entryfilePath: string;
  /**
   * #### The name of the handler function to be executed when the Lambda is invoked.
   */
  handlerFunction?: string;
  /**
   * #### A glob pattern of files to explicitly include in the deployment package.
   *
   * ---
   *
   * The path is relative to your Stacktape configuration file.
   */
  includeFiles?: string[];
  /**
   * #### A glob pattern of files to explicitly exclude from the deployment package.
   */
  excludeFiles?: string[];
  /**
   * #### Python options. Applies when `entryfilePath` is a `.py` file.
   */
  python?: PythonBuildpackConfig;
  /**
   * #### Java options. Applies when `entryfilePath` is a `.java` file.
   */
  java?: JavaBuildpackConfig;
  /**
   * #### .NET options. Applies when `entryfilePath` is a `.cs` file.
   */
  dotnet?: DotnetBuildpackConfig;
}


/**
 * #### Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.
 *
 * ---
 *
 * The language is chosen from the entry file's extension and the toolchain version from the function's `runtime`.
 * Dependencies are installed and the code is compiled in Docker, then zipped into the deployment package.
 */
export interface BuildpackLambdaPackaging {
  type: 'buildpack';
  properties: BuildpackLambdaPackagingProps;
}


export interface CustomArtifactLambdaPackagingProps {
  /**
   * #### The path to a pre-built deployment package.
   *
   * ---
   *
   * If the path points to a directory or a non-zip file, Stacktape will automatically zip it for you.
   */
  packagePath: string;
  /**
   * #### The handler function to be executed when the Lambda is invoked.
   *
   * ---
   *
   * Required, like `runtime` on the Lambda resource.
   *
   * The syntax is `{{filepath}}:{{functionName}}`, with the file's path inside the artifact: `handlers/process.js:main`
   * invokes `main` from `handlers/process.js`. Java and .NET handlers use Lambda's own format and are used as written:
   * `com.example.Handler::handleRequest` or `Assembly::Namespace.Class::Method`.
   *
   * Example: `index.js:default`
   */
  handler: string;
}


/**
 * #### Uses a pre-built artifact for Lambda deployment.
 *
 * ---
 *
 * With `custom-artifact`, you provide a path to your own pre-built deployment package.
 * If the specified path is a directory or an unzipped file, Stacktape will automatically zip it.
 *
 * This is useful when you have custom build processes or need full control over the packaging.
 */
export interface CustomArtifactLambdaPackaging {
  type: 'custom-artifact';
  properties: CustomArtifactLambdaPackagingProps;
}


/**
 * #### Configures a pre-built container image.
 */
export interface PrebuiltImageBjPackagingProps {
  /**
   * #### The name or URL of the container image.
   */
  image: string; // image name or url
  /**
   * #### A command to be executed when the container starts.
   *
   * ---
   *
   * This overrides the `CMD` instruction in the Dockerfile.
   *
   * Example: `['/app/start.sh']`
   */
  command?: string[];
}


/**
 * #### Configures a pre-built container image.
 */
export interface PrebuiltImageCwPackagingProps extends PrebuiltImageBjPackagingProps {
  /**
   * #### The ARN of a secret containing credentials for a private container registry.
   *
   * ---
   *
   * The secret must be a JSON object with `username` and `password` keys.
   * You can create secrets using the `stacktape secret set` command.
   */
  repositoryCredentialsSecretArn?: string;
  /**
   * #### A script to be executed when the container starts.
   *
   * ---
   *
   * This overrides the `ENTRYPOINT` instruction in the Dockerfile.
   */
  entryPoint?: string[];
}


export interface PrebuiltBjImagePackaging {
  type: 'prebuilt-image';
  properties: PrebuiltImageBjPackagingProps;
}


/**
 * #### Uses a pre-built container image.
 *
 * ---
 *
 * With `prebuilt-image`, you provide a reference to an existing container image.
 * This can be a public image from Docker Hub or a private image from any container registry.
 *
 * For private registries, configure `repositoryCredentialsSecretArn` with credentials stored in AWS Secrets Manager.
 */
export interface PrebuiltCwImagePackaging {
  type: 'prebuilt-image';
  properties: PrebuiltImageCwPackagingProps;
}


/**
 * #### Configures an image to be built by Stacktape from a specified Dockerfile.
 */
export interface DockerfileBjImagePackagingProps {
  /**
   * #### The path to the Dockerfile, relative to `buildContextPath`.
   */
  dockerfilePath?: string;
  /**
   * #### The path to the build context directory, relative to your Stacktape configuration file.
   */
  buildContextPath: string;
  /**
   * #### A list of arguments to pass to the `docker build` command.
   */
  buildArgs?: DockerBuildArg[];
  /**
   * #### A command to be executed when the container starts.
   *
   * ---
   *
   * This overrides the `CMD` instruction in the Dockerfile.
   *
   * Example: `['/app/start.sh']`
   */
  command?: string[];
}


/**
 * #### Configures an image to be built by Stacktape from a specified Dockerfile.
 */
export interface DockerfileCwImagePackagingProps extends DockerfileBjImagePackagingProps {
  /**
   * #### A script to be executed when the container starts.
   *
   * ---
   *
   * This overrides the `ENTRYPOINT` instruction in the Dockerfile.
   */
  entryPoint?: string[];
}


export interface DockerfileBjImagePackaging {
  type: 'dockerfile';
  properties: DockerfileBjImagePackagingProps;
}


/**
 * #### Builds a container image from your own Dockerfile.
 *
 * ---
 *
 * With `dockerfile`, you provide a path to your Dockerfile and build context.
 * Stacktape builds the image and uploads it to a managed ECR repository.
 *
 * This gives you full control over the container environment and is ideal for complex setups.
 */
export interface DockerfileCwImagePackaging {
  type: 'dockerfile';
  properties: DockerfileCwImagePackagingProps;
}


/**
 * #### Builds a container image from a project directory without a Dockerfile.
 *
 * ---
 *
 * Powered by [Railpack](https://railpack.com). The language, framework, package manager and start command are detected
 * from the project's own files: lockfiles, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Gemfile`,
 * `composer.json`, `mix.exs` and version files such as `.nvmrc` or `.python-version`. Supported: Node.js (npm,
 * pnpm, yarn, bun), Python, PHP, Ruby, Go, Rust, Java, .NET, Elixir, Deno, Gleam and static sites. Every property here
 * is an override; a project that follows its ecosystem's conventions needs none of them.
 */
export interface BuildpackBjImagePackagingProps {
  /**
   * #### The directory to build, relative to the Stacktape config file. Defaults to the config file's directory.
   *
   * ---
   *
   * Files matched by the directory's `.dockerignore` are left out of the build.
   */
  sourceDirectoryPath?: string;
  /**
   * #### The command that starts the application. Overrides the detected start command.
   *
   * ---
   *
   * Runs through `bash -c` in the image's `/app` directory. Web services must listen on `$PORT`.
   */
  startCommand?: string;
  /**
   * #### The command that builds the application after dependencies are installed. Overrides the detected build command.
   *
   * ---
   *
   * For Node.js projects the default is the `build` script of `package.json` when one exists.
   */
  buildCommand?: string;
  /**
   * #### The command that installs dependencies. Overrides the detected install command.
   *
   * ---
   *
   * The default is the package manager's locked install, for example `npm ci`, `pnpm install --frozen-lockfile`
   * or `uv sync --locked`.
   */
  installCommand?: string;
  /**
   * #### Versions of language runtimes and tools to install, by [mise](https://mise.jdx.dev) tool name.
   *
   * ---
   *
   * Use it when the project has no version file of its own. Keys are tool names such as `node`, `python`,
   * `go`, `rust`, `ruby`, `php`, `java` or `pnpm`; values are versions such as `22` or `3.12`.
   */
  packages?: Record<string, string>;
  /**
   * #### Debian packages to install with `apt`, available both during the build and at runtime.
   *
   * ---
   *
   * Common libraries such as `libpq` for PostgreSQL clients are installed automatically when the dependency
   * that needs them is detected.
   */
  aptPackages?: string[];
  /**
   * #### Environment variables available to the install and build commands.
   *
   * ---
   *
   * They are passed as Docker build secrets: their values never appear in the image or in the build log, and a
   * changed value rebuilds the image. Runtime variables come from the resource's `environment` instead.
   */
  buildEnvironment?: EnvironmentVar[];
  /**
   * #### Advanced: a [railpack.json](https://railpack.com/config/file) configuration merged over the detected build.
   *
   * ---
   *
   * Use it for build steps, caches or deploy settings the properties above do not cover. It takes precedence
   * over a `railpack.json` file in the source directory.
   */
  railpackConfig?: Record<string, unknown>;
}


/**
 * #### Builds a container image from a project directory without a Dockerfile.
 */
export interface BuildpackCwImagePackagingProps extends BuildpackBjImagePackagingProps {}


/**
 * #### Builds a container image from a project directory without a Dockerfile.
 *
 * ---
 *
 * Powered by [Railpack](https://railpack.com). Detects the language, framework, package manager and start command
 * from the project's own files. The resulting image is uploaded to a managed ECR repository.
 */
export interface BuildpackBjImagePackaging {
  type: 'buildpack';
  properties: BuildpackBjImagePackagingProps;
}


/**
 * #### Builds a container image from a project directory without a Dockerfile.
 *
 * ---
 *
 * Powered by [Railpack](https://railpack.com). Detects the language, framework, package manager and start command
 * from the project's own files. The resulting image is uploaded to a managed ECR repository.
 */
export interface BuildpackCwImagePackaging {
  type: 'buildpack';
  properties: BuildpackCwImagePackagingProps;
}


export type BatchJobContainerPackaging =
  | JsBundleBjImagePackaging
  | BuildpackBjImagePackaging
  | DockerfileBjImagePackaging
  | PrebuiltBjImagePackaging;


export type ContainerWorkloadContainerPackaging =
  | JsBundleCwImagePackaging
  | BuildpackCwImagePackaging
  | DockerfileCwImagePackaging
  | PrebuiltCwImagePackaging;


export type LambdaPackaging = JsBundleLambdaPackaging | BuildpackLambdaPackaging | CustomArtifactLambdaPackaging;
