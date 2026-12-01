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
import { createRuntimeRecordStore } from '../stage-runtime/record-store';
import { readStageSettings } from '../stage-runtime/stage-settings';
import { runTick, type TickResult } from './dispatch';
import { STAGE_CHECKS } from './registry';

/**
 * The stage check: one small function per stack, present only when a feature that needs it is on. A scheduled rule
 * invokes it every five minutes. It reads the stage's settings and state, decides, and starts runs of the internal
 * workflows. It never changes a resource itself, and its role cannot: besides reading, it may start runs of this
 * stack's internal workflows, write the state record, and report to the Stacktape Console with its own AWS identity.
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
      listRuns: async (feature, { succeededAfterMs, signal }) => {
        const aliasArn = workflowAliasArns[feature];
        if (!aliasArn) return { failed: [], succeeded: false };
        // The function, not the alias: runs are listed per function.
        const FunctionName = aliasArn.slice(0, aliasArn.lastIndexOf(':'));
        const now = Date.now();
        // AWS filters by one status per call.
        const [failed, succeeded] = await Promise.all([
          Promise.all(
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
          ),
          succeededAfterMs === undefined
            ? false
            : lambda
                .send(
                  new ListDurableExecutionsByFunctionCommand({
                    FunctionName,
                    Statuses: ['SUCCEEDED'],
                    StartedAfter: new Date(succeededAfterMs),
                    MaxItems: 1
                  }),
                  { abortSignal: signal }
                )
                .then(({ DurableExecutions = [] }) => DurableExecutions.length > 0)
        ]);
        return { failed: failed.flat(), succeeded };
      },
      ...(consoleApiEndpoint && {
        reportAlert: async (alert, { signal }) => {
          signal.throwIfAborted();
          const client = new AwsIdentityProtectedClient();
          await client.init({ credentials: await defaultProvider()(), region, apiUrl: consoleApiEndpoint });
          // Synchronous: this returns once the Console has recorded the alert, or throws.
          await client.reportAlarmEvent.mutate(alert);
        }
      })
    }
  });
};

export default handler;
