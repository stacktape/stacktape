import type {
  DeploymentPhase,
  OperationActivity,
  OperationPhase,
  OperationPhasePreset,
  OperationRecord,
  OperationState,
  OperationStatus,
  StackOperationState,
  StackResource
} from './types';
import { plainOperationText } from './text';

export const PHASE_NAMES: Record<DeploymentPhase, string> = {
  INITIALIZE: 'Initialize',
  BUILD_AND_PACKAGE: 'Build & Package',
  UPLOAD: 'Upload',
  DEPLOY: 'Deploy',
  POST_DEPLOY: 'Finalize'
};

const PRESET_PHASES: Record<OperationPhasePreset, DeploymentPhase[]> = {
  deploy: ['INITIALIZE', 'BUILD_AND_PACKAGE', 'UPLOAD', 'DEPLOY', 'POST_DEPLOY'],
  delete: ['INITIALIZE', 'DEPLOY'],
  'remote-deploy': ['INITIALIZE', 'UPLOAD', 'DEPLOY']
};

const phaseName = (preset: OperationPhasePreset, phase: DeploymentPhase): string => {
  if (preset === 'delete' && phase === 'DEPLOY') return 'Delete';
  if (preset === 'remote-deploy' && phase === 'UPLOAD') return 'Prepare Runner';
  return PHASE_NAMES[phase];
};

const createPhases = (preset: OperationPhasePreset): OperationPhase[] =>
  PRESET_PHASES[preset].map((id) => ({ id, name: phaseName(preset, id), status: 'pending', activityIds: [] }));

let sessionSequence = 0;

export const createInitialOperationState = (
  preset: OperationPhasePreset = 'deploy',
  startTime = Date.now()
): OperationState => ({
  sessionId: `operation-${startTime}-${++sessionSequence}`,
  startTime,
  inputPausedMs: 0,
  phasePreset: preset,
  showPhaseHeaders: true,
  phases: createPhases(preset),
  activities: {},
  activityOrder: [],
  isComplete: false,
  isFinalizing: false
});

const finishRunningPhase = (phase: OperationPhase, timestamp: number, status: OperationStatus = 'success') =>
  phase.status !== 'running'
    ? phase
    : {
        ...phase,
        status,
        endTime: timestamp,
        duration: phase.startTime ? timestamp - phase.startTime : 0
      };

const updateActivity = (
  state: OperationState,
  activityId: string,
  update: (activity: OperationActivity) => OperationActivity
): OperationState => {
  const activity = state.activities[activityId];
  if (!activity) return state;
  return { ...state, activities: { ...state.activities, [activityId]: update(activity) } };
};

const isOpen = (activity: OperationActivity) => activity.status === 'pending' || activity.status === 'running';

/**
 * Ends the open activities of one phase, or of every phase: pending ones as skipped, running ones with `runningStatus`
 * (left running without it). The session appends an explicit end for each first, so this only catches a journal that
 * lacks them.
 */
const endOpenActivities = (
  state: OperationState,
  timestamp: number,
  runningStatus: OperationStatus | undefined,
  phase?: DeploymentPhase
): OperationState => {
  let activities: OperationState['activities'] | undefined;
  for (const id of state.activityOrder) {
    const activity = state.activities[id];
    if (!activity || !isOpen(activity) || (phase && activity.phase !== phase)) continue;
    if (activity.status === 'running' && !runningStatus) continue;
    activities ??= { ...state.activities };
    activities[id] =
      activity.status === 'pending'
        ? { ...activity, status: 'skipped', endTime: timestamp }
        : {
            ...activity,
            status: runningStatus!,
            endTime: timestamp,
            duration: Math.max(0, timestamp - activity.startTime)
          };
  }
  return activities ? { ...state, activities } : state;
};

const addActivity = (state: OperationState, activity: OperationActivity): OperationState => {
  const known = state.activities[activity.id];
  const phases = state.phases.map((phase) =>
    phase.id === activity.phase && !phase.activityIds.includes(activity.id)
      ? { ...phase, activityIds: [...phase.activityIds, activity.id] }
      : phase
  );
  return {
    ...state,
    phases,
    activities: {
      ...state.activities,
      [activity.id]: known ? { ...activity, outputLines: known.outputLines } : activity
    },
    activityOrder: known ? state.activityOrder : [...state.activityOrder, activity.id]
  };
};

const updateStack = (
  state: OperationState,
  update: (stack: StackOperationState) => StackOperationState
): OperationState => (state.stack ? { ...state, stack: update(state.stack) } : state);

const MAX_ACTIVITY_OUTPUT_LINES = 2_000;

/** Pure replay reducer. The same record sequence always produces the same state. */
export const reduceOperationState = (state: OperationState, record: OperationRecord): OperationState => {
  switch (record.type) {
    case 'session-configured':
      return {
        ...state,
        phasePreset: record.preset,
        showPhaseHeaders: record.showPhaseHeaders,
        phases: createPhases(record.preset),
        activities: {},
        activityOrder: [],
        stack: undefined,
        currentPhase: undefined
      };
    case 'header-set':
      return { ...state, header: record.header };
    case 'phase-entered': {
      const phaseIndex = state.phases.findIndex((phase) => phase.id === record.phase);
      const phases = state.phases.map((phase, index) => {
        if (index < phaseIndex && phase.status !== 'success' && phase.status !== 'error') {
          return finishRunningPhase({ ...phase, status: 'running' }, record.timestamp);
        }
        if (phase.id === record.phase && phase.status === 'pending') {
          return { ...phase, status: 'running' as const, startTime: record.timestamp };
        }
        return phase;
      });
      return { ...state, phases, currentPhase: record.phase };
    }
    case 'phase-finished': {
      // Work declared for the phase that never began is skipped, not left pending.
      const ended = endOpenActivities(state, record.timestamp, undefined, record.phase);
      return {
        ...ended,
        phases: ended.phases.map((phase) =>
          phase.id === record.phase ? finishRunningPhase(phase, record.timestamp, record.status) : phase
        )
      };
    }
    case 'activity-declared':
    case 'activity-started':
      return addActivity(state, record.activity);
    case 'activity-updated':
      return updateActivity(state, record.activityId, (activity) => ({
        ...activity,
        ...(record.description !== undefined && { description: record.description }),
        ...(record.label !== undefined && { label: record.label }),
        ...(record.additionalMessage !== undefined && {
          additionalMessage: record.additionalMessage,
          message: record.additionalMessage
        }),
        ...(record.progress !== undefined && { progress: record.progress }),
        ...(record.detail !== undefined && { detail: record.detail })
      }));
    case 'activity-output':
      return updateActivity(state, record.activityId, (activity) => ({
        ...activity,
        outputLines: [...activity.outputLines, ...record.lines.map(plainOperationText)].slice(
          -MAX_ACTIVITY_OUTPUT_LINES
        )
      }));
    case 'activity-finished':
      return updateActivity(state, record.activityId, (activity) => ({
        ...activity,
        status: record.status,
        endTime: record.timestamp,
        ...(activity.begun && { duration: Math.max(0, record.timestamp - activity.startTime) }),
        ...(record.finalMessage !== undefined && { finalMessage: record.finalMessage }),
        ...(record.outcome !== undefined && { outcome: record.outcome }),
        ...(record.error !== undefined && { error: record.error })
      }));
    case 'stack-operation': {
      const known = state.stack?.activityId === record.activityId ? state.stack : undefined;
      const resources = { ...known?.resources };
      const resourceOrder = [...(known?.resourceOrder ?? [])];
      for (const planned of record.resources) {
        if (!resources[planned.logicalId]) resourceOrder.push(planned.logicalId);
        resources[planned.logicalId] = {
          ...planned,
          ...resources[planned.logicalId],
          status: resources[planned.logicalId]?.status ?? 'planned',
          planned: true
        };
      }
      return {
        ...state,
        stack: {
          activityId: record.activityId,
          action: record.action,
          cleanup: known?.cleanup ?? false,
          ...(known?.cleanupSequence !== undefined && { cleanupSequence: known.cleanupSequence }),
          resources,
          resourceOrder
        }
      };
    }
    case 'stack-cleanup-started':
      return updateStack(state, (stack) => ({ ...stack, cleanup: true, cleanupSequence: record.sequence }));
    case 'stack-resource':
      return updateStack(state, (stack) => {
        const known = stack.resources[record.logicalId];
        // The cleanup after an update removes the old copy of a resource it replaced, under the same logical ID. The
        // resource stays the update it was; the removal is recorded beside it.
        if (
          stack.cleanup &&
          stack.action === 'update' &&
          record.action === 'DELETE' &&
          known &&
          known.action !== 'DELETE'
        ) {
          const cleanup: NonNullable<StackResource['cleanup']> = {
            status: record.status,
            ...(record.status === 'complete' && { completedSequence: record.sequence }),
            ...(record.reason !== undefined && { reason: record.reason })
          };
          return { ...stack, resources: { ...stack.resources, [record.logicalId]: { ...known, cleanup } } };
        }
        // A resource done with one action that starts another (created, then removed by a rollback) starts over.
        const restarts = known !== undefined && record.status === 'in-progress' && known.action !== record.action;
        const next: StackResource = {
          ...(known && !restarts ? known : {}),
          logicalId: record.logicalId,
          planned: known?.planned ?? false,
          action: record.action,
          status: record.status,
          ...((record.resourceType ?? known?.type) !== undefined && { type: record.resourceType ?? known?.type }),
          ...((record.owner ?? known?.owner) !== undefined && { owner: record.owner ?? known?.owner }),
          ...(known?.expectedSeconds !== undefined && { expectedSeconds: known.expectedSeconds })
        };
        if (record.status === 'in-progress') {
          next.startedAt = (!restarts && known?.startedAt) || record.at || record.timestamp;
          delete next.endedAt;
          delete next.completedSequence;
          delete next.reason;
        } else {
          next.endedAt = record.at ?? record.timestamp;
          if (record.status === 'complete') next.completedSequence = record.sequence;
        }
        if (record.reason !== undefined) next.reason = record.reason;
        return {
          ...stack,
          resources: { ...stack.resources, [record.logicalId]: next },
          resourceOrder: known ? stack.resourceOrder : [...stack.resourceOrder, record.logicalId]
        };
      });
    case 'prompt-opened':
      return { ...state, activePrompt: record.prompt, inputPausedSince: record.timestamp };
    case 'prompt-closed': {
      if (state.activePrompt?.id !== record.promptId) return state;
      const pause = state.inputPausedSince ? record.timestamp - state.inputPausedSince : 0;
      return {
        ...state,
        activePrompt: undefined,
        inputPausedSince: undefined,
        inputPausedMs: state.inputPausedMs + Math.max(0, pause)
      };
    }
    case 'completion-pending':
      return { ...state, pendingCompletion: record.summary };
    case 'session-completed': {
      const status: OperationStatus = record.summary.success ? 'success' : 'error';
      const ended = endOpenActivities(state, record.timestamp, status);
      return {
        ...ended,
        summary: record.summary,
        pendingCompletion: undefined,
        isComplete: true,
        phases: ended.phases.map((phase) =>
          phase.id === state.currentPhase ? finishRunningPhase(phase, record.timestamp, status) : phase
        )
      };
    }
    case 'finalizing':
      return { ...state, isFinalizing: true };
    case 'cancellation-set':
      return { ...state, cancellation: record.cancellation };
    case 'running-marked-error': {
      const ended = endOpenActivities(state, record.timestamp, 'error');
      return {
        ...ended,
        phases: ended.phases.map((phase) => finishRunningPhase(phase, record.timestamp, 'error'))
      };
    }
    case 'message':
      return state;
  }
};

export const replayOperationRecords = (
  records: readonly OperationRecord[],
  initial = createInitialOperationState('deploy', records[0]?.timestamp ?? Date.now())
): OperationState => records.reduce(reduceOperationState, initial);

export const getPhaseOrder = (preset: OperationPhasePreset): DeploymentPhase[] => [...PRESET_PHASES[preset]];
