import type { DBInstance } from '@aws-sdk/client-rds';
import { advanceAuroraResize } from './aurora';
import { advanceKeptInstanceCleanup, advanceRdsResize } from './blue-green';
import { blocked, blueGreenDeploymentName, readEntry, writeEntry } from './shared';
import { hasResizeTag, RESIZE_TAG_PREVIOUS } from './types';
import type {
  Blocked,
  DatabaseResizeEntry,
  DatabaseResizeRecord,
  ResizeIo,
  ResizePlan,
  StepName,
  StepResult
} from './types';

/** One step of a resize. Call it until it returns `done` or `blocked`; a workflow calls it once per durable step. */
export const advanceResize = ({
  plan,
  io,
  retryInSeconds
}: {
  plan: ResizePlan;
  io: ResizeIo;
  retryInSeconds?: number;
}): Promise<StepResult> =>
  plan.kind === 'aurora'
    ? advanceAuroraResize({ plan, io, retryInSeconds })
    : advanceRdsResize({ plan, io, retryInSeconds });

export type ResizeProgress = Extract<StepResult, { status: 'acted' | 'waiting' }>;
export type ResizeOutcome = Extract<StepResult, { status: 'done' }> | Blocked;

/** AWS takes up to 15 minutes for a single step on a small database; a step that waits this long is reported. */
const DEFAULT_MAX_WAIT_MS = 90 * 60_000;
const PAUSE_AFTER_CHANGE_MS = 5000;

const untilSettled = async ({
  advance,
  io,
  onProgress,
  maxWaitMs = DEFAULT_MAX_WAIT_MS
}: {
  advance: () => Promise<StepResult>;
  io: ResizeIo;
  onProgress?: (progress: ResizeProgress) => void;
  maxWaitMs?: number;
}): Promise<ResizeOutcome> => {
  let waiting: { step: StepName; since: number } | undefined;
  for (;;) {
    const result = await advance();
    if (result.status === 'done' || result.status === 'blocked') return result;
    onProgress?.(result);
    if (result.status === 'acted') {
      waiting = undefined;
      await io.sleep(PAUSE_AFTER_CHANGE_MS);
      continue;
    }
    if (waiting?.step !== result.step) waiting = { step: result.step, since: io.now() };
    if (io.now() - waiting.since > maxWaitMs) {
      return blocked(
        'still-waiting',
        `AWS has not finished this step for ${Math.round(maxWaitMs / 60_000)} minutes: ${result.message}`,
        ['Nothing is lost. Run the resize again to keep waiting, or check the database in the AWS console.']
      );
    }
    await io.sleep(result.retryInSeconds * 1000);
  }
};

/**
 * Runs a resize to its end in one process, sleeping between steps. Safe to kill at any moment and to run again.
 *
 * A person runs it, so it starts with fresh attempts: a switch or fail-back that gave up after its last tries is tried
 * again once the cause is fixed. A workflow that runs the resize unattended calls `advanceResize` and keeps the counts.
 */
export const runResize = async ({
  plan,
  io,
  onProgress,
  maxWaitMs
}: {
  plan: ResizePlan;
  io: ResizeIo;
  onProgress?: (progress: ResizeProgress) => void;
  maxWaitMs?: number;
}): Promise<ResizeOutcome> => {
  const entry = await readEntry(io, plan.resourceName);
  if (entry && (entry.failBackRequests || entry.switchRequests)) {
    await writeEntry(io, plan.resourceName, { ...entry, failBackRequests: 0, switchRequests: 0 });
  }
  return untilSettled({ advance: () => advanceResize({ plan, io }), io, onProgress, maxWaitMs });
};

/**
 * The plan of a resize the record says was started: the same database and target sizes. For finishing it where the
 * config is not at hand. An Aurora cluster that moves to Serverless v2 already got its capacity range in the first step.
 */
export const planFromEntry = (resourceName: string, entry: DatabaseResizeEntry): ResizePlan | undefined => {
  if (entry.kind === 'aurora') {
    if (!entry.clusterId) return undefined;
    return {
      kind: 'aurora',
      resourceName,
      clusterId: entry.clusterId,
      instances: Object.entries(entry.targets).map(([instanceId, targetClass]) => ({ instanceId, targetClass }))
    };
  }
  const targetClass = entry.instanceId ? entry.targets[entry.instanceId] : undefined;
  if (!entry.instanceId || !targetClass) return undefined;
  return {
    kind: 'rds',
    resourceName,
    instanceId: entry.instanceId,
    targetClass,
    replicas: Object.entries(entry.targets)
      .filter(([instanceId]) => instanceId !== entry.instanceId)
      .map(([instanceId, replicaTarget]) => ({ instanceId, targetClass: replicaTarget }))
  };
};

/**
 * Whether the database of a started resize still exists in AWS. Also while a Blue/Green switch renames it: the instances
 * recorded before the switch and the deployment itself count.
 */
export const resizedDatabaseExists = async (entry: DatabaseResizeEntry, io: ResizeIo) => {
  if (entry.kind === 'aurora') return !!entry.clusterId && !!(await io.rds.describeCluster(entry.clusterId));
  if (!entry.instanceId) return false;
  if (await io.rds.describeInstance(entry.instanceId)) return true;
  for (const { previousDbiResourceId, newDbiResourceId } of entry.members ?? []) {
    if (await io.rds.findInstanceByResourceId(previousDbiResourceId)) return true;
    if (await io.rds.findInstanceByResourceId(newDbiResourceId)) return true;
  }
  return (await io.rds.findBlueGreenDeployments({ name: blueGreenDeploymentName(entry.instanceId) })).length > 0;
};

/**
 * Removes the record of a started resize whose database AWS no longer has, so the stage is not blocked by it. True when
 * it was removed. A database that still exists keeps its record.
 */
export const dropResizeOfMissingDatabase = async ({ resourceName, io }: { resourceName: string; io: ResizeIo }) => {
  const entry = await readEntry(io, resourceName);
  if (!entry || (await resizedDatabaseExists(entry, io))) return false;
  await writeEntry(io, resourceName, undefined);
  return true;
};

/** The resizes that are started and not finished. Nothing else may change their databases meanwhile. */
export const unfinishedResizes = (record: DatabaseResizeRecord | undefined) =>
  Object.entries(record?.databases ?? {})
    .filter(([, entry]) => entry.phase === 'in-progress')
    .map(([resourceName, entry]) => ({ resourceName, startedAt: entry.startedAt, targets: entry.targets }));

export type PendingResize = {
  resourceName: string;
  kind: 'aurora' | 'rds';
  phase: 'in-progress' | 'watching';
  startedAt: string;
  targets: Record<string, string>;
  classesBefore: Record<string, string>;
  /** The step requested last, when the resize is in progress. */
  lastStep?: StepName;
  /** Previous instances that are kept, and from when they may be deleted. */
  keptInstances: string[];
  deleteAfter?: string;
  /** The watch window has passed: the kept instances can be deleted. */
  cleanupDue: boolean;
};

/** What the record says is unfinished in this stack, for a status view or a workflow that looks for work. */
export const listPendingResizes = (record: DatabaseResizeRecord | undefined, now: number): PendingResize[] =>
  Object.entries(record?.databases ?? {}).map(([resourceName, entry]) => ({
    resourceName,
    kind: entry.kind,
    phase: entry.phase,
    startedAt: entry.startedAt,
    targets: entry.targets,
    classesBefore: entry.classesBefore,
    ...(entry.phase === 'in-progress' && entry.lastRequest ? { lastStep: entry.lastRequest.step } : {}),
    keptInstances: entry.kept?.instances.map(({ instanceId }) => instanceId) ?? [],
    ...(entry.kept ? { deleteAfter: entry.kept.deleteAfter } : {}),
    cleanupDue: entry.phase === 'watching' && !!entry.kept && now >= Date.parse(entry.kept.deleteAfter)
  }));

/**
 * Deletes the kept previous instances of one database, to the end. Returns at once, with what is kept until when,
 * when the watch window has not passed and `evenIfEarly` is not set.
 */
export const runKeptInstanceCleanup = async ({
  resourceName,
  io,
  evenIfEarly = false,
  deleteBackups = false,
  onProgress
}: {
  resourceName: string;
  io: ResizeIo;
  evenIfEarly?: boolean;
  deleteBackups?: boolean;
  onProgress?: (progress: ResizeProgress) => void;
}): Promise<ResizeOutcome | { status: 'kept'; message: string; deleteAfter: string }> => {
  const entry = (await io.record.read())?.databases[resourceName];
  if (entry?.kept && entry.phase === 'watching' && !evenIfEarly && io.now() < Date.parse(entry.kept.deleteAfter)) {
    const first = await advanceKeptInstanceCleanup({ resourceName, io });
    return {
      status: 'kept',
      message: first.status === 'waiting' ? first.message : '',
      deleteAfter: entry.kept.deleteAfter
    };
  }
  return untilSettled({
    advance: () => advanceKeptInstanceCleanup({ resourceName, io, evenIfEarly, deleteBackups }),
    io,
    onProgress
  });
};

/**
 * After CloudFormation has deleted a stack's databases: deletes what resizes left outside CloudFormation. The previous
 * instances that were kept, and the automated backups kept of them and of earlier previous instances. The stack and its
 * databases are gone, so no recovery copy of them is kept either.
 *
 * Nothing here runs before CloudFormation has accepted the delete and removed the databases: a delete that is refused
 * leaves every recovery copy. `io.confirmLock` must say so before each call that deletes something.
 *
 * `record` is the record as it was read before the delete: the deployment bucket that held it is gone by now. With
 * `waitFor`, it also waits until AWS reports no automated backup or snapshot of those instances any more: they keep a
 * MySQL or MariaDB option group in use, so CloudFormation cannot delete the group before.
 *
 * Returns what it could not delete, as sentences for the person.
 */
export const purgeResizeLeftoversAfterStackDelete = async ({
  record,
  io,
  waitFor = [],
  onProgress
}: {
  record: DatabaseResizeRecord;
  /** Its `record` is ignored: the record above is used, in memory. */
  io: ResizeIo;
  /** Resource IDs of the stack's own instances, whose automated snapshots AWS deletes in the background. */
  waitFor?: string[];
  onProgress?: (message: string) => void;
}): Promise<string[]> => {
  let current: DatabaseResizeRecord = structuredClone(record);
  const inMemory: ResizeIo = {
    ...io,
    record: {
      read: async () => structuredClone(current),
      write: async (next) => {
        current = structuredClone(next);
      }
    }
  };
  const notRemoved: string[] = [];
  for (const [resourceName, entry] of Object.entries(record.databases)) {
    if (entry.phase !== 'watching' || !entry.kept) continue;
    try {
      const outcome = await runKeptInstanceCleanup({
        resourceName,
        io: inMemory,
        evenIfEarly: true,
        deleteBackups: true,
        onProgress: ({ status, message }) => {
          if (status === 'acted') onProgress?.(message);
        }
      });
      if (outcome.status === 'blocked') notRemoved.push(`${outcome.reason} ${outcome.whatToDo.join(' ')}`);
    } catch (error) {
      const kept = entry.kept.instances.map(({ instanceId }) => instanceId).join(', ');
      notRemoved.push(
        `The previous instance ${kept} of ${resourceName} was not deleted (${(error as Error).message}).`
      );
    }
  }
  const backups = [
    ...(current.retainedBackups ?? []),
    ...Object.values(record.databases).flatMap((entry) =>
      (entry.kept?.instances ?? []).map(({ instanceId, dbiResourceId }) => ({ instanceId, dbiResourceId }))
    )
  ];
  for (const { instanceId, dbiResourceId } of backups) {
    if (!(await io.rds.hasRetainedBackups(dbiResourceId))) continue;
    try {
      await io.confirmLock();
      onProgress?.(
        `Deleting the automated backups that were kept of ${instanceId}, a previous instance of the database.`
      );
      await io.rds.deleteRetainedBackups(dbiResourceId);
    } catch (error) {
      notRemoved.push(
        `The automated backups kept of ${instanceId} could not be deleted (${(error as Error).message}).`
      );
    }
  }
  const pending = [...new Set([...backups.map(({ dbiResourceId }) => dbiResourceId), ...waitFor])];
  if (!waitFor.length) return notRemoved;
  onProgress?.('Waiting for AWS to delete the automated backups and snapshots of the deleted database instances.');
  const waitUntil = io.now() + LEFTOVER_BACKUP_WAIT_MS;
  for (const dbiResourceId of pending) {
    while (await io.rds.hasRetainedBackups(dbiResourceId)) {
      if (io.now() >= waitUntil) {
        notRemoved.push(
          `AWS has not finished deleting the automated backups of ${dbiResourceId} after ${LEFTOVER_BACKUP_WAIT_MS / 60_000} minutes.`
        );
        return notRemoved;
      }
      await io.sleep(15_000);
    }
  }
  return notRemoved;
};

/**
 * The record with what resizes left that it does not list: previous instances and retained backups that AWS shows with
 * the resize's tag and the stack's tags. A stack delete whose earlier attempt emptied the bucket and then did not finish
 * has lost the record, and these still bill or keep a MySQL option group in use.
 */
export const withUntrackedLeftovers = ({
  record,
  instances,
  backups,
  now
}: {
  record: DatabaseResizeRecord | undefined;
  /** Instances found by tag. Only those marked as a previous instance are taken. */
  instances: DBInstance[];
  backups: { instanceId: string; dbiResourceId: string }[];
  now: number;
}): DatabaseResizeRecord | undefined => {
  const known = new Set([
    ...Object.values(record?.databases ?? {}).flatMap(
      ({ kept }) => kept?.instances.map(({ dbiResourceId }) => dbiResourceId) ?? []
    ),
    ...(record?.retainedBackups ?? []).map(({ dbiResourceId }) => dbiResourceId)
  ]);
  const at = new Date(now).toISOString();
  const databases = { ...record?.databases };
  // Replicas first: a previous primary goes after its previous replicas.
  const untracked = instances
    .filter(
      ({ DbiResourceId, DBInstanceIdentifier, DBInstanceArn, TagList }) =>
        DbiResourceId &&
        DBInstanceIdentifier &&
        DBInstanceArn &&
        !known.has(DbiResourceId) &&
        hasResizeTag(TagList, RESIZE_TAG_PREVIOUS)
    )
    .toSorted(
      (a, b) => Number(!a.ReadReplicaSourceDBInstanceIdentifier) - Number(!b.ReadReplicaSourceDBInstanceIdentifier)
    );
  for (const instance of untracked) {
    const instanceId = instance.DBInstanceIdentifier!;
    // AWS names the previous instance after the database (`<name>-old1`); the database's own name is never deleted.
    const databaseInstanceId = instanceId.replace(/-old\d+$/, '');
    databases[`${databaseInstanceId} (${instance.DbiResourceId})`] = {
      kind: 'rds',
      phase: 'watching',
      startedAt: at,
      updatedAt: at,
      targets: {},
      classesBefore: {},
      instanceId: databaseInstanceId,
      kept: {
        instances: [
          {
            instanceId,
            dbiResourceId: instance.DbiResourceId!,
            arn: instance.DBInstanceArn!,
            role: instance.ReadReplicaSourceDBInstanceIdentifier ? 'replica' : 'primary',
            instanceClass: instance.DBInstanceClass ?? ''
          }
        ],
        deleteAfter: at
      }
    };
  }
  const untrackedBackups = backups
    .filter(({ dbiResourceId }) => !known.has(dbiResourceId))
    .map(({ instanceId, dbiResourceId }) => ({ resourceName: instanceId, instanceId, dbiResourceId, deletedAt: at }));
  if (!untracked.length && !untrackedBackups.length) return record;
  return {
    version: 1,
    databases,
    retainedBackups: [...(record?.retainedBackups ?? []), ...untrackedBackups]
  };
};

/** How long a stack delete waits for AWS to delete automated backups and snapshots. */
const LEFTOVER_BACKUP_WAIT_MS = 20 * 60_000;
