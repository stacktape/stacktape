import type { CloudformationTag, EnvironmentVar, ReleaseCommand, ResourceAccessProps, ResourceOverrides } from './shared';
import type { LambdaAlarm } from './alarms';
import type { CdnConfiguration } from './cdn';
import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import type { LambdaPackaging } from './deployment-artifacts';
import type { AlarmIntegration, ApplicationLoadBalancerIntegration, AppSyncApiIntegration, CloudwatchLogIntegration, DynamoDbIntegration, EventBusIntegration, HttpApiIntegration, KafkaTopicIntegration, KinesisIntegration, S3Integration, ScheduleIntegration, SnsIntegration, SqsIntegration, WebSocketApiIntegration } from './events';
import type { HttpMethod } from './http-api-gateways';
import type { LogForwardingBase } from './log-forwarding';
import type { LambdaRuntime } from './primitives';
import type { ResourceTracingConfig } from './tracing';
/**
 * #### A serverless compute resource that runs your code in response to events.
 *
 * ---
 *
 * Lambda functions are short-lived, stateless, and scale automatically. You only pay for the compute time you consume.
 */
export interface LambdaFunction {
  type: 'function';
  properties: LambdaFunctionProps;
  overrides?: ResourceOverrides;
}


export interface LambdaFunctionProps extends ResourceAccessProps {
  /**
   * #### How your code is built and packaged for deployment.
   *
   * ---
   *
   * - **`js-bundle`** (recommended for JavaScript and TypeScript): Point to your source file and Stacktape builds,
   *   bundles, and uploads it automatically.
   * - **`buildpack`**: Point to a Python, Java, Go, Ruby, .NET or Rust source file and Stacktape builds it in Docker.
   * - **`custom-artifact`**: Provide a pre-built zip file. Stacktape handles the upload.
   */
  packaging: LambdaPackaging;
  /**
   * #### What triggers this function: HTTP requests, file uploads, queues, schedules, etc.
   *
   * ---
   *
   * Stacktape auto-configures permissions for each trigger.
   * The event payload your function receives depends on the trigger type.
   */
  events?: (
    | HttpApiIntegration
    | AppSyncApiIntegration
    | S3Integration
    | ScheduleIntegration
    | SnsIntegration
    | SqsIntegration
    | KinesisIntegration
    | DynamoDbIntegration
    | CloudwatchLogIntegration
    | ApplicationLoadBalancerIntegration
    | EventBusIntegration
    | KafkaTopicIntegration
    | AlarmIntegration
    | WebSocketApiIntegration
  )[];
  /**
   * #### Environment variables available to the function at runtime.
   *
   * ---
   *
   * Variables from `connectTo` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`) are added automatically.
   */
  environment?: EnvironmentVar[];
  /**
   * #### The language runtime (e.g., `nodejs22.x`, `python3.13`).
   *
   * ---
   *
   * Auto-detected from your source file extension when using `js-bundle` or `buildpack` packaging.
   * Override only if you need a specific version.
   */
  runtime?: LambdaRuntime;
  /**
   * #### Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper).
   *
   * ---
   *
   * `arm64` is cheaper per GB-second and often faster. Works with most code out of the box.
   * If using `js-bundle` or `buildpack` packaging, Stacktape builds for the selected architecture automatically.
   * With `custom-artifact`, you must pre-compile for the target architecture.
   *
   * @default "x86_64"
   */
  architecture?: 'x86_64' | 'arm64';
  /**
   * #### Memory in MB (128 - 10,240). Also determines CPU power.
   *
   * ---
   *
   * Lambda scales CPU proportionally to memory: 1,769 MB = 1 vCPU, 3,538 MB = 2 vCPUs, etc.
   * If your function is slow, increasing memory gives it more CPU, which often makes it faster
   * and cheaper overall (less execution time).
   */
  memory?: number;
  /**
   * #### Max execution time in seconds. Function is killed if it exceeds this.
   *
   * ---
   *
   * Maximum: 1,800 seconds (30 minutes). For longer tasks, use a `durable-workflow`, a `batch-job` or a `worker-service`.
   *
   * @default 20
   */
  timeout?: number;
  /**
   * #### Connects the function to your VPC so it can reach databases, Redis, and other VPC-only resources.
   *
   * ---
   *
   * Set this to `true` when the function must reach VPC-only resources such as a database with
   * `accessibilityMode: 'vpc'`/`'scoping-workloads-in-vpc'`, a Redis cluster, or EFS.
   *
   * **Tradeoff:** The function loses direct internet access. It can still reach S3 and DynamoDB
   * (Stacktape auto-creates VPC endpoints), but calls to external APIs (Stripe, OpenAI, etc.) will fail.
   * If you need both VPC access and internet, use a `web-service` or `worker-service` instead.
   *
   * Required when using `volumeMounts` (EFS or S3 Files).
   *
   * @default false
   */
  joinDefaultVpc?: boolean;
  /**
   * #### Run a command once on each deploy, inside the VPC, before any workload gets the new code.
   *
   * ---
   *
   * Use it for database migrations. A function's package holds only its bundled code, so Stacktape builds an image of
   * the whole project and runs the command in a one-off ECS task, with this function's environment variables and its
   * access to the resources in `connectTo`. The deploy waits for the task, prints its logs, and stops if the command
   * fails, so the running version keeps serving.
   *
   * Set `runWhenChanged` to your migration folder. Without it, each code change builds the image and runs the command.
   * Building the image needs Docker on the machine that deploys.
   *
   * The old code keeps running against the new schema until the deploy finishes, so migrations must stay compatible
   * with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
   * reverses what the command changed.
   */
  releaseCommand?: string | ReleaseCommand;
  /**
   * #### Additional tags for this function (on top of stack-level tags). Max 50.
   */
  tags?: CloudformationTag[];
  /**
   * #### Route async invocation results to another service (SQS, SNS, EventBus, or another function).
   *
   * ---
   *
   * Useful for building event-driven workflows: send successful results to one destination
   * and failures to another for error handling.
   */
  destinations?: LambdaFunctionDestinations;
  /**
   * #### Logging configuration (retention, forwarding).
   *
   * ---
   *
   * Logs (`stdout`/`stderr`) are auto-sent to CloudWatch. View with `stacktape logs` or in the Stacktape Console.
   */
  logging?: LambdaFunctionLogging;
  /**
   * #### Eliminates cold starts by keeping function instances warm and ready.
   *
   * ---
   *
   * When a function hasn't been called recently, the first request can take 1-5+ seconds ("cold start").
   * This setting pre-warms the specified number of instances so they respond instantly.
   *
   * **When to use:** User-facing APIs, web/mobile backends, or any function where response time matters.
   * Skip this for background jobs, cron tasks, or data pipelines.
   *
   * **Cost:** You pay for each provisioned instance even when idle. Also increases deploy time by ~2-5 minutes.
   */
  provisionedConcurrency?: number;
  /**
   * #### Cap the maximum number of concurrent instances for this function.
   *
   * ---
   *
   * Reserves this many execution slots exclusively for this function — other functions can't use them,
   * and this function can't scale beyond it. **No additional cost.**
   *
   * Common uses:
   * - Prevent overwhelming a database with too many connections
   * - Guarantee capacity for critical functions
   * - Throttle expensive downstream API calls
   */
  reservedConcurrency?: number;
  /**
   * #### Lambda Layer ARNs to attach (shared libraries, custom runtimes, etc.).
   *
   * ---
   *
   * Layers are zip archives with additional code/data mounted into the function.
   * Provide the layer ARN (e.g., from AWS console or another stack). Max 5 layers per function.
   */
  layers?: string[];
  /**
   * #### Gradual traffic shifting for safe deployments.
   *
   * ---
   *
   * Instead of switching all traffic to the new version instantly, shift it gradually
   * (canary or linear). If issues arise, traffic rolls back automatically.
   */
  deployment?: LambdaDeploymentConfig;
  /**
   * #### Alarms for this function (merged with global alarms from the Stacktape Console).
   */
  alarms?: LambdaAlarm[];
  /**
   * #### Distributed tracing for this function.
   *
   * ---
   *
   * When omitted, the function inherits the stack-wide `stackConfig.tracing` setting. Set `false` to
   * opt this function out, `true` to opt it in with the stack-wide sampling, or an object to opt it
   * in with its own settings. Stacktape attaches the OpenTelemetry instrumentation automatically —
   * no code changes required.
   */
  tracing?: ResourceTracingConfig;
  /**
   * #### Global alarm names to exclude from this function.
   */
  disabledGlobalAlarms?: string[];
  /**
   * #### Give this function its own HTTPS URL (no API Gateway needed).
   *
   * ---
   *
   * Simpler and cheaper than an API Gateway for single-function endpoints.
   * URL format: `https://{id}.lambda-url.{region}.on.aws`
   */
  url?: LambdaUrlConfig;
  /**
   * #### Put a CDN (CloudFront) in front of this function for caching and lower latency.
   *
   * ---
   *
   * Caches responses at edge locations worldwide. Reduces function invocations and bandwidth costs.
   */
  cdn?: CdnConfiguration;
  /**
   * #### Size of the `/tmp` directory in MB (512 - 10,240). Ephemeral per invocation.
   *
   * ---
   *
   * Increase if your function downloads/processes large files temporarily.
   *
   * @default 512
   */
  storage?: number;
  /**
   * #### Persistent file-system mounts shared across invocations and functions.
   *
   * ---
   *
   * Unlike `/tmp`, mounted file systems persist independently from the function runtime and can be
   * shared across multiple functions.
   * Requires `joinDefaultVpc: true` (Stacktape will remind you if you forget).
   */
  volumeMounts?: (LambdaEfsMount | LambdaS3FilesMount)[];
}


export interface LambdaUrlConfig {
  /**
   * #### Enable the function URL.
   */
  enabled: boolean;
  /**
   * #### CORS settings for the function URL. Overrides any CORS headers from the function itself.
   */
  cors?: LambdaUrlCorsConfig;
  /**
   * #### Who can call this URL.
   *
   * ---
   *
   * - `NONE` — public, anyone can call it.
   * - `AWS_IAM` — only authenticated AWS users/roles with invoke permission.
   *
   * @default NONE
   */
  authMode?: 'AWS_IAM' | 'NONE';
  /**
   * #### Stream the response progressively instead of buffering the entire response.
   *
   * ---
   *
   * Improves Time to First Byte and increases max response size from 6 MB to 20 MB.
   * Requires using the AWS streaming handler pattern in your code.
   */
  responseStreamEnabled?: boolean;
}


export interface LambdaUrlCorsConfig {
  /**
   * #### Enable CORS. When `true` with no other settings, uses permissive defaults (`*` for origins and methods).
   */
  enabled: boolean;
  /**
   * #### Allowed origins (e.g., `https://example.com`). Use `*` for any origin.
   *
   * @default ["*"]
   */
  allowedOrigins?: string[];
  /**
   * #### Allowed request headers (e.g., `Content-Type`, `Authorization`).
   */
  allowedHeaders?: string[];
  /**
   * #### Allowed HTTP methods (e.g., `GET`, `POST`).
   *
   * Function URLs answer CORS preflight (`OPTIONS`) requests themselves, so you don't need to list `OPTIONS`.
   * AWS doesn't accept it here, and Stacktape leaves it out if you list it.
   */
  allowedMethods?: HttpMethod[];
  /**
   * #### Allow cookies and credentials in cross-origin requests.
   */
  allowCredentials?: boolean;
  /**
   * #### Response headers accessible to browser JavaScript.
   */
  exposedResponseHeaders?: string[];
  /**
   * #### How long (seconds) browsers can cache preflight responses.
   */
  maxAge?: number;
}


export interface LambdaDeploymentConfig {
  /**
   * #### How traffic shifts from the old version to the new one.
   *
   * ---
   *
   * - **Canary**: Send 10% of traffic first, then all traffic after a wait period.
   * - **Linear**: Shift 10% of traffic at regular intervals.
   * - **AllAtOnce**: Instant switch (no gradual rollout).
   */
  strategy:
    | 'Canary10Percent5Minutes'
    | 'Canary10Percent10Minutes'
    | 'Canary10Percent15Minutes'
    | 'Canary10Percent30Minutes'
    | 'Linear10PercentEvery1Minute'
    | 'Linear10PercentEvery2Minutes'
    | 'Linear10PercentEvery3Minutes'
    | 'Linear10PercentEvery10Minutes'
    | 'AllAtOnce';
  /**
   * #### Function to run before traffic shifting begins (e.g., smoke tests).
   *
   * ---
   *
   * Must signal success/failure to CodeDeploy. If it fails, the deployment rolls back.
   */
  beforeAllowTrafficFunction?: string;
  /**
   * #### Function to run after all traffic has shifted (e.g., post-deploy validation).
   *
   * ---
   *
   * Must signal success/failure to CodeDeploy.
   */
  afterTrafficShiftFunction?: string;
}


export interface LambdaFunctionDestinations {
  /**
   * #### ARN to receive the result when the function succeeds (SQS, SNS, EventBus, or Lambda ARN).
   */
  onSuccess?: string;
  /**
   * #### ARN to receive error details when the function fails. Useful for dead-letter processing.
   */
  onFailure?: string;
}


export interface LambdaFunctionLogging extends LogForwardingBase {
  /**
   * #### Disable CloudWatch logging entirely.
   *
   * @default false
   */
  disabled?: boolean;
  /**
   * #### How many days to keep logs. Longer retention = higher storage cost.
   *
   * @default 90
   */
  retentionDays?: 1 | 3 | 5 | 7 | 14 | 30 | 60 | 90 | 120 | 150 | 180 | 365 | 400 | 545 | 731 | 1827 | 3653;
}


export interface LambdaEfsMount {
  /**
   * #### The type of the volume mount.
   */
  type: 'efs';
  /**
   * #### Properties for the EFS volume mount.
   */
  properties: LambdaEfsMountProps;
}


export interface LambdaEfsMountProps {
  /**
   * #### Name of the `efs-filesystem` resource defined in your config.
   */
  efsFilesystemName: string;

  /**
   * #### Subdirectory within the EFS filesystem to mount. Omit for full access.
   *
   * @default "/"
   */
  rootDirectory?: string;

  /**
   * #### Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/data`).
   */
  mountPath: string;
}


export interface LambdaS3FilesMount {
  /**
   * #### The type of the volume mount.
   */
  type: 's3files';
  /**
   * #### Properties for the S3 Files volume mount.
   */
  properties: LambdaS3FilesMountProps;
}


export interface LambdaS3FilesMountProps {
  /**
   * #### ARN of an existing S3 Files access point.
   */
  accessPointArn: string | Intrinsic;

  /**
   * #### Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/s3data`).
   */
  mountPath: string;
}
