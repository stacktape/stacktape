import type { AlarmNotificationEventRuleInput } from '@domain-services/config-manager/resolved-types/alarms';
import type { StacktapeFeature } from '../stage-runtime/contracts';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import type { FeatureState, StageAlert } from '../stage-runtime/stage-state';

/**
 * Makes a failed or stuck internal operation visible. Internal workflows get no user alarms, so the stage check looks
 * at each feature's state after the checks ran and reports a problem once, through the stack's service function: the
 * same path every alarm notification takes (Console history, incident, the Console's channels).
 */

/** What people see as the name of the feature. */
const FEATURE_TITLES: Record<StacktapeFeature, string> = {
  example: 'Stacktape example feature',
  'stage-power': 'Stage sleep and wake',
  'database-resize': 'Database resize',
  'spend-stop': 'Spend protection'
};

export type AlertDecision =
  | { action: 'raise'; operationId: string; kind: string; reason: 'failed' | 'stuck'; message: string }
  | { action: 'resolve'; operationId: string };

/** A run of a feature's workflow that ended as failed or timed out a short while ago. */
export type FailedRun = { runId: string; status: string };

/**
 * `raise` when a feature has a problem and no alert is out for it yet. `resolve` when an alert is out and the problem
 * is gone. Otherwise nothing.
 *
 * A problem is a failure in the feature's state, an operation past its `dueBy`, or a workflow run that failed without
 * getting as far as the state record (a run that cannot even start its code leaves nothing there).
 *
 * One alert covers the whole time a feature has a problem. A check that retries every five minutes and fails every
 * time gives one alert, not one per attempt.
 */
export const decideAlert = ({
  state,
  alert,
  failedRuns = [],
  nowMs
}: {
  state: FeatureState | undefined;
  alert: StageAlert | undefined;
  failedRuns?: FailedRun[];
  nowMs: number;
}): AlertDecision | undefined => {
  const { operation, failure } = state ?? {};
  const stuck = operation && Date.parse(operation.dueBy) < nowMs ? operation : undefined;
  const [failedRun] = failedRuns;
  if (!failure && !stuck && !failedRun) return alert && { action: 'resolve', operationId: alert.operationId };
  if (alert) return undefined;
  if (failure) {
    return {
      action: 'raise',
      operationId: failure.operationId,
      kind: failure.kind,
      reason: 'failed',
      message: failure.message
    };
  }
  if (stuck) {
    return {
      action: 'raise',
      operationId: stuck.id,
      kind: stuck.kind,
      reason: 'stuck',
      message: `It started at ${stuck.startedAt} and should have finished by ${stuck.dueBy}.`
    };
  }
  return {
    action: 'raise',
    operationId: failedRun!.runId,
    kind: 'run',
    reason: 'failed',
    message: `A run of its workflow ended as ${failedRun!.status === 'TIMED_OUT' ? 'timed out' : 'failed'} before it recorded what it was doing.`
  };
};

/**
 * The event the service function's alarm handler takes. The source event ID is the alert's identity: the Console and
 * the handler's delivery records both ignore a second event with the same ID, so a repeated tick sends nothing twice.
 */
export const buildAlertEvent = ({
  feature,
  decision,
  settings,
  time
}: {
  feature: StacktapeFeature;
  decision: AlertDecision;
  settings: StageSettingsRecord;
  time: string;
}): AlarmNotificationEventRuleInput => {
  const raised = decision.action === 'raise';
  const title = FEATURE_TITLES[feature];
  const description = raised
    ? `${title}: the "${decision.kind}" operation ${decision.reason === 'stuck' ? 'did not finish in time' : 'failed'}. ${decision.message} Stacktape tries again on its next check.`
    : `${title}: the operation that had a problem has now finished.`;
  return {
    sourceEventId: `stacktape-${feature}-${decision.operationId}-${raised ? 'alarm' : 'ok'}`,
    description,
    time,
    stateValue: raised ? 'ALARM' : 'OK',
    previousStateValue: raised ? 'OK' : 'ALARM',
    alarmAwsResourceName: `${settings.stack.name}-stacktape-${feature}`,
    stackName: settings.stack.name,
    alarmConfig: {
      // What people read as the alarm's name.
      name: title,
      description,
      // Not a CloudWatch alarm, so none of the config's trigger types fits. The handler prints an unknown type as words.
      trigger: { type: 'stacktape-operation-failed', properties: {} },
      notificationChannels: settings.alertChannels
    } as unknown as AlarmNotificationEventRuleInput['alarmConfig'],
    affectedResource: { displayName: title, link: '' },
    comparisonOperator: undefined as unknown as AlarmNotificationEventRuleInput['comparisonOperator'],
    measuringUnit: '',
    alarmLink: '',
    statFunction: ''
  };
};
