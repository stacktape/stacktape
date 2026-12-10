import { InvokeCommand, LambdaClient, ListDurableExecutionsByFunctionCommand } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { AwsIdentityProtectedClient } from '@stacktape-api/aws-identity-protected';
import {
  type InternalRunInput,
  type StacktapeFeature,
  isStageCheckEvent,
  STAGE_RUNTIME_ENV,
  STAGE_STATE_BACKUP_S3_KEY,
  STAGE_STATE_S3_KEY
} from '../stage-runtime/contracts';
import { STACK_LOCK_S3_KEY, viewStackLock } from '@domain-services/stack-operation-lock/lock';
import { createRuntimeRecordStore } from '../stage-runtime/record-store';
import { readStageSettings } from '../stage-runtime/stage-settings';
import { runTick, type TickResult } from './dispatch';
import { consoleStateReport, createReportGate } from './console-state';
import { STAGE_CHECKS } from './registry';

/**
 * The stage check: one small function per stack, present only when a feature that needs it is on. A scheduled rule
 * invokes it every five minutes. It reads the stage's settings and state, decides, and starts runs of the internal
 * workflows. It never changes a resource itself, and its role cannot: besides reading, it may start runs of this
 * stack's internal workflows, write the state record, and report to the Stacktape Console with its own AWS identity.
 * It reads the stack's lock to see whether a deploy is at work or was left unfinished, and never writes it.
 *
 * It is its own function, not a part of the stack's service function, so that a stack without these features keeps
 * exactly the template it has today.
 */

const requestHandler = { requestTimeout: 8000, connectionTimeout: 2000 };
const s3 = new S3Client({ maxAttempts: 2, requestHandler });
const lambda = new LambdaClient({ maxAttempts: 2, requestHandler });

/** A run that ended as failed within the last three ticks is a problem now. */
const FAILED_RUN_WINDOW_MS = 15 * 60_000;
/**
 * How far back runs are listed. The list is filtered by when a run started, and a run that times out ends long after
 * that, so the window covers the longest run an internal workflow may have. The check then looks at when each run ended.
 */
const RUN_LOOKBACK_MS = 48 * 3_600_000;

/** What this function instance last told the Console: an unchanged state is sent again only hourly. */
const reportGate = createReportGate();

/** `arn:aws:lambda:<region>:<account>:function:<name>:<alias>` → `<name>`. */
const functionNameOfAlias = (aliasArn: string) => aliasArn.split(':')[6] ?? aliasArn;

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The stage check is missing its ${name} setting.`);
  return value;
};

const handler = async (event: unknown): Promise<TickResult | undefined> => {
  const startedAtMs = Date.now();
  if (!isStageCheckEvent(event)) {
    console.log(JSON.stringify({ message: 'stage check ignored an event that is not a scheduled tick' }));
    return undefined;
  }
  const bucketName = requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket);
  const region = requiredEnv('AWS_REGION');
  // Missing for a stack that is deployed without the Stacktape Console.
  const consoleApiEndpoint = process.env[STAGE_RUNTIME_ENV.consoleApiEndpoint];
  const workflowAliasArns = JSON.parse(requiredEnv(STAGE_RUNTIME_ENV.workflowAliasArns)) as {
    [feature in StacktapeFeature]?: string;
  };

  return runTick({
    event,
    environment: {
      stackId: requiredEnv(STAGE_RUNTIME_ENV.stackId),
      settingsRevision: requiredEnv(STAGE_RUNTIME_ENV.settingsRevision),
      region
    },
    checks: STAGE_CHECKS,
    dependencies: {
      readSettings: (revision) => readStageSettings({ s3, bucketName, revision }),
      stateStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_S3_KEY }),
      backupStore: createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_BACKUP_S3_KEY }),
      readLease: async () =>
        viewStackLock(await createRuntimeRecordStore({ s3, bucketName, s3Key: STACK_LOCK_S3_KEY }).read()),
      startedAtMs,
      startRun: async ({ feature, runId, action, subjectId, generation, signal }) => {
        const aliasArn = workflowAliasArns[feature];
        if (!aliasArn) throw new Error(`The stack has no ${feature} workflow.`);
        // The input names an action, at most the ID of something the state record already holds, and the generation
        // this tick decided on. The workflow reads what to act on from the stage's records, and stops when the stack
        // has moved on from that generation by the time it gets the lease.
        const input: InternalRunInput = { action, ...(subjectId && { subjectId }), authorizedBy: { generation } };
        try {
          await lambda.send(
            new InvokeCommand({
              FunctionName: aliasArn,
              InvocationType: 'Event',
              DurableExecutionName: runId,
              Payload: Buffer.from(JSON.stringify(input))
            }),
            { abortSignal: signal }
          );
          return 'accepted';
        } catch (error) {
          if ((error as { name?: string }).name === 'DurableExecutionAlreadyStartedException') return 'id-taken';
          throw error;
        }
      },
      listFailedRuns: async (feature, { signal }) => {
        const aliasArn = workflowAliasArns[feature];
        if (!aliasArn) return [];
        // The function, not the alias: runs are listed per function.
        const FunctionName = aliasArn.slice(0, aliasArn.lastIndexOf(':'));
        const now = Date.now();
        // AWS filters by one status per call.
        const failed = await Promise.all(
          (['FAILED', 'TIMED_OUT'] as const).map(async (status) => {
            const { DurableExecutions = [] } = await lambda.send(
              new ListDurableExecutionsByFunctionCommand({
                FunctionName,
                Statuses: [status],
                StartedAfter: new Date(now - RUN_LOOKBACK_MS),
                ReverseOrder: true,
                MaxItems: 20
              }),
              { abortSignal: signal }
            );
            return DurableExecutions.filter(
              ({ EndTimestamp }) => (EndTimestamp?.getTime() ?? now) >= now - FAILED_RUN_WINDOW_MS
            ).map(({ DurableExecutionName }) => ({ runId: DurableExecutionName ?? 'unknown', status }));
          })
        );
        return failed.flat();
      },
      ...(consoleApiEndpoint && {
        reportAlert: async (alert, { signal }) => {
          signal.throwIfAborted();
          const client = new AwsIdentityProtectedClient();
          await client.init({ credentials: await defaultProvider()(), region, apiUrl: consoleApiEndpoint });
          // Synchronous: this returns once the Console has recorded the alert, or throws.
          await client.reportAlarmEvent.mutate(alert);
        },
        reportState: async ({ record, problem, settings }, { signal }) => {
          const report = consoleStateReport({
            stackName: settings.stack.name,
            region,
            readAt: new Date(),
            workflows: Object.entries(workflowAliasArns).map(([feature, aliasArn]) => ({
              feature: feature as StacktapeFeature,
              functionName: functionNameOfAlias(aliasArn)
            })),
            record,
            ...(problem && { recordProblem: problem })
          });
          if (!reportGate.shouldSend(report, Date.now())) return 'unchanged';
          signal.throwIfAborted();
          const client = new AwsIdentityProtectedClient();
          await client.init({ credentials: await defaultProvider()(), region, apiUrl: consoleApiEndpoint });
          await client.reportStageFeatureState.mutate(report);
          reportGate.sent(report, Date.now());
          return 'sent';
        }
      })
    }
  });
};

export default handler;
