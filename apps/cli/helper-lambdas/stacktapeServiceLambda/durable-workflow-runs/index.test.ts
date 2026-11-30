import type {
  AlarmNotificationEventRuleInput,
  DurableWorkflowRunStatusChangeInput
} from '@domain-services/config-manager/resolved-types/alarms';
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';

type SentCommand = { name: string; input: Record<string, unknown> };
let sent: SentCommand[] = [];
let failWrites = 0;

const originalFetch = globalThis.fetch;
const originalInfo = console.info;
afterAll(() => {
  globalThis.fetch = originalFetch;
  console.info = originalInfo;
});

beforeAll(async () => {
  // Only the client's transport is replaced; the commands are the SDK's own.
  const cloudWatchModule = await import('@aws-sdk/client-cloudwatch');
  mock.module('@aws-sdk/client-cloudwatch', () => ({
    ...cloudWatchModule,
    CloudWatchClient: class {
      send(command: { constructor: { name: string }; input: Record<string, unknown> }) {
        if (failWrites > 0) {
          failWrites -= 1;
          return Promise.reject(Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' }));
        }
        sent.push({ name: command.constructor.name, input: command.input });
        return Promise.resolve({});
      }
    }
  }));
  console.info = () => {};
  // A run event never sends a notification or reports to the Console itself; the alarm does that.
  globalThis.fetch = (() => {
    throw new Error('A run event must not make a request of its own.');
  }) as unknown as typeof fetch;
});

beforeEach(() => {
  sent = [];
  failWrites = 0;
});

const runEvent = (status: string, runName = 'order-123'): DurableWorkflowRunStatusChangeInput => ({
  durableWorkflowRunStatusChange: {
    functionName: 'shop-production-onboarding',
    workflowName: 'onboarding',
    runName,
    status,
    startTime: '2026-11-30T10:00:00.000Z',
    endTime: '2026-11-30T10:01:30.000Z'
  }
});

// The run handler itself: importing the service Lambda's entry would load every handler into the shared test process.
const serviceHandler = async () => {
  const { default: handler, isDurableWorkflowRunStatusChangeEvent } = await import('./index');
  return (event: DurableWorkflowRunStatusChangeInput, ..._rest: unknown[]) => {
    expect(isDurableWorkflowRunStatusChangeEvent(event)).toBe(true);
    return handler(event);
  };
};

describe('durable workflow run events', () => {
  test('a failed run adds one to the workflow failed-runs count in the Stacktape namespace', async () => {
    const handler = await serviceHandler();
    await handler(runEvent('FAILED'), {} as never, () => {});
    expect(sent).toEqual([
      {
        name: 'PutMetricDataCommand',
        input: {
          Namespace: 'Stacktape/DurableWorkflows',
          MetricData: [
            {
              MetricName: 'FailedRuns',
              Dimensions: [{ Name: 'FunctionName', Value: 'shop-production-onboarding' }],
              Value: 1,
              Unit: 'Count',
              Timestamp: expect.any(Date)
            }
          ]
        }
      }
    ]);
  });

  test('a timed-out run counts as timed out; other statuses are not counted', async () => {
    const handler = await serviceHandler();
    await handler(runEvent('TIMED_OUT'), {} as never, () => {});
    for (const status of ['SUCCEEDED', 'STOPPED', 'RUNNING', 'PAUSED']) {
      await handler(runEvent(status), {} as never, () => {});
    }
    expect(sent.map(({ input }) => (input.MetricData as { MetricName: string }[])[0]!.MetricName)).toEqual([
      'TimedOutRuns'
    ]);
  });

  test('the datapoint is stamped when written, so a retried event still lands in a period the alarm evaluates', async () => {
    const { getRunMetricDatum } = await import('./index');
    const now = new Date('2026-11-30T12:00:00.000Z');
    expect(getRunMetricDatum(runEvent('FAILED'), now)?.Timestamp).toEqual(now);
  });

  test('a burst of 100 failed runs is 100 counts for one alarm, and no message from the handler', async () => {
    const handler = await serviceHandler();
    await Promise.all(
      Array.from({ length: 100 }, (_, index) => handler(runEvent('FAILED', `order-${index}`), {} as never, () => {}))
    );
    const data = sent.flatMap(({ input }) => input.MetricData as { MetricName: string; Dimensions: unknown }[]);
    expect(data).toHaveLength(100);
    expect(new Set(data.map(({ MetricName, Dimensions }) => JSON.stringify([MetricName, Dimensions]))).size).toBe(1);
  });

  test('a write that fails after the SDK retries fails the invocation, so Lambda retries the event', async () => {
    const handler = await serviceHandler();
    failWrites = 1;
    await expect(handler(runEvent('FAILED'), {} as never, () => {})).rejects.toThrow('Rate exceeded');
  });
});

describe('the run alarm notification', () => {
  const alarmEvent = (stateReason: string | undefined, stateValue = 'ALARM'): AlarmNotificationEventRuleInput => ({
    sourceEventId: 'event-1',
    description: 'Failed runs',
    time: '2026-11-30T10:02:00Z',
    stateValue,
    previousStateValue: stateValue === 'ALARM' ? 'OK' : 'ALARM',
    alarmAwsResourceName: 'shop-production-DurableWorkflowFailedRunsForOnboardingBuiltIn',
    stackName: 'shop-production',
    alarmConfig: {
      name: 'DurableWorkflowFailedRunsForOnboardingBuiltIn',
      trigger: { type: 'durable-workflow-failed-runs' }
    },
    affectedResource: { displayName: 'onboarding', link: 'https://console.aws.amazon.com/lambda' },
    comparisonOperator: 'GreaterThanThreshold',
    measuringUnit: '',
    alarmLink: 'https://console.aws.amazon.com/cloudwatch',
    statFunction: 'sum',
    stateReason
  });
  const burstReason =
    'Threshold Crossed: 1 out of the last 5 datapoints [100.0 (30/11/26 10:01:00)] was greater than the threshold (0.0) (minimum 1 datapoint for OK -> ALARM transition).';

  test('says how many runs failed in the periods that raised the alarm', async () => {
    const { getCauseString, getRunCount } = await import('../alarm-notifications/utils');
    expect(getRunCount({ stateReason: burstReason })).toBe(100);
    expect(getCauseString({ alarmDetail: alarmEvent(burstReason) }).trim()).toBe('100 runs failed');
    const twoPeriods =
      'Threshold Crossed: 2 out of the last 5 datapoints [3.0 (30/11/26 10:02:00), 2.0 (30/11/26 10:01:00)] were greater than the threshold (0.0).';
    expect(getRunCount({ stateReason: twoPeriods })).toBe(5);
  });

  test('falls back to one run when the reason lists no count', async () => {
    const { getCauseString, getRunCount } = await import('../alarm-notifications/utils');
    const single =
      'Threshold Crossed: 1 out of the last 5 datapoints [1.0 (30/11/26 10:01:00)] was greater than the threshold (0.0).';
    expect(getCauseString({ alarmDetail: alarmEvent(single) }).trim()).toBe('A run failed');
    expect(getCauseString({ alarmDetail: alarmEvent(undefined) }).trim()).toBe('A run failed');
    expect(
      getRunCount({ stateReason: 'Threshold Crossed: no datapoints were received for 5 periods.' })
    ).toBeUndefined();
  });

  test('reports the count to the Console and webhooks with the firing, not with the recovery', async () => {
    const { getAlarmDetails } = await import('../alarm-notifications/inline-channels');
    expect(getAlarmDetails(alarmEvent(burstReason))).toMatchObject({
      triggerType: 'durable-workflow-failed-runs',
      runCount: 100
    });
    expect(getAlarmDetails(alarmEvent(burstReason, 'OK'))).not.toHaveProperty('runCount');
  });
});
