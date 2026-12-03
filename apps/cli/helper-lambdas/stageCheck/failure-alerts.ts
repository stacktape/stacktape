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
  'database-resize': 'Automatic database resizing',
  'spend-stop': 'Spend protection'
};
/** For a problem that is not one feature's: nothing acts in the stage at all. */
const STAGE_TITLE = 'Stacktape automatic actions';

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
 * finished operation or a deploy that cleaned up does. For a failed run, an operation that finished after the alert
 * (`finishedAt` in the state). That a failed run is no longer among the recent ones is not evidence: it only got
 * older. Neither is a run that ended without an error: a run that backed off, or was told to stop, ends that way too.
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
  const { operation, failure, finishedAt } = state ?? {};
  const stuck = operation && Date.parse(operation.dueBy) < nowMs ? operation : undefined;
  const [failedRun] = failedRuns;
  if (alert) {
    if (failure || stuck || failedRun) return undefined;
    const finishedSince = finishedAt !== undefined && Date.parse(finishedAt) > Date.parse(alert.raisedAt);
    if (alert.reason === 'run-failed' && !finishedSince) return undefined;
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

/** The alert as the state record keeps it until the Console has it, with what is needed to send it again. */
export const pendingAlert = (decision: Extract<AlertDecision, { action: 'raise' }>, raisedAt: string): StageAlert => ({
  operationId: decision.operationId,
  raisedAt,
  reason: decision.reason,
  reported: false,
  kind: decision.kind,
  message: decision.message
});

/** The decision an alert was recorded for, to send it again on a later tick. */
export const decisionOfPendingAlert = (alert: StageAlert): Extract<AlertDecision, { action: 'raise' }> => ({
  action: 'raise',
  operationId: alert.operationId,
  kind: alert.kind ?? 'run',
  reason: alert.reason === 'stuck' || alert.reason === 'run-failed' ? alert.reason : 'failed',
  message: alert.message ?? ''
});

const report = ({
  settings,
  title,
  eventId,
  alarmArn,
  raised,
  description,
  time
}: {
  settings: StageSettingsRecord;
  title: string;
  /** The alert's identity without its last part, which says whether the problem began or ended. */
  eventId: string;
  /** Stands where a CloudWatch alarm's ARN would: unique per stack. */
  alarmArn: string;
  raised: boolean;
  description: string;
  time: string;
}): ReportAlarmEventParams => {
  const { name: stackName, projectName, stage, region } = settings.stack;
  return {
    sourceEventId: `stacktape:${region}:${stackName}:${eventId}:${raised ? 'alarm' : 'ok'}`,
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
      alarmArn,
      stackName,
      affectedResource: { displayName: title, link: '' },
      measuringUnit: '',
      statFunction: '',
      alarmLink: ''
    }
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
  const description = raised
    ? decision.reason === 'run-failed'
      ? `${title}: ${decision.message}`
      : `${title}: the "${decision.kind}" operation ${decision.reason === 'stuck' ? 'did not finish in time' : 'failed'}. ${decision.message}`
    : `${title}: the problem reported earlier is gone.`;
  return report({
    settings,
    title,
    eventId: `${feature}:${decision.operationId}`,
    alarmArn: `${settings.stack.name}-stacktape-${feature}`,
    raised,
    description,
    time
  });
};

/** What stops every run in the stage. `key` names the one occurrence, so it is reported once. */
export type PauseCause = {
  key: string;
  message: string;
  /** The command that ends the pause: it takes the stack's lease, finishes or recovers, and gives it back. */
  recovery?: string;
};

/**
 * The report for a stage in which nothing acts until someone runs a deploy, rollback or delete. Stacktape repairs
 * nothing by itself here: what a killed deploy left half-done is for the next deploy to finish. Spend protection still
 * reads and alerts meanwhile; it only stops nothing.
 */
export const buildPauseReport = ({
  cause,
  raised,
  settings,
  time
}: {
  cause: PauseCause;
  raised: boolean;
  settings: StageSettingsRecord;
  time: string;
}): ReportAlarmEventParams =>
  report({
    settings,
    title: STAGE_TITLE,
    eventId: `paused:${cause.key}`,
    alarmArn: `${settings.stack.name}-stacktape-paused`,
    raised,
    description: raised
      ? `Sleep, database resizing and spend protection's stops are paused in this stage. ${cause.message} They start again after the next deploy, rollback or delete of the stage.${settings.features['spend-stop'] ? ' Spend alerts still go out meanwhile.' : ''}`
      : 'Sleep, database resizing and spend protection run again in this stage.',
    time
  });

/**
 * A feature's warning while the stage is paused (`StageCheck.whilePaused`): what the pause is about to cost, and the
 * command that ends it. Its own alert, beside the one that says the stage is paused, so that it is not lost in it.
 */
export const buildPauseWarningReport = ({
  cause,
  feature,
  warning,
  raised,
  settings,
  time
}: {
  cause: PauseCause;
  feature: StacktapeFeature;
  warning: string;
  raised: boolean;
  settings: StageSettingsRecord;
  time: string;
}): ReportAlarmEventParams =>
  report({
    settings,
    title: FEATURE_TITLES[feature],
    eventId: `paused:${cause.key}:${feature}`,
    alarmArn: `${settings.stack.name}-stacktape-${feature}-paused`,
    raised,
    description: raised
      ? `${cause.message} ${warning}${cause.recovery ? ` Run \`${cause.recovery}\` to end the pause.` : ''}`
      : 'The pause in this stage has ended.',
    time
  });
