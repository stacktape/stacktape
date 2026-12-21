import type { AgentCoreBrowser, AgentCoreCodeInterpreter, AgentCoreGateway, AgentCoreMemory, AgentCoreRuntime } from './agentcore';
import type { ApplicationLoadBalancer } from './application-load-balancers';
import type { AppSyncApi } from './appsync-apis';
import type { AstroWeb } from './astro-web';
import type { AwsCdkConstruct } from './aws-cdk-construct';
import type { Bastion } from './bastion';
import type { BatchJob } from './batch-jobs';
import type { Bucket } from './buckets';
import type { Convex } from './convex';
import type { CustomResourceDefinition, CustomResourceInstance } from './custom-resources';
import type { ContainerWorkloadContainerPackaging } from './deployment-artifacts';
import type { DeploymentScript } from './deployment-script';
import type { DynamoDbTable } from './dynamo-db-tables';
import type { DsqlDatabase } from './dsql-databases';
import type { DurableWorkflow } from './durable-workflows';
import type { EmailSender } from './email-senders';
import type { EdgeLambdaFunction } from './edge-lambda-functions';
import type { EfsFilesystem } from './efs-filesystem';
import type { EventBus } from './event-buses';
import type { LambdaFunction } from './functions';
import type { HostingBucket } from './hosting-buckets';
import type { HttpApiGateway } from './http-api-gateways';
import type { WebSocketApiGateway } from './websocket-api-gateways';
import type { KinesisStream } from './kinesis-streams';
import type { KafkaCluster } from './kafka-clusters';
import type { MongoDbAtlasCluster } from './mongo-db-atlas-clusters';
import type { ContainerEfsMount, ContainerHealthCheck, ContainerWorkload, ContainerWorkloadContainerBase, ContainerWorkloadContainerLogging, ContainerWorkloadResourcesConfig, ContainerWorkloadScaling } from './multi-container-workloads';
import type { NetworkLoadBalancer } from './network-load-balancer';
import type { NextjsWeb } from './nextjs-web';
import type { NuxtWeb } from './nuxt-web';
import type { OpenSearchDomain } from './open-search';
import type { Arn } from './primitives';
import type { PrivateService } from './private-services';
import type { Redis } from './redis';
import type { RelationalDatabase } from './relational-databases';
import type { RemixWeb } from './remix-web';
import type { SnsTopic } from './sns-topic';
import type { SolidStartWeb } from './solidstart-web';
import type { SqsQueue } from './sqs-queues';
import type { StateMachine } from './state-machines';
import type { SvelteKitWeb } from './sveltekit-web';
import type { SyntheticTest } from './synthetic-tests';
import type { TanStackWeb } from './tanstack-web';
import type { ResourceTracingConfig, TracingOptions } from './tracing';
import type { UpstashRedis } from './upstash-redis';
import type { UptimeCheck } from './uptime-checks';
import type { UserAuthPool } from './user-pools';
import type { WebAppFirewall } from './web-app-firewall';
import type { WebService } from './web-services';
import type { WorkerService } from './worker-services';
export type StacktapeResourceDefinition =
  | HostingBucket
  | NextjsWeb
  | AstroWeb
  | NuxtWeb
  | SvelteKitWeb
  | SolidStartWeb
  | TanStackWeb
  | RemixWeb
  | StacktapeWorkloadDefinition
  | RelationalDatabase
  | ApplicationLoadBalancer
  | AppSyncApi
  | NetworkLoadBalancer
  | HttpApiGateway
  | WebSocketApiGateway
  | Bucket
  | UserAuthPool
  | EventBus
  | Bastion
  | DynamoDbTable
  | DsqlDatabase
  | EmailSender
  | Redis
  | StateMachine
  | MongoDbAtlasCluster
  | CustomResourceInstance
  | CustomResourceDefinition
  | UpstashRedis
  | UptimeCheck
  | SyntheticTest
  | DeploymentScript
  | AwsCdkConstruct
  | SqsQueue
  | SnsTopic
  | WebAppFirewall
  | OpenSearchDomain
  | EfsFilesystem
  | KinesisStream
  | KafkaCluster
  | Convex
  | AgentCoreRuntime
  | AgentCoreMemory
  | AgentCoreGateway
  | AgentCoreBrowser
  | AgentCoreCodeInterpreter;


/**
 * #### Dev Mode Configuration
 *
 * ---
 *
 * Controls whether this resource runs locally or connects to the deployed AWS version
 * during `stacktape dev`.
 */
export interface DevModeConfig {
  /**
   * #### Use the deployed AWS resource instead of a local emulation.
   *
   * ---
   *
   * By default, databases, Redis, and DynamoDB run locally in Docker during dev mode.
   * Set to `true` to connect to the real deployed resource instead (must be deployed first).
   *
   * Useful when local emulation doesn't match production behavior closely enough,
   * or when you need to work with real data.
   *
   * @default false
   */
  remote?: boolean;
}


export interface DomainConfiguration {
  /**
   * #### Your domain name (e.g., `mydomain.com` or `api.mydomain.com`), or a name under `stacktape-app.com`.
   *
   * ---
   *
   * Don't include the protocol (`https://`). Your own domain must have a Route53 hosted zone
   * in your AWS account, with your registrar's nameservers pointing to it.
   *
   * Stacktape automatically creates a DNS record and provisions a free TLS certificate.
   *
   * A name such as `myshop.stacktape-app.com` replaces the resource's automatic Stacktape address and needs no
   * domain of your own. It needs the Stacktape Console, belongs to whichever stack claims it first, and can't share
   * the list with your own domains.
   */
  domainName: string;
  /**
   * #### Use your own TLS certificate instead of the auto-generated one.
   *
   * ---
   *
   * Provide the ARN of an ACM certificate from your AWS account.
   * Only needed if you have specific certificate requirements (e.g., EV/OV certs).
   * By default, Stacktape provisions and renews free certificates automatically.
   */
  customCertificateArn?: string;
  /**
   * #### Skip DNS record creation for this domain.
   *
   * ---
   *
   * Set to `true` if you manage DNS records yourself (e.g., through Cloudflare or another DNS provider).
   * Stacktape will still provision the TLS certificate but won't touch your DNS.
   *
   * @default false
   */
  disableDnsRecordCreation?: boolean;
}


export type StacktapeWorkloadDefinition =
  | LambdaFunction
  | ContainerWorkload
  | BatchJob
  | WebService
  | PrivateService
  | WorkerService
  | EdgeLambdaFunction
  | DurableWorkflow;


/**
 * #### Escape hatch to modify the underlying CloudFormation resources Stacktape creates.
 *
 * ---
 *
 * Each key is the logical ID of one of the resource's CloudFormation child resources, as it appears in the template
 * (`stacktape synth` writes it). Each path inside it is relative to that child resource's `Properties`: write
 * `StorageEncrypted`, not `Properties.StorageEncrypted`. Use dot-notation for nested properties.
 *
 * For example, to reach `Resources.MainTableGlobalTable.Properties.TimeToLiveSpecification.Enabled` in the
 * synthesized template, use the logical ID `MainTableGlobalTable` and the path `TimeToLiveSpecification.Enabled`.
 */
export type ResourceOverrides = {
  [cfLogicalName: string]: { [resourcePath: string]: unknown };
};


export interface Hooks {
  /**
   * #### Scripts to run before deploying. Common use: build frontend, lint code.
   */
  beforeDeploy?: NamedScriptLifecycleHook[];
  /**
   * #### Scripts to run after deploying. Common use: run database migrations, seed data.
   */
  afterDeploy?: NamedScriptLifecycleHook[];
  /**
   * #### Scripts to run before deleting the stack. Common use: export data, clean up external resources.
   *
   * ---
   *
   * Only runs when `--config` and `--stage` are provided to the delete command.
   */
  beforeDelete?: NamedScriptLifecycleHook[];
  /**
   * #### Scripts to run after deleting the stack.
   *
   * ---
   *
   * Only runs when `--config` and `--stage` are provided to the delete command.
   */
  afterDelete?: NamedScriptLifecycleHook[];
  /**
   * #### `stacktape bucket sync` ignores this hook. Run `stacktape script run` before syncing instead.
   */
  beforeBucketSync?: NamedScriptLifecycleHook[];
  /**
   * #### `stacktape bucket sync` ignores this hook. Run `stacktape script run` after syncing instead.
   */
  afterBucketSync?: NamedScriptLifecycleHook[];
  /**
   * #### Scripts to run before starting dev mode.
   */
  beforeDev?: NamedScriptLifecycleHook[];
  /**
   * #### Scripts to run after dev mode exits.
   */
  afterDev?: NamedScriptLifecycleHook[];
}


export interface LifecycleHookBase {
  /**
   * #### Skip this hook in CI/CD environments (GitHub Actions, GitLab CI, and similar systems).
   *
   * ---
   *
   * Useful for hooks that only make sense locally (e.g., opening a browser, interactive prompts).
   *
   * @default false
   */
  skipOnCI?: boolean;
  /**
   * #### Skip this hook when running locally; only run in CI/CD.
   *
   * ---
   *
   * Useful for CI-only tasks (e.g., uploading test reports, notifying Slack).
   *
   * @default false
   */
  skipOnLocal?: boolean;
  /**
   * #### What happens when the script fails.
   *
   * ---
   *
   * - `fail`: the command stops and exits with an error, and the hooks listed after this one don't run. When an
   *   `afterDeploy` hook fails, the deployment has already finished and stays live. The command still exits with an
   *   error, so a CI job fails.
   * - `continue`: the failure is printed as a warning and the command carries on.
   *
   * Use `continue` for work that must not fail a deploy, such as sending a notification.
   *
   * @default "fail"
   */
  onFailure?: 'fail' | 'continue';
}


// interface InlineScriptLifecycleHook extends Script, LifecycleHookBase {}

export interface NamedScriptLifecycleHook extends LifecycleHookBase {
  /**
   * #### Script Name
   *
   * ---
   *
   * The name of the script to execute. The script must be defined in the `scripts` section of your configuration.
   */
  scriptName: string;
}


/**
 * #### A local script with secure tunneling through a bastion host.
 *
 * ---
 *
 * This script type runs locally but tunnels connections to resources through a bastion server.
 * It provides a secure, encrypted connection to resources that are only accessible within the VPC,
 * such as private databases or Redis clusters.
 *
 * The environment variables injected by `connectTo` are automatically adjusted to use the tunneled endpoints.
 */
export interface LocalScriptWithBastionTunneling {
  type: 'local-script-with-bastion-tunneling';
  properties: LocalScriptWithBastionTunnelingProps;
}


export interface LocalScriptWithBastionTunnelingProps extends LocalScriptProps {
  /**
   * #### Bastion Resource Name
   *
   * ---
   *
   * The name of the bastion resource to use for tunneling to protected resources.
   */
  bastionResource?: string;
}


/**
 * #### A script that runs remotely on a bastion server.
 *
 * ---
 *
 * Bastion scripts are executed on a bastion server within your VPC, not on your local machine.
 * Logs from the script's execution are streamed in real-time to your terminal.
 *
 * This is useful for running commands that need direct access to VPC resources
 * or for ensuring consistent execution environments across different machines.
 */
export interface BastionScript {
  type: 'bastion-script';
  properties: BastionScriptProps;
}


export interface BastionScriptProps extends ScriptEnvProps {
  /**
   * #### Bastion Resource Name
   *
   * ---
   *
   * The name of the bastion resource on which the commands will be executed.
   */
  bastionResource?: string;
  /**
   * #### Execute Command
   *
   * ---
   *
   * A single terminal command to execute on the bastion host. Logs from the execution are streamed to your terminal.
   *
   * You can use either `executeCommand` or `executeCommands`, but not both.
   */
  executeCommand?: string;
  /**
   * #### Execute Commands
   *
   * ---
   *
   * A list of terminal commands to execute sequentially as a script on the bastion host. Logs from the execution are streamed to your terminal.
   *
   * You can use either `executeCommand` or `executeCommands`, but not both.
   */
  executeCommands?: string[];
  /**
   * #### Working Directory
   *
   * ---
   *
   * The directory on the bastion host where the command will be executed.
   *
   * @default "/"
   */
  cwd?: string;
}


/**
 * #### A script that runs on your local machine.
 *
 * ---
 *
 * Local scripts are executed on the same machine where the Stacktape command is run.
 * They are useful for tasks like building your application, running database migrations, or other automation.
 *
 * The script must define one of the following: `executeCommand`, `executeScript`, `executeCommands`, or `executeScripts`.
 */
export interface LocalScript {
  type: 'local-script';
  properties: LocalScriptProps;
}


export interface LocalScriptProps extends ScriptEnvProps {
  /**
   * #### Execute Script
   *
   * ---
   *
   * The path to a script file to execute. The script can be written in JavaScript, TypeScript, or Python and runs in a separate process.
   *
   * JavaScript and TypeScript files run with `bun` when it is on `PATH`, and otherwise with the runtime built into Stacktape, so they need nothing installed. Python files run with `python` or `python3`, or with the executable set by `stacktape defaults set`. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.
   */
  executeScript?: string;
  /**
   * #### Execute Command
   *
   * ---
   *
   * A single terminal command to execute in a separate shell process.
   *
   * The command runs on the machine executing the Stacktape command. Be aware of potential differences between local and CI environments (e.g., OS, shell). You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.
   */
  executeCommand?: string;
  /**
   * #### Execute Scripts
   *
   * ---
   *
   * A list of script files to execute sequentially. Each script runs in a separate process.
   *
   * The scripts can be written in JavaScript, TypeScript, or Python, and run as described for `executeScript`. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.
   */
  executeScripts?: string[];
  /**
   * #### Execute Commands
   *
   * ---
   *
   * A list of terminal commands to execute sequentially. Each command runs in a separate shell process.
   *
   * The commands run on the machine executing the Stacktape command. Be aware of potential differences between environments. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.
   */
  executeCommands?: string[];
  /**
   * #### Working Directory
   *
   * ---
   *
   * The directory where the script or command will be executed.
   *
   * @default The directory where the Stacktape command was executed.
   */
  cwd?: string;
  /**
   * #### Standard I/O Mode
   *
   * ---
   *
   * Controls how Stacktape connects the script process to the terminal.
   *
   * - `capture` streams stdout and stderr through Stacktape's progress UI and does not give the script terminal input.
   * - `inherit` temporarily hands the terminal to the script, including stdin. Use this for interactive programs.
   * - `ignore` suppresses all script standard I/O.
   *
   * `inherit` temporarily hides the dashboard and restores it after the script exits.
   *
   * @default capture
   */
  stdioMode?: 'capture' | 'inherit' | 'ignore';
}


export interface ScriptEnvProps {
  /**
   * #### Connect To
   *
   * ---
   *
   * A list of resources the script needs to interact with. Stacktape automatically injects environment variables with connection details for each specified resource.
   *
   * Environment variable names are in the format `STP_[RESOURCE_NAME]_[VARIABLE_NAME]` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`).
   *
   * **Injected Variables by Resource Type:**
   * - **`Bucket`**: `NAME`, `ARN`
   * - **`DynamoDbTable`**: `NAME`, `ARN`, `STREAM_ARN`
   * - **`MongoDbAtlasCluster`**: `CONNECTION_STRING`
   * - **`RelationalDatabase`**: `CONNECTION_STRING`, `JDBC_CONNECTION_STRING`, `HOST`, `PORT`. For Aurora clusters, `READER_CONNECTION_STRING`, `READER_JDBC_CONNECTION_STRING`, and `READER_HOST` are also included.
   * - **`Redis`**: `HOST`, `READER_HOST`, `PORT`
   * - **`EventBus`**: `ARN`
   * - **`Function`**: `ARN`
   * - **`BatchJob`**: `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`
   * - **`UserAuthPool`**: `ID`, `CLIENT_ID`, `ARN`
   * - **`SnsTopic`**: `ARN`, `NAME`
   * - **`SqsQueue`**: `ARN`, `NAME`, `URL`
   * - **`UpstashKafkaTopic`**: `TOPIC_NAME`, `TOPIC_ID`, `USERNAME`, `PASSWORD`, `TCP_ENDPOINT`, `REST_URL`
   * - **`UpstashRedis`**: `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`
   * - **`PrivateService`**: `ADDRESS`
   * - **`WebService`**: `URL`
   */
  connectTo?: string[];
  /**
   * #### Environment Variables
   *
   * ---
   *
   * A list of environment variables to pass to the script or command.
   *
   * Values can be:
   * - A static string, number, or boolean.
   * - The result of a [custom directive](https://docs.stacktape.com/configuration/variables-and-reuse/#custom-directives).
   * - A reference to another resource's parameter using the [`$ResourceParam` directive](https://docs.stacktape.com/configuration/referenceable-parameters/).
   * - A value from a [secret](https://docs.stacktape.com/configuration/secrets/) using the [`$Secret` directive](https://docs.stacktape.com/configuration/directives/#secret).
   */
  environment?: EnvironmentVar[];
  /**
   * #### Assume Role of Resource
   *
   * ---
   *
   * The name of a deployed resource whose IAM role the script should assume. This grants the script the same permissions as the specified resource.
   *
   * The resource must be deployed before the script is executed. Stacktape injects temporary AWS credentials as environment variables, which are automatically used by most AWS SDKs and CLIs.
   *
   * **Supported Resource Types:**
   * - `function`
   * - `batch-job`
   * - `worker-service`
   * - `web-service`
   * - `private-service`
   * - `multi-container-workload`
   * - `nextjs-web`
   * - `astro-web`
   * - `nuxt-web`
   * - `sveltekit-web`
   * - `solidstart-web`
   * - `tanstack-web`
   * - `remix-web`
   */
  assumeRoleOfResource?: string;
}


export interface DirectiveDefinition {
  /**
   * #### Directive Name
   *
   * ---
   *
   * The name of the custom directive.
   */
  name: string;
  /**
   * #### File Path
   *
   * ---
   *
   * The path to the file where the directive is defined, in the format `{file-path}:{handler}`.
   *
   * If the `{handler}` is omitted:
   * - For `.js` and `.ts` files, the `default` export is used.
   * - For `.py` files, the `main` function is used.
   */
  filePath: string;
}


export interface SecurityScanningConfig {
  /**
   * #### Turns security scanning on or off for this stack.
   *
   * ---
   *
   * When enabled, every deployment evaluates the resolved configuration against Stacktape's security rules, records
   * which packages the source tree and the rebuilt container images use (a CycloneDX inventory stored in the stack's
   * deployment bucket), and reports the findings and the inventory's location to the Security section of the
   * Stacktape Console, which grades the packages against known vulnerabilities. Findings describe risky settings,
   * for example a database reachable from the internet or a secret stored as a plain environment variable. When
   * disabled, nothing is evaluated, recorded or uploaded for this stack.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * #### Limits security scanning to the listed stages.
   *
   * ---
   *
   * When omitted or empty, every stage is scanned. Stage names are matched exactly.
   */
  stages?: string[];
}

export interface ErrorTrackingConfig {
  /**
   * #### Records runtime errors from this stack's logs in the Stacktape Console.
   *
   * ---
   *
   * When enabled, every deployment subscribes the stack's function and container log groups to Stacktape's error
   * detector. Matching error lines are grouped into issues (one per distinct error and resource) with their stack
   * traces and occurrence counts, shown on the Error tracking page and by `stacktape error list`.
   *
   * What leaves your AWS account per error: the error message and type, the stack frames, the matching log line and
   * the request id. Known shapes of sensitive data (secrets and tokens, values under sensitive key names such as
   * `password` or `authorization`, email addresses, IP addresses, card numbers and user home paths) are masked before
   * the event is sent. Logs themselves stay in your account.
   *
   * When disabled, no log subscriptions are created for this stack and nothing is sent. The Console also has an
   * organization-wide switch that turns error tracking off for every stack at once.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * #### Stages that record errors. When omitted or empty, every stage does.
   *
   * ---
   *
   * Use it to keep short-lived preview stages out of the Error tracking page while production and staging report.
   */
  stages?: string[];
}

export interface DeploymentConfig {
  /**
   * #### Security scanning of this stack's configuration on every deployment.
   *
   * ---
   *
   * Enabled by default for every stage. The findings appear in the deploy output and in the Security section of
   * the Stacktape Console, where they can be reviewed, ignored or turned into organization-wide guardrails. Turn
   * scanning off for a stack, or limit it to selected stages, when a stack must not report anything. An
   * organization administrator can also choose per AWS account, in the Console's security settings, to skip the
   * dependency checks or turn scanning off; that choice applies to every stack deployed into the account.
   */
  securityScanning?: SecurityScanningConfig;
  /**
   * #### Error tracking: runtime errors read from this stack's logs and grouped in the Console.
   *
   * ---
   *
   * On by default for every stage when the deployment uses the Console. Turn it off here, or limit it to some stages.
   * See `ErrorTrackingConfig` for what is sent and how sensitive text is masked.
   */
  errorTracking?: ErrorTrackingConfig;
  /**
   * #### Prevents accidental stack deletion. Must be disabled before you can delete.
   *
   * ---
   *
   * Recommended for production stacks. To delete a protected stack, first deploy with
   * `terminationProtection: false`, then run the delete command.
   *
   * @default false
   */
  terminationProtection?: boolean;
  /**
   * #### IAM role for CloudFormation to assume during create/update/delete operations.
   *
   * ---
   *
   * Use this when your deploy user has limited permissions and CloudFormation needs
   * a more privileged role to manage resources. The role is persisted across deployments
   * and reused for delete/rollback even if removed from config later.
   *
   * The deploy user itself still creates and deletes the stack's deployment bucket
   * (`stp-deployment-bucket-*`) and ECR repository (`*-stp-multi-container-workload-repo`):
   * it needs `s3:CreateBucket`, `s3:PutBucketPolicy`, `s3:PutBucketCORS`,
   * `s3:PutAccelerateConfiguration`, `s3:PutBucketTagging`, `s3:DeleteBucket`,
   * `ecr:CreateRepository`, `ecr:PutLifecyclePolicy`, `ecr:TagResource` and
   * `ecr:DeleteRepository` on them, besides reading and writing their contents.
   */
  cloudformationRoleArn?: Arn;
  /**
   * #### Alarms that trigger automatic rollback if they fire during deployment.
   *
   * ---
   *
   * Specify alarm names (from `alarms` section) or ARNs. The alarm must already exist -
   * a newly created alarm only takes effect on the *next* deployment.
   *
   * Use with `monitoringTimeAfterDeploymentInMinutes` to keep watching after deploy completes.
   * Setting rollback alarms turns on `autoRollback`.
   */
  triggerRollbackOnAlarms?: string[];
  /**
   * #### How long (in minutes) to monitor rollback alarms after deployment completes.
   *
   * ---
   *
   * If an alarm fires during this window, the stack rolls back automatically.
   * Only useful when `triggerRollbackOnAlarms` is configured. A monitoring period turns on `autoRollback`.
   *
   * @default 0
   */
  monitoringTimeAfterDeploymentInMinutes?: number;
  /**
   * #### Roll a failed deployment back automatically instead of keeping what it created.
   *
   * ---
   *
   * By default, a failed deployment keeps every resource it created or updated, and the next
   * deployment continues from the failure. An update that replaces existing resources still rolls
   * back, because CloudFormation can only replace resources in a deployment it may roll back. A failed first deployment keeps, for example, a database
   * that took minutes to create; a failed update keeps the resources that updated. Fix the error and
   * deploy again. To undo a failed update instead, run `stacktape stack recover`; to remove a failed
   * first deployment, run `stacktape delete`.
   *
   * With `autoRollback: true`, a failed update rolls back to the last successful deployment and a
   * failed first deployment deletes the stack. It is on by default when `triggerRollbackOnAlarms` or
   * `monitoringTimeAfterDeploymentInMinutes` is set, and cannot be turned off then.
   * The `--auto-rollback` flag of `stacktape deploy` overrides it for one deployment.
   *
   * @default false
   */
  autoRollback?: boolean;
  /**
   * #### SNS topic ARNs to receive CloudFormation stack events during deployment.
   *
   * ---
   *
   * Useful for monitoring deployments in external systems (Slack, PagerDuty, etc.).
   */
  publishEventsToArn?: Arn[];
  /**
   * #### How many old deployment artifacts (Lambda bundles, container images) to keep.
   *
   * ---
   *
   * Older versions are cleaned up automatically. Lower values save storage costs,
   * higher values make it easier to roll back to previous versions.
   *
   * @default 10
   */
  previousVersionsToKeep?: number;
  /**
   * #### Disable faster uploads via S3 Transfer Acceleration.
   *
   * ---
   *
   * Transfer Acceleration routes uploads through the nearest AWS edge location
   * for faster deploys, especially from distant regions. Adds a small cost per GB.
   * Automatically disabled in regions where it's not available.
   *
   * @default false
   */
  disableS3TransferAcceleration?: boolean;
}


export interface StackConfig {
  /**
   * #### Custom values to display and save after each deployment.
   *
   * ---
   *
   * Use outputs to surface dynamic values like API URLs, database endpoints, or resource ARNs
   * that are only known after deployment. Outputs are:
   * - Printed in the terminal after deploy
   * - Saved to the stack info JSON file
   * - Optionally exported for cross-stack references (via `export: true`)
   */
  outputs?: StackOutput[];
  /**
   * #### Tags applied to every AWS resource in this stack.
   *
   * ---
   *
   * Useful for cost tracking, access control, and organization. Stacktape automatically
   * adds `projectName`, `stage`, and `stackName` tags — your custom tags are merged on top.
   *
   * Max 45 tags.
   */
  tags?: CloudformationTag[];
  /**
   * #### Stop saving stack info to a local file after each deployment.
   *
   * ---
   *
   * By default, Stacktape saves resource details and custom outputs to
   * `.stacktape-stack-info/{stackName}.json` after every deploy.
   *
   * @default false
   */
  disableStackInfoSaving?: boolean;
  /**
   * #### Directory for the stack info JSON file.
   *
   * ---
   *
   * Relative to the project root.
   *
   * @default ".stacktape-stack-info/"
   */
  stackInfoDirectory?: string;
  /**
   * #### VPC configuration: the shared non-production network, or an existing VPC to reuse.
   */
  vpc?: VpcSettings;
  /**
   * #### NAT: outbound internet for workloads in the private subnets.
   *
   * ---
   *
   * Who uses it:
   * - container workloads with `usePrivateSubnetsWithNAT: true` (they cannot run without it, so setting that flag
   *   requires `nat`);
   * - Lambda functions with `joinDefaultVpc: true`, which have no internet access at all until `nat` is set;
   * - AgentCore runtimes that connect to VPC-only resources.
   *
   * Pick `ec2` (one small instance, ~$7/month, no failover), `ha-ec2` (one instance per availability zone with
   * automatic failover, ~$7/month per zone) or `gateway` (AWS-managed NAT Gateways, ~$32/month per zone plus
   * $0.045 per GB). Switching between kinds keeps the VPC and subnets, but the public IPs change.
   *
   * With `vpc.reuseVpc`, the reused VPC's own NAT is used and this setting creates nothing; set it to any kind to
   * place this stack's VPC functions in the reused VPC's private subnets.
   */
  nat?: NatConfig;
  /**
   * #### Stack-wide distributed tracing default.
   *
   * ---
   *
   * Applies to every resource in the stack that supports tracing. Individual resources can override
   * it with their own `tracing` property (`false` opts a resource out). Enabling tracing requires no
   * code changes for Lambda-based resources — Stacktape attaches the OpenTelemetry instrumentation
   * automatically.
   */
  tracing?: TracingOptions;
  /**
   * Explicitly classifies this stack's stage as production or not.
   *
   * The classification drives everything that treats production differently: error-tracking
   * incidents (every production error group enters the incident queue), the stricter
   * delete-production permission, deploy gates, AI remediation autonomy limits, and the severity
   * of security findings (a database reachable from the internet is `HIGH` in production and `LOW`
   * elsewhere; production-only findings such as missing deletion protection are listed by
   * `stacktape validate` but not reported for other stages).
   *
   * When omitted, the type chosen when the stage was created in the Stacktape Console decides.
   * Without either, Stacktape infers it from the stage name: `prod`, `production`, `prd`, and `live`
   * (case-insensitive, including segmented variants like `prod-eu` or `client-a-prod` and numbered
   * ones like `prod2`) count as production, while names carrying a rehearsal marker (`pre-prod`,
   * `prod-test`, `staging-live`) do not. Set it explicitly when your naming does not follow those
   * conventions.
   *
   * In YAML, a type written here also decides `$IsProd()` and `$IfProd()`. In TypeScript, `isProd` goes by the stage
   * name only, because the config function runs before this value is known.
   *
   * > This is a per-stage classification: with a TypeScript config, branch on the `stage` argument
   * > to return different values for different stages.
   */
  stageType?: 'production' | 'non-production';
  /**
   * #### Stops this stage when nobody needs it, and starts it again.
   *
   * ---
   *
   * For stages that are not production: a staging or test stage usually runs all night and all weekend for nobody.
   * With `awakeHours`, Stacktape stops the stage's containers, databases, NAT instances and bastion outside those
   * hours and starts them again in time. With `whenIdle`, it sleeps when nobody uses it and wakes when someone opens
   * its address or work arrives in a worker's queue. Without either, the stage sleeps and wakes only when you say so:
   * `stacktape stage sleep`, `stacktape stage wake`, or the buttons in the Stacktape Console.
   *
   * **What stops:**
   *
   * - Containers on Fargate with rolling updates (`web-service`, `private-service`, `worker-service`,
   *   `multi-container-workload`): their tasks go to 0.
   * - Databases: an Aurora Serverless v2 database with `minCapacity: 0` (the default) pauses by itself once nothing
   *   is connected. Other Aurora clusters and RDS instances are stopped.
   * - The stage's own NAT instances (`nat: ec2` or `ha-ec2`) and its bastion.
   *
   * **What keeps running and keeps billing:** load balancers, NAT gateways, Redis, OpenSearch, containers on EC2
   * or with `deployment` (blue/green), a database with read replicas, the storage and backups of a stopped database,
   * and everything billed by use. A sleeping stage costs less, not nothing. `stacktape stage status` lists what
   * still bills.
   *
   * **Functions keep working.** Functions, schedules and queue triggers are not stopped. A function that runs
   * while the stage sleeps and needs a stopped database fails: list it in `keepAwake`.
   *
   * **Queues.** A queue that a sleeping worker reads must keep messages for at least an hour, or the worker must be in
   * `keepAwake`: a message waits up to 5 minutes for the check and a few more while the stage wakes.
   *
   * **Deploys.** A deploy, rollback or delete wakes the stage first and says so. After a wake by a deploy or by
   * hand, the stage stays awake for 2 hours, then follows `awakeHours` again.
   *
   * Only a stage that is clearly not production sleeps: `stageType: non-production`, a stage created as
   * non-production in the Console, or a stage name such as `staging`, `dev`, `test` or `pr-123`. A name that says
   * nothing (for example `main`) counts as production. A production stage ignores `sleep` and stays awake, so one
   * config can deploy both staging and production.
   *
   * **Previews.** A preview deploy (`stacktape deploy --preview`, and every pull-request deploy of the Stacktape
   * Console) gets `whenIdle: true` unless the config sets `whenIdle` itself. `sleep: false` turns sleep off, also for
   * previews.
   */
  sleep?: StageSleep | false;
  /**
   * Alerts when a resource of this stage spends far above its own normal, and can stop the cause when it can be
   * stopped without losing work.
   *
   * Every five minutes a small function in the stack estimates what each function, container service, Aurora
   * Serverless database, on-demand DynamoDB table, HTTP API, log group, NAT gateway and CDN spends an hour, from
   * CloudWatch metrics and list prices. When one spends far above its normal for two five-minute windows in a row,
   * you get an alert, usually 10 to 20 minutes after it started. It goes to the Stacktape Console and to the channels
   * of your organization-wide alarms.
   *
   * It does not put a bound on your bill. It sees only the meters listed above, the estimate leaves some charges out,
   * and an alert comes minutes after the spending started.
   *
   * The monitoring itself costs money: about $0.09 a month for each metric it reads (three per function), plus about
   * $0.45 a month for the stack. A stack with 20 functions costs about $6 a month. The deploy prints the estimate for
   * your stack.
   */
  spendProtection?: SpendProtection;
}

export interface SpendProtection {
  /**
   * When to alert.
   *
   * A resource needs 24 hours of history before Stacktape knows its normal. Until then, it alerts only when the
   * resource spends more than `minimumUsdPerHour`. After that, it alerts when the resource spends more than
   * `timesNormal` times its normal and more than `minimumUsdPerHour`.
   *
   * `false` turns spend protection off for this stage.
   *
   * @default true
   */
  alarm?: boolean | SpendProtectionAlarm;
  /**
   * What to do about a cause that can be stopped without losing work.
   *
   * - `ask`: propose the stop and wait for a person to approve it.
   * - `automatic`: stop it right away, but only by disabling the queue trigger of a function whose only way in is one
   *   SQS queue of this stack (messages wait in the queue). Setting a function's concurrency to 0 always waits for a
   *   person. Container services are only alerted on: the alert says how to lower the service's maximum number of
   *   tasks in the config.
   * - `never`: only alert.
   *
   * Left out, it is `automatic` on a stage that is known not to be production (`stageType: non-production`, the type
   * chosen in the Console, or a name such as `dev` or `staging`), and `ask` everywhere else. A launch or a scheduled
   * batch can look like a runaway, which is why production asks.
   *
   * Nothing is stopped within 30 minutes after a deploy finishes, or before a resource has 24 hours of history. Every
   * stop ends by itself after at most 24 hours, earlier for a queue whose messages would otherwise expire, and
   * `stacktape spend undo` ends it at any time. A deploy or a rollback ends every stop and drops every proposal.
   */
  stop?: 'never' | 'ask' | 'automatic';
}

export interface SpendProtectionAlarm {
  /**
   * How many times its normal a resource must spend before it alerts.
   *
   * The normal is a busy five minutes of the last 7 days: the 99th percentile of its five-minute estimates, leaving
   * out earlier alerts.
   *
   * @default 5
   */
  timesNormal?: number;
  /**
   * The spend in US dollars an hour below which nothing alerts, whatever its normal. Before a resource has 24 hours
   * of history, it alerts only above this.
   *
   * @default 1
   */
  minimumUsdPerHour?: number;
}

export type Weekday = 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';

export interface StageSleepAwakeHours {
  /**
   * #### The time zone of `from` and `to`, as an IANA name such as `Europe/Prague` or `America/New_York`.
   *
   * ---
   *
   * The hours follow the clock people in that zone see, daylight saving time included. On the day the clocks go
   * forward, a time that does not exist takes effect that much later (`02:30` becomes `03:30`). On the day they go
   * back, a time that happens twice takes effect the first time.
   */
  timezone: string;
  /**
   * #### The days the stage is awake on. Monday to Friday when omitted.
   *
   * ---
   *
   * A day is the day the awake hours start on. With `from: '22:00'` and `to: '06:00'`, `friday` means Friday 22:00
   * to Saturday 06:00.
   *
   * @default ["monday", "tuesday", "wednesday", "thursday", "friday"]
   */
  days?: Weekday[];
  /**
   * #### When the stage wakes up, as `HH:MM` on a 24-hour clock, for example `08:00`.
   *
   * ---
   *
   * The stage starts waking at this time. Containers take a minute or two; a stopped database takes several
   * minutes. Set it early enough for the first person.
   */
  from: string;
  /**
   * #### When the stage goes to sleep, as `HH:MM` on a 24-hour clock, for example `19:00`.
   *
   * ---
   *
   * A time earlier than `from` is on the next day. Use `24:00` for the end of the day: `from: '00:00'` with
   * `to: '24:00'` keeps the stage awake for the whole of each listed day.
   */
  to: string;
}

export interface StageSleepWhenIdle {
  /**
   * #### How long the stage must go unused before it sleeps, in minutes. At least 10.
   *
   * ---
   *
   * A deploy and a wake start the count again. A short time saves more and makes the next visitor wait more often.
   *
   * @default 30
   */
  afterMinutes?: number;
}

export interface StageSleep {
  /**
   * #### The hours the stage is awake. Outside them it sleeps.
   *
   * ---
   *
   * Stacktape checks every 5 minutes, so a change happens up to 5 minutes after the time you set. Without
   * `awakeHours` nothing happens by itself: use `stacktape stage sleep` and `stacktape stage wake`.
   */
  awakeHours?: StageSleepAwakeHours;
  /**
   * #### Puts the stage to sleep when nobody uses it, and wakes it when someone opens it or work arrives.
   *
   * ---
   *
   * The stage sleeps after `afterMinutes` (30 by default) without requests at its HTTP APIs, load balancers, function
   * URLs and CDNs, without messages waiting in or taken from the queues its workers connect to, and without a deploy or a
   * wake. When someone opens its address while
   * it sleeps, they see a page that says the stage is waking up and how long that takes; it reloads by itself. Other
   * requests get `503 Service Unavailable` with `Retry-After`. Nothing a sleeping stage receives is passed on later:
   * a request that arrives while it sleeps is answered and dropped. A message that arrives in a worker's queue wakes the
   * stage, and the worker picks it up once it runs.
   *
   * With `awakeHours` as well, the stage stays awake inside the awake hours whatever the traffic. Outside them it
   * sleeps once nobody uses it, and a visit or a queue message wakes it.
   *
   * Functions keep running while the stage sleeps, so what they connect to (`connectTo`) keeps running too. The deploy
   * says which resources that is.
   *
   * Every request counts as use, except the probes of the uptime checks in the config: an outside monitor or a
   * dashboard that polls every 30 seconds keeps the stage awake. While the stage sleeps, known monitors and bots, `HEAD`
   * requests and requests to a load balancer's IP address are answered without waking it, and so are requests to the
   * AWS address (`*.elb.amazonaws.com`) of a public load balancer without custom domains or certificates.
   *
   * Containers take about a minute to wake, a stage with a stopped database several minutes. Not for WebSockets: while
   * the stage sleeps, a WebSocket connection cannot open. Behind a load balancer a request body larger than 1 MB is
   * refused while the stage sleeps.
   *
   * Checking for traffic reads CloudWatch metrics every 5 minutes while the stage is awake: about $0.09 a month for
   * each HTTP API, load balancer, function URL and CDN of the stage, and twice that for each queue.
   */
  whenIdle?: boolean | StageSleepWhenIdle;
  /**
   * #### Resources that are never stopped, by name.
   *
   * ---
   *
   * What a listed resource connects to (`connectTo`) keeps running as well, and so do the stage's NAT instances.
   * Use it for a function or a worker that must run at night: list the function, and the database it connects to
   * stays up.
   */
  keepAwake?: string[];
}


export interface VpcReuseConfig {
  /**
   * #### Project name of the stack whose VPC you want to share.
   *
   * ---
   *
   * Must be used together with `stage`. Cannot be combined with `vpcId`.
   */
  projectName?: string;
  /**
   * #### Stage of the stack whose VPC you want to share.
   *
   * ---
   *
   * Must be used together with `projectName`. Cannot be combined with `vpcId`.
   */
  stage?: string;
  /**
   * #### Direct VPC ID to reuse (e.g., `vpc-1234567890abcdef0`).
   *
   * ---
   *
   * Use this to connect to a VPC not managed by Stacktape. Cannot be combined
   * with `projectName`/`stage`.
   *
   * The VPC must use a private CIDR range (10.x, 172.16-31.x, or 192.168.x)
   * and have at least 3 public subnets (subnets with a route to an Internet Gateway).
   */
  vpcId?: string;
}


export interface NatSettings {
  /**
   * #### Which kind of NAT the stack runs.
   *
   * ---
   *
   * - **ec2**: one small EC2 instance (`t4g.nano` by default) managed by Stacktape. About $7/month, no per-GB
   *   charge. If the instance dies, AWS replaces it, which takes about three minutes without outbound internet.
   * - **ha-ec2**: one such instance per availability zone (two by default) with automatic failover. About $7/month
   *   per zone. When an instance fails, Stacktape routes its zone through another zone's instance within about a
   *   minute and routes back once the replacement is healthy; outbound calls from that zone fail during that minute
   *   and open connections are reset.
   * - **gateway**: AWS-managed NAT Gateways, one per availability zone. About $32/month per zone plus $0.045 per GB
   *   processed. No instances, scales to 100 Gbps; the choice for high sustained throughput and strict uptime.
   *
   * The shorthand `nat: ha-ec2` is the same as `nat: { type: ha-ec2 }`.
   */
  type: 'ec2' | 'ha-ec2' | 'gateway';
  /**
   * #### EC2 instance size of the NAT instances (`ec2` and `ha-ec2` only).
   *
   * ---
   *
   * Must be an arm64 (Graviton) size, for example `t4g.nano`, `t4g.micro`, `t4g.small` or `c7gn.medium`.
   * `t4g.nano` bursts to 5 Gbps and is enough for most applications; pick a larger size for sustained
   * high throughput.
   *
   * @default t4g.nano
   */
  instanceSize?: string;
  /**
   * #### How many availability zones get their own NAT (`ha-ec2` and `gateway` only).
   *
   * ---
   *
   * - **2**: Balanced cost and availability.
   * - **3**: Highest availability.
   *
   * Each NAT gets a static Elastic IP that persists across deployments —
   * useful for IP whitelisting with external services.
   *
   * @default 2
   */
  availabilityZones?: 2 | 3;
}

/**
 * #### NAT for the stack's private subnets: `ec2`, `ha-ec2` or `gateway`, or an object with more settings.
 */
export type NatConfig = 'ec2' | 'ha-ec2' | 'gateway' | NatSettings;

export interface VpcSettings {
  /**
   * #### Share a VPC with another Stacktape stack or use an existing VPC.
   *
   * ---
   *
   * Useful when this stack needs to access VPC-protected resources (databases, Redis)
   * from another stack. By default, a production stage gets a VPC of its own and a non-production stage joins the
   * shared non-production network (see `shared`).
   *
   * > **Important:** Set this when first creating the stack. Adding it to an already
   * > deployed stack can cause resources to be replaced and **data to be lost**.
   */
  reuseVpc?: VpcReuseConfig;
  /**
   * #### Run this stage in the shared non-production network of its AWS account and region.
   *
   * ---
   *
   * Non-production stages share one VPC (`stacktape-network`) and, when they need outbound internet, one small NAT
   * instance (`stacktape-network-nat`, ~$7.70/month for all of them). A new stage gets a VPC that takes no time to create,
   * and teams stay under the AWS limit of 5 VPCs per region. Each stage keeps its own security groups: resources in
   * `accessibilityMode: vpc` and internal load balancers admit only the stage's own workloads.
   *
   * By default, a stage joins the shared network when it is non-production: `stackConfig.stageType`, then the type
   * chosen in the Stacktape Console, then the stage name decides (`dev`, `staging`, `test`, `preview`, `pr-12`,
   * `feature-x`, ...). Production stages and names that say neither (`main`, `acme`, `pre-prod`) get a VPC of their own. Set this
   * to `true` or `false` to choose yourself. Every deploy prints where the stage runs and why.
   *
   * The choice is fixed by the first deploy that creates networked resources: moving a deployed stage to or from
   * the shared network means deleting and redeploying it. Stages with `reuseVpc`, MongoDB Atlas clusters, Kafka
   * clusters with function triggers, or `stackConfig.nat` set to `gateway` or `ha-ec2` always get a VPC of their own.
   */
  shared?: boolean;
}


// interface BudgetNotificationCondition {
//   /**
//    * #### Whether the notification applies to how much you have spent (**ACTUAL**) or to how much you are forecasted to spend (**FORECASTED**).
//    * ---
//    * - **FORECASTED** - A forecast is a prediction of how much you will use AWS services over the following month. This forecast is based on your past usage.
//    * - **ACTUAL** - An actual budget that you already spent in this month (as billed by AWS).
//    * @default ACTUAL
//    */
//   budgetType?: 'ACTUAL' | 'FORECASTED';
//   /**
//    * #### Percentage threshold. When this threshold is crossed, the notification is triggered.
//    * ---
//    * - Example:
//    *    - IF you set:
//    *      - `limit` to **200** dollars,
//    *      - `budgetType` to **ACTUAL**,
//    *      - `thresholdPercentage` to **80** percent,
//    *    - THEN the notification is triggered once your actual spend goes over 160 dollars (80% of 200).
//    * @default 100
//    */
//   thresholdPercentage?: number;
// }

export interface StackOutput {
  /**
   * #### Name of the output (used as the key in terminal and stack info file).
   */
  name: string;
  /**
   * #### Value to output. Typically a directive like `$ResourceParam('myApi', 'url')`.
   */
  value: string;
  /**
   * #### Human-readable description shown alongside the output.
   */
  description?: string;
  /**
   * #### Make this output available to other CloudFormation stacks.
   *
   * ---
   *
   * Exported outputs can be referenced from other stacks using `$CfStackOutput()`.
   *
   * @default false
   */
  export?: boolean;
}


// this is stacktape specification.
// We allow for only specifying Resource property and other values we will set with defaults.
export interface StpIamRoleStatement {
  /**
   * #### Optional identifier for this statement (for readability).
   */
  Sid?: string;
  /**
   * #### Whether to allow or deny the specified actions.
   *
   * @default "Allow"
   */
  Effect?: string;
  /**
   * #### AWS actions to allow or deny (e.g., `s3:GetObject`, `sqs:SendMessage`).
   */
  Action?: string[];
  /**
   * #### Conditions under which this statement applies (e.g., IP restrictions, tag-based access).
   */
  Condition?: any;
  /**
   * #### ARNs of the AWS resources this statement applies to. Use `"*"` for all resources.
   */
  Resource: string[];
}


export interface EnvironmentVar {
  /**
   * #### Environment variable name (e.g., `DATABASE_URL`, `API_KEY`).
   */
  name: string;
  /**
   * #### Environment variable value. Numbers and booleans are converted to strings.
   */
  value: string | boolean | number;
}


export interface SecretEnvironmentVar {
  /**
   * #### Environment variable name exposed to the container (e.g., `DATABASE_PASSWORD`, `API_KEY`).
   */
  name: string;
  /**
   * #### Secret source injected by the container runtime.
   *
   * Use an exact `$SsmParam(...)` or `$Secret(...)` directive. Unlike `environment`, Stacktape passes only the
   * parameter or secret ARN to the container orchestrator; the sensitive value is never stored in the task
   * definition.
   */
  valueFrom: string;
}


export interface CloudformationTag {
  /**
   * #### Tag name (1-128 characters).
   */
  name: string;
  /**
   * #### Tag value (1-256 characters).
   */
  value: string;
}


export interface ResourceAccessProps {
  /**
   * #### Give this resource access to other resources in your stack.
   *
   * ---
   *
   * List the names of resources this workload needs to communicate with. Stacktape automatically:
   * - **Grants IAM permissions** (e.g., S3 read/write, SQS send/receive)
   * - **Opens network access** (security group rules for databases, Redis)
   * - **Injects environment variables** with connection details: `STP_[RESOURCE_NAME]_[PARAM]`
   *
   * Example: `connectTo: ["myDatabase", "myBucket"]` gives this workload full access to both
   * resources and injects `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_BUCKET_NAME`, etc.
   *
   * ---
   *
   * #### What each resource type provides:
   *
   * **`Bucket`** — read/write/delete objects → `NAME`, `ARN`
   *
   * **`DynamoDbTable`** — CRUD + scan/query → `NAME`, `ARN`, `STREAM_ARN`
   *
   * **`RelationalDatabase`** — network access + connection details → `CONNECTION_STRING`, `HOST`, `PORT`.
   * Aurora also gets `READER_CONNECTION_STRING`, `READER_HOST`.
   *
   * **`MongoDbAtlasCluster`** — temporary credential-less access → `CONNECTION_STRING`
   *
   * **`Redis`** — network access → `HOST`, `READER_HOST`, `PORT`
   *
   * **`Function`** — invoke permission → `ARN`
   *
   * **`BatchJob`** — submit/list/terminate → `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`
   *
   * **`EventBus`** — publish events → `ARN`
   *
   * **`UserAuthPool`** — full control → `ID`, `CLIENT_ID`, `ARN`
   *
   * **`SqsQueue`** — send/receive/delete → `ARN`, `NAME`, `URL`
   *
   * **`SnsTopic`** — publish/subscribe → `ARN`, `NAME`
   *
   * **`UpstashRedis`** → `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`
   *
   * **`PrivateService`** → `ADDRESS`
   *
   * **`EmailSender`** — scoped SES sending permission → `IDENTITY`, `IDENTITY_ARN`, `REGION`, `CONFIGURATION_SET_NAME`
   */
  connectTo?: string[];
  /**
   * #### Raw IAM policy statements for permissions not covered by `connectTo`.
   *
   * ---
   *
   * Added as a separate policy alongside auto-generated permissions. Use this for
   * accessing AWS services directly (e.g., Rekognition, Textract, Bedrock).
   */
  iamRoleStatements?: StpIamRoleStatement[];
}


/**
 * #### A command that runs once on each deploy, before any workload gets the new code.
 */
export interface ReleaseCommand {
  /**
   * #### The shell command to run, for example `npx prisma migrate deploy`.
   *
   * ---
   *
   * It runs through `/bin/sh -c` in place of the image's entry point. If the image needs its entry point, call it in the
   * command. An image without a shell cannot run a release command.
   */
  command: string;
  /**
   * #### Run the command only when these files or directories changed.
   *
   * ---
   *
   * Paths are relative to the project root and must exist. A deploy that changes none of them skips the command and can
   * stay on the fast path. Without this option, the command runs on each deploy that changes the image.
   *
   * If your release command runs `npx prisma migrate deploy` and watches `prisma/migrations`, adding a migration
   * runs it. An edit to an application route leaves that directory unchanged and skips the command.
   */
  runWhenChanged?: string[];
  /**
   * #### How long the command can run, in seconds. The deploy fails and the task stops when it runs longer.
   *
   * @default 3300
   */
  timeout?: number;
  /**
   * #### The container to run the command in.
   *
   * ---
   *
   * Required for a `multi-container-workload` with several containers. On other services, it runs in the main container.
   */
  container?: string;
}

export interface SimpleServiceContainer extends ResourceAccessProps {
  /**
   * #### Configures the container image for the service.
   */
  packaging: ContainerWorkloadContainerPackaging;
  /**
   * #### Environment variables injected into the container at runtime.
   *
   * ---
   *
   * Use for configuration like API keys, feature flags, or secrets.
   * Variables from `connectTo` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`) are added automatically.
   */
  environment?: EnvironmentVar[];
  /**
   * #### Sensitive environment variables fetched by the container runtime.
   *
   * Values must be exact `$SsmParam(...)` or `$Secret(...)` directives. Prefer a SecureString SSM parameter for
   * secrets that do not need automatic rotation; use Secrets Manager when rotation or its other lifecycle features
   * are useful.
   */
  secrets?: SecretEnvironmentVar[];
  /**
   * #### Logging configuration.
   *
   * ---
   *
   * Container output (`stdout`/`stderr`) is automatically sent to CloudWatch and retained for 90 days.
   * View logs with `stacktape logs` or in the Stacktape Console.
   */
  logging?: ContainerWorkloadContainerLogging;
  /**
   * #### CPU, memory, and compute engine for the container.
   *
   * ---
   *
   * Two compute engines:
   * - **Fargate** (default): Serverless — just specify `cpu` and `memory`.
   * - **EC2**: Specify `instanceTypes` for more control and potentially lower cost.
   */
  resources: ContainerWorkloadResourcesConfig;
  /**
   * #### Auto-scaling: add/remove container instances based on demand.
   *
   * ---
   *
   * Traffic is automatically distributed across all running containers.
   */
  scaling?: ContainerWorkloadScaling;
  /**
   * #### Health check that auto-replaces unhealthy containers.
   *
   * ---
   *
   * If a container fails the health check, it's terminated and replaced automatically.
   */
  internalHealthCheck?: ContainerHealthCheck;
  /**
   * #### Seconds to wait for graceful shutdown before force-killing the container.
   *
   * ---
   *
   * The container receives `SIGTERM` first, then `SIGKILL` after this timeout. Must be 2-120.
   *
   * A full deploy waits until the old containers have stopped, so an app that ignores `SIGTERM` makes every deploy
   * up to this much slower. Exit once in-flight work is done. A hot-swap deploy lets old containers stop in the
   * background. Services with a gradual `deployment` (blue/green) default to 2 seconds.
   *
   * @default 30
   */
  stopTimeout?: number;
  /**
   * #### Allow SSH-like access to running containers for debugging.
   *
   * ---
   *
   * Enables `stacktape container shell` to open an interactive shell inside the container.
   * Adds a small SSM agent that uses minimal CPU/memory.
   *
   * @default false
   */
  enableRemoteSessions?: boolean;
  /**
   * #### Run a command once on each deploy, in the deployed image, before any workload gets the new code.
   *
   * ---
   *
   * Use it for database migrations. Stacktape runs the command in a one-off ECS task with the same image, environment
   * variables, secrets, IAM role and network access as this service. The deploy waits for the task, prints its logs, and
   * stops if the command fails, so the running version keeps serving.
   *
   * The old code keeps running against the new schema until the rollout finishes, so migrations must stay compatible
   * with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
   * reverses what the command changed.
   */
  releaseCommand?: string | ReleaseCommand;
  /**
   * #### Persistent EFS volumes shared across containers and restarts.
   *
   * ---
   *
   * Data stored in EFS volumes persists even when containers are replaced.
   * Multiple containers can mount the same volume. All data is encrypted in transit.
   */
  volumeMounts?: ContainerEfsMount[];
  /**
   * #### Helper containers that run alongside the main container.
   *
   * ---
   *
   * - **`run-on-init`**: Runs to completion before the main container starts (e.g., database migrations).
   * - **`always-running`**: Runs for the entire lifecycle (e.g., log forwarders, monitoring agents).
   *   Can reach the main container via `localhost`.
   */
  sideContainers?: ServiceHelperContainer[];
  /**
   * #### Run the workload in the private subnets, without a public IP, with outbound traffic through the stack's NAT.
   *
   * ---
   *
   * What you get: the container has no public IP, and all of its outbound internet traffic leaves through the stack's
   * NAT with one static Elastic IP per availability zone (useful when a third party allowlists your IPs).
   *
   * Requires `stackConfig.nat` (`ec2`, `ha-ec2` or `gateway`); the cost depends on that choice, and `gateway` adds a
   * per-GB processing fee on top. Workloads that only talk to AWS services and other stack resources do not need it.
   *
   * @default false
   */
  usePrivateSubnetsWithNAT?: boolean;
  /**
   * #### Distributed tracing for this service.
   *
   * ---
   *
   * Overrides the stack-wide `stackConfig.tracing` setting: `false` opts this service out, `true`
   * opts it in with the stack-wide sampling, an object opts it in with its own settings.
   *
   * When enabled, Stacktape runs an OpenTelemetry collector as a sidecar container and points the
   * service's OpenTelemetry SDK at it (`http://localhost:4318`) through standard `OTEL_*`
   * environment variables. The service needs the OpenTelemetry SDK in the application (any
   * language) — spans it emits are picked up without further configuration.
   *
   * Traces are stored in your AWS account via X-Ray Transaction Search; see `stackConfig.tracing`
   * for the account-level effects.
   */
  tracing?: ResourceTracingConfig;
}


export interface ServiceHelperContainer extends ContainerWorkloadContainerBase {
  /**
   * #### When and how this sidecar container runs.
   *
   * ---
   *
   * - **`run-on-init`**: Must exit with code 0 before the main container starts. Use for migrations or setup.
   * - **`always-running`**: Runs alongside the main container for its entire lifetime. If it crashes, the whole task fails.
   */
  containerType: 'run-on-init' | 'always-running';
}
