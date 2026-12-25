# NextjsWebProps API Reference

Resource type: `nextjs-web`

## TypeScript definition

```typescript
import type { DirectoryUploadFilter, DomainConfiguration, EnvironmentVar, NextjsServerLambdaProperties, ReleaseCommand, SsrWebCdnConfig, StpIamRoleStatement } from 'stacktape';

type NextjsWebProps = {
  /** Directory containing your `next.config.js`. For monorepos, point to the Next.js workspace. */
  appDirectory: string;
  /** Override the default `next build` command. */
  buildCommand?: string;
  /** CDN cache controls for SSR routes and specific path patterns. */
  cdn?: SsrWebCdnConfig;
  /** Give this resource access to other resources in your stack. */
  connectTo?: Array<string>;
  /** Attach custom domains with auto-managed DNS records and TLS certificates. */
  customDomains?: Array<DomainConfiguration>;
  /** Dev server config for `stacktape dev`. Defaults to `next dev`. */
  dev?: unknown;
  /** Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values. */
  environment?: Array<EnvironmentVar>;
  /** Set custom headers (e.g., `Cache-Control`) for static files matching a pattern. */
  fileOptions?: Array<DirectoryUploadFilter>;
  /** Raw IAM policy statements for permissions not covered by `connectTo`. */
  iamRoleStatements?: Array<StpIamRoleStatement>;
  /** Run a command once on each deploy, inside the VPC, before any workload gets the new code. */
  releaseCommand?: NextjsWebReleaseCommand;
  /** Customize the SSR Lambda function (memory, timeout, VPC, logging). */
  serverLambda?: NextjsServerLambdaProperties;
  /** Stream HTML as it renders. Lambda supports streamed responses up to 200 MB and buffered responses up to 6 MB. */
  streamingEnabled?: boolean;
  /** Deprecated: runs SSR on Lambda@Edge. Leave it out to run SSR in your region instead. */
  useEdgeLambda?: boolean;
  /** Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`. */
  useFirewall?: string;
  /** Number of Lambda instances to keep warm (pre-initialized) to reduce cold starts. */
  warmServerInstances?: number;
};

/** Union choices used by the properties above. */
type NextjsWebReleaseCommand =
  | ReleaseCommand
  | string;
```

## Property: `appDirectory`

- Required: yes
- Type: `string`

Directory containing your `next.config.js`. For monorepos, point to the Next.js workspace.

## Property: `buildCommand`

- Required: no
- Type: `string`

Override the default `next build` command.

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
- Type: `unknown`

Dev server config for `stacktape dev`. Defaults to `next dev`.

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
- Type: `ReleaseCommand | string`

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
- `string`

## Property: `serverLambda`

- Required: no
- Type: `NextjsServerLambdaProperties`

Customize the SSR Lambda function (memory, timeout, VPC, logging).

## Property: `streamingEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Stream HTML as it renders. Lambda supports streamed responses up to 200 MB and buffered responses up to 6 MB.

Not compatible with `useEdgeLambda: true`.

## Property: `useEdgeLambda`

- Required: no
- Type: `boolean`
- Default: `false`

Deprecated: runs SSR on Lambda@Edge. Leave it out to run SSR in your region instead.

Lambda@Edge can't handle uploads or server responses over 1 MB. It cuts off a larger upload without an error, and
a larger response fails with a 502. The regional default has much higher limits.

It also makes deploys slower and doesn't support `warmServerInstances` or response streaming.

## Property: `useFirewall`

- Required: no
- Type: `string`

Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`.

## Property: `warmServerInstances`

- Required: no
- Type: `number`
- Default: `0`

Number of Lambda instances to keep warm (pre-initialized) to reduce cold starts.

A separate "warmer" function periodically pings the SSR Lambda. Not available with `useEdgeLambda: true`.
