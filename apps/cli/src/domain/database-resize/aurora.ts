import type { DBInstance } from '@aws-sdk/client-rds';
import { type AuroraObservation, observeAurora } from './aurora-observe';
import { checkAuroraEligibility } from './eligibility';
import { awsErrorName, isAccessDenied } from './rds-api';
import {
  blocked,
  clusterPendingModificationNames,
  copyableTags,
  instanceHealth,
  isoTime,
  pendingModificationNames,
  readEntry,
  requestedRecently,
  temporaryInstanceId,
  writeEntry
} from './shared';
import type { AuroraResizePlan, Blocked, DatabaseResizeEntry, ResizeIo, StepName, StepResult } from './types';
import { hasResizeTag, RESIZE_TAG_KEY, RESIZE_TAG_TEMPORARY } from './types';

/**
 * How long the original must stay the writer after the fail-back before the temporary instance goes. A cluster was seen
 * to return to the temporary instance within a minute of a fail-back.
 */
export const WRITER_SETTLE_MS = 90_000;
/** A requested step that does not show in the describe calls is asked for again only after this long. */
const FAIL_OVER_SHOWS_WITHIN_MS = 5 * 60_000;
const MODIFY_SHOWS_WITHIN_MS = 2 * 60_000;
const SHOWS_WITHIN_MS = 60_000;
const MAX_FAIL_BACK_REQUESTS = 3;
/** The lowest failover priority, so an unplanned failover prefers the cluster's own instances. */
const TEMPORARY_PROMOTION_TIER = 15;

export type AuroraDecision =
  | { type: 'done'; message: string }
  | { type: 'wait'; step: StepName; message: string }
  | ({ type: 'blocked' } & Omit<Blocked, 'status'>)
  | { type: 'set-scaling'; minCapacity: number; maxCapacity: number }
  | { type: 'create-temporary'; instanceId: string; instanceClass: string; like: DBInstance }
  | { type: 'fail-over'; targetInstanceId: string; back: boolean }
  | { type: 'modify-original'; instanceId: string; targetClass: string }
  | { type: 'delete-temporary'; instanceId: string };

const stop = (code: string, reason: string, whatToDo: string[] = []): AuroraDecision => ({
  type: 'blocked',
  code,
  reason,
  whatToDo
});
const wait = (step: StepName, message: string): AuroraDecision => ({ type: 'wait', step, message });

/** What the observation says about the plan, shared by the decision and the record keeping. */
const readState = (plan: AuroraResizePlan, { cluster, instances }: AuroraObservation) => {
  const temporaryId = temporaryInstanceId(plan.clusterId);
  const temporary = instances.find(({ DBInstanceIdentifier }) => DBInstanceIdentifier === temporaryId);
  const planned = plan.instances.map((target) => ({
    ...target,
    live: instances.find(({ DBInstanceIdentifier }) => DBInstanceIdentifier === target.instanceId)
  }));
  const writerId = cluster?.DBClusterMembers?.find(({ IsClusterWriter }) => IsClusterWriter)?.DBInstanceIdentifier;
  const remaining = planned.filter(
    ({ live, targetClass }) =>
      live && (live.DBInstanceClass !== targetClass || !!live.PendingModifiedValues?.DBInstanceClass)
  );
  return { temporaryId, temporary, planned, writerId, remaining };
};

/** The original is the writer again and only the temporary instance is left to remove. */
const originalHoldsWrites = (plan: AuroraResizePlan, observation: AuroraObservation) => {
  const { temporary, temporaryId, remaining, writerId, planned } = readState(plan, observation);
  return (
    !!temporary &&
    remaining.length === 0 &&
    planned.every(({ live }) => !!live) &&
    !!writerId &&
    writerId !== temporaryId &&
    observation.cluster?.Status === 'available'
  );
};

/**
 * The next step for an Aurora cluster, from what AWS shows now. It never assumes that an earlier call finished:
 * the same observation always gives the same step.
 */
export const decideAurora = ({
  plan,
  observation,
  entry,
  now
}: {
  plan: AuroraResizePlan;
  observation: AuroraObservation;
  entry: DatabaseResizeEntry | undefined;
  now: number;
}): AuroraDecision => {
  const { cluster } = observation;
  const name = plan.resourceName;
  if (!cluster) {
    return stop('cluster-not-found', `The Aurora cluster ${plan.clusterId} of ${name} does not exist.`, [
      'If the database was deleted outside Stacktape, `stacktape database resize --finish` removes the record of its resize.'
    ]);
  }
  const { temporaryId, temporary, planned, writerId, remaining } = readState(plan, observation);
  const missing = planned.filter(({ live }) => !live).map(({ instanceId }) => instanceId);
  if (missing.length) {
    return stop(
      'instance-not-found',
      `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in the cluster ${plan.clusterId}.`,
      ['Deploy the stack first, so the cluster has the instances the config describes.']
    );
  }
  const wantsServerless = planned.some(({ targetClass }) => targetClass === 'db.serverless');
  const scaling = cluster.ServerlessV2ScalingConfiguration;
  const wanted = plan.serverlessV2Scaling;
  const scalingReady =
    !wantsServerless ||
    (!!scaling &&
      (!wanted || (scaling.MinCapacity === wanted.minCapacity && scaling.MaxCapacity === wanted.maxCapacity)));

  const stuckOriginal = planned.find(({ live }) => instanceHealth(live!) === 'stuck');
  if (stuckOriginal) {
    return stop(
      'instance-not-usable',
      `${stuckOriginal.instanceId} is in the state "${stuckOriginal.live!.DBInstanceStatus}", which it does not leave by itself.`,
      ['Bring the instance back to "available" (start it, or fix what AWS reports for it), then run the resize again.']
    );
  }
  const deletedOriginal = planned.find(({ live }) => instanceHealth(live!) === 'deleting');
  if (deletedOriginal) {
    return stop('instance-being-deleted', `${deletedOriginal.instanceId} is being deleted.`);
  }

  if (!temporary && remaining.length === 0 && scalingReady) {
    const busy = planned.find(({ live }) => instanceHealth(live!) !== 'available');
    if (busy) return wait('check', `Waiting for ${busy.instanceId} (${busy.live!.DBInstanceStatus}).`);
    if (cluster.Status !== 'available') return wait('check', `Waiting for the cluster (${cluster.Status}).`);
    const classes = [...new Set(planned.map(({ targetClass }) => targetClass))].join(', ');
    return { type: 'done', message: `${name} runs on ${classes}.` };
  }

  if (cluster.Status !== 'available') {
    if (['stopped', 'stopping', 'starting'].includes(cluster.Status ?? '')) {
      return stop('cluster-stopped', `The cluster ${plan.clusterId} is ${cluster.Status}.`, [
        'Start the cluster and run the resize again.'
      ]);
    }
    return wait('check', `Waiting for the cluster (${cluster.Status}).`);
  }

  if (!scalingReady) {
    if (!wanted) {
      return stop(
        'scaling-configuration-missing',
        `${name} moves to Serverless v2, and the cluster has no capacity range yet.`,
        ['Give the smallest and largest capacity for the cluster.']
      );
    }
    const pendingOnCluster = clusterPendingModificationNames(cluster);
    if (pendingOnCluster.length) return stop(...pendingBlock(plan.clusterId, pendingOnCluster));
    if (requestedRecently(entry, { step: 'set-scaling', now, withinMs: SHOWS_WITHIN_MS })) {
      return wait('set-scaling', 'Waiting for the capacity range to show on the cluster.');
    }
    return { type: 'set-scaling', ...wanted };
  }

  if (temporary && !hasResizeTag(temporary.TagList, RESIZE_TAG_TEMPORARY)) {
    return stop(
      'temporary-instance-not-ours',
      `An instance named ${temporaryId} exists in the cluster, and Stacktape did not create it.`,
      ['Rename or remove that instance, then run the resize again.']
    );
  }
  const temporaryHealth = temporary ? instanceHealth(temporary) : undefined;

  if (remaining.length > 0) {
    if (!temporary) {
      for (const { live, instanceId } of remaining) {
        const pending = pendingModificationNames(live!, { ignore: ['DBInstanceClass'] });
        if (pending.length) return stop(...pendingBlock(instanceId, pending));
      }
      if (requestedRecently(entry, { step: 'create-temporary', now, withinMs: SHOWS_WITHIN_MS })) {
        return wait('create-temporary', 'Waiting for the temporary instance to show in the cluster.');
      }
      const writer = remaining.find(({ instanceId }) => instanceId === writerId);
      const like = writer ?? remaining[0];
      return {
        type: 'create-temporary',
        instanceId: temporaryId,
        instanceClass: like.targetClass,
        like: like.live!
      };
    }
    if (temporaryHealth === 'stuck') {
      return stop(
        'temporary-instance-failed',
        `The temporary instance ${temporaryId} is in the state "${temporary.DBInstanceStatus}" and cannot take over.${
          writerId === temporaryId ? ' It is the writer.' : ' The original instance still serves writes.'
        }`,
        [
          `To undo, set ${name} back to its previous size and run the resize again: it removes the temporary instance.`,
          'Then try again, or resize the plain way.'
        ]
      );
    }
    if (temporaryHealth !== 'available') {
      return wait('create-temporary', `Waiting for the temporary instance (${temporary.DBInstanceStatus}).`);
    }
    if (!writerId) return wait('fail-over', 'Waiting for the cluster to report its writer.');
    if (remaining.some(({ instanceId }) => instanceId === writerId)) {
      if (
        requestedRecently(entry, { step: 'fail-over', target: temporaryId, now, withinMs: FAIL_OVER_SHOWS_WITHIN_MS })
      ) {
        return wait('fail-over', 'Waiting for the temporary instance to become the writer.');
      }
      return { type: 'fail-over', targetInstanceId: temporaryId, back: false };
    }
    const busy = planned.find(({ live }) => instanceHealth(live!) !== 'available');
    if (busy) return wait('modify-original', `Waiting for ${busy.instanceId} (${busy.live!.DBInstanceStatus}).`);
    // The writer is not among them, so there is always one.
    const next = remaining.find(({ instanceId }) => instanceId !== writerId)!;
    const pending = pendingModificationNames(next.live!, { ignore: ['DBInstanceClass'] });
    if (pending.length) return stop(...pendingBlock(next.instanceId, pending));
    if (
      requestedRecently(entry, {
        step: 'modify-original',
        target: next.instanceId,
        now,
        withinMs: MODIFY_SHOWS_WITHIN_MS
      })
    ) {
      return wait('modify-original', `Waiting for ${next.instanceId} to start changing its size.`);
    }
    return { type: 'modify-original', instanceId: next.instanceId, targetClass: next.targetClass };
  }

  // Every original has its size. What is left: the writer returns to an original, and the temporary instance goes.
  if (!temporary) return wait('check', 'Waiting for the cluster to settle.');
  if (temporaryHealth === 'deleting')
    return wait('delete-temporary', 'Waiting for the temporary instance to be deleted.');
  const busy = planned.find(({ live }) => instanceHealth(live!) !== 'available');
  if (busy) return wait('modify-original', `Waiting for ${busy.instanceId} (${busy.live!.DBInstanceStatus}).`);
  if (!writerId) return wait('fail-back', 'Waiting for the cluster to report its writer.');
  if (writerId === temporaryId) {
    if (temporaryHealth === 'stuck') {
      return stop(
        'temporary-instance-failed',
        `The temporary instance ${temporaryId} is the writer and is in the state "${temporary.DBInstanceStatus}".`,
        [`Check ${temporaryId} in the AWS console, then run the resize again.`]
      );
    }
    if (temporaryHealth !== 'available') {
      return wait('fail-back', `Waiting for the temporary instance (${temporary.DBInstanceStatus}).`);
    }
    const home =
      planned.find(({ instanceId }) => instanceId === entry?.originalWriterId) ??
      planned.toSorted((a, b) => a.instanceId.localeCompare(b.instanceId))[0];
    if (
      requestedRecently(entry, {
        step: 'fail-back',
        target: home.instanceId,
        now,
        withinMs: FAIL_OVER_SHOWS_WITHIN_MS
      })
    ) {
      return wait('fail-back', `Waiting for ${home.instanceId} to become the writer again.`);
    }
    if ((entry?.failBackRequests ?? 0) >= MAX_FAIL_BACK_REQUESTS) {
      return stop(
        'writer-does-not-stay',
        `The cluster returned to the temporary instance ${MAX_FAIL_BACK_REQUESTS} times after writes were switched back to ${home.instanceId}. The temporary instance serves writes now, and every instance has its new size.`,
        [
          `Check ${home.instanceId} in the AWS console (events and logs) for why it does not stay the writer.`,
          'Run the resize again to try the switch once more.'
        ]
      );
    }
    return { type: 'fail-over', targetInstanceId: home.instanceId, back: true };
  }
  const writer = observation.instances.find(({ DBInstanceIdentifier }) => DBInstanceIdentifier === writerId);
  if (!writer || instanceHealth(writer) !== 'available') {
    return wait('fail-back', `Waiting for the writer ${writerId} (${writer?.DBInstanceStatus ?? 'not listed'}).`);
  }
  // A stuck temporary instance that does not serve writes is only removed.
  if (temporaryHealth === 'busy') {
    return wait('fail-back', `Waiting for the temporary instance (${temporary.DBInstanceStatus}).`);
  }
  const since = entry?.writerBackSince ? Date.parse(entry.writerBackSince) : undefined;
  if (since === undefined || now - since < WRITER_SETTLE_MS) {
    return wait('fail-back', `Checking that ${writerId} stays the writer.`);
  }
  return { type: 'delete-temporary', instanceId: temporaryId };
};

const pendingBlock = (identifier: string, pending: string[]): [string, string, string[]] => [
  'pending-modifications',
  `${identifier} has changes that wait for its maintenance window (${pending.join(', ')}). Changing the size now would apply them at the same moment.`,
  [
    'Apply or remove those changes first (AWS console: the database, "Modify"), then run the resize again.',
    'Or resize the plain way, which also applies them.'
  ]
];

const describeDecision = (plan: AuroraResizePlan, decision: AuroraDecision): string => {
  switch (decision.type) {
    case 'set-scaling':
      return `Set the cluster's Serverless v2 capacity range to ${decision.minCapacity}–${decision.maxCapacity} ACU.`;
    case 'create-temporary':
      return `Creating a temporary instance (${decision.instanceClass}) that serves writes while ${plan.resourceName} changes size.`;
    case 'fail-over':
      return decision.back
        ? `Switching writes back to ${decision.targetInstanceId}. Writes pause for a few seconds.`
        : 'Switching writes to the temporary instance. Writes pause for a few seconds.';
    case 'modify-original':
      return `Changing ${decision.instanceId} to ${decision.targetClass}. It does not serve writes meanwhile.`;
    case 'delete-temporary':
      return 'Deleting the temporary instance.';
    default:
      return '';
  }
};

const notAllowed = (step: StepName, error: unknown): Blocked =>
  blocked('not-allowed', `AWS refused the step "${step}" for these credentials: ${(error as Error).message}`, [
    'Use credentials that may change RDS instances and clusters, then run the resize again.',
    'Or resize the plain way through CloudFormation.'
  ]);

const stepOf = (decision: AuroraDecision): StepName =>
  decision.type === 'fail-over' ? (decision.back ? 'fail-back' : 'fail-over') : (decision.type as StepName);

/** States in which AWS refuses a change that it accepts a moment later. */
const NOT_READY_ERRORS = new Set([
  'InvalidDBClusterStateFault',
  'InvalidDBInstanceState',
  'InvalidDBInstanceStateFault'
]);

/**
 * One step of an Aurora resize: reads the cluster, makes at most one change, and says what happened. Call it until it
 * returns `done` or `blocked`.
 */
export const advanceAuroraResize = async ({
  plan,
  io,
  retryInSeconds = 15
}: {
  plan: AuroraResizePlan;
  io: ResizeIo;
  retryInSeconds?: number;
}): Promise<StepResult> => {
  const observation = await observeAurora(plan, io);
  let entry = await readEntry(io, plan.resourceName);
  if (entry && entry.kind !== 'aurora') entry = undefined;
  const now = io.now();

  // The record keeps since when the original has been the writer again; AWS does not show that.
  if (entry) {
    const holds = originalHoldsWrites(plan, observation);
    if (holds !== !!entry.writerBackSince) {
      entry = { ...entry, writerBackSince: holds ? isoTime(now) : undefined };
      await writeEntry(io, plan.resourceName, entry);
    }
  }

  const decision = decideAurora({ plan, observation, entry, now });
  if (decision.type === 'done') {
    if (entry) await writeEntry(io, plan.resourceName, undefined);
    return { status: 'done', message: decision.message };
  }
  if (decision.type === 'blocked') {
    const { type: _type, ...rest } = decision;
    return { status: 'blocked', ...rest };
  }
  if (decision.type === 'wait') {
    return { status: 'waiting', step: decision.step, message: decision.message, retryInSeconds };
  }

  const step = stepOf(decision);
  const entryBefore = entry;
  const { planned, writerId, temporaryId, temporary } = readState(plan, observation);
  if (!entry && !temporary) {
    // Checked again right before the first change, whatever the caller checked earlier.
    const eligibility = await checkAuroraEligibility({ plan, io });
    if (eligibility.eligible === false) {
      return blocked(eligibility.code, eligibility.reason, [
        'Resize the plain way instead: CloudFormation restarts the instances on the new size.'
      ]);
    }
  }
  const target =
    'targetInstanceId' in decision
      ? decision.targetInstanceId
      : 'instanceId' in decision
        ? decision.instanceId
        : undefined;
  const base: DatabaseResizeEntry = entry ?? {
    kind: 'aurora',
    phase: 'in-progress',
    startedAt: isoTime(now),
    updatedAt: isoTime(now),
    targets: {},
    classesBefore: Object.fromEntries(planned.map(({ instanceId, live }) => [instanceId, live!.DBInstanceClass ?? ''])),
    clusterId: plan.clusterId,
    originalWriterId: writerId === temporaryId ? undefined : writerId,
    temporaryInstanceId: temporaryId
  };
  entry = {
    ...base,
    targets: Object.fromEntries(plan.instances.map(({ instanceId, targetClass }) => [instanceId, targetClass])),
    lastRequest: { step, target, at: isoTime(now) },
    ...(step === 'fail-back' ? { failBackRequests: (base.failBackRequests ?? 0) + 1 } : {})
  };
  // Written before the call, so a run that is killed right after it knows the call may have been made. The lock is
  // confirmed before the write and again after it: a process paused during the write sends nothing once it lost the
  // lock, so another run that owns the database now is not overruled.
  await writeEntry(io, plan.resourceName, entry);
  await io.confirmLock();

  try {
    if (decision.type === 'set-scaling') {
      await io.rds.modifyCluster({
        DBClusterIdentifier: plan.clusterId,
        ServerlessV2ScalingConfiguration: { MinCapacity: decision.minCapacity, MaxCapacity: decision.maxCapacity },
        ApplyImmediately: true
      });
    } else if (decision.type === 'create-temporary') {
      const { like } = decision;
      await io.rds.createInstance({
        DBInstanceIdentifier: decision.instanceId,
        DBClusterIdentifier: plan.clusterId,
        DBInstanceClass: decision.instanceClass,
        Engine: like.Engine,
        // The cluster endpoint points at the writer, so the temporary writer must be reachable the same way.
        PubliclyAccessible: like.PubliclyAccessible,
        DBParameterGroupName: like.DBParameterGroups?.[0]?.DBParameterGroupName,
        AutoMinorVersionUpgrade: like.AutoMinorVersionUpgrade,
        CACertificateIdentifier: like.CACertificateIdentifier,
        PromotionTier: TEMPORARY_PROMOTION_TIER,
        Tags: [
          ...copyableTags(like.TagList, { except: [RESIZE_TAG_KEY] }),
          { Key: RESIZE_TAG_KEY, Value: RESIZE_TAG_TEMPORARY }
        ]
      });
    } else if (decision.type === 'fail-over') {
      await io.rds.failoverCluster({ clusterId: plan.clusterId, targetInstanceId: decision.targetInstanceId });
    } else if (decision.type === 'modify-original') {
      await io.rds.modifyInstance({
        DBInstanceIdentifier: decision.instanceId,
        DBInstanceClass: decision.targetClass,
        ApplyImmediately: true
      });
    } else {
      await io.rds.deleteInstance({ instanceId: decision.instanceId });
    }
  } catch (error) {
    if (isAccessDenied(error)) {
      // The call changed nothing. A resize that had not started leaves no record behind.
      await writeEntry(io, plan.resourceName, base === entryBefore ? { ...base, lastRequest: undefined } : undefined);
      return notAllowed(step, error);
    }
    if (!NOT_READY_ERRORS.has(awsErrorName(error))) throw error;
    // Nothing was requested, so the next call may ask again at once.
    await writeEntry(io, plan.resourceName, {
      ...entry,
      lastRequest: undefined,
      failBackRequests: base.failBackRequests
    });
    return {
      status: 'waiting',
      step,
      message: `AWS is not ready for the next step yet (${(error as Error).message}).`,
      retryInSeconds
    };
  }
  return { status: 'acted', step, message: describeDecision(plan, decision) };
};
