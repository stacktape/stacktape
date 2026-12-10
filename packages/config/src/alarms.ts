import type { ApplicationLoadBalancerCustomTrigger } from './alarm-metrics';
import type { NotificationChannel } from './notification-channels';


export interface AlarmDefinitionBase {
  /**
   * #### How long and how often to evaluate the metric before triggering.
   *
   * ---
   *
   * Controls the evaluation window (period), how many periods to look at, and how many must breach
   * the threshold to fire the alarm. Useful for filtering out short spikes.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   apiFunction:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./src/api.ts
   *       memory: 512
   *       timeout: 10
   *       alarms:
   *         - description: API error rate too high
   *           trigger:
   *             type: lambda-error-rate
   *             properties:
   *               thresholdPercent: 5
   *           # stp-focus
   *           evaluation:
   *             period: 60
   *             evaluationPeriods: 5
   *             breachedPeriods: 3
   *           # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const apiFunction = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
   *     memory: 512,
   *     timeout: 10,
   *     alarms: [
   *       {
   *         description: 'API error rate too high',
   *         trigger: {
   *           type: 'lambda-error-rate',
   *           properties: { thresholdPercent: 5 }
   *         },
   *         // stp-focus
   *         evaluation: {
   *           period: 60,
   *           evaluationPeriods: 5,
   *           breachedPeriods: 3
   *         }
   *         // stp-end-focus
   *       }
   *     ]
   *   });
   *
   *   return { resources: { apiFunction } };
   * });
   * ```
   */
  evaluation?: AlarmEvaluation;
  /**
   * #### Where to send notifications when the alarm fires and when it recovers.
   *
   * ---
   *
   * Inline channels (`slack`, `ms-teams`, `discord`, `email`, `webhook`) are delivered by the stack's own service
   * Lambda, from your AWS account. Their tokens, webhook URLs, signing secrets and headers, including values from
   * `$Secret` and secure SSM parameters, are read there and never sent to Stacktape. `console-channel` and `slack-app`
   * channels are delivered by the Stacktape Console, which keeps their credentials.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   api:
   *     type: http-api-gateway
   *     properties:
   *       alarms:
   *         - description: API returning too many errors
   *           trigger:
   *             type: http-api-gateway-error-rate
   *             properties:
   *               thresholdPercent: 2
   *           # stp-focus
   *           notificationChannels:
   *             - type: slack
   *               properties:
   *                 conversationId: C12345678
   *                 accessToken: $Secret('slack-bot-token')
   *             - type: email
   *               properties:
   *                 sender: alerts@example.com
   *                 recipient: oncall@example.com
   *             - type: ms-teams
   *               properties:
   *                 webhookUrl: $Secret('teams-webhook-url')
   *           # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { HttpApiGateway, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const api = new HttpApiGateway({
   *     alarms: [
   *       {
   *         description: 'API returning too many errors',
   *         trigger: {
   *           type: 'http-api-gateway-error-rate',
   *           properties: { thresholdPercent: 2 }
   *         },
   *         // stp-focus
   *         notificationChannels: [
   *           {
   *             type: 'slack',
   *             properties: { conversationId: 'C12345678', accessToken: $Secret('slack-bot-token') }
   *           },
   *           {
   *             type: 'email',
   *             properties: { sender: 'alerts@example.com', recipient: 'oncall@example.com' }
   *           },
   *           {
   *             type: 'ms-teams',
   *             properties: { webhookUrl: $Secret('teams-webhook-url') }
   *           }
   *         ]
   *         // stp-end-focus
   *       }
   *     ]
   *   });
   *
   *   return { resources: { api } };
   * });
   * ```
   */
  notificationChannels?: NotificationChannel[];
  /**
   * #### Whether alarm state changes should appear in monitoring history.
   *
   * ---
   *
   * When `false`, the alarm's state changes are not reported to the Stacktape Console, so they open no incident and
   * appear in no history. Inline notification channels are still delivered from your account. `console-channel` and
   * `slack-app` channels are delivered by the Console, so they need this to stay `true`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   jobsQueue:
   *     type: sqs-queue
   *     properties:
   *       alarms:
   *         - description: Jobs queue backing up
   *           trigger:
   *             type: sqs-queue-received-messages-count
   *             properties:
   *               thresholdCount: 1000
   *           # stp-focus
   *           includeInHistory: false
   *           # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { SqsQueue, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const jobsQueue = new SqsQueue({
   *     alarms: [
   *       {
   *         description: 'Jobs queue backing up',
   *         trigger: {
   *           type: 'sqs-queue-received-messages-count',
   *           properties: { thresholdCount: 1000 }
   *         },
   *         // stp-focus
   *         includeInHistory: false
   *         // stp-end-focus
   *       }
   *     ]
   *   });
   *
   *   return { resources: { jobsQueue } };
   * });
   * ```
   *
   * @default true
   */
  includeInHistory?: boolean;
  /**
   * #### Custom alarm description used in notification messages and the AWS console.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - trigger:
   *             type: database-cpu-utilization
   *             properties:
   *               thresholdPercent: 80
   *           # stp-focus
   *           description: Database CPU sustained above 80% — consider scaling up
   *           # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         trigger: {
   *           type: 'database-cpu-utilization',
   *           properties: { thresholdPercent: 80 }
   *         },
   *         // stp-focus
   *         description: 'Database CPU sustained above 80% — consider scaling up'
   *         // stp-end-focus
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   */
  description?: string;
}


export interface ApplicationLoadBalancerAlarm extends AlarmDefinitionBase {
  trigger: ApplicationLoadBalancerAlarmTrigger;
}


export interface HttpApiGatewayAlarm extends AlarmDefinitionBase {
  trigger: HttpApiGatewayAlarmTrigger;
}


export interface LambdaAlarm extends AlarmDefinitionBase {
  trigger: LambdaAlarmTrigger;
}


export interface RelationalDatabaseAlarm extends AlarmDefinitionBase {
  trigger: RelationalDatabaseAlarmTrigger;
}


export interface SqsQueueAlarm extends AlarmDefinitionBase {
  trigger: SqsQueueAlarmTrigger;
}


export interface DurableWorkflowAlarm extends AlarmDefinitionBase {
  trigger: LambdaAlarmTrigger | DurableWorkflowAlarmTrigger;
}


export type ApplicationLoadBalancerAlarmTrigger =
  | ApplicationLoadBalancerErrorRateTrigger
  | ApplicationLoadBalancerUnhealthyTargetsTrigger
  | ApplicationLoadBalancerCustomTrigger;

export type SqsQueueAlarmTrigger = SqsQueueReceivedMessagesCountTrigger | SqsQueueNotEmptyTrigger;

export type LambdaAlarmTrigger = LambdaErrorRateTrigger | LambdaDurationTrigger;

export type DurableWorkflowAlarmTrigger = DurableWorkflowFailedRunsTrigger | DurableWorkflowTimedOutRunsTrigger;

export type HttpApiGatewayAlarmTrigger = HttpApiGatewayErrorRateTrigger | HttpApiGatewayLatencyTrigger;

export type RelationalDatabaseAlarmTrigger =
  | RelationalDatabaseReadLatencyTrigger
  | RelationalDatabaseWriteLatencyTrigger
  | RelationalDatabaseCPUUtilizationTrigger
  | RelationalDatabaseFreeStorageTrigger
  | RelationalDatabaseFreeMemoryTrigger
  | RelationalDatabaseConnectionCountTrigger;

export type AlarmTrigger =
  | LambdaAlarmTrigger
  | RelationalDatabaseAlarmTrigger
  | HttpApiGatewayAlarmTrigger
  | ApplicationLoadBalancerAlarmTrigger
  | SqsQueueAlarmTrigger
  | DurableWorkflowAlarmTrigger;

export interface AlarmDefinition extends AlarmDefinitionBase {
  /**
   * #### A unique name for this alarm (e.g., `api-error-rate`, `db-cpu-high`).
   */
  name: string;
  /**
   * #### The metric and threshold that fires this alarm.
   *
   * ---
   *
   * `type` selects what to monitor (error rate, CPU, latency, etc.) and `properties` set the threshold.
   */
  trigger: AlarmTrigger;
  /**
   * #### Only activate this alarm for these services. If omitted, applies to all services.
   */
  forServices?: string[];
  /**
   * #### Only activate this alarm for these stages (e.g., `production`). If omitted, applies to all stages.
   */
  forStages?: string[];
}

export interface AlarmEvaluation {
  /**
   * #### Duration of one evaluation period in seconds. Must be a multiple of 60.
   *
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   worker:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./src/worker.ts
   *       alarms:
   *         - description: Worker running too long
   *           trigger:
   *             type: lambda-duration
   *             properties:
   *               thresholdMilliseconds: 5000
   *           evaluation:
   *             # stp-focus
   *             period: 300
   *             # stp-end-focus
   *             evaluationPeriods: 2
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const worker = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/worker.ts' }),
   *     alarms: [
   *       {
   *         description: 'Worker running too long',
   *         trigger: {
   *           type: 'lambda-duration',
   *           properties: { thresholdMilliseconds: 5000 }
   *         },
   *         evaluation: {
   *           // stp-focus
   *           period: 300,
   *           // stp-end-focus
   *           evaluationPeriods: 2
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { worker } };
   * });
   * ```
   *
   * @default 60
   */
  period?: number;
  /**
   * #### How many recent periods to evaluate. Prevents alarms from firing on short spikes.
   *
   * ---
   *
   * Example: set to `5` with `breachedPeriods: 3` — the alarm fires only if the threshold is breached
   * in at least 3 of the last 5 periods.
   *
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   paymentsFn:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./src/payments.ts
   *       alarms:
   *         - description: Payments error rate elevated
   *           trigger:
   *             type: lambda-error-rate
   *             properties:
   *               thresholdPercent: 1
   *           evaluation:
   *             period: 60
   *             # stp-focus
   *             evaluationPeriods: 5
   *             # stp-end-focus
   *             breachedPeriods: 3
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const paymentsFn = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/payments.ts' }),
   *     alarms: [
   *       {
   *         description: 'Payments error rate elevated',
   *         trigger: {
   *           type: 'lambda-error-rate',
   *           properties: { thresholdPercent: 1 }
   *         },
   *         evaluation: {
   *           period: 60,
   *           // stp-focus
   *           evaluationPeriods: 5,
   *           // stp-end-focus
   *           breachedPeriods: 3
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { paymentsFn } };
   * });
   * ```
   *
   * @default 1
   */
  evaluationPeriods?: number;
  /**
   * #### How many periods (within `evaluationPeriods`) must breach the threshold to fire the alarm.
   *
   * ---
   *
   * Must be ≤ `evaluationPeriods`.
   *
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   checkoutFn:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./src/checkout.ts
   *       alarms:
   *         - description: Checkout errors persisting across multiple periods
   *           trigger:
   *             type: lambda-error-rate
   *             properties:
   *               thresholdPercent: 2
   *           evaluation:
   *             period: 60
   *             evaluationPeriods: 5
   *             # stp-focus
   *             breachedPeriods: 3
   *             # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const checkoutFn = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/checkout.ts' }),
   *     alarms: [
   *       {
   *         description: 'Checkout errors persisting across multiple periods',
   *         trigger: {
   *           type: 'lambda-error-rate',
   *           properties: { thresholdPercent: 2 }
   *         },
   *         evaluation: {
   *           period: 60,
   *           evaluationPeriods: 5,
   *           // stp-focus
   *           breachedPeriods: 3
   *           // stp-end-focus
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { checkoutFn } };
   * });
   * ```
   *
   * @default 1
   */
  breachedPeriods?: number;
}


export interface DurableWorkflowFailedRunsTrigger {
  /**
   * #### Fires when a run of the workflow fails.
   *
   * ---
   *
   * Every durable workflow has this alarm without any configuration. Define it yourself to add notification channels
   * or change its evaluation; your definition replaces the built-in one.
   *
   * It counts failed runs from Lambda's `DurableExecutionFailed` metric and from a check of the workflow's runs once a
   * minute, because AWS doesn't emit the metric for every failed run. It stays in alarm until five minutes pass without
   * a failed run (`evaluationPeriods` defaults to 5 here), so a burst of failures is one notification. The check counts
   * a run up to about three minutes after it ends, so `evaluationPeriods` is at least 5 and `period` stays 60.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   onboarding:
   *     type: durable-workflow
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: src/workflows/onboarding.ts
   *       alarms:
   *         - trigger:
   *             # stp-focus
   *             type: durable-workflow-failed-runs
   *             # stp-end-focus
   *           notificationChannels:
   *             - type: email
   *               properties:
   *                 sender: alerts@example.com
   *                 recipient: oncall@example.com
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { DurableWorkflow, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const onboarding = new DurableWorkflow({
   *     packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/onboarding.ts' } },
   *     alarms: [
   *       {
   *         trigger: {
   *           // stp-focus
   *           type: 'durable-workflow-failed-runs'
   *           // stp-end-focus
   *         },
   *         notificationChannels: [
   *           { type: 'email', properties: { sender: 'alerts@example.com', recipient: 'oncall@example.com' } }
   *         ]
   *       }
   *     ]
   *   });
   *   return { resources: { onboarding } };
   * });
   * ```
   */
  type: 'durable-workflow-failed-runs';
}


export interface DurableWorkflowTimedOutRunsTrigger {
  /**
   * #### Fires when a run of the workflow exceeds its `runTimeout`.
   *
   * ---
   *
   * Every durable workflow has this alarm without any configuration. Define it yourself to add notification channels
   * or change its evaluation; your definition replaces the built-in one.
   *
   * Like `durable-workflow-failed-runs`, it counts runs from both the `DurableExecutionTimedOut` metric and the check
   * once a minute, and stays in alarm until five minutes pass without a timed-out run. `evaluationPeriods` is at least 5
   * and `period` stays 60.
   */
  type: 'durable-workflow-timed-out-runs';
}


export interface SqsQueueNotEmptyTrigger {
  /**
   * #### Fires when the SQS queue has unprocessed messages.
   *
   * ---
   *
   * The queue is considered "not empty" if any of these are non-zero: visible messages,
   * in-flight messages, messages received, or messages sent.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   deadLetterQueue:
   *     type: sqs-queue
   *     properties:
   *       alarms:
   *         - description: Dead-letter queue has messages — investigate failures
   *           trigger:
   *             # stp-focus
   *             type: sqs-queue-not-empty
   *             # stp-end-focus
   *           notificationChannels:
   *             - type: email
   *               properties:
   *                 sender: alerts@example.com
   *                 recipient: oncall@example.com
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { SqsQueue, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const deadLetterQueue = new SqsQueue({
   *     alarms: [
   *       {
   *         description: 'Dead-letter queue has messages — investigate failures',
   *         trigger: {
   *           // stp-focus
   *           type: 'sqs-queue-not-empty'
   *           // stp-end-focus
   *         },
   *         notificationChannels: [
   *           {
   *             type: 'email',
   *             properties: { sender: 'alerts@example.com', recipient: 'oncall@example.com' }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *
   *   return { resources: { deadLetterQueue } };
   * });
   * ```
   */
  type: 'sqs-queue-not-empty';
}


export interface SqsQueueReceivedMessagesCountTrigger {
  type: 'sqs-queue-received-messages-count';
  properties: SqsQueueReceivedMessagesCountTriggerProps;
}


export interface SqsQueueReceivedMessagesCountTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when received message count crosses this threshold.
   *
   * ---
   *
   * Default: fires if **average** messages received per period > `thresholdCount`.
   * Customize with `statistic` and `comparisonOperator`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   ingestionQueue:
   *     type: sqs-queue
   *     properties:
   *       alarms:
   *         - description: Ingestion backlog growing
   *           trigger:
   *             type: sqs-queue-received-messages-count
   *             properties:
   *               # stp-focus
   *               thresholdCount: 5000
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { SqsQueue, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const ingestionQueue = new SqsQueue({
   *     alarms: [
   *       {
   *         description: 'Ingestion backlog growing',
   *         trigger: {
   *           type: 'sqs-queue-received-messages-count',
   *           properties: {
   *             // stp-focus
   *             thresholdCount: 5000
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { ingestionQueue } };
   * });
   * ```
   */
  thresholdCount: number;
}


export interface ApplicationLoadBalancerErrorRateTrigger {
  type: 'application-load-balancer-error-rate';
  properties: ApplicationLoadBalancerErrorRateTriggerProps;
}


export interface ApplicationLoadBalancerErrorRateTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when 4xx/5xx error rate exceeds this percentage.
   *
   * ---
   *
   * Example: `5` fires the alarm if more than 5% of requests return errors.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   loadBalancer:
   *     type: application-load-balancer
   *     properties:
   *       alarms:
   *         - description: Load balancer error rate too high
   *           trigger:
   *             type: application-load-balancer-error-rate
   *             properties:
   *               # stp-focus
   *               thresholdPercent: 5
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { ApplicationLoadBalancer, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const loadBalancer = new ApplicationLoadBalancer({
   *     alarms: [
   *       {
   *         description: 'Load balancer error rate too high',
   *         trigger: {
   *           type: 'application-load-balancer-error-rate',
   *           properties: {
   *             // stp-focus
   *             thresholdPercent: 5
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { loadBalancer } };
   * });
   * ```
   */
  thresholdPercent: number;
}


export interface ApplicationLoadBalancerUnhealthyTargetsTrigger {
  type: 'application-load-balancer-unhealthy-targets';
  properties: ApplicationLoadBalancerUnhealthyTargetsTriggerProps;
}


export interface ApplicationLoadBalancerUnhealthyTargetsTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when the percentage of unhealthy targets exceeds this value.
   *
   * ---
   *
   * If the load balancer has multiple target groups, the alarm fires if *any* group breaches the threshold.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   loadBalancer:
   *     type: application-load-balancer
   *     properties:
   *       alarms:
   *         - description: Too many unhealthy targets behind the load balancer
   *           trigger:
   *             type: application-load-balancer-unhealthy-targets
   *             properties:
   *               # stp-focus
   *               thresholdPercent: 50
   *               # stp-end-focus
   *   apiService:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: api
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: my-org/api:latest
   *           events:
   *             - type: application-load-balancer
   *               properties:
   *                 loadBalancerName: loadBalancer
   *                 priority: 1
   *                 containerPort: 3000
   *                 paths:
   *                   - '*'
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { ApplicationLoadBalancer, MultiContainerWorkload, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const loadBalancer = new ApplicationLoadBalancer({
   *     alarms: [
   *       {
   *         description: 'Too many unhealthy targets behind the load balancer',
   *         trigger: {
   *           type: 'application-load-balancer-unhealthy-targets',
   *           properties: {
   *             // stp-focus
   *             thresholdPercent: 50
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   const apiService = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'api',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/api:latest' } },
   *         events: [
   *           {
   *             type: 'application-load-balancer',
   *             properties: {
   *               loadBalancerName: 'loadBalancer',
   *               priority: 1,
   *               containerPort: 3000,
   *               paths: ['*']
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *
   *   return { resources: { loadBalancer, apiService } };
   * });
   * ```
   */
  thresholdPercent: number;
  /**
   * #### Only monitor health of these target container services. If omitted, monitors all targets.
   *
   * ---
   *
   * Only services actually targeted by the load balancer can be listed.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   loadBalancer:
   *     type: application-load-balancer
   *     properties:
   *       alarms:
   *         - description: Critical service has unhealthy targets
   *           trigger:
   *             type: application-load-balancer-unhealthy-targets
   *             properties:
   *               thresholdPercent: 25
   *               # stp-focus
   *               onlyIncludeTargets:
   *                 - apiService
   *               # stp-end-focus
   *   apiService:
   *     type: multi-container-workload
   *     properties:
   *       resources:
   *         cpu: 0.5
   *         memory: 1024
   *       containers:
   *         - name: api
   *           packaging:
   *             type: prebuilt-image
   *             properties:
   *               image: my-org/api:latest
   *           events:
   *             - type: application-load-balancer
   *               properties:
   *                 loadBalancerName: loadBalancer
   *                 priority: 1
   *                 containerPort: 3000
   *                 paths:
   *                   - '*'
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { ApplicationLoadBalancer, MultiContainerWorkload, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const loadBalancer = new ApplicationLoadBalancer({
   *     alarms: [
   *       {
   *         description: 'Critical service has unhealthy targets',
   *         trigger: {
   *           type: 'application-load-balancer-unhealthy-targets',
   *           properties: {
   *             thresholdPercent: 25,
   *             // stp-focus
   *             onlyIncludeTargets: ['apiService']
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   const apiService = new MultiContainerWorkload({
   *     resources: { cpu: 0.5, memory: 1024 },
   *     containers: [
   *       {
   *         name: 'api',
   *         packaging: { type: 'prebuilt-image', properties: { image: 'my-org/api:latest' } },
   *         events: [
   *           {
   *             type: 'application-load-balancer',
   *             properties: {
   *               loadBalancerName: 'loadBalancer',
   *               priority: 1,
   *               containerPort: 3000,
   *               paths: ['*']
   *             }
   *           }
   *         ]
   *       }
   *     ]
   *   });
   *
   *   return { resources: { loadBalancer, apiService } };
   * });
   * ```
   */
  onlyIncludeTargets?: string[];
}


export interface HttpApiGatewayErrorRateTrigger {
  type: 'http-api-gateway-error-rate';
  properties: HttpApiGatewayErrorRateTriggerProps;
}


export interface HttpApiGatewayErrorRateTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when 4xx/5xx error rate exceeds this percentage.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   api:
   *     type: http-api-gateway
   *     properties:
   *       alarms:
   *         - description: API Gateway error rate too high
   *           trigger:
   *             type: http-api-gateway-error-rate
   *             properties:
   *               # stp-focus
   *               thresholdPercent: 3
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { HttpApiGateway, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const api = new HttpApiGateway({
   *     alarms: [
   *       {
   *         description: 'API Gateway error rate too high',
   *         trigger: {
   *           type: 'http-api-gateway-error-rate',
   *           properties: {
   *             // stp-focus
   *             thresholdPercent: 3
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { api } };
   * });
   * ```
   */
  thresholdPercent: number;
}


export interface HttpApiGatewayLatencyTrigger {
  type: 'http-api-gateway-latency';
  properties: HttpApiGatewayLatencyTriggerProps;
}


export interface HttpApiGatewayLatencyTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when request-to-response latency exceeds this value (ms).
   *
   * ---
   *
   * Default: fires if **average** latency > threshold. Customize with `statistic` and `comparisonOperator`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   api:
   *     type: http-api-gateway
   *     properties:
   *       alarms:
   *         - description: API latency above SLA
   *           trigger:
   *             type: http-api-gateway-latency
   *             properties:
   *               # stp-focus
   *               thresholdMilliseconds: 1000
   *               # stp-end-focus
   *               statistic: p95
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { HttpApiGateway, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const api = new HttpApiGateway({
   *     alarms: [
   *       {
   *         description: 'API latency above SLA',
   *         trigger: {
   *           type: 'http-api-gateway-latency',
   *           properties: {
   *             // stp-focus
   *             thresholdMilliseconds: 1000,
   *             // stp-end-focus
   *             statistic: 'p95'
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { api } };
   * });
   * ```
   */
  thresholdMilliseconds: number;
}


export interface LambdaErrorRateTrigger {
  type: 'lambda-error-rate';
  properties: LambdaErrorRateTriggerProps;
}


export interface LambdaErrorRateTriggerProps extends TriggerWithCustomComparison {
  /**
   * #### Fires when the percentage of failed Lambda invocations exceeds this value.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   worker:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./src/worker.ts
   *       alarms:
   *         - description: Worker failing too often
   *           trigger:
   *             type: lambda-error-rate
   *             properties:
   *               # stp-focus
   *               thresholdPercent: 5
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const worker = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/worker.ts' }),
   *     alarms: [
   *       {
   *         description: 'Worker failing too often',
   *         trigger: {
   *           type: 'lambda-error-rate',
   *           properties: {
   *             // stp-focus
   *             thresholdPercent: 5
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { worker } };
   * });
   * ```
   */
  thresholdPercent: number;
}


export interface LambdaDurationTrigger {
  type: 'lambda-duration';
  properties: LambdaDurationTriggerProps;
}


export interface LambdaDurationTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when Lambda execution time exceeds this value (ms).
   *
   * ---
   *
   * Default: fires if **average** duration > threshold. Customize with `statistic` and `comparisonOperator`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   imageProcessor:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./src/process-image.ts
   *       timeout: 30
   *       alarms:
   *         - description: Image processing approaching timeout
   *           trigger:
   *             type: lambda-duration
   *             properties:
   *               # stp-focus
   *               thresholdMilliseconds: 25000
   *               # stp-end-focus
   *               statistic: max
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const imageProcessor = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-image.ts' }),
   *     timeout: 30,
   *     alarms: [
   *       {
   *         description: 'Image processing approaching timeout',
   *         trigger: {
   *           type: 'lambda-duration',
   *           properties: {
   *             // stp-focus
   *             thresholdMilliseconds: 25000,
   *             // stp-end-focus
   *             statistic: 'max'
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { imageProcessor } };
   * });
   * ```
   */
  thresholdMilliseconds: number;
}


export interface RelationalDatabaseFreeMemoryTrigger {
  type: 'database-free-memory';
  properties: RelationalDatabaseFreeMemoryTriggerProps;
}


export interface RelationalDatabaseFreeMemoryTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when free memory drops below this value (MB).
   *
   * ---
   *
   * Default: fires if **average** free memory < threshold. Customize with `statistic` and `comparisonOperator`.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - description: Database running low on free memory
   *           trigger:
   *             type: database-free-memory
   *             properties:
   *               # stp-focus
   *               thresholdMB: 256
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         description: 'Database running low on free memory',
   *         trigger: {
   *           type: 'database-free-memory',
   *           properties: {
   *             // stp-focus
   *             thresholdMB: 256
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   */
  thresholdMB: number;
}


export interface RelationalDatabaseReadLatencyTrigger {
  type: 'database-read-latency';
  properties: RelationalDatabaseReadLatencyTriggerProps;
}


export interface RelationalDatabaseReadLatencyTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when average read I/O latency exceeds this value (seconds).
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - description: Database read latency too high
   *           trigger:
   *             type: database-read-latency
   *             properties:
   *               # stp-focus
   *               thresholdSeconds: 0.05
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         description: 'Database read latency too high',
   *         trigger: {
   *           type: 'database-read-latency',
   *           properties: {
   *             // stp-focus
   *             thresholdSeconds: 0.05
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   */
  thresholdSeconds: number;
}


export interface RelationalDatabaseWriteLatencyTrigger {
  type: 'database-write-latency';
  properties: RelationalDatabaseWriteLatencyTriggerProps;
}


export interface RelationalDatabaseWriteLatencyTriggerProps
  extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when average write I/O latency exceeds this value (seconds).
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - description: Database write latency too high
   *           trigger:
   *             type: database-write-latency
   *             properties:
   *               # stp-focus
   *               thresholdSeconds: 0.1
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         description: 'Database write latency too high',
   *         trigger: {
   *           type: 'database-write-latency',
   *           properties: {
   *             // stp-focus
   *             thresholdSeconds: 0.1
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   */
  thresholdSeconds: number;
}


export interface RelationalDatabaseCPUUtilizationTrigger {
  type: 'database-cpu-utilization';
  properties: RelationalDatabaseCPUUtilizationTriggerProps;
}


export interface RelationalDatabaseCPUUtilizationTriggerProps
  extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when CPU utilization exceeds this percentage.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - description: Database CPU utilization too high
   *           trigger:
   *             type: database-cpu-utilization
   *             properties:
   *               # stp-focus
   *               thresholdPercent: 85
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         description: 'Database CPU utilization too high',
   *         trigger: {
   *           type: 'database-cpu-utilization',
   *           properties: {
   *             // stp-focus
   *             thresholdPercent: 85
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   */
  thresholdPercent: number;
}


export interface RelationalDatabaseFreeStorageTrigger {
  type: 'database-free-storage';
  properties: RelationalDatabaseFreeStorageTriggerProps;
}


export interface RelationalDatabaseFreeStorageTriggerProps extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when free disk space drops below this value (MB).
   *
   * ---
   *
   * Default: fires if **minimum** free storage < threshold.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - description: Database running low on free storage
   *           trigger:
   *             type: database-free-storage
   *             properties:
   *               # stp-focus
   *               thresholdMB: 2048
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         description: 'Database running low on free storage',
   *         trigger: {
   *           type: 'database-free-storage',
   *           properties: {
   *             // stp-focus
   *             thresholdMB: 2048
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   */
  thresholdMB: number;
}


export interface RelationalDatabaseConnectionCountTrigger {
  type: 'database-connection-count';
  properties: RelationalDatabaseConnectionCountTriggerProps;
}


export interface RelationalDatabaseConnectionCountTriggerProps
  extends TriggerWithCustomComparison, TriggerWithCustomStatFunction {
  /**
   * #### Fires when the number of active database connections exceeds this value.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - description: Too many active database connections
   *           trigger:
   *             type: database-connection-count
   *             properties:
   *               # stp-focus
   *               thresholdCount: 180
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         description: 'Too many active database connections',
   *         trigger: {
   *           type: 'database-connection-count',
   *           properties: {
   *             // stp-focus
   *             thresholdCount: 180
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   */
  thresholdCount: number;
}


export interface TriggerWithCustomStatFunction {
  /**
   * #### How to aggregate metric values within each period: `avg`, `sum`, `min`, `max`, `p90`, `p95`, `p99`.
   *
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   worker:
   *     type: function
   *     properties:
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./src/worker.ts
   *       alarms:
   *         - description: 99th-percentile duration too high
   *           trigger:
   *             type: lambda-duration
   *             properties:
   *               thresholdMilliseconds: 3000
   *               # stp-focus
   *               statistic: p99
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { LambdaFunction, defineConfig, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const worker = new LambdaFunction({
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/worker.ts' }),
   *     alarms: [
   *       {
   *         description: '99th-percentile duration too high',
   *         trigger: {
   *           type: 'lambda-duration',
   *           properties: {
   *             thresholdMilliseconds: 3000,
   *             // stp-focus
   *             statistic: 'p99'
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { worker } };
   * });
   * ```
   *
   * @default avg
   */
  statistic?: StatisticFunction;
}

export interface TriggerWithCustomComparison {
  /**
   * #### How to compare the metric value against the threshold.
   *
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   mainDatabase:
   *     type: relational-database
   *     properties:
   *       credentials:
   *         masterUserName: admin
   *         masterUserPassword: $Secret('db-password')
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       alarms:
   *         - description: Database free memory dropped below threshold
   *           trigger:
   *             type: database-free-memory
   *             properties:
   *               thresholdMB: 512
   *               # stp-focus
   *               comparisonOperator: LessThanThreshold
   *               # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const mainDatabase = new RelationalDatabase({
   *     credentials: {
   *       masterUserName: 'admin',
   *       masterUserPassword: $Secret('db-password')
   *     },
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     alarms: [
   *       {
   *         description: 'Database free memory dropped below threshold',
   *         trigger: {
   *           type: 'database-free-memory',
   *           properties: {
   *             thresholdMB: 512,
   *             // stp-focus
   *             comparisonOperator: 'LessThanThreshold'
   *             // stp-end-focus
   *           }
   *         }
   *       }
   *     ]
   *   });
   *
   *   return { resources: { mainDatabase } };
   * });
   * ```
   *
   * @default GreaterThanThreshold
   */
  comparisonOperator?: ComparisonOperator;
}


export type StatisticFunction = 'avg' | 'p90' | 'p95' | 'p99' | 'min' | 'max' | 'sum';


export type ComparisonOperator =
  | 'GreaterThanThreshold'
  | 'GreaterThanOrEqualToThreshold'
  | 'LessThanThreshold'
  | 'LessThanOrEqualToThreshold';
