import type {
  CloudFormationProgressDetail,
  CloudFormationResourceProgress,
  LoggableEventType,
  OperationActivity,
  OperationState,
  StackResource
} from './types';

/** The nearest ancestor of an activity that is not a group: its parent in terminal views and the wire's old fields. */
const selectShownParent = (
  state: Pick<OperationState, 'activities'>,
  activity: OperationActivity
): OperationActivity | undefined => {
  let parent = activity.parentActivityId ? state.activities[activity.parentActivityId] : undefined;
  while (parent?.group) parent = parent.parentActivityId ? state.activities[parent.parentActivityId] : undefined;
  return parent;
};

/**
 * The wire's old correlation fields of an activity: its own `instanceId`, and the event type and instance of its
 * nearest ancestor that is not a group. Groups are a level the old fields never had (`OperationActivity.group`), so a
 * build step inside one keeps naming `PACKAGE_ARTIFACTS` as its parent, as it always has.
 */
export const legacyActivityFields = (
  state: Pick<OperationState, 'activities'>,
  activity: OperationActivity
): { instanceId?: string; parentEventType?: LoggableEventType; parentInstanceId?: string } => {
  const parent = selectShownParent(state, activity);
  return {
    ...(activity.instanceId !== undefined && { instanceId: activity.instanceId }),
    ...(parent && { parentEventType: parent.eventType }),
    ...(parent?.instanceId !== undefined && { parentInstanceId: parent.instanceId })
  };
};

/** Whether a terminal view shows the activity: work that ran, and not a group (its children stand in its place). */
export const isShownInTerminal = (activity: OperationActivity) => activity.begun && !activity.group;

const isDone = (resource: StackResource) => resource.status === 'complete' || resource.status === 'skipped';

const describe = (resource: StackResource): CloudFormationResourceProgress => ({
  name: resource.logicalId,
  action: resource.action,
  ...(resource.type !== undefined && { resourceType: resource.type }),
  ...(resource.startedAt !== undefined && { since: resource.startedAt })
});

/**
 * Counts, percentages and lists of the stack operation, derived from its resources. Every presenter reads stack
 * progress through this one selector. `completedSince` is the journal sequence of the caller's previous progress
 * record: resources completed after it, and up to `completedUntil` when given, are `recentlyCompleted`.
 */
export const selectStackProgress = (
  state: Pick<OperationState, 'stack'>,
  { completedSince = 0, completedUntil = Infinity }: { completedSince?: number; completedUntil?: number } = {}
): CloudFormationProgressDetail | undefined => {
  const stack = state.stack;
  if (!stack) return undefined;
  const resources = stack.resourceOrder.map((id) => stack.resources[id]).filter(Boolean);
  const inProgress = resources.filter((resource) => resource.status === 'in-progress');
  const recentlyCompleted = resources
    .filter(
      (resource) =>
        resource.status === 'complete' &&
        resource.completedSequence !== undefined &&
        resource.completedSequence > completedSince &&
        resource.completedSequence <= completedUntil
    )
    .map(({ logicalId, action, type }) => ({
      name: logicalId,
      action,
      ...(type !== undefined && { resourceType: type })
    }));
  const changeCounts = {
    created: resources.filter((resource) => resource.planned && resource.action === 'CREATE').length,
    updated: resources.filter((resource) => resource.planned && resource.action === 'UPDATE').length,
    deleted: resources.filter((resource) => resource.planned && resource.action === 'DELETE').length
  };
  if (stack.cleanup) {
    // What the cleanup removes: resources the update removed, and the old copies of the ones it replaced.
    const removed = resources.filter(
      (resource) =>
        resource.cleanup?.status === 'complete' ||
        (resource.action === 'DELETE' &&
          resource.status === 'complete' &&
          (resource.completedSequence ?? 0) > (stack.cleanupSequence ?? Infinity))
    );
    const removing = resources.filter(
      (resource) => resource.status === 'in-progress' || resource.cleanup?.status === 'in-progress'
    );
    return {
      kind: 'cloudformation-progress',
      stackAction: stack.action,
      status: 'cleanup',
      completedCount: removed.length,
      inProgressCount: removing.length,
      changeCounts,
      recentlyCompleted
    };
  }
  const completedCount = resources.filter(isDone).length;
  const totalPlanned = resources.length;
  return {
    kind: 'cloudformation-progress',
    stackAction: stack.action,
    status: 'active',
    completedCount,
    totalPlanned,
    percent: totalPlanned > 0 ? Math.round((completedCount / totalPlanned) * 100) : 0,
    inProgressCount: inProgress.length,
    inProgressResources: inProgress.map((resource) => resource.logicalId),
    inProgressDetails: inProgress.map(describe),
    waitingResources: resources
      .filter((resource) => resource.status === 'planned')
      .map((resource) => resource.logicalId),
    changeCounts,
    recentlyCompleted
  };
};

const listResources = (logicalIds: string[], maxItems: number) => {
  const visible = logicalIds.slice(0, maxItems);
  const overflow = logicalIds.length - visible.length;
  return `${visible.join(', ')}${overflow > 0 ? ` +${overflow}` : ''}`;
};

/**
 * Stack progress in the shape and words `--agent` has always had: counts of the resources an update plans to change
 * (of every resource for a create or delete), also while an update cleans up, and a compact message such as
 * `3/19 resources (16%) | updating: ApiFunction | changes: +19 ~0 -0`. `progress` is `selectStackProgress`'s.
 */
export const selectAgentStackProgress = (
  state: Pick<OperationState, 'stack'>,
  progress: CloudFormationProgressDetail
): { message: string; detail: CloudFormationProgressDetail } | undefined => {
  const stack = state.stack;
  if (!stack) return undefined;
  const resources = stack.resourceOrder.map((id) => stack.resources[id]).filter(Boolean);
  const planned = resources.filter((resource) => resource.planned);
  const counted = stack.action === 'update' && planned.length ? planned : resources;
  const completedCount = counted.filter((resource) => resource.status === 'complete').length;
  const totalPlanned = counted.length;
  const percent = totalPlanned > 0 ? Math.round((completedCount / totalPlanned) * 100) : 0;
  const active = counted.filter(
    (resource) => resource.status === 'in-progress' || resource.cleanup?.status === 'in-progress'
  );
  const { created, updated, deleted } = progress.changeCounts;
  const activePart = active.length
    ? ` | updating: ${listResources(
        active.map(({ logicalId }) => logicalId),
        3
      )}`
    : '';
  return {
    message: `${completedCount}/${totalPlanned} resources (${percent}%)${activePart} | changes: +${created} ~${updated} -${deleted}`,
    detail: {
      kind: 'cloudformation-progress',
      stackAction: stack.action,
      completedCount,
      totalPlanned,
      percent,
      inProgressResources: active.map(({ logicalId }) => logicalId),
      inProgressDetails: active.map(describe),
      changeCounts: progress.changeCounts,
      ...(progress.recentlyCompleted && { recentlyCompleted: progress.recentlyCompleted })
    }
  };
};

/** The stack progress of `activity` when it runs the session's stack operation. */
export const selectActivityStackProgress = (
  state: Pick<OperationState, 'stack'>,
  activity: Pick<OperationActivity, 'id'>,
  options?: { completedSince?: number; completedUntil?: number }
): CloudFormationProgressDetail | undefined =>
  state.stack?.activityId === activity.id ? selectStackProgress(state, options) : undefined;

/**
 * The children a terminal view shows of `parentId` (top-level activities when undefined, optionally limited to
 * `ids`): groups give way to their children, and declared work that never began is left out.
 */
export const selectShownChildren = (
  state: Pick<OperationState, 'activities' | 'activityOrder'>,
  parentId: string | undefined,
  ids: string[] = state.activityOrder
): OperationActivity[] =>
  ids
    .map((id) => state.activities[id])
    .filter((activity) => activity && activity.parentActivityId === parentId)
    .flatMap((activity) =>
      activity.group ? selectShownChildren(state, activity.id) : isShownInTerminal(activity) ? [activity] : []
    );
