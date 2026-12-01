import { setTimeout as sleep } from 'node:timers/promises';
import { ApplicationAutoScalingClient } from '@aws-sdk/client-application-auto-scaling';
import { AutoScalingClient } from '@aws-sdk/client-auto-scaling';
import { CloudFormationClient } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { ECSClient } from '@aws-sdk/client-ecs';
import { ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { RDSClient } from '@aws-sdk/client-rds';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import { type PowerAws, createPowerAws } from '@helper-lambdas/stagePower/aws';
import { type StagePowerSettings, compactTime } from '@helper-lambdas/stagePower/contract';
import { phaseOf, withRequest } from '@helper-lambdas/stagePower/decide';
import {
  advanceWake,
  beforeFromLiveState,
  beforeOf,
  isEmptyBefore,
  mutateDirectly,
  OutcomeUnknownError
} from '@helper-lambdas/stagePower/transition';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import type { StackOperationKind, StageReconciler } from './reconcile';

/**
 * Wakes a sleeping stage before a deploy, rollback, `dev` update or delete touches it, with the user's credentials
 * and under the stack's lease, and waits until AWS reports the result. CloudFormation never sees a stopped database or
 * a service without tasks.
 *
 * It runs the same steps as the `stage-power` workflow (`helper-lambdas/stagePower/transition.ts`). The workflow
 * itself cannot be used here: the command holds the lease, so a run would wait for it.
 */

/** A wake that takes longer stops the command. The stage check goes on trying every five minutes. */
const WAKE_MINUTES = 40;
const POLL_SECONDS = 10;

export const createCliPowerAws = ({ stackName, signal }: { stackName: string; signal?: AbortSignal }): PowerAws =>
  createPowerAws({
    clients: {
      cloudFormation: awsSdkManager.createClient(CloudFormationClient),
      ecs: awsSdkManager.createClient(ECSClient),
      scaling: awsSdkManager.createClient(ApplicationAutoScalingClient),
      rds: awsSdkManager.createClient(RDSClient),
      autoScaling: awsSdkManager.createClient(AutoScalingClient),
      loadBalancing: awsSdkManager.createClient(ElasticLoadBalancingV2Client),
      cloudWatch: awsSdkManager.createClient(CloudWatchClient)
    },
    stackId: stackName,
    stackName,
    ...(signal && { signal })
  });

const hasNothingToBringBack = (state: FeatureState | undefined) =>
  phaseOf(state) === 'awake' && !state?.operation && isEmptyBefore(beforeOf(state));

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
  clustersOnly = false,
  info,
  signal,
  now = Date.now,
  wait = (seconds: number) => sleep(seconds * 1000, undefined, { signal })
}: {
  aws: PowerAws;
  state: FeatureState | undefined;
  updateState: (update: (state: FeatureState | undefined) => FeatureState | undefined) => Promise<void>;
  settings: StagePowerSettings | undefined;
  positivelyNonProduction: boolean;
  /** For a delete: only start what must run to be deleted. */
  clustersOnly?: boolean;
  info: (message: string) => void;
  /** Aborts the wait when the reconcile's time is up. */
  signal?: AbortSignal;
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
  // The command's own time limit ends a call (`createCliPowerAws`), so the change itself needs no second one.
  const mutate = mutateDirectly(new AbortController().signal);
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
      clustersOnly
    }).catch((error: unknown) => {
      // A call got no clear answer. The command still holds the stack's lease, and the next round reads every
      // resource again before it changes one, so it finds what became of the call.
      if (error instanceof OutcomeUnknownError) return { status: 'unclear' as const };
      throw error;
    });
    if (outcome.status === 'done') return { seconds: Math.round((now() - startedAt) / 1000) };
    if (outcome.status === 'failed') throw new Error(outcome.message);
    if (outcome.status === 'waiting') {
      if (outcome.waitingFor !== announced) info(`Waiting for ${outcome.waitingFor}.`);
      announced = outcome.waitingFor;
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
    const { clusters } = beforeOf(state);
    // CloudFormation deletes a service with no tasks and a stopped RDS instance as they are (tested on AWS). Only an
    // Aurora cluster must run before AWS deletes it.
    const nothingToBringBack = deleting ? !clusters.length : !state || hasNothingToBringBack(state);
    if (!removingFeature) {
      // Someone is working on the stage: it stays awake for the hold, whatever the hours say. Without this, a stage
      // woken at night would go back to sleep right after the deploy that followed the wake.
      await updateState((current) =>
        withRequest(current, {
          target: 'awake',
          source: 'deploy',
          awakeHours: power?.awakeHours,
          positivelyNonProduction,
          nowMs: Date.now()
        })
      );
    }
    if (nothingToBringBack) return;
    info(
      deleting
        ? `This stage is asleep. Starting ${clusters.map(({ resourceName }) => resourceName).join(', ')} first: AWS deletes an Aurora database only while it runs. This takes several minutes.`
        : `This stage is asleep. Waking it before the ${OPERATION_WORDS[operation]}: containers take a minute or two, a stopped database several minutes.`
    );
    const { seconds } = await wakeStageLocally({
      aws: aws(),
      state,
      updateState,
      settings: power,
      positivelyNonProduction,
      clustersOnly: deleting,
      info,
      signal
    });
    info(deleting ? `The databases run again (${seconds} s).` : `The stage is awake (${seconds} s).`);
  }
};
