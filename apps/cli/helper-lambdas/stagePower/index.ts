import { type DurableContext, withDurableExecution } from '@aws/durable-execution-sdk-js';
import { ApiGatewayV2Client } from '@aws-sdk/client-apigatewayv2';
import { ApplicationAutoScalingClient } from '@aws-sdk/client-application-auto-scaling';
import { AutoScalingClient } from '@aws-sdk/client-auto-scaling';
import { CloudFormationClient } from '@aws-sdk/client-cloudformation';
import { randomUUID } from 'node:crypto';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { ECSClient } from '@aws-sdk/client-ecs';
import { ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { RDSClient } from '@aws-sdk/client-rds';
import { S3Client } from '@aws-sdk/client-s3';
import { SSMClient } from '@aws-sdk/client-ssm';
import { databasesBeingMoved } from '../databaseResize/contract';
import { authorizedGenerationOf, STAGE_RUNTIME_ENV } from '../stage-runtime/contracts';
import { createRuntimeStores } from '../stage-runtime/record-store';
import { isBackOffError, openRuntimeWriter, StaleSettingsError } from '../stage-runtime/runtime-writer';
import { readStageSettings } from '../stage-runtime/stage-settings';
import {
  type StageOperation,
  isPositivelyNonProduction,
  readStageState,
  StageStateMissingError,
  StaleGenerationError,
  updateStageState
} from '../stage-runtime/stage-state';
import { type PowerAws, createPowerAws } from './aws';
import {
  type PowerAction,
  type StagePowerSettings,
  compactTime,
  POWER_ACTIONS,
  STAGE_POWER_FEATURE,
  targetOf
} from './contract';
import { powerDataOf, sleepStopsDatabase, withRequest } from './decide';
import {
  type TransitionOutcome,
  advanceSleep,
  advanceWake,
  OutcomeUnknownError,
  probeForeignTargets
} from './transition';

/**
 * The `stage-power` workflow: one run puts the stage to sleep or wakes it, and ends.
 *
 * - The input names `sleep` or `wake`, and at most the ID of a request the state record holds. What to stop comes
 *   from the stage's settings record, which only a deploy writes, and from CloudFormation's list of this stack's own
 *   resources. A run started by hand with any JSON cannot make it touch something else.
 * - A run started with a request's ID (by the stage check or the CLI) ends without changing anything when a newer
 *   request has replaced that one. A run started without one (the Console's button) records the request itself.
 * - A run started for a generation of the stack (the check and the CLI say which) does nothing once a deploy,
 *   rollback or delete moved the stack on.
 * - Everything a sleep changes is written to the state record first. A run that dies leaves enough for the next run
 *   or for a deploy to finish the job (`transition.ts`).
 * - Nothing waits for hours. A run polls AWS in rounds a few seconds apart and ends when the stage is there.
 * - A round takes the stack's lease, makes its changes and gives the lease back. A database takes minutes to stop, and
 *   nothing needs the lease while the run only waits for it: a deploy that arrives gets in between two rounds, wakes
 *   the stage from what the state record holds, and this run ends at its next round.
 * - Every change goes through the writer's `mutate`. When a call gets no clear answer, AWS may still apply it, so the
 *   run ends at once: it reads nothing to decide, records nothing, and its lease is left to end. The stage check
 *   starts another run, which reads every resource before it changes one.
 */

export type StagePowerResult =
  /** `reason`: the kind of error that told the run to stop, or what the input lacked. Never an error's message. */
  | { outcome: 'refused' | 'feature-off' | 'backed-off' | 'superseded'; reason?: string }
  | { outcome: 'asleep' | 'awake'; rounds: number }
  | { outcome: 'failed'; message: string };

/**
 * How often in a row a round may find the lease held, or CloudFormation at work, before the run leaves the job to the
 * next check. Long enough for a lease that a round of this run left behind when it died to end (150 seconds).
 */
const LEASE_ATTEMPTS = 12;
const LEASE_RETRY_SECONDS = 15;
/** A transition that takes longer than this is reported, and the stage check starts another run. */
const TRANSITION_MINUTES = 40;
/** More rounds than fit into the transition time: the time ends a run, not this number. */
const MAX_ROUNDS = 240;

const requestHandler = { requestTimeout: 8000, connectionTimeout: 2000 };
const clientConfig = { maxAttempts: 3, requestHandler };
const s3 = new S3Client(clientConfig);
const clients = {
  apiGateway: new ApiGatewayV2Client(clientConfig),
  cloudFormation: new CloudFormationClient(clientConfig),
  ecs: new ECSClient(clientConfig),
  scaling: new ApplicationAutoScalingClient(clientConfig),
  rds: new RDSClient(clientConfig),
  autoScaling: new AutoScalingClient(clientConfig),
  loadBalancing: new ElasticLoadBalancingV2Client(clientConfig),
  cloudWatch: new CloudWatchClient(clientConfig),
  ssm: new SSMClient(clientConfig)
};
// One request per change, never a retry: an answer to a retry does not say what became of the attempt before it, and
// the writer would have to treat the change as one nobody knows the outcome of. A throttle comes back as a refusal,
// and the next round asks again.
const changeConfig = { maxAttempts: 1, requestHandler };
const changeClients = {
  apiGateway: new ApiGatewayV2Client(changeConfig),
  loadBalancing: new ElasticLoadBalancingV2Client(changeConfig),
  ecs: new ECSClient(changeConfig),
  scaling: new ApplicationAutoScalingClient(changeConfig),
  rds: new RDSClient(changeConfig),
  autoScaling: new AutoScalingClient(changeConfig)
};

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The stage-power workflow is missing its ${name} setting.`);
  return value;
};

type RoundResult =
  | (TransitionOutcome & { generation: number })
  /**
   * A deploy or another run holds the lease, CloudFormation is still changing the stack, or this invocation stalled
   * until too little of its lease was left. Worth another try.
   */
  | { status: 'busy'; reason: string }
  /** A deploy, rollback or delete changed the stack. It has brought back, or will bring back, what this run changed. */
  | { status: 'moved-on'; reason: string }
  /** A change got no clear answer. This run is over: whoever comes after its lease has ended finds out what happened. */
  | { status: 'outcome-unknown' };

/** The class of an error. Never its message, which can quote a request. */
const kindOf = (error: unknown) => {
  const { constructor, detail } = (error ?? {}) as { constructor?: { name?: string }; detail?: unknown };
  return `${constructor?.name ?? 'Error'}${typeof detail === 'string' ? ` (${detail})` : ''}`;
};

/** The stack is no longer the one this run was started for: another generation, another release, or no state. */
const stackMovedOn = (error: unknown) =>
  error instanceof StaleGenerationError ||
  error instanceof StaleSettingsError ||
  error instanceof StageStateMissingError;

const notNow = (error: unknown): RoundResult => {
  // Anything that is not a reason to back off is a defect or an AWS failure: the step fails and is tried again.
  if (!isBackOffError(error)) throw error;
  return { status: stackMovedOn(error) ? 'moved-on' : 'busy', reason: kindOf(error) };
};

export type StagePowerDependencies = {
  aws: PowerAws;
  stores: Omit<
    Parameters<typeof openRuntimeWriter>[0],
    'feature' | 'holderId' | 'operation' | 'expectedGeneration' | 'resume' | 'now'
  >;
  readSettings: () => Promise<{ power: StagePowerSettings; positivelyNonProduction: boolean } | null>;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
};

export const runStagePower = async (
  event: unknown,
  context: DurableContext,
  {
    aws,
    stores,
    readSettings,
    now = Date.now,
    log = (entry) => console.log(JSON.stringify(entry))
  }: StagePowerDependencies
): Promise<StagePowerResult> => {
  const { action, subjectId } = (event ?? {}) as { action?: unknown; subjectId?: unknown };
  if (!POWER_ACTIONS.includes(action as PowerAction)) return { outcome: 'refused', reason: 'unknown action' };
  if (subjectId !== undefined && typeof subjectId !== 'string') return { outcome: 'refused', reason: 'bad subject' };
  const power = action as PowerAction;
  // The state of the stack the run was started for. The check and the CLI name it; the Console's button does not, and
  // such a run is fenced by its request alone (below).
  const authorizedGeneration = authorizedGenerationOf(event);
  const runArn = context.executionContext.durableExecutionArn;

  const settings = await context.step('read-settings', readSettings);
  if (!settings) return { outcome: 'feature-off' };
  // A deploy that classified the stage as production disarms the feature. Waking stays possible.
  if (power === 'sleep' && !settings.positivelyNonProduction) return { outcome: 'refused', reason: 'production' };

  if (settings.power.foreignTargets) {
    const foreign = settings.power.foreignTargets;
    const probe = await context.step('probe-foreign-targets', () => probeForeignTargets(aws, foreign));
    log({ message: 'stage-power foreign targets probed', probe });
  }

  // The request. With an ID it must still be the newest one; without, this run is the request (the Console's button).
  const request = await context.step('request', async () => {
    let found: { id: string; scope?: 'databases' } | { superseded: true } | { production: true } | undefined;
    try {
      await updateStageState({
        store: stores.stateStore,
        backupStore: stores.backupStore,
        ...(authorizedGeneration !== undefined && { expectedGeneration: authorizedGeneration }),
        update: (record) => {
          const state = record.features[STAGE_POWER_FEATURE];
          const current = powerDataOf(state).request;
          // The stage was recorded as production after these settings were deployed: nothing sleeps there.
          const positivelyNonProduction = isPositivelyNonProduction({
            settings: { stageType: { positivelyNonProduction: settings.positivelyNonProduction } },
            record
          });
          if (power === 'sleep' && !positivelyNonProduction) {
            found = { production: true };
            return undefined;
          }
          if (subjectId !== undefined) {
            found =
              current?.id === subjectId && current.target === targetOf(power)
                ? { id: subjectId, ...(current.scope && { scope: current.scope }) }
                : { superseded: true };
            return undefined;
          }
          const next = withRequest(state, {
            target: targetOf(power),
            source: 'manual',
            awakeHours: settings.power.awakeHours,
            stopsDatabase: sleepStopsDatabase(settings.power),
            positivelyNonProduction,
            nowMs: now()
          });
          found = { id: powerDataOf(next).request!.id };
          return { ...record, features: { ...record.features, [STAGE_POWER_FEATURE]: next } };
        }
      });
    } catch (error) {
      // No state record: the stack is being deleted. Another generation: a deploy ran since the run was started.
      if (isBackOffError(error)) return { backOff: kindOf(error) };
      throw error;
    }
    return found!;
  });
  if ('backOff' in request) return { outcome: 'backed-off', reason: request.backOff };
  if ('superseded' in request) return { outcome: 'superseded', reason: 'newer-request' };
  if ('production' in request) return { outcome: 'refused', reason: 'production' };

  const operation = await context.step('operation', async (): Promise<StageOperation> => {
    const startedAt = now();
    return {
      id: `${power}-${compactTime(startedAt)}-${runArn.slice(-12)}`,
      kind: power,
      startedAt: new Date(startedAt).toISOString(),
      dueBy: new Date(startedAt + TRANSITION_MINUTES * 60_000).toISOString(),
      runId: runArn
    };
  });

  // The generation of the stack this run acts for: the one it was started for, or the one its first round found.
  let generation = authorizedGeneration;
  let misses = 0;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const result = await context.step(`round-${round}`, async (): Promise<RoundResult> => {
      // Every execution of this step holds the lease under a name of its own. A step that the runtime runs again after
      // it died (a timeout in the middle of a call, with no record of the outcome) is then somebody else to the lock:
      // it waits until the lease of the execution that died has ended and the guard time has passed, like any other
      // holder, instead of getting that lease back at once while a request may still be on its way to AWS.
      const holderId = `${runArn}#${round}#${randomUUID()}`;
      // Also when the lock would allow it: a round of this run whose call got no clear answer marked the state, and the
      // run ends. The next run starts after the lease has ended.
      const left = (await readStageState(stores.stateStore))?.record.features[STAGE_POWER_FEATURE];
      if (left?.unknownOutcome && left.operation?.runId === runArn) return { status: 'outcome-unknown' };
      let writer: Awaited<ReturnType<typeof openRuntimeWriter>>;
      try {
        writer = await openRuntimeWriter({
          feature: STAGE_POWER_FEATURE,
          ...stores,
          holderId,
          operation: `stage ${power}`,
          ...(generation !== undefined && { expectedGeneration: generation }),
          now
        });
      } catch (error) {
        return notNow(error);
      }
      try {
        const transition = {
          aws,
          settings: settings.power,
          positivelyNonProduction: isPositivelyNonProduction({
            settings: { stageType: { positivelyNonProduction: settings.positivelyNonProduction } },
            record: writer.record()
          }),
          access: { state: writer.state, mutate: writer.mutate, update: writer.update },
          movingDatabases: () => databasesBeingMoved(writer.record()),
          operation,
          requestId: request.id,
          now
        };
        const outcome =
          power === 'sleep'
            ? await advanceSleep({ ...transition, ...(request.scope && { scope: request.scope }) })
            : await advanceWake({ ...transition, mode: 'full' });
        if (outcome.status === 'superseded') {
          // The newer request's run takes over. It must not find this run's operation and take it for a run at work.
          await writer.update((state) => {
            const { operation: recorded, ...rest } = state ?? { phase: 'awake' };
            return recorded && recorded.id !== operation.id ? { ...rest, operation: recorded } : rest;
          });
        }
        return { ...outcome, generation: writer.generation };
      } catch (error) {
        if (error instanceof OutcomeUnknownError) return { status: 'outcome-unknown' };
        return notNow(error);
      } finally {
        // Given back after every round, also while the transition goes on: see the top of this file. After a call
        // without a clear answer the writer does not give it back: the lease ends by itself.
        await writer.close().catch(() => {});
      }
    });

    if (result.status === 'busy') {
      if (++misses >= LEASE_ATTEMPTS) return { outcome: 'backed-off', reason: result.reason };
      await context.wait(`lease-busy-${round}`, { seconds: LEASE_RETRY_SECONDS });
      continue;
    }
    misses = 0;
    if (result.status === 'outcome-unknown') {
      log({ message: 'stage-power stopped: a change got no clear answer', action: power, round });
      return { outcome: 'backed-off', reason: 'outcome-unknown' };
    }
    if (result.status === 'moved-on') return { outcome: 'superseded', reason: result.reason };
    if (result.status === 'superseded') return { outcome: 'superseded', reason: 'newer-request' };
    if (result.status === 'failed') return { outcome: 'failed', message: result.message };
    if (result.status === 'done') {
      log({ message: 'stage-power finished', action: power, phase: result.phase, rounds: round });
      return { outcome: result.phase === 'asleep' ? 'asleep' : 'awake', rounds: round };
    }
    generation = result.generation;
    await context.wait(`wait-${round}`, { seconds: result.waitSeconds });
  }
  return { outcome: 'failed', message: 'The run used up its rounds.' };
};

const handler = (event: unknown, context: DurableContext) => {
  const bucketName = requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket);
  return runStagePower(event, context, {
    aws: createPowerAws({
      clients,
      changeClients,
      stackId: requiredEnv(STAGE_RUNTIME_ENV.stackId),
      stackName: requiredEnv(STAGE_RUNTIME_ENV.stackName)
    }),
    stores: createRuntimeStores({ s3, bucketName }),
    readSettings: async () => {
      const record = await readStageSettings({
        s3,
        bucketName,
        revision: requiredEnv(STAGE_RUNTIME_ENV.settingsRevision)
      });
      const power = record?.features[STAGE_POWER_FEATURE] as StagePowerSettings | undefined;
      return power && record ? { power, positivelyNonProduction: record.stageType.positivelyNonProduction } : null;
    }
  });
};

export default withDurableExecution(handler);
