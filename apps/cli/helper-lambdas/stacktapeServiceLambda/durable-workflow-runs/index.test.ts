import type {
  AlarmNotificationEventRuleInput,
  DurableWorkflowRunCheckInput
} from '@domain-services/config-manager/resolved-types/alarms';
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';

type Run = { DurableExecutionArn: string; Status: string; StartTimestamp: Date; EndTimestamp?: Date };
type ListInput = {
  FunctionName: string;
  Statuses: string[];
  StartedAfter: Date;
  StartedBefore: Date;
  ReverseOrder: boolean;
  MaxItems: number;
  Marker?: string;
};

let runs: Run[] = [];
let listCalls: ListInput[] = [];
let written: Record<string, unknown>[] = [];
let failWrites = 0;
let pageSize = 1000;

const originalFetch = globalThis.fetch;
const originalInfo = console.info;
afterAll(() => {
  globalThis.fetch = originalFetch;
  console.info = originalInfo;
});

beforeAll(async () => {
  console.info = () => {};
  // Only the clients' transport is replaced; the commands are the SDK's own. Lambda answers like the real API: the
  // status and start filters, newest first, and pages of `pageSize` runs.
  const cloudWatchModule = await import('@aws-sdk/client-cloudwatch');
  mock.module('@aws-sdk/client-cloudwatch', () => ({
    ...cloudWatchModule,
    CloudWatchClient: class {
      send(command: { input: Record<string, unknown> }) {
        if (failWrites > 0) {
          failWrites -= 1;
          return Promise.reject(Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' }));
        }
        written.push(command.input);
        return Promise.resolve({});
      }
    }
  }));
  const lambdaModule = await import('@aws-sdk/client-lambda');
  mock.module('@aws-sdk/client-lambda', () => ({
    ...lambdaModule,
    LambdaClient: class {
      send(command: { input: ListInput }) {
        const input = command.input;
        listCalls.push(input);
        const matching = runs
          .filter(
            (run) =>
              input.Statuses.includes(run.Status) &&
              run.StartTimestamp >= input.StartedAfter &&
              run.StartTimestamp < input.StartedBefore
          )
          .toSorted((a, b) => b.StartTimestamp.getTime() - a.StartTimestamp.getTime());
        const offset = Number(input.Marker ?? 0);
        const page = matching.slice(offset, offset + pageSize);
        return Promise.resolve({
          DurableExecutions: page,
          NextMarker: offset + pageSize < matching.length ? String(offset + pageSize) : undefined
        });
      }
    }
  }));
  // A check never sends a notification or reports to the Console itself; the alarm does that.
  globalThis.fetch = (() => {
    throw new Error('A run check must not make a request of its own.');
  }) as unknown as typeof fetch;
});

beforeEach(() => {
  runs = [];
  listCalls = [];
  written = [];
  failWrites = 0;
  pageSize = 1000;
});

const at = (time: string) => new Date(`2026-11-30T${time}Z`);
let runIndex = 0;
const run = (status: string, started: string, ended?: string): Run => ({
  DurableExecutionArn: `arn:aws:lambda:eu-west-1:123456789012:function:shop-production-onboarding:1/durable-execution/run-${runIndex++}/id`,
  Status: status,
  StartTimestamp: at(started),
  ...(ended ? { EndTimestamp: at(ended) } : {})
});
// Scheduled at 10:05: the check counts runs that ended from 10:03:00 to before 10:04:00.
const check = (time = '2026-11-30T10:05:00Z', runTimeoutSeconds = 3600): DurableWorkflowRunCheckInput => ({
  durableWorkflowRunCheck: {
    functionName: 'shop-production-onboarding',
    workflowName: 'onboarding',
    runTimeoutSeconds,
    time
  }
});

const loadHandler = async () => {
  const { default: handler, isDurableWorkflowRunCheckEvent } = await import('./index');
  return (event: DurableWorkflowRunCheckInput) => {
    expect(isDurableWorkflowRunCheckEvent(event)).toBe(true);
    return handler(event);
  };
};
const datapoints = () =>
  written.flatMap((input) =>
    (input.MetricData as { MetricName: string; Value: number; Dimensions: unknown }[]).map(
      ({ MetricName, Value, Dimensions }) => ({ MetricName, Value, Dimensions })
    )
  );

describe('the minute check of a durable workflow', () => {
  test('counts the failed and timed-out runs that ended in the checked minute, in the Stacktape namespace', async () => {
    runs = [
      run('FAILED', '10:02:50', '10:03:01'),
      run('FAILED', '09:30:00', '10:03:59'),
      run('TIMED_OUT', '09:03:30', '10:03:30'),
      // Ended in the minute before, or in the minute after: other checks count them.
      run('FAILED', '10:02:00', '10:02:59'),
      run('FAILED', '10:03:30', '10:04:00'),
      run('SUCCEEDED', '10:03:00', '10:03:10')
    ];
    const handler = await loadHandler();
    await handler(check());
    expect(written).toHaveLength(1);
    expect(written[0]!.Namespace).toBe('Stacktape/DurableWorkflows');
    expect(datapoints()).toEqual([
      {
        MetricName: 'FailedRuns',
        Value: 2,
        Dimensions: [{ Name: 'FunctionName', Value: 'shop-production-onboarding' }]
      },
      {
        MetricName: 'TimedOutRuns',
        Value: 1,
        Dimensions: [{ Name: 'FunctionName', Value: 'shop-production-onboarding' }]
      }
    ]);
  });

  test('consecutive checks count every run once', async () => {
    runs = Array.from({ length: 30 }, (_, index) => {
      const minute = index * 6 < 60 ? '03' : '04';
      return run('FAILED', '10:00:00', `10:${minute}:${String((index * 6) % 60).padStart(2, '0')}`);
    });
    const handler = await loadHandler();
    for (const time of ['10:04:00', '10:05:00', '10:06:00', '10:07:00']) await handler(check(`2026-11-30T${time}Z`));
    expect(datapoints().reduce((sum, { Value }) => sum + Value, 0)).toBe(30);
  });

  test('a burst of 100 failed runs in one minute is one datapoint of 100, and no message from the check', async () => {
    runs = Array.from({ length: 100 }, (_, index) =>
      run('FAILED', '10:03:00', `10:03:${String(Math.floor(index / 2)).padStart(2, '0')}`)
    );
    const handler = await loadHandler();
    await handler(check());
    expect(datapoints()).toEqual([expect.objectContaining({ MetricName: 'FailedRuns', Value: 100 })]);
  });

  test('a minute without failed runs writes nothing', async () => {
    runs = [run('SUCCEEDED', '10:03:00', '10:03:10'), run('FAILED', '10:00:00', '10:01:00')];
    const handler = await loadHandler();
    await handler(check());
    expect(written).toEqual([]);
  });

  test('looks back as far as the run timeout for failures, and exactly one run timeout for timeouts', async () => {
    const handler = await loadHandler();
    await handler(check('2026-11-30T10:05:00Z', 600));
    const failed = listCalls.find(({ Statuses }) => Statuses[0] === 'FAILED')!;
    const timedOut = listCalls.find(({ Statuses }) => Statuses[0] === 'TIMED_OUT')!;
    expect([failed.StartedAfter, failed.StartedBefore]).toEqual([at('09:53:00'), at('10:04:00')]);
    expect([timedOut.StartedAfter, timedOut.StartedBefore]).toEqual([at('09:51:00'), at('09:56:00')]);
    expect(failed).toMatchObject({ FunctionName: 'shop-production-onboarding', ReverseOrder: true });
  });

  test('reads every page, up to a bound', async () => {
    pageSize = 3;
    runs = Array.from({ length: 10 }, () => run('FAILED', '10:03:00', '10:03:30'));
    const handler = await loadHandler();
    await handler(check());
    expect(datapoints()).toEqual([expect.objectContaining({ MetricName: 'FailedRuns', Value: 10 })]);
    runs = Array.from({ length: 40 }, () => run('FAILED', '10:03:00', '10:03:30'));
    listCalls = [];
    written = [];
    await handler(check());
    // Five pages of three: the count is a floor, which is enough to raise the alarm.
    expect(listCalls.filter(({ Statuses }) => Statuses[0] === 'FAILED')).toHaveLength(5);
    expect(datapoints()).toEqual([expect.objectContaining({ Value: 15 })]);
  });

  test('a write that fails after the SDK retries fails the invocation, so Lambda retries the check', async () => {
    runs = [run('FAILED', '10:03:00', '10:03:30')];
    const handler = await loadHandler();
    failWrites = 1;
    await expect(handler(check())).rejects.toThrow('Rate exceeded');
  });

  test('the checked minute follows the scheduled time, rounded down to the minute', async () => {
    const { getCheckedWindow } = await import('./index');
    expect(getCheckedWindow('2026-11-30T10:05:00Z')).toEqual({
      start: at('10:03:00').getTime(),
      end: at('10:04:00').getTime()
    });
    expect(getCheckedWindow('2026-11-30T10:05:00.900Z')).toEqual(getCheckedWindow('2026-11-30T10:05:00Z'));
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
