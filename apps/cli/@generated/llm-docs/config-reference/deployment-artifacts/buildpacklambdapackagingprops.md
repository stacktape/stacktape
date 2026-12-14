# BuildpackLambdaPackagingProps API Reference

Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.

## TypeScript definition

```typescript
import type { DotnetBuildpackConfig, JavaBuildpackConfig, PythonBuildpackConfig } from 'stacktape';

type BuildpackLambdaPackagingProps = {
  /** Path to your app's entry point, relative to the Stacktape config file. */
  entryfilePath: string;
  /** .NET options. Applies when `entryfilePath` is a `.cs` file. */
  dotnet?: DotnetBuildpackConfig;
  /** A glob pattern of files to explicitly exclude from the deployment package. */
  excludeFiles?: Array<string>;
  /** The name of the handler function to be executed when the Lambda is invoked. */
  handlerFunction?: string;
  /** A glob pattern of files to explicitly include in the deployment package. */
  includeFiles?: Array<string>;
  /** Java options. Applies when `entryfilePath` is a `.java` file. */
  java?: JavaBuildpackConfig;
  /** Python options. Applies when `entryfilePath` is a `.py` file. */
  python?: PythonBuildpackConfig;
};
```

## Property: `entryfilePath`

- Required: yes
- Type: `string`

Path to your app's entry point, relative to the Stacktape config file.

The file extension selects the language: `.py`, `.java`, `.go`, `.rb`, `.cs` or `.rs`. Dependencies are
installed from the nearest dependency file (`pyproject.toml`, `requirements.txt`, `pom.xml`, `build.gradle`,
`go.mod`, `Gemfile`, `*.csproj`, `Cargo.toml`) and the build runs in Docker on the Lambda build image of the
function's `runtime`.

## Property: `dotnet`

- Required: no
- Type: `DotnetBuildpackConfig`

.NET options. Applies when `entryfilePath` is a `.cs` file.

## Property: `excludeFiles`

- Required: no
- Type: `Array<string>`

A glob pattern of files to explicitly exclude from the deployment package.

## Property: `handlerFunction`

- Required: no
- Type: `string`

The name of the handler function to be executed when the Lambda is invoked.

## Property: `includeFiles`

- Required: no
- Type: `Array<string>`

A glob pattern of files to explicitly include in the deployment package.

The path is relative to your Stacktape configuration file.

## Property: `java`

- Required: no
- Type: `JavaBuildpackConfig`

Java options. Applies when `entryfilePath` is a `.java` file.

## Property: `python`

- Required: no
- Type: `PythonBuildpackConfig`

Python options. Applies when `entryfilePath` is a `.py` file.
