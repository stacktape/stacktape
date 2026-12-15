# EdgeLambdaFunctionProps API Reference

Resource type: `edge-lambda-function`

## TypeScript definition

```typescript
import type { BuildpackLambdaPackaging, CustomArtifactLambdaPackaging, JsBundleLambdaPackaging, LambdaFunctionLogging, StpIamRoleStatement } from 'stacktape';

type EdgeLambdaFunctionProps = {
  /** How the function code is packaged and deployed. */
  packaging: EdgeLambdaFunctionPackaging;
  /** Grant access to other resources in your stack (IAM permissions only — no env vars or VPC access). */
  connectTo?: Array<string>;
  /** Custom IAM policy statements for fine-grained AWS permissions beyond what `connectTo` provides. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Logging config. Logs are sent to CloudWatch **in the region where the function executed** (not your stack region). */
  logging?: LambdaFunctionLogging;
  /** Memory in MB. Max depends on event type: viewer events = 128 MB, origin events = 10,240 MB. */
  memory?: number;
  /** Lambda runtime. Auto-detected from file extension. Edge functions support Node.js and Python only. */
  runtime?: "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9";
  /** Max execution time in seconds. Viewer events: max 5s. Origin events: max 30s. */
  timeout?: number;
};

/** Union choices used by the properties above. */
type EdgeLambdaFunctionPackaging =
  | JsBundleLambdaPackaging
  | BuildpackLambdaPackaging
  | CustomArtifactLambdaPackaging;
```

## Property: `packaging`

- Required: yes
- Type: `js-bundle | buildpack | custom-artifact`

How the function code is packaged and deployed.

Choices:
- `js-bundle` (`JsBundleLambdaPackaging`) — Bundles a JavaScript or TypeScript Lambda function with Stacktape's bundler.. Properties: `handlerFunction?: string`, `keepSourceMapsInPackage?: boolean`, `entryfilePath: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `excludeDependencies?: Array<string>`, `tsConfigPath?: string`, `emitTsDecoratorMetadata?: boolean`, `dependenciesToExcludeFromBundle?: Array<string>`, `dependenciesToExcludeFromDeploymentPackage?: Array<string>`, `outputModuleFormat?: string: "cjs" | "esm"`, `nodeVersion?: number: 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26`, `disableSourceMaps?: boolean`, `outputSourceMapsTo?: string`, `minify?: boolean`, `minifyIdentifiers?: boolean`, `bundleAwsSdk?: boolean`.
- `buildpack` (`BuildpackLambdaPackaging`) — Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.. Properties: `entryfilePath: string`, `handlerFunction?: string`, `includeFiles?: Array<string>`, `excludeFiles?: Array<string>`, `python?: PythonBuildpackConfig`, `java?: JavaBuildpackConfig`, `dotnet?: DotnetBuildpackConfig`.
- `custom-artifact` (`CustomArtifactLambdaPackaging`) — Uses a pre-built artifact for Lambda deployment.. Properties: `packagePath: string`, `handler: string`.

## Property: `connectTo`

- Required: no
- Type: `Array<string>`

Grant access to other resources in your stack (IAM permissions only — no env vars or VPC access).

Edge Lambda functions **cannot** use environment variables or connect to VPC resources.
`connectTo` only sets up IAM permissions (e.g., S3 bucket access, DynamoDB, SES).

## Property: `iamRoleStatements`

- Required: no
- Type: `Array<StpIamRoleStatement>`

Custom IAM policy statements for fine-grained AWS permissions beyond what `connectTo` provides.

## Property: `logging`

- Required: no
- Type: `LambdaFunctionLogging`

Logging config. Logs are sent to CloudWatch **in the region where the function executed** (not your stack region).

## Property: `memory`

- Required: no
- Type: `number`
- Default: `128`

Memory in MB. Max depends on event type: viewer events = 128 MB, origin events = 10,240 MB.

## Property: `runtime`

- Required: no
- Type: `string: "nodejs18.x" | "nodejs20.x" | "nodejs22.x" | "nodejs24.x" | "python3.10" | "python3.11" | "python3.12" | "python3.13" | "python3.14" | "python3.8" | "python3.9"`

Lambda runtime. Auto-detected from file extension. Edge functions support Node.js and Python only.

## Property: `timeout`

- Required: no
- Type: `number`
- Default: `3`

Max execution time in seconds. Viewer events: max 5s. Origin events: max 30s.
