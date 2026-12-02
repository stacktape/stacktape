import { setTimeout as sleep } from 'node:timers/promises';
import { ApiGatewayV2Client } from '@aws-sdk/client-apigatewayv2';
import { ApplicationAutoScalingClient } from '@aws-sdk/client-application-auto-scaling';
import { AutoScalingClient } from '@aws-sdk/client-auto-scaling';
import { CloudFormationClient } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { ECSClient } from '@aws-sdk/client-ecs';
import { ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { RDSClient } from '@aws-sdk/client-rds';
import { SSMClient } from '@aws-sdk/client-ssm';
import { confirmHeldStackLock } from '@domain-services/stack-operation-lock';
import { STACK_LOCK_RUNTIME_GUARD_MS } from '@domain-services/stack-operation-lock/lock';
import { type FeatureState, updateFeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import { type PowerAws, createPowerAws } from '@helper-lambdas/stagePower/aws';
import { type StagePowerSettings, compactTime } from '@helper-lambdas/stagePower/contract';
import { phaseOf, powerDataOf, withRequest } from '@helper-lambdas/stagePower/decide';
import {
  type WakeMode,
  advanceWake,
  beforeFromLiveState,
  beforeOf,
  isEmptyBefore,
  mutateDirectly,
  OutcomeUnknownError
} from '@helper-lambdas/stagePower/transition';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import type { StackOperationKind, StageReconciler } from './reconcile';
import { stageClassificationForSleep } from './stage-power-feature';
import { readStageSettingsRecord, stageStateBackupStore, stageStateStore } from './stage-records';

/**
 * Brings a sleeping stage back before a deploy, rollback, `dev` update or delete touches it, with the user's
 * credentials and under the stack's lease, and waits until AWS reports the result.
 *
 * - Before a deploy, rollback or `dev` update: databases, NAT instances and the bastion run again, and the services
 *   get their task counts and scaling back (`infrastructure`). The command does not wait for the application to be
 *   healthy: a stage that went to sleep with a service that does not start must stay deployable, and the deploy may be
 *   the fix.
 * - Before a delete: only stopped Aurora clusters are started, because AWS deletes those only while they run
 *   (`delete`). Everything else stays as it is and stays on record until the stack is gone, so a delete that does not
 *   finish leaves a stage that can still be woken.
 *
 * It runs the same steps as the `stage-power` workflow (`helper-lambdas/stagePower/transition.ts`). The workflow
 * itself cannot be used here: the command holds the lease, so a run would wait for it. Every change is one request
 * (no retries), with 15 seconds in all, right after the command confirmed it still holds the lease. After a change
 * without a clear answer the next round waits the lease's guard time before it reads the resource again, so a request
 * that is still on its way has landed by then.
 */

/** A wake that takes longer stops the command. The stage check goes on trying every five minutes. */
const WAKE_MINUTES = 40;
const POLL_SECONDS = 10;

export const createCliPowerAws = ({ stackName, signal }: { stackName: string; signal?: AbortSignal }): PowerAws =>
  createPowerAws({
    clients: {
      apiGateway: awsSdkManager.createClient(ApiGatewayV2Client),
      cloudFormation: awsSdkManager.createClient(CloudFormationClient),
      ecs: awsSdkManager.createClient(ECSClient),
      scaling: awsSdkManager.createClient(ApplicationAutoScalingClient),
      rds: awsSdkManager.createClient(RDSClient),
      autoScaling: awsSdkManager.createClient(AutoScalingClient),
      loadBalancing: awsSdkManager.createClient(ElasticLoadBalancingV2Client),
      cloudWatch: awsSdkManager.createClient(CloudWatchClient),
      ssm: awsSdkManager.createClient(SSMClient)
    },
    // One request per change: an answer to a retry does not say what became of the attempt before it.
    changeClients: {
      ecs: awsSdkManager.createClient(ECSClient, { maxAttempts: 1 }),
      scaling: awsSdkManager.createClient(ApplicationAutoScalingClient, { maxAttempts: 1 }),
      rds: awsSdkManager.createClient(RDSClient, { maxAttempts: 1 }),
      autoScaling: awsSdkManager.createClient(AutoScalingClient, { maxAttempts: 1 }),
      apiGateway: awsSdkManager.createClient(ApiGatewayV2Client, { maxAttempts: 1 }),
      loadBalancing: awsSdkManager.createClient(ElasticLoadBalancingV2Client, { maxAttempts: 1 })
    },
    stackId: stackName,
    stackName,
    ...(signal && { signal })
  });

const hasNothingToBringBack = (state: FeatureState | undefined) =>
  phaseOf(state) === 'awake' && !state?.operation && isEmptyBefore(beforeOf(state));

/** Before a delete there is something to do while a cluster may be stopped: one the sleep stopped, or any other. */
const mayHaveStoppedCluster = (state: FeatureState | undefined, settings: StagePowerSettings | undefined) =>
  beforeOf(state).clusters.length > 0 || (settings?.targets ?? []).some(({ kind }) => kind === 'cluster');

const OPERATION_WORDS: Record<StackOperationKind, string> = {
  deploy: 'deploy',
  rollback: 'rollback',
  dev: 'dev update',
  delete: 'delete'
};

export const wakeStageLocally = async ({
  aws,
  state,
  updateState,
  settings,
  positivelyNonProduction,
  mode,
  info,
  signal,
  confirmLease = confirmHeldStackLock,
  now = Date.now,
  wait = (seconds: number) => sleep(seconds * 1000, undefined, { signal })
}: {
  aws: PowerAws;
  state: FeatureState | undefined;
  updateState: (update: (state: FeatureState | undefined) => FeatureState | undefined) => Promise<void>;
  settings: StagePowerSettings | undefined;
  positivelyNonProduction: boolean;
  /** `infrastructure` before a deploy, rollback or `dev` update, `delete` before a delete. See `WakeMode`. */
  mode: Exclude<WakeMode, 'full'>;
  info: (message: string) => void;
  /** Aborts the wait when the reconcile's time is up. */
  signal?: AbortSignal;
  /** Renews the command's lock right before each change. Throws when another operation took it over. */
  confirmLease?: () => Promise<void>;
  now?: () => number;
  wait?: (seconds: number) => Promise<unknown>;
}) => {
  let current = state;
  const startedAt = now();
  const operation = {
    id: `wake-${compactTime(startedAt)}-cli`,
    kind: 'wake',
    startedAt: new Date(startedAt).toISOString(),
    dueBy: new Date(startedAt + WAKE_MINUTES * 60_000).toISOString()
  };
  let announced: string | undefined;
  let waited = false;
  const mutate = mutateDirectly({ ...(signal && { signal }), beforeCall: confirmLease });
  for (;;) {
    const outcome = await advanceWake({
      aws,
      settings: settings ?? { targets: [], stillBilling: [] },
      positivelyNonProduction,
      access: {
        state: () => current,
        mutate,
        update: async (update) => {
          await updateState((stored) => {
            current = update(stored);
            return current;
          });
          return current as FeatureState;
        }
      },
      operation,
      now,
      mode
    }).catch((error: unknown) => {
      // A call got no clear answer. The command still holds the stack's lease, and the next round reads every
      // resource again before it changes one, so it finds what became of the call.
      if (error instanceof OutcomeUnknownError) return { status: 'unclear' as const };
      throw error;
    });
    if (outcome.status === 'unclear') {
      // Long enough for a request that is still on its way to land, or never to: the same margin the lease keeps.
      await wait(STACK_LOCK_RUNTIME_GUARD_MS / 1000);
      continue;
    }
    if (outcome.status === 'done') return { seconds: Math.round((now() - startedAt) / 1000), waited };
    if (outcome.status === 'failed') throw new Error(outcome.message);
    if (outcome.status === 'waiting') {
      if (outcome.waitingFor !== announced) info(`Waiting for ${outcome.waitingFor}.`);
      announced = outcome.waitingFor;
      waited = true;
    }
    await wait(POLL_SECONDS);
  }
};

export const stagePowerReconciler: StageReconciler = {
  feature: 'stage-power',
  // A stopped database takes minutes to start, and longer when the wake finds it still stopping.
  timeoutMs: (WAKE_MINUTES + 5) * 60_000,
  reconcile: async ({
    operation,
    removingFeature,
    stack,
    settings,
    state: recorded,
    updateState,
    info,
    signal,
    stateWasReset
  }) => {
    const power = settings?.features['stage-power'] as StagePowerSettings | undefined;
    const positivelyNonProduction = settings?.stageType.positivelyNonProduction ?? false;
    const deleting = operation === 'delete';
    // Built only when there is something to look at or to start: a stage that is awake costs a deploy no AWS client.
    let clients: PowerAws | undefined;
    const aws = () => (clients ??= createCliPowerAws({ ...stack, signal }));
    let state = recorded;
    if (stateWasReset && power) {
      // The record of what the sleep stopped is gone. What is stopped now can still be seen on the resources.
      const found = await beforeFromLiveState({ aws: aws(), settings: power });
      if (!isEmptyBefore(found)) {
        state = { phase: 'asleep', before: found as unknown as Record<string, unknown> };
        await updateState(() => state);
        info(
          'The record of what the sleep stopped was lost. Stacktape starts what it finds stopped: services come back with one task, and the deploy sets what the config says.'
        );
      }
    }
    if (!removingFeature) {
      // Someone is working on the stage: it stays awake for the hold, whatever the hours say. Without this, a stage
      // woken at night would go back to sleep right after the deploy that followed the wake.
      //
      // The production mark goes only with a deploy or a dev session: their config passed the production rule
      // (`assertNotProduction`). A rollback and `cf:rollback` can run without a config, and then nothing they check
      // outweighs the failed deploy that made the stage production (PR #587 final review, P1 2).
      const configChecked = operation === 'deploy' || operation === 'dev';
      await updateState((current) => {
        const next = withRequest(current, {
          target: 'awake',
          source: 'deploy',
          awakeHours: power?.awakeHours,
          positivelyNonProduction,
          nowMs: Date.now()
        });
        if (!configChecked) return next;
        const { production: _cleared, ...data } = powerDataOf(next);
        return { ...next, data };
      });
    }
    if (deleting) {
      // CloudFormation deletes a service with no tasks, a stopped RDS instance and an empty instance group as they
      // are (tested on AWS). Only an Aurora cluster must run before AWS deletes it.
      if (!mayHaveStoppedCluster(state, power)) return;
      const listed = beforeOf(state).clusters.map(({ resourceName }) => resourceName);
      if (listed.length) {
        info(
          `This stage is asleep. Starting ${listed.join(', ')} first: AWS deletes an Aurora database only while it runs. This takes several minutes. The rest of the stage stays asleep.`
        );
      }
      const { seconds, waited } = await wakeStageLocally({
        aws: aws(),
        state,
        updateState,
        settings: power,
        positivelyNonProduction,
        mode: 'delete',
        info,
        signal
      });
      if (waited) info(`The Aurora databases run again (${seconds} s).`);
      return;
    }
    if (!state || hasNothingToBringBack(state)) return;
    info(
      `This stage is asleep. Waking it before the ${OPERATION_WORDS[operation]}: databases, NAT instances and the bastion start, and the services get their tasks back. A stopped database takes several minutes. The ${OPERATION_WORDS[operation]} does not wait for the services to be healthy.`
    );
    const { seconds } = await wakeStageLocally({
      aws: aws(),
      state,
      updateState,
      settings: power,
      positivelyNonProduction,
      mode: 'infrastructure',
      info,
      signal
    });
    info(`The stage is awake (${seconds} s).`);
  }
};

/**
 * After CloudFormation went back to an earlier release (a failed deploy rolled back, `cf:rollback`): when that release
 * has `sleep` and the stage counts as production now, the state record says so (`data.production`). The release's
 * settings still say non-production, and the stage check would trust them; with the mark it keeps the stage awake and
 * wakes it if it sleeps. The next deploy that keeps `sleep` passed the production rule and removes the mark.
 *
 * An explicit `stacktape rollback` to such a release is refused before it starts (`assertRollbackMaySleep`). These two
 * paths cannot be refused: CloudFormation chose the release. Never throws: the command's result stands.
 */
export const holdRestoredSleepAwakeOnProduction = async ({
  bucketName,
  settingsRevision,
  stageName,
  explicitStageType,
  consoleStageType,
  warn,
  now = Date.now,
  readSettings = (revision) => readStageSettingsRecord({ bucketName, revision }),
  stores = { store: stageStateStore(bucketName), backupStore: stageStateBackupStore(bucketName) }
}: {
  bucketName: string;
  settingsRevision: string | undefined;
  stageName: string;
  explicitStageType?: string | null;
  consoleStageType?: string | null;
  warn: (message: string) => void;
  now?: () => number;
  readSettings?: (revision: string) => Promise<{ features: Record<string, unknown> } | undefined>;
  stores?: Pick<Parameters<typeof updateFeatureState>[0], 'store' | 'backupStore'>;
}) => {
  if (!settingsRevision) return;
  try {
    const settings = await readSettings(settingsRevision);
    if (!settings?.features['stage-power']) return;
    const stageType = stageClassificationForSleep({ stageName, explicitStageType, consoleStageType });
    if (stageType.type === 'non-production') return;
    await updateFeatureState({
      ...stores,
      feature: 'stage-power',
      update: (current) => ({
        ...(current ?? { phase: 'awake' }),
        data: {
          ...powerDataOf(current),
          production: {
            since: new Date(now()).toISOString(),
            why: 'The release in effect allows sleep, and the stage counts as production now.'
          }
        }
      })
    });
    warn(
      `The release in effect lets stage \`${stageName}\` sleep, but the stage counts as production now. Stacktape keeps it awake until a deploy says otherwise.`
    );
  } catch (error) {
    warn(
      `Could not record that stage \`${stageName}\` must stay awake (${(error as Error)?.message ?? error}). Deploy the stage without \`sleep\` to be sure it does not sleep.`
    );
  }
};
