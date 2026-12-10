import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { STAGE_RUNTIME_ENV, STAGE_STATE_BACKUP_S3_KEY, STAGE_STATE_S3_KEY } from '../stage-runtime/contracts';
import { createRuntimeRecordStore } from '../stage-runtime/record-store';
import { readStageSettings } from '../stage-runtime/stage-settings';
import { readStageState } from '../stage-runtime/stage-state';
import { STAGE_POWER_FEATURE, STAGE_WAKER_ENV, type StagePowerSettings } from '../stagePower/contract';
import { decideVisit, readVisit, respond } from './visit';
import { recordWake, wakingView } from './wake';

/**
 * The stage waker: while a stage that uses `sleep.whenIdle` sleeps, its HTTP API routes and load balancer rules lead
 * here instead of to its services. It asks for a wake and answers with a waking page or a `503` (`visit.ts`).
 *
 * Its role may read the stage's settings, read and replace the state record (never create it), and start runs of the
 * stage's own `stage-power` workflow. Nothing else: it can signal its own stack and no other.
 */

const requestHandler = { requestTimeout: 3000, connectionTimeout: 1000 };
const s3 = new S3Client({ maxAttempts: 2, requestHandler });
const lambda = new LambdaClient({ maxAttempts: 2, requestHandler });

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The stage waker is missing its ${name} setting.`);
  return value;
};

/** The class of an error, for the log. Never its message, which can quote a request. */
const kindOf = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

type Settings = { power: StagePowerSettings; positivelyNonProduction: boolean } | undefined;
/** The settings of one release never change, so one read per instance of the function is enough. */
let settingsCache: Promise<Settings> | undefined;
const readSettings = (bucketName: string, revision: string) =>
  (settingsCache ??= readStageSettings({ s3, bucketName, revision }).then((record) => {
    const power = record?.features[STAGE_POWER_FEATURE] as StagePowerSettings | undefined;
    return power && record ? { power, positivelyNonProduction: record.stageType.positivelyNonProduction } : undefined;
  })).catch((error: unknown) => {
    settingsCache = undefined;
    throw error;
  });

/** The waker's target groups in load balancers whose AWS address wakes the stage. */
const awsNameTargetGroups = new Set(
  (process.env[STAGE_WAKER_ENV.awsNameTargetGroups] ?? '').split(',').filter(Boolean)
);

/** Runs this instance started lately. Many requests in a row start the run once; AWS would start it once anyway. */
const started = new Map<string, number>();
const STARTED_MEMORY_MS = 60_000;

export const handler = async (event: unknown) => {
  const nowMs = Date.now();
  const visit = readVisit(event, awsNameTargetGroups);
  const decision = decideVisit(visit);
  const bucketName = requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket);
  const store = createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_S3_KEY });
  const backupStore = createRuntimeRecordStore({ s3, bucketName, s3Key: STAGE_STATE_BACKUP_S3_KEY });
  let settings: Settings;
  let state;
  let runId: string | undefined;
  let problem: string | undefined;
  try {
    settings = await readSettings(bucketName, requiredEnv(STAGE_RUNTIME_ENV.settingsRevision));
    if (decision.wake) {
      const aliasArn = (
        JSON.parse(requiredEnv(STAGE_RUNTIME_ENV.workflowAliasArns)) as Record<string, string | undefined>
      )[STAGE_POWER_FEATURE];
      if (!aliasArn) throw new Error('The stage waker does not know the stage-power workflow.');
      ({ state, runId } = await recordWake({
        store,
        backupStore,
        settings,
        nowMs,
        startRun: async ({ runId: name, input }) => {
          if (nowMs - (started.get(name) ?? 0) < STARTED_MEMORY_MS) return;
          try {
            await lambda.send(
              new InvokeCommand({
                FunctionName: aliasArn,
                InvocationType: 'Event',
                DurableExecutionName: name,
                Payload: Buffer.from(JSON.stringify(input))
              })
            );
          } catch (error) {
            // A run of that name exists with another input: the stack moved on, and the stage check takes over.
            if (kindOf(error) !== 'DurableExecutionAlreadyStartedException') throw error;
          }
          started.set(name, nowMs);
        }
      }));
    } else {
      state = (await readStageState(store))?.record.features[STAGE_POWER_FEATURE];
    }
  } catch (error) {
    // The visitor still gets an answer. The stage check notices a wake that was asked for and not started.
    problem = kindOf(error);
  }
  // One line per request, with nothing of the request in it but its method.
  console.log(
    JSON.stringify({
      message: 'stage waker',
      method: visit.method,
      wake: 'why' in decision ? decision.why : 'asked',
      ...(runId && { runId }),
      ...(problem && { problem })
    })
  );
  // After a failure the page still says the stage is waking: it reloads in seconds, and the next request asks again.
  return respond(visit, wakingView({ state, settings, woke: decision.wake, nowMs }));
};

export default handler;
