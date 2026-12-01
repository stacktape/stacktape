import { describe, expect, test } from 'bun:test';
import { reportAlarmEventInputSchema } from '@stacktape/console-api/aws-identity';
import { getConsoleChannelReferences } from '../stacktapeServiceLambda/alarm-notifications';
import {
  getAlarmDetails,
  getAlarmTitle,
  shouldNotify
} from '../stacktapeServiceLambda/alarm-notifications/inline-channels';
import { getCauseString } from '../stacktapeServiceLambda/alarm-notifications/utils';
import { buildStageSettingsRecord } from '../stage-runtime/stage-settings';
import { buildAlertEvent } from './failure-alerts';

/**
 * The stage check hands its alert to the stack's service function, which delivers every alarm notification. That
 * function is already deployed in customers' stacks and is not changed for this, so the alert must be an event its
 * handler takes as it is. These tests run the handler's own functions on the event.
 */

const settings = buildStageSettingsRecord({
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
  alertChannels: [
    { type: 'console-channel', properties: { channelName: 'ops' } },
    { type: 'slack-app', properties: { connectionId: 'c-1', channelId: 'C123', channel: 'alerts' } }
  ],
  features: { 'stage-power': {} }
});

const raised = buildAlertEvent({
  feature: 'stage-power',
  decision: {
    action: 'raise',
    operationId: 'op-7',
    kind: 'wake',
    reason: 'failed',
    message: 'The database did not start within 10 minutes.'
  },
  settings,
  time: '2026-12-01T10:05:00.000Z'
});
const resolved = buildAlertEvent({
  feature: 'stage-power',
  decision: { action: 'resolve', operationId: 'op-7' },
  settings,
  time: '2026-12-01T10:20:00.000Z'
});

/** What the service function sends the Console for an alarm event (`reportToConsoleApi`). */
const consoleReport = (event: typeof raised) => {
  const { alarmName, triggerType, ...details } = getAlarmDetails(event);
  return {
    sourceEventId: event.sourceEventId,
    type: event.stateValue === 'OK' ? 'ALARM_RESOLVED' : 'ALARM_TRIGGERED',
    alarmName,
    sourceConfigName: event.alarmConfig?.name,
    triggerType,
    project: settings.stack.projectName,
    stage: settings.stack.stage,
    region: settings.stack.region,
    title: getAlarmTitle(event),
    channels: getConsoleChannelReferences(event),
    details
  };
};

describe('the alert for a failed internal operation', () => {
  test("is an event the service function's dispatcher takes for an alarm notification", () => {
    // `isCloudwatchAlarmNotificationEvent` in the service function's entry point.
    for (const event of [raised, resolved]) {
      expect(Boolean(event.alarmAwsResourceName && event.alarmConfig && event.stackName)).toBe(true);
    }
    expect(shouldNotify(raised)).toBe(true);
    // An OK after an ALARM is a recovery, which is announced. A first evaluation to OK would not be.
    expect(shouldNotify(resolved)).toBe(true);
  });

  test('gives the Console a valid report, with the channels and no secrets', () => {
    const report = consoleReport(raised);
    expect(reportAlarmEventInputSchema.safeParse(report).success).toBe(true);
    expect(report).toMatchObject({
      sourceEventId: 'stacktape-stage-power-op-7-alarm',
      type: 'ALARM_TRIGGERED',
      triggerType: 'stacktape-operation-failed',
      title: 'Alarm "Stage sleep and wake" triggered',
      channels: [
        { name: 'ops', type: 'console-channel' },
        { name: '#alerts', type: 'slack_app' }
      ]
    });
    expect(report.details.description).toBe(
      'Stage sleep and wake: the "wake" operation failed. The database did not start within 10 minutes. Stacktape tries again on its next check.'
    );
    expect(reportAlarmEventInputSchema.safeParse(consoleReport(resolved)).success).toBe(true);
    expect(consoleReport(resolved)).toMatchObject({
      sourceEventId: 'stacktape-stage-power-op-7-ok',
      type: 'ALARM_RESOLVED',
      title: 'Alarm "Stage sleep and wake" resolved'
    });
  });

  test('reads as words in a chat message, although no config alarm has its trigger type', () => {
    expect(getCauseString({ alarmDetail: raised }).trim()).toBe('Stacktape operation failed');
  });
});
