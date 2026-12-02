import type { BlueGreenDeployment, DBInstance, Tag } from '@aws-sdk/client-rds';
import { checkRdsEligibility } from './eligibility';
import { awsErrorName, isAccessDenied } from './rds-api';
import {
  blocked,
  blueGreenDeploymentName,
  copyableTags,
  instanceHealth,
  isoTime,
  noteRetainedBackup,
  readEntry,
  requestedRecently,
  writeEntry
} from './shared';
import type {
  Blocked,
  DatabaseResizeEntry,
  KeptInstance,
  RdsResizePlan,
  ResizeIo,
  StepName,
  StepResult,
  SwitchMember
} from './types';
import {
  DEFAULT_WATCH_WINDOW_MS,
  hasResizeTag,
  RESIZE_TAG_BLUE_GREEN,
  RESIZE_TAG_KEY,
  RESIZE_TAG_PREVIOUS
} from './types';

/** AWS undoes a switch that takes longer than this, and the previous instance keeps serving. */
export const SWITCHOVER_TIMEOUT_SECONDS = 300;
const MAX_SWITCH_REQUESTS = 3;
/** The new instance must be this close to the current one before the switch is requested. */
const MAX_LAG_SECONDS = 10;
const SHOWS_WITHIN_MS = 60_000;
const SWITCH_SHOWS_WITHIN_MS = 2 * 60_000;

type Pair = { source?: DBInstance; target?: DBInstance; isPrimary: boolean };
type ObservedMember = {
  member: SwitchMember;
  /** The instance that has the member's name now. */
  current?: DBInstance;
  /** The instance that had the name before the switch, wherever it is now. */
  previous?: DBInstance;
  /** The instance that was created to take the name, wherever it is now. */
  replacement?: DBInstance;
};

export type RdsObservation = {
  /** The instance that has the name now. */
  instance: DBInstance | undefined;
  /** This database's Blue/Green deployment, when one exists. */
  deployment: BlueGreenDeployment | undefined;
  /** Before the switch: each current instance with its copy. */
  pairs: Pair[];
  /** After the switch: each name with the instance that has it now and the one that had it before. */
  members: ObservedMember[];
  /** Seconds the new primary is behind the current one. Undefined when it cannot be read. */
  lagSeconds?: number;
};

export type RdsDecision =
  | { type: 'done'; message: string }
  | { type: 'wait'; step: StepName; message: string }
  | ({ type: 'blocked' } & Omit<Blocked, 'status'>)
  | { type: 'create-blue-green' }
  | { type: 'modify-new-instance'; instanceId: string; targetClass: string }
  | { type: 'switch-over'; deploymentId: string; members: SwitchMember[] }
  | { type: 'restore-deletion-protection'; instanceId: string }
  | { type: 'copy-tags'; arn: string; tags: Tag[] }
  | { type: 'keep-previous'; instances: KeptInstance[] }
  | { type: 'delete-blue-green'; deploymentId: string }
  | { type: 'cancel-blue-green'; deploymentId: string }
  | { type: 'remove-failed-blue-green'; deploymentId: string; reason: string };

const stop = (code: string, reason: string, whatToDo: string[] = []): RdsDecision => ({
  type: 'blocked',
  code,
  reason,
  whatToDo
});
const wait = (step: StepName, message: string): RdsDecision => ({ type: 'wait', step, message });

const isSwitched = (deployment: BlueGreenDeployment | undefined, entry: DatabaseResizeEntry | undefined) =>
  deployment?.Status === 'SWITCHOVER_COMPLETED' || !!entry?.kept;

export const observeRds = async (
  plan: RdsResizePlan,
  entry: DatabaseResizeEntry | undefined,
  io: ResizeIo
): Promise<RdsObservation> => {
  const [instance, deployments] = await Promise.all([
    io.rds.describeInstance(plan.instanceId),
    io.rds.findBlueGreenDeployments({ name: blueGreenDeploymentName(plan.instanceId) })
  ]);
  const deployment = deployments.toSorted((a, b) => (b.CreateTime?.getTime() ?? 0) - (a.CreateTime?.getTime() ?? 0))[0];

  const resolvesPairs =
    !!deployment && ['AVAILABLE', 'SWITCHOVER_COMPLETED'].includes(deployment.Status ?? '') && !entry?.kept;
  const pairs: Pair[] = resolvesPairs
    ? await Promise.all(
        (deployment.SwitchoverDetails ?? []).map(async ({ SourceMember, TargetMember }) => ({
          source: SourceMember ? await io.rds.describeInstance(SourceMember) : undefined,
          target: TargetMember ? await io.rds.describeInstance(TargetMember) : undefined,
          isPrimary: SourceMember === deployment.Source
        }))
      )
    : [];

  let recorded = entry?.members;
  if (!recorded && deployment?.Status === 'SWITCHOVER_COMPLETED') {
    // The record was lost. The deployment still names both sides; a pair that does not resolve leaves the list empty,
    // and the decision then stops instead of guessing.
    const derived = pairs.map(({ source, target, isPrimary }): SwitchMember | undefined =>
      source?.DbiResourceId && target?.DbiResourceId && target.DBInstanceIdentifier
        ? {
            role: isPrimary ? 'primary' : 'replica',
            instanceId: target.DBInstanceIdentifier,
            previousDbiResourceId: source.DbiResourceId,
            newDbiResourceId: target.DbiResourceId
          }
        : undefined
    );
    recorded = derived.every((member) => !!member) && derived.length ? (derived as SwitchMember[]) : undefined;
  }
  const members: ObservedMember[] =
    recorded && isSwitched(deployment, entry)
      ? await Promise.all(
          recorded.map(async (member) => ({
            member,
            current: await io.rds.describeInstance(member.instanceId),
            previous: await io.rds.findInstanceByResourceId(member.previousDbiResourceId),
            replacement: await io.rds.findInstanceByResourceId(member.newDbiResourceId)
          }))
        )
      : [];

  const newPrimary = pairs.find(({ isPrimary }) => isPrimary)?.target?.DBInstanceIdentifier;
  const lagSeconds =
    deployment?.Status === 'AVAILABLE' && newPrimary && io.replicaLagSeconds
      ? await io.replicaLagSeconds(newPrimary)
      : undefined;
  return { instance, deployment, pairs, members, lagSeconds };
};

const targetClassOf = (plan: RdsResizePlan, { source, isPrimary }: Pair) =>
  isPrimary
    ? plan.targetClass
    : (plan.replicas.find(({ instanceId }) => instanceId === source?.DBInstanceIdentifier)?.targetClass ??
      source?.DBInstanceClass);

const missingTags = (previous: DBInstance, current: DBInstance): Tag[] =>
  copyableTags(previous.TagList, { except: [RESIZE_TAG_KEY] }).filter(
    ({ Key, Value }) => !current.TagList?.some((tag) => tag.Key === Key && tag.Value === Value)
  );

const describeTime = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The next step for an RDS instance that changes size through an AWS Blue/Green deployment, from what AWS shows now.
 */
export const decideRds = ({
  plan,
  observation,
  entry,
  now
}: {
  plan: RdsResizePlan;
  observation: RdsObservation;
  entry: DatabaseResizeEntry | undefined;
  now: number;
}): RdsDecision => {
  const { instance, deployment, pairs, members, lagSeconds } = observation;
  const name = plan.resourceName;
  if (!instance)
    return stop('instance-not-found', `The database instance ${plan.instanceId} of ${name} does not exist.`, [
      'If the database was deleted outside Stacktape, `stacktape database resize --finish` removes the record of its resize.'
    ]);

  if (entry?.phase === 'watching') {
    if (instance.DBInstanceClass === plan.targetClass) {
      return { type: 'done', message: `${name} runs on ${plan.targetClass}.` };
    }
    const keptUntil = entry.kept ? describeTime(entry.kept.deleteAfter) : 'it is deleted';
    return stop(
      'previous-instance-kept',
      `${name} was resized before, and the instance from before that resize is still kept until ${keptUntil}.`,
      ['Delete the kept instance first (`stacktape database resize --finish`), then resize again.']
    );
  }

  const status = deployment?.Status;
  // A deployment of that name that Stacktape did not create is never adopted, whatever its state.
  if (deployment && !hasResizeTag(deployment.TagList, RESIZE_TAG_BLUE_GREEN)) {
    return stop(
      'blue-green-not-ours',
      `A Blue/Green deployment named ${deployment.BlueGreenDeploymentName} exists, and Stacktape did not create it.`,
      ['Finish or delete that deployment in the AWS console, then run the resize again.']
    );
  }

  if (isSwitched(deployment, entry)) {
    if (!members.length) {
      return stop(
        'cannot-identify-instances',
        `AWS reports that ${name} switched to its new instance, but the record of which instance is which is missing and the Blue/Green deployment ${deployment?.BlueGreenDeploymentIdentifier} no longer resolves both.`,
        [
          `Check ${plan.instanceId} and ${plan.instanceId}-old1 in the AWS console. Nothing was deleted.`,
          'Delete the Blue/Green deployment there (not its databases) once you have confirmed the new instance serves.'
        ]
      );
    }
    for (const { member, current, replacement } of members) {
      // AWS reports the whole deployment as switched also when it cancelled the switch of a read replica, which it does
      // when the replica's copy is restarting at that moment. Seen on real AWS with a copy smaller than the new primary.
      if (member.role === 'replica' && current?.DbiResourceId === member.previousDbiResourceId) {
        const replacementId = replacement?.DBInstanceIdentifier ?? `the instance ${member.newDbiResourceId}`;
        return stop(
          'replica-not-switched',
          `AWS switched ${name} to its new instance but not the read replica ${member.instanceId}: it cancelled that part of the switch. ${member.instanceId} still follows the previous primary and receives no new data. Its replacement runs as ${replacementId}.`,
          [
            'Send reads to the primary until the replica is switched.',
            `Rename ${member.instanceId} to ${member.instanceId}-old1 and then ${replacementId} to ${member.instanceId} (AWS console: Modify, DB instance identifier, apply immediately).`,
            'Once the AWS console shows the renamed replica as replicating, run the resize again: it records the previous instances and finishes. Nothing was deleted.'
          ]
        );
      }
    }
    for (const { member, current, previous } of members) {
      if (!current || current.DbiResourceId !== member.newDbiResourceId) {
        return stop(
          'unexpected-instance',
          `After the switch, ${member.instanceId} should be the new instance (${member.newDbiResourceId}), but AWS shows ${current?.DbiResourceId ?? 'no instance'} under that name.`,
          ['Nothing was deleted. Check both instances in the AWS console before doing anything else.']
        );
      }
      if (previous && previous.DBInstanceIdentifier === member.instanceId) {
        return stop(
          'unexpected-instance',
          `The previous instance of ${member.instanceId} still has its name after the switch.`,
          ['Nothing was deleted. Check the Blue/Green deployment in the AWS console.']
        );
      }
      const health = instanceHealth(current);
      if (health === 'stuck' || health === 'deleting') {
        return stop(
          'new-instance-not-usable',
          `The new instance ${member.instanceId} is in the state "${current.DBInstanceStatus}" after the switch.`,
          [
            'The previous instance is kept and was not changed. Check the new instance in the AWS console.',
            'To go back to the data of the moment of the switch, restore from the previous instance.'
          ]
        );
      }
      if (health !== 'available') {
        return wait('switch-over', `Waiting for the new instance ${member.instanceId} (${current.DBInstanceStatus}).`);
      }
    }
    // A read replica counts as switched only once it replicates from the new primary: one that serves reads but does
    // not replicate shows the application stale data.
    for (const { member, current } of members) {
      if (member.role !== 'replica') continue;
      const replication = current!.StatusInfos?.find(({ StatusType }) => StatusType === 'read replication');
      if (replication?.Normal === false || ['error', 'terminated'].includes(replication?.Status ?? '')) {
        return stop(
          'replica-not-replicating',
          `The read replica ${member.instanceId} does not replicate after the switch (${replication?.Status ?? 'no status'}${replication?.Message ? `: ${replication.Message}` : ''}). Reads from it can return old data, so the resize is not finished.`,
          [
            'Send reads to the primary until the replica replicates again.',
            'Check the replica in the AWS console, then run the resize again. Nothing was deleted.'
          ]
        );
      }
      if (replication?.Status !== 'replicating') {
        return wait(
          'switch-over',
          `Waiting for the read replica ${member.instanceId} to replicate from the new primary.`
        );
      }
    }
    for (const { member, current, previous } of members) {
      if (previous?.DeletionProtection && !current!.DeletionProtection) {
        return { type: 'restore-deletion-protection', instanceId: member.instanceId };
      }
    }
    for (const { current, previous } of members) {
      const tags = previous ? missingTags(previous, current!) : [];
      if (tags.length && current!.DBInstanceArn) return { type: 'copy-tags', arn: current!.DBInstanceArn, tags };
    }
    if (!entry?.kept) {
      return {
        type: 'keep-previous',
        instances: members.flatMap(({ member, previous }): KeptInstance[] =>
          previous?.DBInstanceIdentifier && previous.DBInstanceArn
            ? [
                {
                  instanceId: previous.DBInstanceIdentifier,
                  dbiResourceId: member.previousDbiResourceId,
                  arn: previous.DBInstanceArn,
                  role: member.role,
                  instanceClass: previous.DBInstanceClass ?? ''
                }
              ]
            : []
        )
      };
    }
    if (deployment && status !== 'DELETING' && deployment.BlueGreenDeploymentIdentifier) {
      return { type: 'delete-blue-green', deploymentId: deployment.BlueGreenDeploymentIdentifier };
    }
    if (deployment) return wait('delete-blue-green', 'Waiting for AWS to remove the Blue/Green deployment.');
    const kept = entry.kept.instances.find(({ role }) => role === 'primary') ?? entry.kept.instances[0];
    return {
      type: 'done',
      message: kept
        ? `${name} runs on ${instance.DBInstanceClass}. The previous instance ${kept.instanceId} is kept until ${describeTime(entry.kept.deleteAfter)}.`
        : `${name} runs on ${instance.DBInstanceClass}.`
    };
  }

  const replicasAtTarget = plan.replicas.every(({ instanceId, targetClass }) =>
    // Before the switch the copies are checked instead; without a deployment only the primary decides.
    pairs.length
      ? pairs.some(
          ({ source }) => source?.DBInstanceIdentifier === instanceId && source.DBInstanceClass === targetClass
        )
      : true
  );
  const atTarget =
    instance.DBInstanceClass === plan.targetClass &&
    !instance.PendingModifiedValues?.DBInstanceClass &&
    replicasAtTarget;

  if (!deployment) {
    const health = instanceHealth(instance);
    if (health === 'stuck' || health === 'deleting') {
      return stop('instance-not-usable', `${plan.instanceId} is in the state "${instance.DBInstanceStatus}".`, [
        'Bring the instance back to "available", then run the resize again.'
      ]);
    }
    if (health !== 'available') return wait('check', `Waiting for ${plan.instanceId} (${instance.DBInstanceStatus}).`);
    if (atTarget) return { type: 'done', message: `${name} runs on ${plan.targetClass}.` };
    if (requestedRecently(entry, { step: 'create-blue-green', now, withinMs: SHOWS_WITHIN_MS })) {
      return wait('create-blue-green', 'Waiting for the copy of the database to show in AWS.');
    }
    return { type: 'create-blue-green' };
  }

  const deploymentId = deployment.BlueGreenDeploymentIdentifier ?? '';
  if (status === 'DELETING') return wait('cancel-blue-green', 'Waiting for AWS to remove the copy of the database.');
  if (status === 'INVALID_CONFIGURATION' || status === 'PROVISIONING_FAILED') {
    return {
      type: 'remove-failed-blue-green',
      deploymentId,
      reason: deployment.StatusDetails || `AWS reported ${status} without details.`
    };
  }
  if (status === 'SWITCHOVER_FAILED') {
    return stop(
      'switch-failed',
      `AWS could not switch ${name} to its new instance: ${deployment.StatusDetails || 'no details given'}.`,
      [
        `Check ${plan.instanceId} in the AWS console: it shows which instance serves now. Nothing was deleted.`,
        'Delete the Blue/Green deployment there to give up on this resize, then run it again or resize the plain way.'
      ]
    );
  }
  if (status === 'SWITCHOVER_IN_PROGRESS') {
    return wait('switch-over', 'AWS is switching to the new instance. Writes pause for a few seconds.');
  }
  // The config asks for the size the database already has, so the copy is not needed.
  if (
    instance.DBInstanceClass === plan.targetClass &&
    replicasAtTarget &&
    deployment.Source === instance.DBInstanceArn
  ) {
    return { type: 'cancel-blue-green', deploymentId };
  }
  if (status !== 'AVAILABLE') {
    return wait('create-blue-green', `AWS is creating a copy of the database on ${plan.targetClass} (${status}).`);
  }
  if (deployment.Source !== instance.DBInstanceArn) {
    return stop(
      'blue-green-not-ours',
      `The Blue/Green deployment ${deploymentId} copies another database than ${plan.instanceId}.`,
      ['Delete that deployment in the AWS console, then run the resize again.']
    );
  }

  // AWS reports the deployment as available while the new instance is still taking its first backup, and refuses the
  // switch until the instance itself is available.
  if (!pairs.length || pairs.some(({ source, target }) => !source || !target)) {
    return wait('create-blue-green', 'Waiting for AWS to list the new instances.');
  }
  const failedCopy = pairs.find(({ target }) => instanceHealth(target!) === 'stuck');
  if (failedCopy) {
    return {
      type: 'remove-failed-blue-green',
      deploymentId,
      reason: `The new instance ${failedCopy.target!.DBInstanceIdentifier} is in the state "${failedCopy.target!.DBInstanceStatus}".`
    };
  }
  const busy = pairs
    .flatMap(({ source, target }) => [source!, target!])
    .find((member) => instanceHealth(member) !== 'available');
  if (busy) {
    return wait('create-blue-green', `Waiting for ${busy.DBInstanceIdentifier} (${busy.DBInstanceStatus}).`);
  }
  for (const pair of pairs) {
    const wanted = targetClassOf(plan, pair);
    const target = pair.target!;
    if (!wanted || target.DBInstanceClass === wanted) continue;
    const targetId = target.DBInstanceIdentifier!;
    if (
      target.PendingModifiedValues?.DBInstanceClass === wanted ||
      requestedRecently(entry, { step: 'modify-new-instance', target: targetId, now, withinMs: SHOWS_WITHIN_MS })
    ) {
      return wait('modify-new-instance', `Waiting for ${targetId} to change to ${wanted}.`);
    }
    return { type: 'modify-new-instance', instanceId: targetId, targetClass: wanted };
  }
  if (lagSeconds !== undefined && lagSeconds > MAX_LAG_SECONDS) {
    return wait('switch-over', `The new instance is ${Math.round(lagSeconds)} s behind. Waiting for it to catch up.`);
  }
  if (requestedRecently(entry, { step: 'switch-over', now, withinMs: SWITCH_SHOWS_WITHIN_MS })) {
    return wait('switch-over', 'Waiting for AWS to start the switch.');
  }
  if ((entry?.switchRequests ?? 0) >= MAX_SWITCH_REQUESTS) {
    return stop(
      'switch-not-completing',
      `AWS did not finish the switch of ${name} within its ${SWITCHOVER_TIMEOUT_SECONDS / 60}-minute limit ${MAX_SWITCH_REQUESTS} times and returned to the current instance each time. Writes were paused during each attempt.`,
      [
        'Try at a quieter time: long transactions and heavy writes keep the switch from finishing.',
        `To give up, set ${name} back to its current size and run the resize again: it removes the copy.`
      ]
    );
  }
  return {
    type: 'switch-over',
    deploymentId,
    members: pairs.map(({ source, target, isPrimary }) => ({
      role: isPrimary ? 'primary' : 'replica',
      instanceId: source!.DBInstanceIdentifier!,
      previousDbiResourceId: source!.DbiResourceId!,
      newDbiResourceId: target!.DbiResourceId!
    }))
  };
};

const describeDecision = (plan: RdsResizePlan, decision: RdsDecision): string => {
  switch (decision.type) {
    case 'create-blue-green':
      return `Asked AWS to create a copy of ${plan.resourceName} on ${plan.targetClass}. The current instance keeps serving meanwhile.`;
    case 'modify-new-instance':
      return `Changing the new instance ${decision.instanceId} to ${decision.targetClass}.`;
    case 'switch-over':
      return 'Asked AWS to switch to the new instance. Writes pause for a few seconds.';
    case 'restore-deletion-protection':
      return `Turned deletion protection on for the new instance ${decision.instanceId}.`;
    case 'copy-tags':
      return `Copied ${decision.tags.length} tag${decision.tags.length === 1 ? '' : 's'} to the new instance.`;
    case 'keep-previous':
      return `Recorded the previous instance${decision.instances.length === 1 ? '' : 's'} (${decision.instances.map(({ instanceId }) => instanceId).join(', ')}) to be kept and deleted later.`;
    case 'delete-blue-green':
      return 'Removed the finished Blue/Green deployment. Both instances stay.';
    case 'cancel-blue-green':
      return `Removing the copy: ${plan.resourceName} already has the size the config asks for.`;
    default:
      return '';
  }
};

/** Answers with which AWS refuses a request without having changed anything. */
const REFUSALS = new Set([
  'SourceDatabaseNotSupportedFault',
  'InvalidDBInstanceStateFault',
  'InvalidDBInstanceState',
  'InvalidParameterCombination',
  'InvalidParameterValue',
  'InstanceQuotaExceeded',
  'InstanceQuotaExceededFault',
  'BlueGreenDeploymentAlreadyExistsFault',
  'DBParameterGroupNotFound',
  'DBParameterGroupNotFoundFault',
  'StorageQuotaExceeded',
  'StorageQuotaExceededFault'
]);
const NOT_READY_ERRORS = new Set([
  'InvalidBlueGreenDeploymentStateFault',
  'InvalidDBInstanceState',
  'InvalidDBInstanceStateFault'
]);

/**
 * One step of an RDS resize: reads the instance and its Blue/Green deployment, makes at most one change, and says what
 * happened. Call it until it returns `done` or `blocked`. `done` leaves the previous instance in place when there was a
 * switch; `advanceKeptInstanceCleanup` deletes it once its watch window has passed.
 */
export const advanceRdsResize = async ({
  plan,
  io,
  retryInSeconds = 15
}: {
  plan: RdsResizePlan;
  io: ResizeIo;
  retryInSeconds?: number;
}): Promise<StepResult> => {
  let entry = await readEntry(io, plan.resourceName);
  if (entry && entry.kind !== 'rds') entry = undefined;
  const observation = await observeRds(plan, entry, io);
  const now = io.now();
  const decision = decideRds({ plan, observation, entry, now });

  if (decision.type === 'done') {
    if (entry?.kept?.instances.length) {
      if (entry.phase !== 'watching')
        await writeEntry(io, plan.resourceName, { ...entry, phase: 'watching', lastRequest: undefined });
    } else if (entry) {
      await writeEntry(io, plan.resourceName, undefined);
    }
    return { status: 'done', message: decision.message };
  }
  if (decision.type === 'blocked') {
    const { type: _type, ...rest } = decision;
    return { status: 'blocked', ...rest };
  }
  if (decision.type === 'wait') {
    return { status: 'waiting', step: decision.step, message: decision.message, retryInSeconds };
  }

  if (decision.type === 'create-blue-green') {
    // Checked again right before the first change, whatever the caller checked earlier.
    const eligibility = await checkRdsEligibility({ plan, io });
    if (eligibility.eligible === false) {
      return blocked(eligibility.code, eligibility.reason, [
        'Resize the plain way instead: CloudFormation restarts the database on the new size.'
      ]);
    }
  }

  const step: StepName = decision.type === 'remove-failed-blue-green' ? 'cancel-blue-green' : decision.type;
  const instance = observation.instance!;
  const base: DatabaseResizeEntry = entry ?? {
    kind: 'rds',
    phase: 'in-progress',
    startedAt: isoTime(now),
    updatedAt: isoTime(now),
    targets: {},
    classesBefore: { [plan.instanceId]: instance.DBInstanceClass ?? '' },
    instanceId: plan.instanceId
  };
  entry = {
    ...base,
    targets: {
      [plan.instanceId]: plan.targetClass,
      ...Object.fromEntries(plan.replicas.map(({ instanceId, targetClass }) => [instanceId, targetClass]))
    },
    lastRequest: { step, target: 'instanceId' in decision ? decision.instanceId : undefined, at: isoTime(now) },
    ...(observation.deployment?.BlueGreenDeploymentIdentifier
      ? { blueGreenDeploymentId: observation.deployment.BlueGreenDeploymentIdentifier }
      : {}),
    ...(decision.type === 'switch-over'
      ? { members: decision.members, switchRequests: (base.switchRequests ?? 0) + 1 }
      : {}),
    // A lost record is rebuilt from the deployment before anything is removed.
    ...(!base.members && observation.members.length ? { members: observation.members.map(({ member }) => member) } : {})
  };
  // Written before the call, so a run that is killed right after it knows the call may have been made. The lock is
  // confirmed before the write and again after it: a process paused during the write sends nothing once it lost the
  // lock, so another run that owns the database now is not overruled.
  await writeEntry(io, plan.resourceName, entry);
  await io.confirmLock();

  try {
    switch (decision.type) {
      case 'create-blue-green':
        await io.rds.createBlueGreenDeployment({
          BlueGreenDeploymentName: blueGreenDeploymentName(plan.instanceId),
          Source: instance.DBInstanceArn,
          TargetDBInstanceClass: plan.targetClass,
          Tags: [{ Key: RESIZE_TAG_KEY, Value: RESIZE_TAG_BLUE_GREEN }]
        });
        break;
      case 'modify-new-instance':
        await io.rds.modifyInstance({
          DBInstanceIdentifier: decision.instanceId,
          DBInstanceClass: decision.targetClass,
          ApplyImmediately: true
        });
        break;
      case 'switch-over':
        await io.rds.switchoverBlueGreenDeployment({
          deploymentId: decision.deploymentId,
          timeoutSeconds: SWITCHOVER_TIMEOUT_SECONDS
        });
        break;
      case 'restore-deletion-protection':
        // Deletion protection takes effect at once without `ApplyImmediately`, which would also apply other changes.
        await io.rds.modifyInstance({ DBInstanceIdentifier: decision.instanceId, DeletionProtection: true });
        break;
      case 'copy-tags':
        await io.rds.addTags({ arn: decision.arn, tags: decision.tags });
        break;
      case 'keep-previous': {
        for (const { arn } of decision.instances) {
          await io.rds.addTags({ arn, tags: [{ Key: RESIZE_TAG_KEY, Value: RESIZE_TAG_PREVIOUS }] });
        }
        const switchedAt = entry.switchedAt ?? isoTime(now);
        await writeEntry(io, plan.resourceName, {
          ...entry,
          switchedAt,
          kept: {
            instances: decision.instances,
            deleteAfter: isoTime(now + (io.watchWindowMs ?? DEFAULT_WATCH_WINDOW_MS))
          }
        });
        break;
      }
      case 'delete-blue-green':
        await io.rds.deleteBlueGreenDeployment({ deploymentId: decision.deploymentId, deleteTarget: false });
        break;
      case 'cancel-blue-green':
      case 'remove-failed-blue-green':
        await io.rds.deleteBlueGreenDeployment({ deploymentId: decision.deploymentId, deleteTarget: true });
        break;
    }
  } catch (error) {
    const errorName = awsErrorName(error);
    const undo = { ...entry, lastRequest: undefined, switchRequests: base.switchRequests };
    if (isAccessDenied(error)) {
      // The call changed nothing. A resize that had not started leaves no record behind.
      await writeEntry(io, plan.resourceName, decision.type === 'create-blue-green' ? undefined : undo);
      return blocked(
        'not-allowed',
        `AWS refused the step "${step}" for these credentials: ${(error as Error).message}`,
        [
          'Use credentials that may create and switch RDS Blue/Green deployments, then run the resize again.',
          'Or resize the plain way through CloudFormation.'
        ]
      );
    }
    if (decision.type === 'create-blue-green' && REFUSALS.has(errorName)) {
      await writeEntry(io, plan.resourceName, undefined);
      return blocked(
        'aws-refused',
        `AWS refused to create a copy of ${plan.resourceName}: ${(error as Error).message}`,
        ['Nothing was changed. Resize the plain way instead, or fix what AWS names and run the resize again.']
      );
    }
    if (!NOT_READY_ERRORS.has(errorName)) throw error;
    await writeEntry(io, plan.resourceName, undo);
    return {
      status: 'waiting',
      step,
      message: `AWS is not ready for the next step yet (${(error as Error).message}).`,
      retryInSeconds
    };
  }

  if (decision.type === 'remove-failed-blue-green') {
    await writeEntry(io, plan.resourceName, undefined);
    return blocked(
      'blue-green-failed',
      `AWS could not create a copy of ${plan.resourceName}: ${decision.reason} The copy was removed. The current instance was not changed.`,
      ['Fix what AWS names and run the resize again, or resize the plain way.']
    );
  }
  return { status: 'acted', step, message: describeDecision(plan, decision) };
};

/**
 * Deletes the previous instances of one database once their watch window has passed, keeping their automated backups,
 * so a restore to a time before the switch stays possible for as long as the backups are retained. One change per
 * call, like the resize steps.
 *
 * `evenIfEarly` deletes before the window ends. `deleteBackups` also removes the automated backups; a stack delete uses
 * it.
 */
export const advanceKeptInstanceCleanup = async ({
  resourceName,
  io,
  evenIfEarly = false,
  deleteBackups = false,
  retryInSeconds = 15
}: {
  resourceName: string;
  io: ResizeIo;
  evenIfEarly?: boolean;
  deleteBackups?: boolean;
  retryInSeconds?: number;
}): Promise<StepResult> => {
  const entry = await readEntry(io, resourceName);
  if (!entry?.kept) return { status: 'done', message: `${resourceName} has no previous instance to delete.` };
  if (entry.phase !== 'watching') {
    return blocked('resize-in-progress', `The resize of ${resourceName} is not finished yet.`, [
      'Run the resize again to finish it first.'
    ]);
  }
  const now = io.now();
  const deleteAfter = Date.parse(entry.kept.deleteAfter);
  if (now < deleteAfter && !evenIfEarly) {
    return {
      status: 'waiting',
      step: 'delete-previous',
      message: `The previous instance of ${resourceName} is kept until ${describeTime(entry.kept.deleteAfter)}.`,
      retryInSeconds: Math.ceil((deleteAfter - now) / 1000)
    };
  }
  const keptIds = new Set(entry.kept.instances.map(({ dbiResourceId }) => dbiResourceId));
  const current = entry.instanceId ? await io.rds.describeInstance(entry.instanceId) : undefined;
  if (!deleteBackups) {
    // A stack delete removes the current instance as well; every other caller needs it healthy first. A stopped one
    // counts: AWS stops only an available instance, and this one is the copy the switch made (its resource ID is not a
    // kept one), so it was healthy after the switch. A sleeping stage keeps it stopped, and waking the stage only to
    // delete the previous instance would start its services and keep that instance billing until then.
    const healthy = current && (instanceHealth(current) === 'available' || current.DBInstanceStatus === 'stopped');
    if (!current || keptIds.has(current.DbiResourceId ?? '') || !healthy) {
      return blocked(
        'current-instance-not-healthy',
        `${entry.instanceId} is ${current ? `"${current.DBInstanceStatus}"` : 'missing'}, so the previous instance of ${resourceName} stays.`,
        [
          'Check the database in the AWS console. The previous instance still holds the data of the moment of the switch.'
        ]
      );
    }
  }
  // Replicas before their source.
  const ordered = entry.kept.instances.toSorted((a, b) => Number(a.role === 'primary') - Number(b.role === 'primary'));
  for (const kept of ordered) {
    const live = await io.rds.findInstanceByResourceId(kept.dbiResourceId);
    if (!live) continue;
    const liveId = live.DBInstanceIdentifier ?? kept.instanceId;
    if (instanceHealth(live) === 'deleting') {
      return {
        status: 'waiting',
        step: 'delete-previous',
        message: `Waiting for ${liveId} to be deleted.`,
        retryInSeconds
      };
    }
    if (liveId === entry.instanceId || !hasResizeTag(live.TagList, RESIZE_TAG_PREVIOUS)) {
      return blocked(
        'not-a-previous-instance',
        `${liveId} is recorded as the previous instance of ${resourceName}, but AWS does not show it as one (it ${liveId === entry.instanceId ? 'has the database name' : 'lacks the Stacktape mark'}).`,
        ['Nothing was deleted. Check the instance in the AWS console and delete it there if it is no longer needed.']
      );
    }
    await io.confirmLock();
    try {
      if (live.DeletionProtection) {
        await io.rds.modifyInstance({ DBInstanceIdentifier: liveId, DeletionProtection: false });
        return {
          status: 'acted',
          step: 'delete-previous',
          message: `Turned deletion protection off for the previous instance ${liveId}.`
        };
      }
      // Noted before the instance goes, so a later stack delete finds the backups it has to remove.
      if (!deleteBackups && (live.BackupRetentionPeriod ?? 0) > 0) {
        await noteRetainedBackup(io, {
          resourceName,
          instanceId: liveId,
          dbiResourceId: kept.dbiResourceId,
          retentionDays: live.BackupRetentionPeriod
        });
        await io.confirmLock();
      }
      await io.rds.deleteInstance({
        instanceId: liveId,
        skipFinalSnapshot: true,
        deleteAutomatedBackups: deleteBackups
      });
    } catch (error) {
      if (!NOT_READY_ERRORS.has(awsErrorName(error))) throw error;
      return {
        status: 'waiting',
        step: 'delete-previous',
        message: `AWS is not ready to delete ${liveId} yet (${(error as Error).message}).`,
        retryInSeconds
      };
    }
    return {
      status: 'acted',
      step: 'delete-previous',
      message: deleteBackups
        ? `Deleting the previous instance ${liveId}.`
        : `Deleting the previous instance ${liveId}. Its automated backups are kept.`
    };
  }
  // Before the entry goes: a run stopped here finds no instance left and deletes the log groups next time.
  const logs = await deleteRemovedInstanceLogGroups(io, { instanceId: entry.instanceId, kept: entry.kept });
  await writeEntry(io, resourceName, undefined);
  return {
    status: 'done',
    message: `The previous instance of ${resourceName} is deleted.${
      'failed' in logs
        ? ` The log groups RDS created for it stay (${logs.failed}); delete the ones under ${RDS_INSTANCE_LOG_PREFIX}${entry.kept.instances[0]?.instanceId ?? ''}/ in the CloudWatch console.`
        : logs.deleted.length
          ? ` So ${logs.deleted.length === 1 ? 'is the log group' : `are the ${logs.deleted.length} log groups`} RDS created for it and for the copy the resize made.`
          : ''
    }`
  };
};

/** Where RDS sends an instance's logs: `/aws/rds/instance/<instance>/<log type>`. */
const RDS_INSTANCE_LOG_PREFIX = '/aws/rds/instance/';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Deletes the log groups RDS created for the instances a resize removed. RDS makes one per instance name, and AWS gives
 * the copy a name of its own until the switch (`<name>-green-<random>`) and the previous instance another after it
 * (`<name>-old1`). The stack owns only the log group of the database's own name, so these would stay. A log group is
 * deleted only when RDS no longer has an instance of its name.
 */
const deleteRemovedInstanceLogGroups = async (
  io: ResizeIo,
  entry: { instanceId?: string; kept: NonNullable<DatabaseResizeEntry['kept']> }
): Promise<{ deleted: string[] } | { failed: string }> => {
  const { logGroups } = io;
  if (!logGroups) return { deleted: [] };
  try {
    const previous = entry.kept.instances.map(({ instanceId }) => instanceId);
    // The names the applications use: the database's and its replicas'.
    const current = new Set([
      ...(entry.instanceId ? [entry.instanceId] : []),
      ...previous.map((instanceId) => instanceId.replace(/-old\d+$/, ''))
    ]);
    const candidates = new Set<string>();
    for (const instanceId of previous) {
      for (const name of await logGroups.list(`${RDS_INSTANCE_LOG_PREFIX}${instanceId}/`)) candidates.add(name);
    }
    for (const name of current) {
      const copy = new RegExp(`^${escapeRegExp(name)}-green-[a-z0-9]+$`);
      for (const logGroup of await logGroups.list(`${RDS_INSTANCE_LOG_PREFIX}${name}-green-`)) {
        if (copy.test(logGroup.slice(RDS_INSTANCE_LOG_PREFIX.length).split('/')[0] ?? '')) candidates.add(logGroup);
      }
    }
    const deleted: string[] = [];
    for (const logGroup of [...candidates].toSorted()) {
      const instanceId = logGroup.slice(RDS_INSTANCE_LOG_PREFIX.length).split('/')[0] ?? '';
      if (!instanceId || current.has(instanceId) || (await io.rds.describeInstance(instanceId))) continue;
      await io.confirmLock();
      await logGroups.delete(logGroup);
      deleted.push(logGroup);
    }
    return { deleted };
  } catch (error) {
    return { failed: `${awsErrorName(error) || 'Error'}: ${(error as Error).message}` };
  }
};
