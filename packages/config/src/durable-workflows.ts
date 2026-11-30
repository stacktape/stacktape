import type { CloudformationTag, EnvironmentVar, ResourceAccessProps, ResourceOverrides } from './shared';
import type { DurableWorkflowAlarm } from './alarms';
import type { LambdaPackaging } from './deployment-artifacts';
import type { AlarmIntegration, CloudwatchLogIntegration, DynamoDbIntegration, EventBusIntegration, KafkaTopicIntegration, KinesisIntegration, S3Integration, ScheduleIntegration, SnsIntegration, SqsIntegration } from './events';
import type { LambdaEfsMount, LambdaFunctionLogging, LambdaS3FilesMount } from './functions';
/**
 * #### Background work written as named steps that survives crashes, deploys and long waits.
 *
 * ---
 *
 * A durable workflow is a Lambda function that runs on AWS Lambda durable functions. You write the steps with AWS's
 * durable execution SDK (`@aws/durable-execution-sdk-js` for Node.js). AWS records each finished step, so after a crash,
 * a deploy or a wait of up to a year the run continues with the next step instead of starting over.
 *
 * Stacktape deploys the workflow with the rest of your app and starts every run on the `stp-live` alias. A run keeps
 * the code and the environment variables of the deploy that started it, also across fast deploys. A run that sleeps
 * for a week wakes up on the code it started with. A failed or timed-out run raises an alert.
 *
 * Start runs from your app with `connectTo`, from a schedule, or from any asynchronous event.
 *
 * **Example (YAML):**
 *
 * ```yaml
 * resources:
 *   # stp-focus
 *   onboarding:
 *     type: durable-workflow
 *     properties:
 *       packaging:
 *         type: js-bundle
 *         properties:
 *           entryfilePath: src/workflows/onboarding.ts
 *   # stp-end-focus
 *   api:
 *     type: function
 *     properties:
 *       packaging:
 *         type: js-bundle
 *         properties:
 *           entryfilePath: src/api.ts
 *       connectTo:
 *         - onboarding
 * ```
 *
 * **Example (TypeScript):**
 *
 * ```ts
 * import { DurableWorkflow, LambdaFunction, defineConfig } from 'stacktape';
 *
 * export default defineConfig(() => {
 *   // stp-focus
 *   const onboarding = new DurableWorkflow({
 *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/onboarding.ts' } }
 *   });
 *   // stp-end-focus
 *   const api = new LambdaFunction({
 *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
 *     connectTo: [onboarding]
 *   });
 *   return { resources: { onboarding, api } };
 * });
 * ```
 */
export interface DurableWorkflow {
  type: 'durable-workflow';
  properties: DurableWorkflowProps;
  overrides?: ResourceOverrides;
}

/**
 * Lambda runtimes that support durable functions. Version 1 of durable workflows supports Node.js and Python.
 */
export type DurableWorkflowRuntime = 'nodejs24.x' | 'nodejs22.x' | 'python3.14' | 'python3.13';

/**
 * Events that start a run. They all invoke the workflow asynchronously. HTTP API, load balancer, AppSync, WebSocket
 * and function URL events wait for a response, so a workflow cannot use them: start a run from a function instead.
 */
export type DurableWorkflowEvent =
  | ScheduleIntegration
  | EventBusIntegration
  | SnsIntegration
  | S3Integration
  | CloudwatchLogIntegration
  | AlarmIntegration
  | SqsIntegration
  | KinesisIntegration
  | DynamoDbIntegration
  | KafkaTopicIntegration;


export interface DurableWorkflowProps extends ResourceAccessProps {
  /**
   * #### How the workflow code is built and packaged.
   *
   * ---
   *
   * Use `js-bundle` for TypeScript and JavaScript. Stacktape bundles the durable execution SDK with your code, so the
   * workflow runs on the SDK version from your lockfile rather than on the one the Lambda runtime ships.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   onboarding:
   *     type: durable-workflow
   *     properties:
   *       # stp-focus
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/workflows/onboarding.ts
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { DurableWorkflow, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const onboarding = new DurableWorkflow({
   *     // stp-focus
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/onboarding.ts' } }
   *     // stp-end-focus
   *   });
   *   return { resources: { onboarding } };
   * });
   * ```
   */
  packaging: LambdaPackaging;
  /**
   * #### Events that start a run: schedules, event bus events, queues, file uploads and other asynchronous events.
   *
   * ---
   *
   * HTTP API, load balancer, AppSync, WebSocket and function URL events wait for a response, so a workflow cannot use
   * them. Start the run from a function behind the API instead (`connectTo` the workflow).
   *
   * Queue and stream events (`sqs`, `kinesis-stream`, `dynamo-db-stream`, `kafka-topic`) need `runTimeout` of 1,800
   * seconds or less, because AWS caps runs started by an event source mapping at 30 minutes.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   nightlyReport:
   *     type: durable-workflow
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/workflows/nightly-report.ts
   *       # stp-focus
   *       events:
   *         - type: schedule
   *           properties:
   *             scheduleRate: cron(0 3 * * ? *)
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { DurableWorkflow, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const nightlyReport = new DurableWorkflow({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/nightly-report.ts' } },
   *     // stp-focus
   *     events: [{ type: 'schedule', properties: { scheduleRate: 'cron(0 3 * * ? *)' } }]
   *     // stp-end-focus
   *   });
   *   return { resources: { nightlyReport } };
   * });
   * ```
   */
  events?: DurableWorkflowEvent[];
  /**
   * #### Environment variables available to the workflow.
   *
   * ---
   *
   * Variables from `connectTo` are added automatically. A run keeps the variables of the deploy that started it: a run
   * that waits for a week wakes up with the values it started with, not with the values of a later deploy.
   */
  environment?: EnvironmentVar[];
  /**
   * #### The language runtime.
   *
   * ---
   *
   * Durable workflows support Node.js 22 and 24 and Python 3.13 and 3.14. Stacktape picks the runtime from the
   * entry file when you leave this out.
   */
  runtime?: DurableWorkflowRuntime;
  /**
   * #### Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper).
   *
   * ---
   *
   * @default "x86_64"
   */
  architecture?: 'x86_64' | 'arm64';
  /**
   * #### Memory in MB (128 - 10,240). Also determines CPU power.
   *
   * ---
   *
   * @default 1024
   */
  memory?: number;
  /**
   * #### How long one invocation may run, in seconds (at most 1,800).
   *
   * ---
   *
   * A run is made of invocations. Each invocation replays the finished steps from their recorded results and runs
   * steps until the workflow waits or ends. This limit applies to one invocation, not to the whole run: a run that
   * waits for three days still needs only a few seconds per invocation. For the whole run, see `runTimeout`.
   *
   * @default 300
   */
  timeout?: number;
  /**
   * #### How long a whole run may last, in seconds, waits included.
   *
   * ---
   *
   * At most 31,622,400 seconds (366 days), which is also the default: waiting costs nothing, and a short limit would
   * end long waits without warning. A run that exceeds it ends as timed out and raises an alert.
   *
   * Set it to 1,800 seconds or less to use queue and stream events (`sqs`, `kinesis-stream`, `dynamo-db-stream`,
   * `kafka-topic`).
   *
   * AWS lets you set this only when the workflow is created. Changing it later replaces the workflow, and Stacktape
   * asks for confirmation when runs are in progress.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   resizeImages:
   *     type: durable-workflow
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/workflows/resize-images.ts
   *       # stp-focus
   *       runTimeout: 1800
   *       # stp-end-focus
   *       events:
   *         - type: sqs
   *           properties:
   *             sqsQueueName: uploads
   *   uploads:
   *     type: sqs-queue
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { DurableWorkflow, SqsQueue, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const uploads = new SqsQueue({});
   *   const resizeImages = new DurableWorkflow({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/resize-images.ts' } },
   *     // stp-focus
   *     runTimeout: 1800,
   *     // stp-end-focus
   *     events: [{ type: 'sqs', properties: { sqsQueueName: 'uploads' } }]
   *   });
   *   return { resources: { uploads, resizeImages } };
   * });
   * ```
   *
   * @default 31622400
   */
  runTimeout?: number;
  /**
   * #### How many days AWS keeps the history of a finished run (1 - 90).
   *
   * ---
   *
   * The history holds each step's input, output and errors. The Console and `stacktape workflow` commands read it from
   * your AWS account. A failed run keeps its id until its history expires.
   *
   * AWS lets you set this only when the workflow is created. Changing it later replaces the workflow.
   *
   * @default 14
   */
  historyRetentionDays?: number;
  /**
   * #### Connects the workflow to your VPC so it can reach databases, Redis, and other VPC-only resources.
   *
   * ---
   *
   * The workflow loses direct internet access, the same as a function in the VPC.
   *
   * @default false
   */
  joinDefaultVpc?: boolean;
  /**
   * #### Additional tags for the workflow's function.
   *
   * ---
   *
   * Tags help with cost tracking in AWS Cost Explorer. Up to 50 tags.
   */
  tags?: CloudformationTag[];
  /**
   * #### Logging settings: retention and log forwarding.
   *
   * ---
   *
   * Logs are sent to CloudWatch, the same as for a function.
   */
  logging?: LambdaFunctionLogging;
  /**
   * #### How many invocations of this workflow may run at the same time.
   *
   * ---
   *
   * Lambda throttles invocations above the limit and retries them later.
   */
  reservedConcurrency?: number;
  /**
   * #### Lambda layer ARNs to attach (max 5).
   */
  layers?: string[];
  /**
   * #### Alarms on the workflow's runs and invocations.
   *
   * ---
   *
   * Failed and timed-out runs raise an alert without any configuration: each workflow has built-in
   * `durable-workflow-failed-runs` and `durable-workflow-timed-out-runs` alarms. Define one of them here to add
   * notification channels; your definition replaces the built-in one. `lambda-error-rate` and `lambda-duration` watch
   * single invocations.
   */
  alarms?: DurableWorkflowAlarm[];
  /**
   * #### Global alarm names to exclude from this workflow.
   */
  disabledGlobalAlarms?: string[];
  /**
   * #### Temporary disk space in MB at `/tmp` (512 - 10,240).
   *
   * ---
   *
   * @default 512
   */
  storage?: number;
  /**
   * #### Persistent storage volumes (EFS or S3 Files) mounted into the workflow.
   *
   * ---
   *
   * Requires `joinDefaultVpc: true`.
   */
  volumeMounts?: (LambdaEfsMount | LambdaS3FilesMount)[];
}
