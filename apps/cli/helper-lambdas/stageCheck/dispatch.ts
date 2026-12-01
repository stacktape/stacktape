import {
  type StageCheckEvent,
  type StacktapeFeature,
  isStacktapeFeature,
  STAGE_CHECK_INTERVAL_MINUTES
} from '../stage-runtime/contracts';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import type { RecordStore } from '../stage-runtime/record-store';
import { readStageState, updateFeatureState, updateStageState } from '../stage-runtime/stage-state';
import type { AlarmNotificationEventRuleInput } from '@domain-services/config-manager/resolved-types/alarms';
import { type FailedRun, buildAlertEvent, decideAlert } from './failure-alerts';
import type { StageCheck, StageCheckContext, StartRunOutcome } from './types';

/**
 * One tick of the stage check: drops a delivery that is late or belongs to another release, then runs every check
 * whose feature is on, each with its own share of the time and its own error handling, and last reports failed or
 * stuck operations.
 */

/** The time all checks of a tick share. The function's timeout is longer, so the tick ends by itself. */
export const TICK_BUDGET_MS = 40_000;
/** A check always gets at least this, so a slow check before it cannot starve it completely. */
const MIN_CHECK_BUDGET_MS = 3000;
/**
 * A delivery this old is dropped. EventBridge retries a failed delivery for up to 24 hours, and the next tick has
 * run long before then. Shorter than the interval, so a late tick and the next one never both act.
 */
export const MAX_DELIVERY_AGE_MS = (STAGE_CHECK_INTERVAL_MINUTES - 1) * 60_000;

export type TickEnvironment = {
  stackId: string;
  settingsRevision: string;
  region: string;
};

export type TickDependencies = {
  readSettings: (revision: string) => Promise<StageSettingsRecord | undefined>;
  stateStore: RecordStore;
  /** Starts a run of the feature's workflow. Throws when the feature has no deployed workflow. */
  startRun: (run: {
    feature: StacktapeFeature;
    runId: string;
    action: string;
    subjectId?: string;
  }) => Promise<StartRunOutcome>;
  /** The runs of the feature's workflow that ended as failed or timed out in the last minutes. Empty without a workflow. */
  listFailedRuns: (feature: StacktapeFeature) => Promise<FailedRun[]>;
  /** Hands an alarm event to the stack's service function. */
  sendAlert: (event: AlarmNotificationEventRuleInput) => Promise<void>;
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
  | { status: 'dropped'; reason: 'stale' | 'other-stack' | 'other-revision' | 'no-settings' | 'no-state' }
  | {
      status: 'ran';
      checks: CheckResult[];
      /** The alerts this tick sent. */
      alerts: { feature: StacktapeFeature; action: 'raise' | 'resolve' }[];
      /** The alerts this tick could not send, with the error's name. The next tick tries again. */
      alertsNotSent: { feature: StacktapeFeature; error: string }[];
    };

/** Only the error's class: an AWS error message can quote a request. */
const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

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
  const { readSettings, stateStore, startRun, listFailedRuns, sendAlert, now = Date.now } = dependencies;
  const log = dependencies.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const { stackId, settingsRevision, time } = event.stacktapeStageCheck;
  const drop = (reason: Extract<TickResult, { status: 'dropped' }>['reason']): TickResult => {
    log({ message: 'stage check dropped', reason, settingsRevision, time });
    return { status: 'dropped', reason };
  };

  const scheduledAt = Date.parse(time);
  if (Number.isNaN(scheduledAt) || now() - scheduledAt > MAX_DELIVERY_AGE_MS) return drop('stale');
  // A stack deleted and created again under the same name has another ID.
  if (stackId !== environment.stackId) return drop('other-stack');
  // The rule and this function are updated by the same deploy, but not at the same instant.
  if (settingsRevision !== environment.settingsRevision) return drop('other-revision');

  const settings = await readSettings(settingsRevision);
  if (!settings) return drop('no-settings');
  const stored = await readStageState(stateStore);
  if (!stored) return drop('no-state');
  const { generation, features: states } = stored.record;

  const tickEndsAt = now() + TICK_BUDGET_MS;
  const enabled = checks.filter(({ feature }) => settings.features[feature]);
  const results: CheckResult[] = [];

  for (const [index, check] of enabled.entries()) {
    const startedAt = now();
    const remainingChecks = enabled.length - index;
    const budget = Math.max(MIN_CHECK_BUDGET_MS, Math.floor((tickEndsAt - startedAt) / remainingChecks));
    const deadline = startedAt + budget;
    const timedOut = AbortSignal.timeout(budget);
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
      startRun: (run) => startRun({ feature: check.feature, ...run }),
      updateState: async (update) => {
        await updateFeatureState({ store: stateStore, feature: check.feature, update, expectedGeneration: generation });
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
  const alerts: { feature: StacktapeFeature; action: 'raise' | 'resolve' }[] = [];
  const alertsNotSent: { feature: StacktapeFeature; error: string }[] = [];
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
      // Only a feature that is on has a workflow whose runs can be listed.
      const failedRuns = settings.features[feature] ? await listFailedRuns(feature) : [];
      const decision = decideAlert({
        state: afterChecks?.record.features[feature],
        alert: afterChecks?.record.alerts?.[feature],
        failedRuns,
        nowMs: now()
      });
      if (!decision) continue;
      const at = new Date(now()).toISOString();
      await sendAlert(buildAlertEvent({ feature, decision, settings, time: at }));
      // After the send: if this write fails, the next tick sends the same event ID again, which is ignored.
      await updateStageState({
        store: stateStore,
        expectedGeneration: afterChecks?.record.generation,
        update: (record) => {
          const { [feature]: _resolved, ...others } = record.alerts ?? {};
          return {
            ...record,
            alerts:
              decision.action === 'raise'
                ? { ...others, [feature]: { operationId: decision.operationId, raisedAt: at } }
                : others
          };
        }
      });
      alerts.push({ feature, action: decision.action });
    } catch (caught) {
      alertsNotSent.push({ feature, error: errorName(caught) });
    }
  }

  log({ message: 'stage check ran', settingsRevision, time, generation, checks: results, alerts, alertsNotSent });
  return { status: 'ran', checks: results, alerts, alertsNotSent };
};
