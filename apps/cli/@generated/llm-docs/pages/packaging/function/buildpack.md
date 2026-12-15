# Buildpack for Lambda

`buildpack` packaging (`BuildpackLambdaPackaging`) builds Python, Java, Go, Ruby, .NET, and Rust [Lambda functions](/resources/compute/lambda-function) from source in Docker and packages the result as a Lambda deployment zip. This is a separate builder from [container `buildpack`](/packaging/containers/buildpack) with its own options.

- For **JavaScript / TypeScript** functions, use [`js-bundle`](/packaging/function/js-bundle).
- For **pre-built zips or custom build pipelines**, use [`custom-artifact`](/packaging/function/custom-artifact).
- **PHP** is not supported on Lambda; run PHP in a container using [container `buildpack`](/packaging/containers/buildpack).


## Basic example

`entryfilePath` (relative to your Stacktape config file) is the only required property:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, BuildpackLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new BuildpackLambdaPackaging({
      entryfilePath: './src/process.py'
    }),
    runtime: 'python3.13',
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


Example (YAML):

```yaml
resources:
  processor:
    type: function
    properties:
      # stp-focus
      packaging:
        type: buildpack
        properties:
          entryfilePath: ./src/process.py
      runtime: python3.13
      # stp-end-focus
      memory: 512
      timeout: 60
```


`memory` and `timeout` are [Lambda function](/resources/compute/lambda-function) settings, not packaging options.

## Supported languages

Stacktape detects the language from `entryfilePath` and reads the nearest dependency file. Docker must be running.

| Language | Entry file | Dependency files | Default runtime | Options |
|---|---|---|---|---|
| Python | `.py` | `pyproject.toml`, `uv.lock`, `requirements.txt`, `Pipfile` | `python3.13` | [`python`](#python) |
| Java | `.java` | `build.gradle`, `pom.xml` | `java25` | [`java`](#java) |
| Go | `.go` | `go.mod` | `provided.al2023` | None |
| Ruby | `.rb` | `Gemfile` | `ruby4.0` | None |
| .NET | `.cs` | `*.csproj` | `dotnet10` | [`dotnet`](#net) |
| Rust | `.rs` | `Cargo.toml` | `provided.al2023` | None |

## Runtime and language versions

Set `runtime` on the `LambdaFunction` to pin a language version (see [Lambda runtimes](/resources/compute/lambda-function#runtime-resources)). Python, Java, Ruby, and .NET build inside the matching AWS SAM image; Go uses `golang` and Rust uses `cargo-lambda` to produce a `bootstrap` executable. Python defaults to `python3.13` (rather than `3.14`) because many native packages lack 3.14 wheels.

Python builds also compile packaged `.py` files with the target Python version: syntax errors in the entry file or statically imported project modules fail the build with file and line numbers, while unimported files (scripts, tests, templates) only warn (exclude them with `excludeFiles`). Dynamic runtime imports (`importlib`) are not traced.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, BuildpackLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const reports = new LambdaFunction({
    packaging: new BuildpackLambdaPackaging({
      entryfilePath: './src/main/java/com/example/Handler.java'
    }),
    runtime: 'java21',
    memory: 1024
  });

  return {
    resources: {
      reports
    }
  };
});
```


## Handler function

`handlerFunction` selects the exported handler inside `entryfilePath` (ignored for Go and Rust, where the compiled `bootstrap` binary is the handler):

| Language | Generated Lambda handler | Default `handlerFunction` |
|---|---|---|
| Python | `<module>.<handlerFunction>` (for example `src.main.handler`) | `handler` |
| Ruby | `<file>.<handlerFunction>` (for example `src/handler.handler`) | `handler` |
| Java | `<package>.<Class>::<handlerFunction>` (for example `com.example.Handler::handleRequest`) | `handleRequest` |
| .NET | `<Assembly>::<Namespace>.<Class>::<handlerFunction>` (for example `Orders::Orders.Api.Function::FunctionHandler`) | `FunctionHandler` |

- **Java overrides:** Pass a capitalized class name (`'Other'`) to call `Other::handleRequest` in the same package, `'Other::handle'` for another method, or a full `com.example.Other::handle` string.
- **.NET overrides:** Uses `AssemblyName` (or the `.csproj` name) plus the entry file's namespace and matching class. Pass a string containing `::` for a full handler override. Top-level statement files with no class use the assembly name directly.

## Python

Dependencies resolve and install via `uv` (when both `pyproject.toml` and `uv.lock` exist, `uv.lock` wins).

| Option | Purpose |
|---|---|
| `packageManagerFile` | Custom path to `requirements.txt`, `Pipfile`, `pyproject.toml`, or `uv.lock`. |
| `uvOptionalDependencies` | Extras from `pyproject.toml` (`--extra`). |
| `uvWithGroups` | Dependency groups to include (`--group`). |
| `uvWithoutGroups` | Dependency groups to exclude (`--no-group`). |
| `uvOnlyGroups` | Include only these groups without project/default dependencies (`--only-group`). |


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, BuildpackLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new BuildpackLambdaPackaging({
      entryfilePath: './app/main.py',
      python: {
        packageManagerFile: './pyproject.toml',
        uvWithGroups: ['lambda']
      }
    }),
    runtime: 'python3.12'
  });

  return {
    resources: {
      api
    }
  };
});
```


## Java

Uses Maven when the nearest build file is `pom.xml`, and Gradle otherwise. Override with `java.useMaven` or `java.packageManagerFile`. Start with at least `1024` MB memory to keep JVM cold starts reasonable.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, BuildpackLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const processor = new LambdaFunction({
    packaging: new BuildpackLambdaPackaging({
      entryfilePath: './src/main/java/Handler.java',
      java: {
        useMaven: true,
        packageManagerFile: './pom.xml'
      }
    }),
    runtime: 'java21',
    memory: 1024,
    timeout: 60
  });

  return {
    resources: {
      processor
    }
  };
});
```


## Go and Ruby

No extra language options: point `entryfilePath` to your Go `main` package file or Ruby handler file. Dependencies install from `go.mod` or `Gemfile`.

## .NET

Set `dotnet.projectFile` when your `.csproj` is not detected automatically:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, BuildpackLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const dotnetApi = new LambdaFunction({
    packaging: new BuildpackLambdaPackaging({
      entryfilePath: './src/Handler.cs',
      dotnet: {
        projectFile: './src/MyFunction.csproj'
      }
    }),
    runtime: 'dotnet8',
    memory: 512,
    timeout: 30
  });

  return {
    resources: {
      dotnetApi
    }
  };
});
```


## Rust

Built with [cargo-lambda](https://www.cargo-lambda.info). Point `entryfilePath` to `src/main.rs` and set `runtime: 'provided.al2023'`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, BuildpackLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const resizer = new LambdaFunction({
    packaging: new BuildpackLambdaPackaging({
      entryfilePath: './src/main.rs'
    }),
    runtime: 'provided.al2023',
    architecture: 'arm64',
    memory: 256
  });

  return {
    resources: {
      resizer
    }
  };
});
```


Example (YAML):

```yaml
resources:
  resizer:
    type: function
    properties:
      # stp-focus
      packaging:
        type: buildpack
        properties:
          entryfilePath: ./src/main.rs
      runtime: provided.al2023
      # stp-end-focus
      architecture: arm64
      memory: 256
```


## Files and build caching

- **`includeFiles` / `excludeFiles`:** Glob patterns relative to your Stacktape config file to add runtime assets (templates, model files) or strip unneeded files.
- **Caching:** Packages are cached by an input checksum; unchanged source, dependencies, and options skip the rebuild.

## API reference


### Definition: `BuildpackLambdaPackagingProps`

Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `BuildpackLambdaPackagingProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `entryfilePath` | yes | `string` | - |
| `dotnet` | no | `DotnetBuildpackConfig` | - |
| `excludeFiles` | no | `Array<string>` | - |
| `handlerFunction` | no | `string` | - |
| `includeFiles` | no | `Array<string>` | - |
| `java` | no | `JavaBuildpackConfig` | - |
| `python` | no | `PythonBuildpackConfig` | - |


### Python options


### Definition: `PythonBuildpackConfig`

Python options of the Lambda buildpack.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `PythonBuildpackConfig`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packageManagerFile` | no | `string` | - |
| `uvOnlyGroups` | no | `Array<string>` | - |
| `uvOptionalDependencies` | no | `Array<string>` | - |
| `uvWithGroups` | no | `Array<string>` | - |
| `uvWithoutGroups` | no | `Array<string>` | - |


### Java options


### Definition: `JavaBuildpackConfig`

Java options of the Lambda buildpack.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `JavaBuildpackConfig`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `packageManagerFile` | no | `string` | - |
| `useMaven` | no | `boolean` | - |


### .NET options


### Definition: `DotnetBuildpackConfig`

.NET options of the Lambda buildpack.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/deployment-artifacts` with definition name `DotnetBuildpackConfig`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `projectFile` | no | `string` | - |


## FAQ

### Where did `pythonVersion` and the other version options go?

Set the language version using `runtime` on the `LambdaFunction` (for example `python3.12`, `java21`, or `dotnet8`). See [Upgrading from v3](/deployment-and-lifecycle/upgrading-from-v3).

### Can I build a PHP Lambda function?

No. Run PHP as a container service with [container `buildpack`](/packaging/containers/buildpack), which detects Composer and Laravel projects.
