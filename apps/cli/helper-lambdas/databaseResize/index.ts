import { type DurableContext, withDurableExecution } from '@aws/durable-execution-sdk-js';
import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { RDSClient } from '@aws-sdk/client-rds';
import { S3Client } from '@aws-sdk/client-s3';
import { createResizeRdsApi } from '@domain-services/database-resize/rds-api';
import { STAGE_RUNTIME_ENV } from '../stage-runtime/contracts';
import { createRuntimeStores } from '../stage-runtime/record-store';
import { isBackOffError, openRuntimeWriter } from '../stage-runtime/runtime-writer';
import { readStageSettings, type StageSettingsRecord } from '../stage-runtime/stage-settings';
import {
  type FeatureState,
  readStageState,
  updateFeatureState,
  withOperationFailed,
  withOperationFinished,
  withOperationStarted
} from '../stage-runtime/stage-state';
import { type AutoResizeSettings, productionMarkedIn, prunedProposals, readAutoResizeData, timingOf } from './contract';
import { createWorkflowResizeIo } from './resize-io';
import { type AutoResizeRunResult, type CallbackAnswer, runAutoResize } from './run';
import { createSizeReads } from './size-reads';

/**
 * The `database-resize` workflow of `autoResize` (`run.ts`).
 *
 * Its input is `{ "action": "approval" | "resize" | "cleanup", "subjectId": "<proposal ID>" }` plus the stage check's
 * `authorizedBy`, and nothing else is read from it. The proposal comes from the stage's state record by its ID; the
 * database, its bounds and the approval policy from the settings record the deploy wrote. Approving is an answer to the
 * approval run's own callback, which needs `lambda:SendDurableExecutionCallbackSuccess`: a run started by hand with any
 * JSON can neither name a database nor approve a move. The role reaches only the stack's own databases.
 */

const requestHandler = { requestTimeout: 15_000, connectionTimeout: 3000 };
const s3 = new S3Client({ maxAttempts: 3, requestHandler });
const cloudWatch = new CloudWatchClient({ maxAttempts: 3, requestHandler });
// Reads may retry. A change is sent through `writer.mutate` on a client with one attempt, so a throttle is a refusal.
const rdsReads = new RDSClient({ maxAttempts: 4, requestHandler });
const rdsChanges = new RDSClient({ maxAttempts: 1, requestHandler });
const logsReads = new CloudWatchLogsClient({ maxAttempts: 3, requestHandler });
const logsChanges = new CloudWatchLogsClient({ maxAttempts: 1, requestHandler });

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The database-resize workflow is missing its ${name} setting.`);
  return value;
};

export const databaseResizeWorkflow = async (event: unknown, context: DurableContext): Promise<AutoResizeRunResult> => {
  const holderId = context.executionContext.durableExecutionArn;
  const bucketName = requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket);
  const stackName = requiredEnv(STAGE_RUNTIME_ENV.stackName);
  const stores = () => createRuntimeStores({ s3, bucketName });

  const settings = await context.step(
    'read-settings',
    async () =>
      ((await readStageSettings({
        s3,
        bucketName,
        revision: requiredEnv(STAGE_RUNTIME_ENV.settingsRevision)
      })) ?? null) as StageSettingsRecord | null
  );
  const autoResize = settings?.features['database-resize'] as AutoResizeSettings | undefined;
  const timing = timingOf(autoResize);

  return runAutoResize({
    event,
    dependencies: {
      settings,
      holderId,
      openWriter: ({ expectedGeneration }) =>
        openRuntimeWriter({
          feature: 'database-resize',
          ...stores(),
          holderId,
          operation: 'database resize',
          expectedGeneration
        }),
      isBackOffError,
      states: { withOperationStarted, withOperationFinished, withOperationFailed } as {
        withOperationStarted: typeof withOperationStarted;
        withOperationFinished: (
          state: FeatureState | undefined,
          options: { phase: string; at?: string }
        ) => FeatureState;
        withOperationFailed: typeof withOperationFailed;
      },
      updateData: async (update) => {
        const { stateStore, backupStore } = stores();
        await updateFeatureState({
          store: stateStore,
          backupStore,
          feature: 'database-resize',
          update: (state) => {
            const data = readAutoResizeData(state?.data);
            if (!data) return undefined;
            const next = update(structuredClone(data));
            // Only the data: what a restore needs (`operation`, `before`) is written under the lease alone.
            return (
              next && {
                ...(state ?? { phase: 'idle' }),
                data: { ...next, proposals: prunedProposals(next.proposals) } as unknown as Record<string, unknown>
              }
            );
          }
        });
      },
      resizeIo: (writer) =>
        createWorkflowResizeIo({
          writer,
          rdsReads,
          rdsChanges,
          cloudWatch,
          logsReads,
          logsChanges,
          s3,
          bucketName,
          stackTags: [{ Key: 'stp:stack-name', Value: stackName }],
          watchWindowMs: timing.watchMinutes * 60_000
        }),
      sizeReads: createSizeReads({ rds: createResizeRdsApi(rdsReads), cloudWatch }),
      // A record that cannot be read counts as marked: production is the strict answer.
      productionMarked: () =>
        readStageState(stores().stateStore).then(
          (stored) => productionMarkedIn(stored?.record),
          () => true
        ),
      putResizeEvent: async (resizeEvent) => {
        await cloudWatch.send(
          new PutMetricDataCommand({
            Namespace: 'Stacktape/Cost',
            MetricData: [
              {
                MetricName: 'ResizeEvents',
                Dimensions: [{ Name: 'Stack', Value: stackName }],
                Timestamp: new Date(resizeEvent.at),
                Value: 1,
                Unit: 'Count'
              }
            ]
          })
        );
      },
      now: () => Date.now()
    },
    // Every AWS call runs inside a step, so a replay does not repeat it.
    step: (name, work) => context.step(name, work),
    wait: (name, seconds) => context.wait(name, { seconds }),
    // The run's own callback: answered only through `SendDurableExecutionCallbackSuccess` or `...Failure`.
    callback: async (name, timeoutSeconds): Promise<CallbackAnswer> => {
      const [answer] = await context.createCallback<string>(name, { timeout: { seconds: timeoutSeconds } });
      try {
        return { outcome: 'answered', result: String(await answer) };
      } catch {
        // Refused by a person, or not answered in time.
        return { outcome: 'failed' };
      }
    }
  });
};

export default withDurableExecution(databaseResizeWorkflow);
