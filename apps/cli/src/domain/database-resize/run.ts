import { advanceAuroraResize } from './aurora';
import { advanceKeptInstanceCleanup, advanceRdsResize } from './blue-green';
import { blocked, blueGreenDeploymentName, instanceHealth } from './shared';
import type {
  Blocked,
  DatabaseResizeEntry,
  DatabaseResizeRecord,
  ResizeIo,
  ResizePlan,
  StepName,
  StepResult
} from './types';
import { hasResizeTag, RESIZE_TAG_BLUE_GREEN, RESIZE_TAG_TEMPORARY } from './types';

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

/** Runs a resize to its end in one process, sleeping between steps. Safe to kill at any moment and to run again. */
export const runResize = ({
  plan,
  io,
  onProgress,
  maxWaitMs
}: {
  plan: ResizePlan;
  io: ResizeIo;
  onProgress?: (progress: ResizeProgress) => void;
  maxWaitMs?: number;
}): Promise<ResizeOutcome> => untilSettled({ advance: () => advanceResize({ plan, io }), io, onProgress, maxWaitMs });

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
 * Before a stack is deleted: removes what a resize created outside CloudFormation, which would otherwise keep billing
 * (a kept previous instance) or make the delete fail (an Aurora cluster with an instance CloudFormation does not know).
 * The stack goes away, so no size or writer is restored and no backup of a previous instance is kept.
 *
 * Returns what it could not remove, as sentences for the person.
 */
export const removeResizeLeftoversBeforeStackDelete = async ({
  io,
  onProgress
}: {
  io: ResizeIo;
  onProgress?: (message: string) => void;
}): Promise<string[]> => {
  const record = await io.record.read();
  const notRemoved: string[] = [];
  for (const [resourceName, entry] of Object.entries(record?.databases ?? {})) {
    const problem = await removeLeftoversOf({ resourceName, entry, io, onProgress });
    if (problem) notRemoved.push(problem);
  }
  return notRemoved;
};

const removeLeftoversOf = async ({
  resourceName,
  entry,
  io,
  onProgress
}: {
  resourceName: string;
  entry: DatabaseResizeEntry;
  io: ResizeIo;
  onProgress?: (message: string) => void;
}): Promise<string | undefined> => {
  if (entry.kind === 'aurora') {
    if (!entry.temporaryInstanceId) return undefined;
    const temporary = await io.rds.describeInstance(entry.temporaryInstanceId);
    if (!temporary || instanceHealth(temporary) === 'deleting') return undefined;
    if (!hasResizeTag(temporary.TagList, RESIZE_TAG_TEMPORARY)) return undefined;
    onProgress?.(
      `Deleting the temporary instance ${entry.temporaryInstanceId} that a database resize of ${resourceName} left.`
    );
    await io.rds.deleteInstance({ instanceId: entry.temporaryInstanceId });
    return undefined;
  }

  if (entry.phase === 'in-progress' && entry.instanceId) {
    const [deployment] = await io.rds.findBlueGreenDeployments({ name: blueGreenDeploymentName(entry.instanceId) });
    const deploymentId = deployment?.BlueGreenDeploymentIdentifier;
    if (deployment && deploymentId && deployment.Status !== 'DELETING') {
      if (!hasResizeTag(deployment.TagList, RESIZE_TAG_BLUE_GREEN)) return undefined;
      if (['SWITCHOVER_IN_PROGRESS', 'SWITCHOVER_COMPLETED', 'SWITCHOVER_FAILED'].includes(deployment.Status ?? '')) {
        return `The resize of ${resourceName} stopped during or right after its switch (Blue/Green deployment ${deploymentId}). Run \`stacktape database resize\` to finish it, or delete the deployment and the instance ${entry.instanceId}-old1 in the AWS console; otherwise that instance keeps billing.`;
      }
      onProgress?.(`Removing the unfinished copy of ${resourceName} that a database resize left.`);
      await io.rds.deleteBlueGreenDeployment({ deploymentId, deleteTarget: true });
    }
    return undefined;
  }

  const outcome = await runKeptInstanceCleanup({
    resourceName,
    io,
    evenIfEarly: true,
    deleteBackups: true,
    onProgress: ({ status, message }) => {
      if (status === 'acted') onProgress?.(message);
    }
  });
  return outcome.status === 'blocked' ? `${outcome.reason} ${outcome.whatToDo.join(' ')}` : undefined;
};
