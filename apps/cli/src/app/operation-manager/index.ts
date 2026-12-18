import { OperationJournal } from './journal';
import { OperationProgress } from './progress';
import { legacyActivityFields } from './selectors';
import { OperationStore } from './store';
import { isTimingEnabled, startTiming } from '@utils/timings';
import type {
  ActivityResult,
  DeploymentPhase,
  OperationActivity,
  OperationCancellation,
  OperationHeader,
  OperationLink,
  OperationMessageType,
  OperationPhasePreset,
  OperationSummary
} from './types';

class OperationSession {
  readonly journal = new OperationJournal();
  readonly store = new OperationStore(this.journal);
  readonly progress = new OperationProgress(this, {
    setPhase: (phase) => this.setPhase(phase),
    finishPhase: (phase) => this.finishPhase(phase)
  });

  reset(options: { preset?: OperationPhasePreset; showPhaseHeaders?: boolean } = {}) {
    const header = this.store.getSnapshot().header;
    this.journal.reset();
    this.progress.resetSession();
    this.journal.append({
      type: 'session-configured',
      preset: options.preset ?? 'deploy',
      showPhaseHeaders: options.showPhaseHeaders ?? true
    });
    if (header) this.setHeader(header);
  }

  setHeader(header: OperationHeader) {
    this.journal.append({ type: 'header-set', header });
  }

  /** Enters a phase. Earlier phases that still run end first, each with its own record. */
  setPhase(phase: DeploymentPhase) {
    const { phases } = this.store.getSnapshot();
    const index = phases.findIndex((candidate) => candidate.id === phase);
    for (const earlier of phases.slice(0, Math.max(0, index))) {
      if (earlier.status === 'running') this.finishPhase(earlier.id);
    }
    this.journal.append({ type: 'phase-entered', phase });
  }

  /** Ends a phase (the current one by default). Work declared for it that never began ends as skipped. */
  finishPhase(phase?: DeploymentPhase, status: ActivityResult = 'success') {
    const state = this.store.getSnapshot();
    const phaseId = phase ?? state.currentPhase;
    if (!phaseId || state.phases.find((candidate) => candidate.id === phaseId)?.status !== 'running') return;
    this.endOpenActivities((activity) => activity.phase === phaseId && activity.status === 'pending', 'skipped');
    this.journal.append({ type: 'phase-finished', phase: phaseId, status });
  }

  message(level: OperationMessageType, message: string, source = 'cli') {
    this.journal.append({ type: 'message', level, message, source });
  }

  setPendingCompletion(params: { success: boolean; message: string; links: OperationLink[]; consoleUrl?: string }) {
    this.journal.append({ type: 'completion-pending', summary: params });
  }

  /**
   * `failedHookName` is the `afterDeploy` hook that failed the command after the deployment had finished. A command
   * without a summary (a release rollback, a delete that an earlier one already finished) still ends its phase.
   */
  commitPendingCompletion(options?: { failedHookName?: string }) {
    const pending = this.store.getSnapshot().pendingCompletion;
    if (!pending) {
      this.finishPhase(undefined, options?.failedHookName ? 'error' : 'success');
      return;
    }
    const summary: OperationSummary = options?.failedHookName
      ? { ...pending, success: false, message: `DEPLOYED, BUT THE afterDeploy HOOK ${options.failedHookName} FAILED` }
      : pending;
    this.complete(summary);
  }

  /** Ends the session. Whatever is still open ends first: declared work as skipped, running work with the outcome. */
  complete(summary: OperationSummary) {
    const status: ActivityResult = summary.success ? 'success' : 'error';
    this.endOpenActivities(() => true, status);
    this.finishPhase(undefined, status);
    this.journal.append({ type: 'session-completed', summary });
  }

  setFinalizing() {
    this.journal.append({ type: 'finalizing' });
  }

  setCancellation(cancellation?: OperationCancellation) {
    this.journal.append({ type: 'cancellation-set', cancellation });
  }

  /**
   * The last resort after a crash: every activity still open ends as an error (declared ones as skipped), each with
   * its own record, and so does the running phase. Activity handles end their own work when it fails, so after a
   * normal failure this finds nothing open.
   */
  markRunningAsErrored() {
    this.endOpenActivities(() => true, 'error');
    for (const phase of this.store.getSnapshot().phases) {
      if (phase.status === 'running') this.finishPhase(phase.id, 'error');
    }
    this.journal.append({ type: 'running-marked-error' });
  }

  /**
   * The command was interrupted (Ctrl+C or a signal): running work ends as an error that says so, declared work that
   * never began as skipped, and the running phase as an error. A requested stop (`stopped`, as `dev stop` asks) ends
   * them as a success instead. Reporting only: the work itself is not cancelled. Work that ends later finds its activity
   * ended and records nothing.
   */
  markInterrupted({ stopped = false }: { stopped?: boolean } = {}) {
    const status: ActivityResult = stopped ? 'success' : 'error';
    this.endOpenActivities(() => true, status, stopped ? undefined : 'Interrupted');
    for (const phase of this.store.getSnapshot().phases) {
      if (phase.status === 'running') this.finishPhase(phase.id, status);
    }
  }

  /** The most recently created activity. */
  get lastActivity(): OperationActivity | undefined {
    const state = this.store.getSnapshot();
    const id = state.activityOrder.at(-1);
    return id ? state.activities[id] : undefined;
  }

  private endOpenActivities(
    select: (activity: OperationActivity) => boolean,
    runningStatus: ActivityResult,
    runningError?: string
  ) {
    const state = this.store.getSnapshot();
    // Children first, so a parent's end never precedes its children's.
    for (const id of [...state.activityOrder].reverse()) {
      const activity = this.store.getSnapshot().activities[id];
      if (!activity || (activity.status !== 'pending' && activity.status !== 'running') || !select(activity)) continue;
      const status = activity.status === 'pending' ? 'skipped' : runningStatus;
      this.journal.append({
        type: 'activity-finished',
        activityId: id,
        status,
        ...(status !== 'skipped' && runningError !== undefined && { error: runningError })
      });
    }
  }
}

export const operationSession = new OperationSession();

// Progress activities already mark most packaging and deployment phases, so opt-in timing follows them instead of
// instrumenting the same places again. Only the event type, instance and parent are kept, never descriptions.
if (isTimingEnabled()) {
  const endByActivity = new Map<string, (detail?: { status: string }) => void>();
  operationSession.journal.subscribe((record) => {
    if (record.type === 'activity-started') {
      const { id, eventType } = record.activity;
      const { instanceId, parentEventType } = legacyActivityFields(
        operationSession.store.getSnapshot(),
        record.activity
      );
      endByActivity.set(id, startTiming(`event:${eventType}`, { instance: instanceId, parent: parentEventType }));
    } else if (record.type === 'activity-finished') {
      endByActivity.get(record.activityId)?.({ status: record.status });
      endByActivity.delete(record.activityId);
    }
  });
}

/** Reports the progress of the current operation. See `OperationProgress` and `Activity`. */
export const operationProgress = operationSession.progress;
export type * from './types';
export type { Activity, ActivityEnd, ActivitySpec, ActivityUpdate, ChildActivitySpec } from './progress';
export {
  createDetachedActivity,
  OperationProgress,
  runDeclared,
  runDeclaredTogether,
  shortErrorMessage,
  subjectOfNameChain
} from './progress';
export {
  isShownInTerminal,
  legacyActivityFields,
  selectActivityStackProgress,
  selectAgentStackProgress,
  selectShownChildren,
  selectStackProgress
} from './selectors';
export { getPhaseOrder } from './reducer';
