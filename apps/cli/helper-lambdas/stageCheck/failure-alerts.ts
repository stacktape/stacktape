import type { ReportAlarmEventParams } from '@stacktape/console-api/aws-identity';
import type { StacktapeFeature } from '../stage-runtime/contracts';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import type { FeatureState, StageAlert } from '../stage-runtime/stage-state';

/**
 * Makes a failed or stuck internal operation visible. Internal workflows get no user alarms, so the stage check looks
 * at each feature's state after the checks ran and reports a problem once, to the Stacktape Console: the Console's
 * history, an incident, and the Console channels of the organization's alarms.
 *
 * The check reports to the Console itself, with its own AWS identity. It does not go through the stack's service
 * function: that function does many privileged things and decides which from the event it gets, so being allowed to
 * invoke it would let the check do all of them.
 */

/** What people see as the name of the feature. */
const FEATURE_TITLES: Record<StacktapeFeature, string> = {
  example: 'Stacktape example feature',
  'stage-power': 'Stage sleep and wake',
  'database-resize': 'Database resize',
  'spend-stop': 'Spend protection'
};

/** `failed` and `stuck` come from the feature's state. `run-failed` is a run that ended before it recorded anything. */
export type AlertReason = 'failed' | 'stuck' | 'run-failed';

export type AlertDecision =
  | { action: 'raise'; operationId: string; kind: string; reason: AlertReason; message: string }
  | { action: 'resolve'; operationId: string };

/** A run of a feature's workflow that ended as failed or timed out a short while ago. */
export type FailedRun = { runId: string; status: string };

/**
 * `raise` when a feature has a problem and no alert is out for it yet. `resolve` when an alert is out and there is
 * evidence that the problem is gone. Otherwise nothing.
 *
 * A problem is a failure in the feature's state, an operation past its `dueBy`, or a workflow run that failed without
 * getting as far as the state record (a run that cannot even start its code leaves nothing there).
 *
 * One alert covers the whole time a feature has a problem. A check that retries every five minutes and fails every
 * time gives one alert, not one per attempt.
 *
 * Evidence that the problem is gone: for a failure or a stuck operation, the state no longer shows it, which only a
 * finished operation or a deploy that cleaned up does. For a failed run, a later run that succeeded. That a failed run
 * is no longer among the recent ones is not evidence: it only got older.
 */
export const decideAlert = ({
  state,
  alert,
  failedRuns = [],
  succeededSinceAlert = false,
  nowMs
}: {
  state: FeatureState | undefined;
  alert: StageAlert | undefined;
  failedRuns?: FailedRun[];
  /** A run of the workflow that started after the alert was raised has succeeded. */
  succeededSinceAlert?: boolean;
  nowMs: number;
}): AlertDecision | undefined => {
  const { operation, failure } = state ?? {};
  const stuck = operation && Date.parse(operation.dueBy) < nowMs ? operation : undefined;
  const [failedRun] = failedRuns;
  if (alert) {
    if (failure || stuck || failedRun) return undefined;
    if (alert.reason === 'run-failed' && !succeededSinceAlert) return undefined;
    return { action: 'resolve', operationId: alert.operationId };
  }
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
  if (!failedRun) return undefined;
  return {
    action: 'raise',
    operationId: failedRun.runId,
    kind: 'run',
    reason: 'run-failed',
    message: `A run of its workflow ended as ${failedRun.status === 'TIMED_OUT' ? 'timed out' : 'failed'} before it recorded what it was doing.`
  };
};

/**
 * What the Console gets (`reportAlarmEvent`). The source event ID is the alert's identity: the Console ignores a second
 * event with the same ID, so a repeated tick reports nothing twice. It names the stack and its region, because the
 * Console keeps one history per AWS account and two stages can have an operation or a run of the same name.
 */
export const buildAlertReport = ({
  feature,
  decision,
  settings,
  time
}: {
  feature: StacktapeFeature;
  decision: AlertDecision;
  settings: StageSettingsRecord;
  time: string;
}): ReportAlarmEventParams => {
  const raised = decision.action === 'raise';
  const title = FEATURE_TITLES[feature];
  const { name: stackName, projectName, stage, region } = settings.stack;
  const description = raised
    ? decision.reason === 'run-failed'
      ? `${title}: ${decision.message}`
      : `${title}: the "${decision.kind}" operation ${decision.reason === 'stuck' ? 'did not finish in time' : 'failed'}. ${decision.message}`
    : `${title}: the problem reported earlier is gone.`;
  return {
    sourceEventId: `stacktape:${region}:${stackName}:${feature}:${decision.operationId}:${raised ? 'alarm' : 'ok'}`,
    type: raised ? 'ALARM_TRIGGERED' : 'ALARM_RESOLVED',
    // What people read as the alarm's name, as for an alarm of the config. The Console keys an alarm by its project,
    // stage and region as well, so the same name in another stage is another alarm.
    alarmName: title,
    sourceConfigName: title,
    // Not a CloudWatch alarm, so none of the config's trigger types fits.
    triggerType: 'stacktape-operation-failed',
    project: projectName,
    stage,
    region,
    title: raised ? `Alarm "${title}" triggered` : `Alarm "${title}" resolved`,
    channels: settings.alertChannels.map((channel) =>
      channel.type === 'console-channel'
        ? { name: channel.properties.channelName, type: 'console-channel' as const, properties: {} }
        : {
            name: `#${String(channel.properties.channel ?? '').replace(/^#/u, '')}`,
            type: 'slack_app' as const,
            properties: channel.properties
          }
    ),
    details: {
      description,
      time,
      state: raised ? 'ALARM' : 'OK',
      alarmArn: `${stackName}-stacktape-${feature}`,
      stackName,
      affectedResource: { displayName: title, link: '' },
      measuringUnit: '',
      statFunction: '',
      alarmLink: ''
    }
  };
};
