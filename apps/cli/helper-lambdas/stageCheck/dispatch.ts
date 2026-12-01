import type { ReportAlarmEventParams } from '@stacktape/console-api/aws-identity';
import {
  type StageCheckEvent,
  type StacktapeFeature,
  isStacktapeFeature,
  STAGE_CHECK_INTERVAL_MINUTES
} from '../stage-runtime/contracts';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import type { RecordStore } from '../stage-runtime/record-store';
import { type FeatureState, readStageState, updateFeatureState, updateStageState } from '../stage-runtime/stage-state';
import { type FailedRun, buildAlertReport, decideAlert } from './failure-alerts';
import type { StageCheck, StageCheckContext, StartRunOutcome } from './types';

/**
 * One tick of the stage check: drops a delivery that is late, early or belongs to another release, then runs every
 * check whose feature is on, each with its own share of the time and its own error handling, and last reports failed or
 * stuck operations.
 */

/**
 * The time a whole tick has, counted from the moment the function was invoked. The function's timeout is longer, so the
 * tick ends by itself. Reading the records, the checks and the alerts all come out of it.
 */
export const TICK_TIME_MS = 50_000;
/** Kept back for reporting problems, whatever the checks do with their time. */
export const ALERT_RESERVE_MS = 12_000;
/** A check always gets at least this, so a slow check before it cannot starve it completely. */
const MIN_CHECK_BUDGET_MS = 3000;
/**
 * A delivery this old is dropped. EventBridge retries a failed delivery for up to 24 hours, and the next tick has
 * run long before then. Shorter than the interval, so a late tick and the next one never both act.
 */
export const MAX_DELIVERY_AGE_MS = (STAGE_CHECK_INTERVAL_MINUTES - 1) * 60_000;
/** A tick from the future is not one of EventBridge's. This much is allowed for clocks that differ. */
export const MAX_DELIVERY_EARLY_MS = 60_000;

export type TickEnvironment = {
  stackId: string;
  settingsRevision: string;
  region: string;
};

export type TickDependencies = {
  readSettings: (revision: string) => Promise<StageSettingsRecord | undefined>;
  stateStore: RecordStore;
  /** The copy of the state record that every write is followed by. */
  backupStore?: RecordStore;
  /**
   * Starts a run of the feature's workflow, for the state of the stack that `generation` names. Throws when the
   * feature has no deployed workflow.
   */
  startRun: (run: {
    feature: StacktapeFeature;
    runId: string;
    action: string;
    subjectId?: string;
    generation: number;
    signal: AbortSignal;
  }) => Promise<StartRunOutcome>;
  /**
   * The runs of the feature's workflow that ended as failed or timed out in the last minutes, whenever they started,
   * and whether a run that started after `succeededAfterMs` has succeeded. Nothing for a feature without a workflow.
   */
  listRuns: (
    feature: StacktapeFeature,
    options: { succeededAfterMs?: number; signal: AbortSignal }
  ) => Promise<{ failed: FailedRun[]; succeeded: boolean }>;
  /**
   * Reports an alert to the Stacktape Console and returns once the Console has it. Left out for a stack that is not
   * connected to the Console: the problem is then in the log and in the state record only.
   */
  reportAlert?: (alert: ReportAlarmEventParams, options: { signal: AbortSignal }) => Promise<void>;
  /** When the function was invoked. The tick's time counts from here. */
  startedAtMs?: number;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
};

export type CheckResult = {
  check: string;
  feature: StacktapeFeature;
  outcome: 'ok' | 'failed' | 'timed-out' | 'skipped';
  ms: number;
  error?: string;
};

export type TickResult =
  | {
      status: 'dropped';
      reason: 'stale' | 'early' | 'other-stack' | 'other-revision' | 'no-settings' | 'no-state' | 'not-active-release';
    }
  | {
      status: 'ran';
      checks: CheckResult[];
      /** The alerts this tick reported. `delivered` is false for a stack without the Console. */
      alerts: { feature: StacktapeFeature; action: 'raise' | 'resolve'; delivered: boolean }[];
      /** The alerts this tick could not report, with the error's name. The next tick tries again. */
      alertsNotSent: { feature: StacktapeFeature; error: string }[];
    };

/** Only the error's class: an AWS error message can quote a request. */
const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

/** A check wrote what only a writer under the lease may write. */
const changesRecoveryState = (before: FeatureState | undefined, after: FeatureState) =>
  JSON.stringify(before?.operation) !== JSON.stringify(after.operation) ||
  JSON.stringify(before?.before) !== JSON.stringify(after.before);

export const runTick = async ({
  event,
  environment,
  checks,
  dependencies
}: {
  event: StageCheckEvent;
  environment: TickEnvironment;
  checks: StageCheck[];
  dependencies: TickDependencies;
}): Promise<TickResult> => {
  const { readSettings, stateStore, backupStore, startRun, listRuns, reportAlert, now = Date.now } = dependencies;
  const log = dependencies.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const tickEndsAt = (dependencies.startedAtMs ?? now()) + TICK_TIME_MS;
  const { stackId, settingsRevision, time } = event.stacktapeStageCheck;
  const drop = (reason: Extract<TickResult, { status: 'dropped' }>['reason']): TickResult => {
    log({ message: 'stage check dropped', reason, settingsRevision, time });
    return { status: 'dropped', reason };
  };

  const scheduledAt = Date.parse(time);
  if (Number.isNaN(scheduledAt) || now() - scheduledAt > MAX_DELIVERY_AGE_MS) return drop('stale');
  // EventBridge never delivers a tick before its time. Whoever sent this one chose the time, and with it the run IDs.
  if (scheduledAt - now() > MAX_DELIVERY_EARLY_MS) return drop('early');
  // A stack deleted and created again under the same name has another ID.
  if (stackId !== environment.stackId) return drop('other-stack');
  // The rule and this function are updated by the same deploy, but not at the same instant.
  if (settingsRevision !== environment.settingsRevision) return drop('other-revision');

  const settings = await readSettings(settingsRevision);
  if (!settings) return drop('no-settings');
  const stored = await readStageState(stateStore);
  if (!stored) return drop('no-state');
  // A deploy is replacing this release, or went back to another one: this function is not the one in effect.
  if (stored.record.settingsRevision !== settingsRevision) return drop('not-active-release');
  const { generation, features: states } = stored.record;

  const checksEndAt = tickEndsAt - ALERT_RESERVE_MS;
  const enabled = checks.filter(({ feature }) => settings.features[feature]);
  const results: CheckResult[] = [];

  for (const [index, check] of enabled.entries()) {
    const startedAt = now();
    const remainingChecks = enabled.length - index;
    const budget = Math.max(MIN_CHECK_BUDGET_MS, Math.floor((checksEndAt - startedAt) / remainingChecks));
    const deadline = startedAt + budget;
    const timedOut = AbortSignal.timeout(budget);
    /** After its time is up, a check starts nothing and writes nothing, even if its code is still running. */
    const assertInTime = () => {
      if (timedOut.aborted) throw new Error(`The ${check.name} check used up its time.`);
    };
    const context: StageCheckContext = {
      time: new Date(scheduledAt),
      settings,
      featureSettings: settings.features[check.feature] as Record<string, unknown>,
      state: states[check.feature],
      signal: timedOut,
      deadline,
      clientConfig: {
        region: environment.region,
        maxAttempts: 2,
        requestHandler: { requestTimeout: Math.min(8000, budget), connectionTimeout: 2000 }
      },
      startRun: async (run) => {
        assertInTime();
        return startRun({ feature: check.feature, ...run, generation, signal: timedOut });
      },
      updateState: async (update) => {
        assertInTime();
        await updateFeatureState({
          store: stateStore,
          backupStore,
          feature: check.feature,
          expectedGeneration: generation,
          signal: timedOut,
          update: (current) => {
            const next = update(current);
            if (next && changesRecoveryState(current, next)) {
              throw new Error(
                `The ${check.name} check tried to change "operation" or "before". Only a run that holds the lease records those.`
              );
            }
            return next;
          }
        });
      },
      log: (message, details) => log({ check: check.name, message, ...details })
    };
    let outcome: CheckResult['outcome'] = 'ok';
    let error: string | undefined;
    try {
      // The race ends the wait when the time is up, even if the check ignores the signal.
      await Promise.race([
        check.run(context),
        new Promise<never>((_resolve, reject) => {
          timedOut.addEventListener('abort', () => reject(timedOut.reason), { once: true });
        })
      ]);
    } catch (caught) {
      outcome = timedOut.aborted ? 'timed-out' : 'failed';
      error = errorName(caught);
    }
    results.push({
      check: check.name,
      feature: check.feature,
      outcome,
      ms: now() - startedAt,
      ...(error && { error })
    });
  }

  // Read again: the checks, or a run that just ended, may have changed the state.
  const alerts: Extract<TickResult, { status: 'ran' }>['alerts'] = [];
  const alertsNotSent: { feature: StacktapeFeature; error: string }[] = [];
  const alertsEnd = AbortSignal.timeout(Math.max(1000, tickEndsAt - now()));
  const afterChecks = await readStageState(stateStore);
  const watched = new Set(
    [
      ...Object.keys(settings.features),
      ...Object.keys(afterChecks?.record.features ?? {}),
      ...Object.keys(afterChecks?.record.alerts ?? {})
    ].filter(isStacktapeFeature)
  );
  for (const feature of watched) {
    try {
      alertsEnd.throwIfAborted();
      const alert = afterChecks?.record.alerts?.[feature];
      // Only a feature that is on has a workflow whose runs can be listed.
      const runs = settings.features[feature]
        ? await listRuns(feature, {
            ...(alert?.reason === 'run-failed' ? { succeededAfterMs: Date.parse(alert.raisedAt) } : {}),
            signal: alertsEnd
          })
        : { failed: [], succeeded: false };
      const decision = decideAlert({
        state: afterChecks?.record.features[feature],
        alert,
        failedRuns: runs.failed,
        succeededSinceAlert: runs.succeeded,
        nowMs: now()
      });
      if (!decision) continue;
      const at = new Date(now()).toISOString();
      // Recorded only after the Console has the alert. If the write after it fails, the next tick reports the same
      // event ID again, which the Console ignores.
      await reportAlert?.(buildAlertReport({ feature, decision, settings, time: at }), { signal: alertsEnd });
      await updateStageState({
        store: stateStore,
        backupStore,
        expectedGeneration: afterChecks?.record.generation,
        signal: alertsEnd,
        update: (record) => {
          const { [feature]: _resolved, ...others } = record.alerts ?? {};
          return {
            ...record,
            alerts:
              decision.action === 'raise'
                ? { ...others, [feature]: { operationId: decision.operationId, raisedAt: at, reason: decision.reason } }
                : others
          };
        }
      });
      alerts.push({ feature, action: decision.action, delivered: Boolean(reportAlert) });
    } catch (caught) {
      alertsNotSent.push({ feature, error: errorName(caught) });
    }
  }

  log({ message: 'stage check ran', settingsRevision, time, generation, checks: results, alerts, alertsNotSent });
  return { status: 'ran', checks: results, alerts, alertsNotSent };
};
