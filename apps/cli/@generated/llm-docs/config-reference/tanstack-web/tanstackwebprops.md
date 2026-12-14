# TanStackWebProps API Reference

Resource type: `tanstack-web`

## TypeScript definition

```typescript
import type { DirectoryUploadFilter, DomainConfiguration, EnvironmentVar, ReleaseCommand, SsrWebCdnConfig, SsrWebDevConfig, SsrWebServerLambdaConfig, StpIamRoleStatement } from 'stacktape';

type TanStackWebProps = {
  /** Directory of your TanStack Start app, the one with its `package.json` and Vite config. For monorepos, point to the TanStack Start workspace. */
  appDirectory?: string;
  /** Override the default build command: `vite build`, or `vinxi build` when the app has an `app.config.*` file. */
  buildCommand?: string;
  /** CDN cache controls for SSR routes and specific path patterns. */
  cdn?: SsrWebCdnConfig;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Attach custom domains with auto-managed DNS records and TLS certificates. */
  customDomains?: Array<DomainConfiguration>;
  /** Dev server config for `stacktape dev`. Defaults to `vite dev`, or `vinxi dev` when the app has an `app.config.*` file. */
  dev?: SsrWebDevConfig;
  /** Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values. */
  environment?: Array<EnvironmentVar>;
  /** Set custom headers (e.g., `Cache-Control`) for static files matching a pattern. */
  fileOptions?: Array<DirectoryUploadFilter>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Run a command once on each deploy, inside the VPC, before any workload gets the new code. */
  releaseCommand?: TanStackWebReleaseCommand;
  /** Customize the SSR Lambda function (memory, timeout, VPC, logging). */
  serverLambda?: SsrWebServerLambdaConfig;
  /** Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`. */
  useFirewall?: string;
};

/** Union choices used by the properties above. */
type TanStackWebReleaseCommand =
  | ReleaseCommand
  | "option-2";
```

## Property: `appDirectory`

- Required: no
- Type: `string`
- Default: `.`

Directory of your TanStack Start app, the one with its `package.json` and Vite config. For monorepos, point to the TanStack Start workspace.

## Property: `buildCommand`

- Required: no
- Type: `string`

Override the default build command: `vite build`, or `vinxi build` when the app has an `app.config.*` file.

## Property: `cdn`

- Required: no
- Type: `SsrWebCdnConfig`

CDN cache controls for SSR routes and specific path patterns.

## Property: `connectTo`

- Required: no
- Type: `Array<string>`

Give this resource access to other resources in your stack.

List the names of resources this workload needs to communicate with. Stacktape automatically:

**Grants IAM permissions** (e.g., S3 read/write, SQS send/receive)
**Opens network access** (security group rules for databases, Redis)
**Injects environment variables** with connection details: `STP_[RESOURCE_NAME]_[PARAM]`

Example: `connectTo: ["myDatabase", "myBucket"]` gives this workload full access to both
resources and injects `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_BUCKET_NAME`, etc.

 What each resource type provides:

**`Bucket`** — read/write/delete objects → `NAME`, `ARN`

**`DynamoDbTable`** — CRUD + scan/query → `NAME`, `ARN`, `STREAM_ARN`

**`RelationalDatabase`** — network access + connection details → `CONNECTION_STRING`, `HOST`, `PORT`.
Aurora also gets `READER_CONNECTION_STRING`, `READER_HOST`.

**`MongoDbAtlasCluster`** — temporary credential-less access → `CONNECTION_STRING`

**`Redis`** — network access → `HOST`, `READER_HOST`, `PORT`

**`Function`** — invoke permission → `ARN`

**`BatchJob`** — submit/list/terminate → `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`

**`EventBus`** — publish events → `ARN`

**`UserAuthPool`** — full control → `ID`, `CLIENT_ID`, `ARN`

**`SqsQueue`** — send/receive/delete → `ARN`, `NAME`, `URL`

**`SnsTopic`** — publish/subscribe → `ARN`, `NAME`

**`UpstashRedis`** → `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`

**`PrivateService`** → `ADDRESS`

**`EmailSender`** — scoped SES sending permission → `IDENTITY`, `IDENTITY_ARN`, `REGION`, `CONFIGURATION_SET_NAME`

## Property: `customDomains`

- Required: no
- Type: `Array<DomainConfiguration>`

Attach custom domains with auto-managed DNS records and TLS certificates.

**Prerequisite:** A Route 53 hosted zone for your domain must exist in your AWS account.

## Property: `dev`

- Required: no
- Type: `SsrWebDevConfig`

Dev server config for `stacktape dev`. Defaults to `vite dev`, or `vinxi dev` when the app has an `app.config.*` file.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values.

## Property: `fileOptions`

- Required: no
- Type: `Array<DirectoryUploadFilter>`

Set custom headers (e.g., `Cache-Control`) for static files matching a pattern.

## Property: `iamRoleStatements`

- Required: no
- Type: `Array<StpIamRoleStatement>`

Raw IAM policy statements for permissions not covered by `connectTo`.

Added as a separate policy alongside auto-generated permissions. Use this for
accessing AWS services directly (e.g., Rekognition, Textract, Bedrock).

## Property: `releaseCommand`

- Required: no
- Type: `ReleaseCommand | option-2`

Run a command once on each deploy, inside the VPC, before any workload gets the new code.

Use it for database migrations. The site's server functions hold only bundled code, so Stacktape builds an image of
the whole project and runs the command in a one-off ECS task, with this resource's environment variables and its
access to the resources in `connectTo`. The command runs from the project root. The deploy waits for the task,
prints its logs, and stops if the command fails, so the running version keeps serving.

Set `runWhenChanged` to your migration folder. Without it, each change of the project builds the image and runs the
command. Building the image needs Docker on the machine that deploys.

The old code keeps running against the new schema until the deploy finishes, so migrations must stay compatible
with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
reverses what the command changed.

Choices:
- `ReleaseCommand` (`ReleaseCommand`) — A command that runs once on each deploy, before any workload gets the new code.. Properties: `command: string`, `runWhenChanged?: Array<string>`, `timeout?: number`, `container?: string`.
- `option-2`

## Property: `serverLambda`

- Required: no
- Type: `SsrWebServerLambdaConfig`

Customize the SSR Lambda function (memory, timeout, VPC, logging).

## Property: `useFirewall`

- Required: no
- Type: `string`

Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`.
