import type {
  AlarmNotificationEventRuleInput,
  DurableWorkflowRunCheckInput
} from '@domain-services/config-manager/resolved-types/alarms';
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';

type Run = { DurableExecutionArn: string; Status: string; StartTimestamp: Date; EndTimestamp?: Date };
type ListInput = {
  FunctionName: string;
  Statuses: string[];
  StartedAfter?: Date;
  StartedBefore?: Date;
  ReverseOrder?: boolean;
  MaxItems: number;
  Marker?: string;
};

let runs: Run[] = [];
let listCalls: ListInput[] = [];
let written: Record<string, unknown>[] = [];
let warnings: string[] = [];
let failWrites = 0;
let pageSize = 1000;

const originalFetch = globalThis.fetch;
const originalInfo = console.info;
const originalWarn = console.warn;
afterAll(() => {
  globalThis.fetch = originalFetch;
  console.info = originalInfo;
  console.warn = originalWarn;
});

beforeAll(async () => {
  console.info = () => {};
  console.warn = (message: string) => warnings.push(message);
  // Only the clients' transport is replaced; the commands are the SDK's own. Lambda answers like the real API (spike
  // `list-all.json` and `list-reverse.json`, 30 Nov 2026): the status and start filters, newest first by start time
  // unless `ReverseOrder` asks for oldest first, and pages of `pageSize` runs.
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
              (!input.StartedAfter || run.StartTimestamp >= input.StartedAfter) &&
              (!input.StartedBefore || run.StartTimestamp < input.StartedBefore)
          )
          .toSorted((a, b) =>
            input.ReverseOrder
              ? a.StartTimestamp.getTime() - b.StartTimestamp.getTime()
              : b.StartTimestamp.getTime() - a.StartTimestamp.getTime()
          );
        const offset = Number(input.Marker ?? 0);
        const page = matching.slice(offset, offset + Math.min(pageSize, input.MaxItems));
        const next = offset + page.length;
        return Promise.resolve({
          DurableExecutions: page,
          NextMarker: next < matching.length ? String(next) : undefined
        });
      }
    }
  }));
  // A check never sends a notification or reports to the Console itself; the alarm does that.
  const refuse = (): never => {
    throw new Error('A run check must not make a request of its own.');
  };
  globalThis.fetch = Object.assign(refuse, { preconnect: refuse });
});

beforeEach(() => {
  runs = [];
  listCalls = [];
  written = [];
  warnings = [];
  failWrites = 0;
  pageSize = 1000;
});

const at = (time: string) => new Date(time.includes('T') ? time : `2026-11-30T${time}Z`);
let runIndex = 0;
const run = (status: string, started: string, ended?: string): Run => ({
  DurableExecutionArn: `arn:aws:lambda:eu-west-1:123456789012:function:shop-production-onboarding:1/durable-execution/run-${runIndex++}/id`,
  Status: status,
  StartTimestamp: at(started),
  ...(ended ? { EndTimestamp: at(ended) } : {})
});
// Scheduled at 10:05: the check counts runs that ended from 10:03:00 to before 10:04:00.
const check = (time = '2026-11-30T10:05:00Z'): DurableWorkflowRunCheckInput => ({
  durableWorkflowRunCheck: { functionName: 'shop-production-onboarding', workflowName: 'onboarding', time }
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
    (input.MetricData as { MetricName: string; Value: number; Dimensions: unknown; Timestamp: Date }[]).map(
      ({ MetricName, Value, Dimensions, Timestamp }) => ({ MetricName, Value, Dimensions, Timestamp })
    )
  );
const failedCount = () =>
  datapoints()
    .filter(({ MetricName }) => MetricName === 'FailedRuns')
    .reduce((sum, { Value }) => sum + Value, 0);

describe('the minute check of a durable workflow', () => {
  test('counts the failed and timed-out runs that ended in the checked minute, stamped with that minute', async () => {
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
    const dimensions = [{ Name: 'FunctionName', Value: 'shop-production-onboarding' }];
    expect(datapoints()).toEqual([
      { MetricName: 'FailedRuns', Value: 2, Dimensions: dimensions, Timestamp: at('10:03:00') },
      { MetricName: 'TimedOutRuns', Value: 1, Dimensions: dimensions, Timestamp: at('10:03:00') }
    ]);
  });

  test('consecutive checks count every run once, each in the minute it ended', async () => {
    runs = Array.from({ length: 30 }, (_, index) => {
      const minute = index * 6 < 60 ? '03' : '04';
      return run('FAILED', '10:00:00', `10:${minute}:${String((index * 6) % 60).padStart(2, '0')}`);
    });
    const handler = await loadHandler();
    for (const time of ['10:04:00', '10:05:00', '10:06:00', '10:07:00']) await handler(check(`2026-11-30T${time}Z`));
    expect(failedCount()).toBe(30);
    expect(datapoints().map(({ Timestamp, Value }) => [Timestamp, Value])).toEqual([
      [at('10:03:00'), 10],
      [at('10:04:00'), 20]
    ]);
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

  test('lists newest first with no lower start bound, up to the end of the checked minute', async () => {
    const handler = await loadHandler();
    await handler(check());
    expect(listCalls.map(({ Statuses }) => Statuses)).toEqual([['FAILED'], ['TIMED_OUT']]);
    for (const call of listCalls) {
      expect(call).toMatchObject({ FunctionName: 'shop-production-onboarding', StartedBefore: at('10:04:00') });
      expect(call.ReverseOrder).toBeUndefined();
      expect(call.StartedAfter).toBeUndefined();
    }
  });

  test('finds a failure in the checked minute behind 5,000 older failures, on the sixth page', async () => {
    // The review's case: five full pages of earlier failures. The run that failed in the checked minute started
    // before all of them (it was paused for a day), so it is listed last.
    runs = [
      run('FAILED', '2026-11-29T09:00:00Z', '10:03:20'),
      ...Array.from({ length: 5000 }, (_, index) =>
        run(
          'FAILED',
          `2026-11-30T0${Math.floor(index / 1000)}:00:00Z`,
          `2026-11-30T0${Math.floor(index / 1000)}:00:01Z`
        )
      )
    ];
    const handler = await loadHandler();
    await handler(check());
    expect(listCalls.filter(({ Statuses }) => Statuses[0] === 'FAILED')).toHaveLength(6);
    expect(failedCount()).toBe(1);
    expect(warnings).toEqual([]);
  });

  test('counts a run paused overnight on a one-hour timeout when it fails or times out after resuming', async () => {
    runs = [
      run('FAILED', '2026-11-29T18:00:00Z', '10:03:10'),
      run('TIMED_OUT', '2026-11-29T18:30:00Z', '10:03:40'),
      // Started under an earlier version's 30-day timeout.
      run('TIMED_OUT', '2026-10-31T10:03:15Z', '10:03:15')
    ];
    const handler = await loadHandler();
    await handler(check());
    expect(datapoints().map(({ MetricName, Value }) => [MetricName, Value])).toEqual([
      ['FailedRuns', 1],
      ['TimedOutRuns', 2]
    ]);
  });

  test('a check that runs again for the same minute writes the same datapoint, also when it runs later', async () => {
    runs = [run('FAILED', '10:03:00', '10:03:30'), run('FAILED', '10:02:00', '10:03:45')];
    const handler = await loadHandler();
    // Lambda's retry after a failed write, a redelivered scheduled event, and a late retry two minutes on.
    await handler(check());
    await handler(check());
    const realNow = Date.now;
    Date.now = () => at('10:07:30').getTime();
    try {
      await handler(check());
    } finally {
      Date.now = realNow;
    }
    const [first, ...repeats] = datapoints();
    expect(first).toEqual(expect.objectContaining({ MetricName: 'FailedRuns', Value: 2, Timestamp: at('10:03:00') }));
    // The alarm reads this series with Maximum per minute, so identical repeats count once.
    expect(repeats).toEqual([first, first]);
  });

  test('a listing that reaches the page bound writes the count it has as a floor and logs it', async () => {
    const { MAX_PAGES } = await import('./index');
    pageSize = 2;
    runs = [
      ...Array.from({ length: MAX_PAGES * 2 }, () => run('FAILED', '10:03:00', '10:03:30')),
      run('FAILED', '2026-11-01T00:00:00Z', '10:03:40')
    ];
    const handler = await loadHandler();
    await handler(check());
    expect(listCalls.filter(({ Statuses }) => Statuses[0] === 'FAILED')).toHaveLength(MAX_PAGES);
    expect(failedCount()).toBe(MAX_PAGES * 2);
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0]!)).toMatchObject({ status: 'FAILED', listed: MAX_PAGES * 2, count: MAX_PAGES * 2 });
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
