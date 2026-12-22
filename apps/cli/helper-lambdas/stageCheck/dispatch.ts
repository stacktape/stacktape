import type { ReportAlarmEventParams } from '@stacktape/console-api/aws-identity';
import type { StackLockHolder } from '@domain-services/stack-operation-lock/lock';
import {
  type StageCheckEvent,
  type StacktapeFeature,
  isStacktapeFeature,
  STAGE_CHECK_INTERVAL_MINUTES
} from '../stage-runtime/contracts';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import type { RecordStore } from '../stage-runtime/record-store';
import {
  type FeatureState,
  type StageStateRecord,
  readStageState,
  StageStateFormatError,
  updateFeatureState,
  updateStageState,
  withStageTypeInEffect
} from '../stage-runtime/stage-state';
import {
  type FailedRun,
  type PauseCause,
  buildAlertReport,
  buildPauseReport,
  buildPauseWarningReport,
  decideAlert,
  decisionOfPendingAlert,
  pendingAlert
} from './failure-alerts';
import type { StageCheck, StageCheckContext, StartRunOutcome } from './types';

/**
 * One tick of the stage check: drops a delivery that is late, early or belongs to another release, does nothing while
 * a CLI operation works on the stack, then runs every check whose feature is on, each with its own share of the time
 * and its own error handling, and last reports failed or stuck operations. While the stage is paused (a CLI operation
 * left its lock, or another release is named), only the checks' paused forms run, and none can start a run.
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
/**
 * How long another release may be named in the state record than the one this function belongs to, with no CLI
 * operation at work, before someone is told. An update that was interrupted may still finish; CloudFormation rarely
 * takes longer than this.
 */
export const RELEASE_MISMATCH_ALERT_AFTER_MS = 30 * 60_000;

export type TickEnvironment = {
  stackId: string;
  settingsRevision: string;
  region: string;
};

/** The stack's lock as the check sees it. It only reads the lock: it never takes it. */
export type LeaseView = { holder: StackLockHolder; ended: boolean } | undefined;

export type TickDependencies = {
  readSettings: (revision: string) => Promise<StageSettingsRecord | undefined>;
  stateStore: RecordStore;
  /** The copy of the state record that every write is followed by. */
  backupStore?: RecordStore;
  /** Who holds the stack's lock now. `undefined` when it is free. */
  readLease: () => Promise<LeaseView>;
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
   * The runs of the feature's workflow that ended as failed or timed out in the last minutes, whenever they started.
   * Nothing for a feature without a workflow.
   */
  listFailedRuns: (feature: StacktapeFeature, options: { signal: AbortSignal }) => Promise<FailedRun[]>;
  /**
   * Reports an alert to the Stacktape Console and returns once the Console has it. Left out for a stack that is not
   * connected to the Console: the problem is then in the log and in the state record only.
   */
  reportAlert?: (alert: ReportAlarmEventParams, options: { signal: AbortSignal }) => Promise<void>;
  /**
   * Tells the Stacktape Console the stage's state record, or that it is missing or unreadable, so the Console shows the
   * stage's sleep, resizes and spend stops without reading the account itself. Returns 'unchanged' when the Console
   * already has the same state. Left out for a stack that is not connected to the Console.
   */
  reportState?: (
    state: { record: StageStateRecord | undefined; problem?: 'missing' | 'unreadable'; settings: StageSettingsRecord },
    options: { signal: AbortSignal }
  ) => Promise<'sent' | 'unchanged'>;
  /** When the function was invoked, by its own clock. The tick's time counts from here. */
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

type Reported = { feature: StacktapeFeature | 'stage'; action: 'raise' | 'resolve'; delivered: boolean };

/**
 * Why the stage is paused. `operation-abandoned`: a CLI operation stopped without finishing and left the stack's lock.
 * `not-active-release`: a deploy is replacing this function's release, or went back to another one.
 */
export type Paused = 'operation-abandoned' | 'not-active-release';

export type TickResult =
  | {
      status: 'dropped';
      reason:
        | 'stale'
        | 'early'
        | 'other-stack'
        | 'other-revision'
        | 'no-settings'
        | 'no-state'
        | 'operation-in-progress';
      /** What was reported although the tick ran no check: that the stage is paused, or that it no longer is. */
      alerts?: Reported[];
    }
  | {
      status: 'ran';
      /** Why nothing may act in the stage: only the checks' paused forms ran (`StageCheck.whilePaused`). */
      paused?: Paused;
      checks: CheckResult[];
      /** The runs the checks started. */
      runsStarted: { feature: StacktapeFeature; runId: string; outcome: StartRunOutcome }[];
      /** The alerts this tick reported. `delivered` is false for a stack without the Console. */
      alerts: Reported[];
      /** The alerts this tick could not report, with the error's name. They stay recorded, and the next tick tries again. */
      alertsNotSent: { feature: StacktapeFeature | 'stage'; error: string }[];
      /** Whether the Console got the state record: absent without the Console, an error name when it failed. */
      stateReport?: 'sent' | 'unchanged' | { error: string };
    };

/** Only the error's class: an AWS error message can quote a request. */
const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

/** What only a writer under the lease may write. */
const recoveryState = (state: FeatureState | undefined) =>
  JSON.stringify([state?.operation ?? null, state?.before ?? null]);

/** A lock that a CLI operation holds or left behind. A run's lease does not stop the checks. */
const cliHolder = (lease: LeaseView) => (lease && lease.holder.kind !== 'runtime' ? lease : undefined);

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
  const { readSettings, stateStore, backupStore, readLease, startRun, listFailedRuns, reportAlert, reportState } =
    dependencies;
  const { now = Date.now } = dependencies;
  const log = dependencies.log ?? ((entry) => console.log(JSON.stringify(entry)));
  // The function's own clock. The time in the event is used for one thing only: to drop a delivery that is late or
  // early. Nothing is decided by it, so whoever sends an event cannot choose what the checks see as "now".
  const startedAtMs = dependencies.startedAtMs ?? now();
  const tickEndsAt = startedAtMs + TICK_TIME_MS;
  const { stackId, settingsRevision, time } = event.stacktapeStageCheck;
  const drop = (reason: Extract<TickResult, { status: 'dropped' }>['reason'], alerts: Reported[] = []): TickResult => {
    log({ message: 'stage check dropped', reason, settingsRevision, time, ...(alerts.length && { alerts }) });
    return { status: 'dropped', reason, ...(alerts.length && { alerts }) };
  };

  const scheduledAt = Date.parse(time);
  if (Number.isNaN(scheduledAt) || now() - scheduledAt > MAX_DELIVERY_AGE_MS) return drop('stale');
  // EventBridge never delivers a tick before its time.
  if (scheduledAt - now() > MAX_DELIVERY_EARLY_MS) return drop('early');
  // A stack deleted and created again under the same name has another ID.
  if (stackId !== environment.stackId) return drop('other-stack');
  // The rule and this function are updated by the same deploy, but not at the same instant.
  if (settingsRevision !== environment.settingsRevision) return drop('other-revision');

  const settings = await readSettings(settingsRevision);
  if (!settings) return drop('no-settings');
  let stored: Awaited<ReturnType<typeof readStageState>>;
  try {
    stored = await readStageState(stateStore);
  } catch (error) {
    if (!(error instanceof StageStateFormatError)) throw error;
    await sendState({ reportState, state: { record: undefined, problem: 'unreadable', settings }, log });
    return drop('no-state', await reportLostRecord({ problem: 'unreadable', settings, reportAlert, startedAtMs, log }));
  }
  if (!stored) {
    await sendState({ reportState, state: { record: undefined, problem: 'missing', settings }, log });
    return drop('no-state', await reportLostRecord({ problem: 'missing', settings, reportAlert, startedAtMs, log }));
  }
  const { generation, features: states } = stored.record;
  // Every check sees the stage type in effect: a rollback restored these settings, and the stage may count as
  // production since (`StageStateRecord.production`).
  const settingsInEffect = withStageTypeInEffect(settings, stored.record);
  // A whole number: Node refuses a fraction as the delay of a signal.
  const alertsEnd = () => AbortSignal.timeout(Math.max(1000, Math.floor(tickEndsAt - now())));

  // A CLI operation at work reconciles the stage, and may be removing a feature. Nothing is started while it holds
  // the lock, and nothing is decided from a state it is in the middle of changing.
  const lease = cliHolder(await readLease());
  const operationAtWork = lease && !lease.ended;
  const releaseMismatch = stored.record.settingsRevision !== settingsRevision;
  // Any CLI operation takes over a lease that ended. These finish what was left half-done.
  const target = `--stage ${settings.stack.stage} --region ${settings.stack.region}`;
  const cause: (PauseCause & { alertAfterMs: number }) | undefined = lease?.ended
    ? {
        key: `lease:${lease.holder.tenureId ?? lease.holder.invocationId}`,
        message: `A ${lease.holder.operation} of this stage stopped without finishing${lease.holder.heldBy ? ` (run by ${lease.holder.heldBy})` : ''}.`,
        recovery:
          lease.holder.operation === 'database resize'
            ? `stacktape database resize --finish ${target}`
            : `stacktape deploy ${target}`,
        alertAfterMs: 0
      }
    : releaseMismatch && !operationAtWork
      ? {
          key: `release:${stored.record.settingsRevision ?? 'none'}`,
          message: 'The last deploy of this stage did not finish, and the stage runs the release from before it.',
          recovery: `stacktape deploy ${target}`,
          alertAfterMs: RELEASE_MISMATCH_ALERT_AFTER_MS
        }
      : undefined;
  const pauseAlerts: Reported[] = [];
  const pauseNotSent: { feature: 'stage'; error: string }[] = [];
  try {
    const reported = await trackPause({
      cause,
      record: stored.record,
      settings,
      stateStore,
      backupStore,
      reportAlert,
      now,
      signal: alertsEnd()
    });
    if (reported) pauseAlerts.push(reported);
  } catch (caught) {
    pauseNotSent.push({ feature: 'stage', error: errorName(caught) });
    log({ message: 'the pause of the stage could not be recorded or reported', error: errorName(caught) });
  }
  if (operationAtWork) return drop('operation-in-progress', pauseAlerts);
  // Paused: a CLI operation left its lock behind, or a deploy is replacing this release or went back to another one.
  // Nothing may act until someone ends the pause, so no run starts. The checks that need no run (spend alerts) go on in
  // their paused form, and say what the pause is about to cost.
  const paused: Paused | undefined = !cause ? undefined : lease?.ended ? 'operation-abandoned' : 'not-active-release';
  const checksEndAt = tickEndsAt - ALERT_RESERVE_MS;
  const enabled = checks.filter(({ feature, whilePaused }) => settings.features[feature] && (!paused || whilePaused));

  const results: CheckResult[] = [];
  const runsStarted: Extract<TickResult, { status: 'ran' }>['runsStarted'] = [];
  const pauseWarnings: { feature: StacktapeFeature; warning: string }[] = [];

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
    const context: Omit<StageCheckContext, 'startRun'> = {
      generation,
      time: new Date(startedAtMs),
      settings: settingsInEffect,
      featureSettings: settings.features[check.feature] as Record<string, unknown>,
      state: states[check.feature],
      signal: timedOut,
      deadline,
      clientConfig: {
        region: environment.region,
        maxAttempts: 2,
        requestHandler: { requestTimeout: Math.min(8000, budget), connectionTimeout: 2000 }
      },
      ...(reportAlert && { reportAlert: (alert: ReportAlarmEventParams) => reportAlert(alert, { signal: timedOut }) }),
      updateState: async (update) => {
        assertInTime();
        await updateFeatureState({
          store: stateStore,
          backupStore,
          feature: check.feature,
          expectedGeneration: generation,
          signal: timedOut,
          update: (current) => {
            // Taken before the check's code runs: a check that changes `before` in place and returns the same object
            // would otherwise look as if it had changed nothing.
            const protectedBefore = recoveryState(current);
            const next = update(current);
            if (next && recoveryState(next) !== protectedBefore) {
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
    const startRunOfCheck: StageCheckContext['startRun'] = async (run) => {
      assertInTime();
      // Looked at again right before the start: a deploy may have begun since the tick began, and it must not find
      // a run that was started behind its back when it removes the workflow.
      if (cliHolder(await readLease())) throw new Error('A deploy, rollback or delete of this stage has begun.');
      assertInTime();
      const outcome = await startRun({ feature: check.feature, ...run, generation, signal: timedOut });
      runsStarted.push({ feature: check.feature, runId: run.runId, outcome });
      return outcome;
    };
    // While paused, the context has no `startRun` at all: a check cannot start a run by mistake.
    const runCheck = async () => {
      if (!cause) return check.run({ ...context, startRun: startRunOfCheck });
      const warning = await check.whilePaused?.({
        ...context,
        pause: { message: cause.message, ...(cause.recovery && { recovery: cause.recovery }) }
      });
      if (warning) pauseWarnings.push({ feature: check.feature, warning });
    };
    let outcome: CheckResult['outcome'] = 'ok';
    let error: string | undefined;
    try {
      // The race ends the wait when the time is up, even if the check ignores the signal.
      await Promise.race([
        runCheck(),
        new Promise<never>((_resolve, reject) => {
          // The reason is the DOMException `TimeoutError` of `AbortSignal.timeout`, which is an Error.
          const timeUp = () =>
            reject(
              timedOut.reason instanceof Error
                ? timedOut.reason
                : new Error(`The ${check.name} check used up its time.`)
            );
          timedOut.addEventListener('abort', timeUp, { once: true });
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

  const alerts: Reported[] = [...pauseAlerts];
  const alertsNotSent: Extract<TickResult, { status: 'ran' }>['alertsNotSent'] = [...pauseNotSent];
  const signal = alertsEnd();
  if (cause && pauseWarnings.length) {
    try {
      alerts.push(
        ...(await reportPauseWarnings({
          cause,
          warnings: pauseWarnings,
          settings,
          stateStore,
          backupStore,
          reportAlert,
          now,
          signal
        }))
      );
    } catch (caught) {
      alertsNotSent.push({ feature: 'stage', error: errorName(caught) });
      log({ message: 'what the pause costs could not be reported', error: errorName(caught) });
    }
  }
  // Read again: the checks, or a run that just ended, may have changed the state.
  const afterChecks = await readStageState(stateStore);
  const watched = new Set(
    [
      ...Object.keys(settings.features),
      ...Object.keys(afterChecks?.record.features ?? {}),
      ...Object.keys(afterChecks?.record.alerts ?? {})
    ].filter(isStacktapeFeature)
  );
  const writeAlerts = (update: (alerts: NonNullable<StageStateRecord['alerts']>) => StageStateRecord['alerts']) =>
    updateStageState({
      store: stateStore,
      backupStore,
      expectedGeneration: afterChecks?.record.generation,
      signal,
      update: (record) => ({ ...record, alerts: update(record.alerts ?? {}) })
    });
  for (const feature of watched) {
    try {
      signal.throwIfAborted();
      let alert = afterChecks?.record.alerts?.[feature];
      const at = new Date(now()).toISOString();
      if (!alert) {
        // Only a feature that is on has a workflow whose runs can be listed.
        const failedRuns = settings.features[feature] ? await listFailedRuns(feature, { signal }) : [];
        const decision = decideAlert({ state: afterChecks?.record.features[feature], alert, failedRuns, nowMs: now() });
        if (decision?.action !== 'raise') continue;
        // Recorded before it is sent: if the Console cannot be reached now, the problem is not forgotten when the
        // failed run is no longer among the recent ones. Every tick tries again until the Console has it.
        alert = pendingAlert(decision, at);
        const recorded = alert;
        await writeAlerts((current) => ({ ...current, [feature]: recorded }));
      }
      if (alert.reported === false) {
        const pending = alert;
        await reportAlert?.(
          buildAlertReport({ feature, decision: decisionOfPendingAlert(pending), settings, time: pending.raisedAt }),
          { signal }
        );
        await writeAlerts((current) =>
          current[feature] ? { ...current, [feature]: { ...pending, reported: true } } : current
        );
        alerts.push({ feature, action: 'raise', delivered: Boolean(reportAlert) });
        continue;
      }
      const failedRuns = settings.features[feature] ? await listFailedRuns(feature, { signal }) : [];
      const decision = decideAlert({ state: afterChecks?.record.features[feature], alert, failedRuns, nowMs: now() });
      if (decision?.action !== 'resolve') continue;
      // Removed only after the Console has the message. If that fails, the next tick sends the same event ID again.
      await reportAlert?.(buildAlertReport({ feature, decision, settings, time: at }), { signal });
      await writeAlerts(({ [feature]: _resolved, ...others }) => others);
      alerts.push({ feature, action: 'resolve', delivered: Boolean(reportAlert) });
    } catch (caught) {
      alertsNotSent.push({ feature, error: errorName(caught) });
    }
  }

  // Last, with the record as it was read after the checks: the Console gets what they just wrote. The alerts above
  // change only the record's alert bookkeeping, which is not reported.
  const stateReport = await sendState({
    reportState,
    state: { record: afterChecks?.record, ...(!afterChecks && { problem: 'missing' as const }), settings },
    log,
    signal: alertsEnd()
  });

  log({
    message: 'stage check ran',
    settingsRevision,
    time,
    generation,
    ...(paused && { paused }),
    checks: results,
    runsStarted,
    alerts,
    alertsNotSent,
    ...(stateReport && { stateReport })
  });
  return {
    status: 'ran',
    ...(paused && { paused }),
    checks: results,
    runsStarted,
    alerts,
    alertsNotSent,
    ...(stateReport && { stateReport })
  };
};

/**
 * Sends the state to the Console. A failure is logged and never fails the tick: the next tick sends it again, and the
 * Console shows a stage it has not heard from for hours as silent.
 */
const sendState = async ({
  reportState,
  state,
  log,
  signal = AbortSignal.timeout(10_000)
}: {
  reportState: TickDependencies['reportState'];
  state: Parameters<NonNullable<TickDependencies['reportState']>>[0];
  log: (entry: Record<string, unknown>) => void;
  signal?: AbortSignal;
}): Promise<'sent' | 'unchanged' | { error: string } | undefined> => {
  if (!reportState) return undefined;
  try {
    return await reportState(state, { signal });
  } catch (caught) {
    log({ message: 'the state could not be reported to the Console', error: errorName(caught) });
    return { error: errorName(caught) };
  }
};

/**
 * Reports what the pause is about to cost, as the paused checks said it (`StageCheck.whilePaused`): once per pause and
 * feature, with the command that ends it. A report that fails is tried again on the next tick, with a fresh answer.
 */
const reportPauseWarnings = async ({
  cause,
  warnings,
  settings,
  stateStore,
  backupStore,
  reportAlert,
  now,
  signal
}: {
  cause: PauseCause & { alertAfterMs: number };
  warnings: { feature: StacktapeFeature; warning: string }[];
  settings: StageSettingsRecord;
  stateStore: RecordStore;
  backupStore: RecordStore | undefined;
  reportAlert: TickDependencies['reportAlert'];
  now: () => number;
  signal: AbortSignal;
}): Promise<Reported[]> => {
  const reported: Reported[] = [];
  for (const { feature, warning } of warnings) {
    const record = (await readStageState(stateStore))?.record;
    // Recorded by `trackPause` first; without it there is nothing to remember the warning in.
    if (record?.paused?.key !== cause.key) break;
    // A pause that may still end by itself (a deploy between two steps) is not worth a warning yet.
    if (now() - Date.parse(record.paused.since) < cause.alertAfterMs) break;
    if (record.paused.warnings?.[feature]) continue;
    const at = new Date(now()).toISOString();
    await reportAlert?.(buildPauseWarningReport({ cause, feature, warning, raised: true, settings, time: at }), {
      signal
    });
    await updateStageState({
      store: stateStore,
      backupStore,
      expectedGeneration: record.generation,
      signal,
      update: (current) =>
        current.paused?.key === cause.key
          ? {
              ...current,
              paused: { ...current.paused, warnings: { ...current.paused.warnings, [feature]: { raisedAt: at } } }
            }
          : undefined
    });
    reported.push({ feature, action: 'raise', delivered: Boolean(reportAlert) });
  }
  return reported;
};

const HOUR_MS = 3_600_000;

/**
 * A stage whose state record is missing or unreadable: no feature acts in it, and a stage that sleeps stays asleep.
 * There is no record to remember an alert in, so it is sent on the first tick of every hour, always as the same event:
 * the Console keeps one alert for it. It is cleared by the next deploy, which restores the record or stops with how to
 * go on.
 */
const reportLostRecord = async ({
  problem,
  settings,
  reportAlert,
  startedAtMs,
  log
}: {
  problem: 'missing' | 'unreadable';
  settings: StageSettingsRecord;
  reportAlert: TickDependencies['reportAlert'];
  startedAtMs: number;
  log: (entry: Record<string, unknown>) => void;
}): Promise<Reported[]> => {
  if (!reportAlert || startedAtMs % HOUR_MS >= STAGE_CHECK_INTERVAL_MINUTES * 60_000) return [];
  try {
    await reportAlert(
      buildPauseReport({
        cause: {
          key: 'state-record-lost',
          message: `The record of what Stacktape changed in this stage (the state record in the deployment bucket) is ${problem}. A stage that sleeps stays asleep. Deploy the stage: the deploy restores the record from its copy, or says how to go on.`
        },
        raised: true,
        settings,
        time: new Date(startedAtMs).toISOString()
      }),
      { signal: AbortSignal.timeout(10_000) }
    );
    return [{ feature: 'stage', action: 'raise', delivered: true }];
  } catch (caught) {
    log({ message: 'the lost state record could not be reported', error: errorName(caught) });
    return [];
  }
};

/**
 * Keeps track of a stage in which nothing acts, and tells someone once.
 *
 * The record says since when (`paused`). The alert goes out when the cause has lasted long enough, is recorded before
 * it is sent, and is sent again on every tick until the Console has it. When the cause is gone, a message says so and
 * the record is cleared. Returns what was reported in this tick.
 */
const trackPause = async ({
  cause,
  record,
  settings,
  stateStore,
  backupStore,
  reportAlert,
  now,
  signal
}: {
  cause: (PauseCause & { alertAfterMs: number }) | undefined;
  record: StageStateRecord;
  settings: StageSettingsRecord;
  stateStore: RecordStore;
  backupStore: RecordStore | undefined;
  reportAlert: TickDependencies['reportAlert'];
  now: () => number;
  signal: AbortSignal;
}): Promise<Reported | undefined> => {
  const write = (paused: StageStateRecord['paused']) =>
    updateStageState({
      store: stateStore,
      backupStore,
      expectedGeneration: record.generation,
      signal,
      update: ({ paused: _previous, ...current }) => ({ ...current, ...(paused && { paused }) })
    });
  const at = new Date(now()).toISOString();
  let paused = record.paused;
  if (!cause) {
    if (!paused) return undefined;
    // The cause is gone. Whoever was told that the stage is paused is told that it no longer is.
    if (paused.alert?.reported) {
      await reportAlert?.(
        buildPauseReport({ cause: { key: paused.key, message: '' }, raised: false, settings, time: at }),
        { signal }
      );
    }
    for (const feature of Object.keys(paused.warnings ?? {}).filter(isStacktapeFeature)) {
      await reportAlert?.(
        buildPauseWarningReport({
          cause: { key: paused.key, message: '' },
          feature,
          warning: '',
          raised: false,
          settings,
          time: at
        }),
        { signal }
      );
    }
    await write(undefined);
    return paused.alert?.reported
      ? { feature: 'stage', action: 'resolve', delivered: Boolean(reportAlert) }
      : undefined;
  }
  if (paused?.key !== cause.key) {
    paused = { key: cause.key, since: at };
    await write(paused);
  }
  if (paused.alert?.reported || now() - Date.parse(paused.since) < cause.alertAfterMs) return undefined;
  if (!paused.alert) {
    paused = { ...paused, alert: { raisedAt: at, reported: false } };
    await write(paused);
  }
  await reportAlert?.(buildPauseReport({ cause, raised: true, settings, time: paused.alert!.raisedAt }), { signal });
  await write({ ...paused, alert: { raisedAt: paused.alert!.raisedAt, reported: true } });
  return { feature: 'stage', action: 'raise', delivered: Boolean(reportAlert) };
};
