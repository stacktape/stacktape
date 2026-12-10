import { describe, expect, test } from 'bun:test';
import { type FeatureState, isPositivelyNonProduction } from '../stage-runtime/stage-state';
import { type AwakeHours, type PowerData, type PowerPhase, runIdFor } from './contract';
import {
  asleepHoursLast7Days,
  awakeHoursKeepAwake,
  decidePower,
  isCurrentRequest,
  isStillWanted,
  planCheck,
  powerDataOf,
  queuesNearRetention,
  queueWakeMarginSeconds,
  sleepStopsDatabase,
  wakeLeadMs,
  withAttempt,
  withRequest,
  withSleepInterval
} from './decide';

const at = (iso: string) => Date.parse(iso);

// Monday to Friday, 08:00 to 19:00 in Prague: 07:00 to 18:00 UTC in December.
const awakeHours: AwakeHours = {
  timezone: 'Europe/Prague',
  days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  from: '08:00',
  to: '19:00'
};

/**
 * A stage whose sleep stops containers only, unless `stopsDatabase` says otherwise: the awake hours start its wake 8
 * minutes before `from`, at 06:52 UTC.
 */
const decide = (
  now: string,
  data: PowerData = {},
  extra: { awakeHours?: AwakeHours | null; production?: boolean; stopsDatabase?: boolean; phase?: PowerPhase } = {}
) =>
  decidePower({
    awakeHours: extra.awakeHours === null ? undefined : (extra.awakeHours ?? awakeHours),
    stopsDatabase: extra.stopsDatabase ?? false,
    positivelyNonProduction: !extra.production,
    phase: extra.phase ?? 'awake',
    data,
    nowMs: at(now)
  });

const request = (
  state: FeatureState | undefined,
  target: 'awake' | 'asleep',
  now: string,
  source: 'manual' | 'deploy' = 'manual',
  hours: AwakeHours | null = awakeHours
) =>
  withRequest(state, {
    target,
    source,
    awakeHours: hours ?? undefined,
    stopsDatabase: false,
    positivelyNonProduction: true,
    nowMs: at(now)
  });

/** The settings and the phase of a sleeping stage that stops containers only, for direct calls. */
const asleepStage = { awakeHours, stopsDatabase: false, phase: 'asleep' as const };

describe('whether a stage should be awake', () => {
  test('the schedule decides when nobody asked for anything', () => {
    expect(decide('2026-12-01T10:00:00Z')).toEqual({
      desired: 'awake',
      source: 'schedule',
      cycle: '20261201T065200Z',
      nextChangeAt: '2026-12-01T18:00:00.000Z'
    });
    expect(decide('2026-12-01T20:00:00Z')).toEqual({
      desired: 'asleep',
      source: 'schedule',
      cycle: '20261201T180000Z',
      nextChangeAt: '2026-12-02T06:52:00.000Z'
    });
  });

  test('nothing sleeps on a stage that is not positively non-production', () => {
    expect(decide('2026-12-01T20:00:00Z', {}, { production: true })).toMatchObject({
      desired: 'awake',
      source: 'production'
    });
    // Not even a sleep by hand that was recorded before the stage was reclassified.
    const asleepByHand = powerDataOf(request(undefined, 'asleep', '2026-12-01T19:00:00Z'));
    expect(decide('2026-12-01T20:00:00Z', asleepByHand, { production: true }).desired).toBe('awake');
  });

  test('a wake by hand outside the hours holds the stage awake for two hours, then the schedule sleeps it again', () => {
    const woken = powerDataOf(request(undefined, 'awake', '2026-12-01T21:00:00Z'));
    expect(woken.heldAwakeUntil).toBe('2026-12-01T23:00:00.000Z');
    expect(decide('2026-12-01T21:05:00Z', woken)).toEqual({
      desired: 'awake',
      source: 'manual',
      cycle: '20261201T210000Z',
      nextChangeAt: '2026-12-01T23:00:00.000Z'
    });
    // The hold ran out. This sleep is a decision of its own: it gets another run ID than the one at 19:00.
    const again = decide('2026-12-01T23:00:00Z', woken);
    expect(again).toEqual({
      desired: 'asleep',
      source: 'schedule',
      cycle: '20261201T230000Z',
      nextChangeAt: '2026-12-02T06:52:00.000Z'
    });
    expect(again.cycle).not.toBe(decide('2026-12-01T20:00:00Z').cycle);
  });

  test('a hold that ends inside the hours changes nothing, and the next change is the evening', () => {
    const woken = powerDataOf(request(undefined, 'awake', '2026-12-02T06:30:00Z'));
    expect(decide('2026-12-02T06:45:00Z', woken).nextChangeAt).toBe('2026-12-02T18:00:00.000Z');
    expect(decide('2026-12-02T09:00:00Z', woken)).toMatchObject({ desired: 'awake', source: 'schedule' });
  });

  test('a wake by a deploy holds like a wake by hand', () => {
    const woken = powerDataOf(request(undefined, 'awake', '2026-12-01T22:00:00Z', 'deploy'));
    expect(decide('2026-12-01T23:30:00Z', woken)).toMatchObject({ desired: 'awake', source: 'deploy' });
    expect(decide('2026-12-02T00:00:00Z', woken)).toMatchObject({ desired: 'asleep', source: 'schedule' });
  });

  test('a sleep by hand inside the hours lasts until the next morning, not until the next check', () => {
    const slept = powerDataOf(request(undefined, 'asleep', '2026-12-01T10:00:00Z'));
    expect(slept.heldAsleepUntil).toBe('2026-12-02T06:52:00.000Z');
    expect(decide('2026-12-01T10:05:00Z', slept)).toEqual({
      desired: 'asleep',
      source: 'manual',
      cycle: '20261201T100000Z',
      nextChangeAt: '2026-12-02T06:52:00.000Z'
    });
    expect(decide('2026-12-02T07:00:00Z', slept)).toMatchObject({ desired: 'awake', source: 'schedule' });
  });

  test('the newer of a sleep and a wake by hand wins', () => {
    const slept = request(undefined, 'asleep', '2026-12-01T10:00:00Z');
    const woken = powerDataOf(request(slept, 'awake', '2026-12-01T11:00:00Z'));
    expect(woken.heldAsleepUntil).toBeNull();
    expect(decide('2026-12-01T11:05:00Z', woken)).toMatchObject({ desired: 'awake', source: 'manual' });
    // After the hold the schedule decides, and it says awake until the evening.
    expect(decide('2026-12-01T14:00:00Z', woken)).toMatchObject({ desired: 'awake', source: 'schedule' });

    const sleptAgain = powerDataOf(request({ phase: 'awake', data: woken }, 'asleep', '2026-12-01T11:30:00Z'));
    expect(sleptAgain.heldAwakeUntil).toBeNull();
    expect(decide('2026-12-01T11:35:00Z', sleptAgain)).toMatchObject({ desired: 'asleep', source: 'manual' });
  });

  test('without a schedule the stage stays where the last request put it', () => {
    expect(decide('2026-12-01T03:00:00Z', {}, { awakeHours: null })).toMatchObject({
      desired: 'awake',
      nextChangeAt: null
    });
    const slept = powerDataOf(request(undefined, 'asleep', '2026-12-01T10:00:00Z', 'manual', null));
    expect(slept.heldAsleepUntil).toBeNull();
    expect(decide('2026-12-20T10:00:00Z', slept, { awakeHours: null })).toMatchObject({
      desired: 'asleep',
      nextChangeAt: null
    });
    // A wake holds for two hours, and after that nothing puts the stage back to sleep.
    const woken = powerDataOf(
      request({ phase: 'asleep', data: slept }, 'awake', '2026-12-20T11:00:00Z', 'manual', null)
    );
    expect(decide('2026-12-25T00:00:00Z', woken, { awakeHours: null })).toMatchObject({ desired: 'awake' });
  });
});

describe('what the check does with the decision', () => {
  const asleepState = (data: PowerData = {}): FeatureState => ({ phase: 'asleep', data });
  const plan = (now: string, state: FeatureState | undefined, databaseRunning = false) =>
    planCheck({ decision: decide(now, powerDataOf(state)), state, nowMs: at(now), databaseRunning });

  test('nothing while the stage is where it should be', () => {
    expect(plan('2026-12-01T10:00:00Z', undefined)).toEqual({ do: 'nothing', why: 'in-place' });
    expect(plan('2026-12-01T20:00:00Z', asleepState())).toEqual({ do: 'nothing', why: 'in-place' });
  });

  test('a sleep run in the evening, with the request it is for', () => {
    const planned = plan('2026-12-01T18:00:00Z', undefined);
    expect(planned).toMatchObject({
      do: 'start',
      action: 'sleep',
      attempt: 1,
      request: { id: 'asleep-schedule-20261201T180000Z', target: 'asleep', source: 'schedule' }
    });
    if (planned.do !== 'start') throw new Error('expected a run');
    expect(runIdFor(planned.request, planned.attempt)).toBe('sleep-20261201T180000Z-1');
  });

  test('two checks at once plan the same run', () => {
    const first = plan('2026-12-01T18:00:00Z', undefined);
    const second = plan('2026-12-01T18:00:00Z', undefined);
    if (first.do !== 'start' || second.do !== 'start') throw new Error('expected runs');
    expect(runIdFor(first.request, first.attempt)).toBe(runIdFor(second.request, second.attempt));
    // The second check's record of the attempt leaves the first one's alone.
    const recorded = withAttempt(undefined, { ...first, nowMs: at('2026-12-01T18:00:00Z') });
    expect(withAttempt(recorded, { ...second, nowMs: at('2026-12-01T18:00:01Z') })).toBeUndefined();
  });

  test('nothing while a run is working, and another run once it has been silent for four minutes', () => {
    const working: FeatureState = {
      phase: 'going-to-sleep',
      operation: { id: 'op', kind: 'sleep', startedAt: '2026-12-01T18:00:10.000Z', dueBy: '2026-12-01T18:40:10.000Z' },
      data: {
        request: {
          id: 'asleep-schedule-20261201T180000Z',
          target: 'asleep',
          source: 'schedule',
          at: '2026-12-01T18:00:00.000Z'
        },
        attempt: 1,
        attemptAt: '2026-12-01T18:00:00.000Z',
        heartbeatAt: '2026-12-01T18:03:30.000Z'
      }
    };
    expect(plan('2026-12-01T18:05:00Z', working)).toEqual({ do: 'nothing', why: 'run-working' });
    // The run was stopped half-way: no more writes. The next check but one finishes the job with attempt 2.
    const retry = plan('2026-12-01T18:10:00Z', working);
    expect(retry).toMatchObject({ do: 'start', action: 'sleep', attempt: 2 });
    if (retry.do !== 'start') throw new Error('expected a run');
    expect(runIdFor(retry.request, retry.attempt)).toBe('sleep-20261201T180000Z-2');
  });

  test('a run that was started a moment ago is given time to write before another is started', () => {
    // `stacktape stage sleep` recorded its request and attempt 1 at 10:00:11. The scheduled check of 10:00:00 runs
    // a few seconds later, before the run has written anything.
    const state = withAttempt(request({ phase: 'awake' }, 'asleep', '2026-12-01T10:00:11Z'), {
      request: {
        id: 'asleep-manual-20261201T100011Z',
        target: 'asleep',
        source: 'manual',
        at: '2026-12-01T10:00:11.000Z'
      },
      attempt: 1,
      nowMs: at('2026-12-01T10:00:11Z')
    });
    expect(plan('2026-12-01T10:00:00Z', state)).toEqual({ do: 'nothing', why: 'run-working' });
    // Five minutes on and still nothing from the run: now the check starts attempt 2.
    expect(plan('2026-12-01T10:05:00Z', state)).toMatchObject({ do: 'start', action: 'sleep', attempt: 2 });
  });

  test('a failed run is retried with every check at first, then every half hour', () => {
    const failed = (attempt: number, attemptAt: string): FeatureState => ({
      phase: 'going-to-sleep',
      failure: { operationId: 'op', kind: 'sleep', at: attemptAt, message: 'AWS refused.' },
      data: {
        request: {
          id: 'asleep-schedule-20261201T180000Z',
          target: 'asleep',
          source: 'schedule',
          at: '2026-12-01T18:00:00.000Z'
        },
        attempt,
        attemptAt
      }
    });
    expect(plan('2026-12-01T18:05:00Z', failed(1, '2026-12-01T18:00:00.000Z'))).toMatchObject({
      do: 'start',
      attempt: 2
    });
    expect(plan('2026-12-01T18:15:00Z', failed(3, '2026-12-01T18:10:00.000Z'))).toEqual({
      do: 'nothing',
      why: 'waiting-to-retry'
    });
    expect(plan('2026-12-01T18:40:00Z', failed(3, '2026-12-01T18:10:00.000Z'))).toMatchObject({
      do: 'start',
      attempt: 4
    });
  });

  test('a request made by hand is kept for the retry', () => {
    const state = request({ phase: 'asleep' }, 'awake', '2026-12-01T21:00:00Z');
    const withFirst = withAttempt(state, {
      request: powerDataOf(state).request!,
      attempt: 1,
      nowMs: at('2026-12-01T21:00:00Z')
    });
    const retry = plan('2026-12-01T21:05:00Z', withFirst);
    expect(retry).toMatchObject({ do: 'start', action: 'wake', attempt: 2, request: { source: 'manual' } });
    if (retry.do !== 'start') throw new Error('expected a run');
    expect(runIdFor(retry.request, retry.attempt)).toBe('wake-20261201T210000Z-2');
  });

  test('a database that AWS started again gets another sleep run', () => {
    const state = asleepState({
      request: {
        id: 'asleep-schedule-20261201T180000Z',
        target: 'asleep',
        source: 'schedule',
        at: '2026-12-01T18:00:00.000Z'
      },
      attempt: 1,
      attemptAt: '2026-12-01T18:00:00.000Z'
    });
    expect(plan('2026-12-05T20:00:00Z', state, false)).toEqual({ do: 'nothing', why: 'in-place' });
    // The stage has been asleep since Friday evening, so the decision is Friday's.
    const restop = planCheck({
      decision: { desired: 'asleep', source: 'schedule', cycle: '20261201T180000Z', nextChangeAt: null },
      state,
      nowMs: at('2026-12-08T18:10:00Z'),
      databaseRunning: true
    });
    // A request of its own, which the run reads to stop the databases and nothing else.
    expect(restop).toEqual({
      do: 'start',
      action: 'sleep',
      attempt: 1,
      request: {
        id: 'asleep-restop-20261208T181000Z',
        target: 'asleep',
        source: 'schedule',
        at: '2026-12-08T18:10:00.000Z',
        scope: 'databases'
      }
    });
    expect(runIdFor(restop.do === 'start' ? restop.request : (undefined as never), 1)).toBe(
      'restop-20261208T181000Z-1'
    );
    // The next re-stop of the same sleep continues that request.
    const again = planCheck({
      decision: { desired: 'asleep', source: 'schedule', cycle: '20261201T180000Z', nextChangeAt: null },
      state: asleepState({
        request: restop.do === 'start' ? restop.request : undefined,
        attempt: 1,
        attemptAt: '2026-12-08T18:10:00.000Z'
      }),
      nowMs: at('2026-12-15T18:10:00Z'),
      databaseRunning: true
    });
    expect(again).toMatchObject({ do: 'start', attempt: 2, request: { id: 'asleep-restop-20261208T181000Z' } });
  });

  test('a stage that became production is woken and not put to sleep again', () => {
    const state = asleepState({
      request: {
        id: 'asleep-schedule-20261201T180000Z',
        target: 'asleep',
        source: 'schedule',
        at: '2026-12-01T18:00:00.000Z'
      }
    });
    const decision = decide('2026-12-01T20:00:00Z', powerDataOf(state), { production: true });
    expect(planCheck({ decision, state, nowMs: at('2026-12-01T20:00:00Z') })).toMatchObject({
      do: 'start',
      action: 'wake',
      request: { id: 'awake-production-production', source: 'production' }
    });
  });
});

describe('the hours asleep', () => {
  test('count the last seven days, a sleep that has not ended up to now', () => {
    const now = at('2026-12-08T12:00:00Z');
    const sleeps = [
      // Ended before the window: not counted.
      { from: '2026-11-30T18:00:00.000Z', to: '2026-12-01T07:00:00.000Z' },
      // Started before the window: counted from its start, 12:00 to 07:00 the next... 19 hours.
      { from: '2026-12-01T10:00:00.000Z', to: '2026-12-02T07:00:00.000Z' },
      { from: '2026-12-07T18:00:00.000Z', to: '2026-12-08T07:00:00.000Z' },
      { from: '2026-12-08T10:00:00.000Z' }
    ];
    expect(asleepHoursLast7Days(sleeps, now)).toBe(19 + 13 + 2);
    expect(asleepHoursLast7Days(undefined, now)).toBe(0);
  });

  test('one sleep is one interval, however often it is recorded', () => {
    const now = at('2026-12-01T19:00:00Z');
    const started = withSleepInterval(undefined, { started: '2026-12-01T18:00:00.000Z' }, now);
    expect(withSleepInterval(started, { started: '2026-12-01T18:30:00.000Z' }, now)).toEqual(started);
    expect(withSleepInterval(started, { ended: '2026-12-02T07:00:00.000Z' }, at('2026-12-02T07:00:00Z'))).toEqual([
      { from: '2026-12-01T18:00:00.000Z', to: '2026-12-02T07:00:00.000Z' }
    ]);
    // The input is left as it was.
    expect(started).toEqual([{ from: '2026-12-01T18:00:00.000Z' }]);
  });
});

describe('a stage that counts as production now (PR #587 review, finding 3)', () => {
  test('stays awake although the settings of the release in effect allow sleep', () => {
    // A rollback, or CloudFormation's own rollback, restored a release with sleep on a stage that is production now:
    // the state record's production mark outweighs the settings.
    const positivelyNonProduction = isPositivelyNonProduction({
      settings: { stageType: { positivelyNonProduction: true } },
      record: { production: { since: '2026-12-01T12:00:00.000Z', why: 'rolled back' } }
    });
    expect(positivelyNonProduction).toBe(false);
    expect(decide('2026-12-01T20:00:00Z', {}, { production: true })).toMatchObject({
      desired: 'awake',
      source: 'production'
    });
    // Nothing in the state record changes that: not a sleep by hand, not the schedule.
    const asked = request(undefined, 'asleep', '2026-12-01T20:00:00Z');
    expect(decide('2026-12-01T20:05:00Z', powerDataOf(asked), { production: true })).toMatchObject({
      desired: 'awake'
    });
    expect(
      isStillWanted({
        target: 'asleep',
        awakeHours,
        stopsDatabase: false,
        positivelyNonProduction,
        state: { phase: 'awake', data: powerDataOf(asked) },
        nowMs: at('2026-12-01T20:05:00Z')
      })
    ).toBe(false);
  });
});

describe('a request that outlived its reason (PR #587 review, finding 5)', () => {
  test('a sleep that could not run in the evening is no longer wanted in the morning', () => {
    const evening: FeatureState = {
      phase: 'awake',
      data: {
        request: {
          id: 'asleep-schedule-20261201T180000Z',
          target: 'asleep',
          source: 'schedule',
          at: '2026-12-01T18:00:00.000Z'
        }
      }
    };
    const wanted = (now: string) =>
      isStillWanted({
        target: 'asleep',
        awakeHours,
        stopsDatabase: false,
        positivelyNonProduction: true,
        state: evening,
        nowMs: at(now)
      });
    expect(wanted('2026-12-01T18:05:00Z')).toBe(true);
    expect(wanted('2026-12-02T07:30:00Z')).toBe(false);
  });

  test('a wake by hand that came in after the check decided is not overwritten by the check', () => {
    const planned = planCheck({
      decision: decide('2026-12-01T18:00:00Z'),
      state: undefined,
      nowMs: at('2026-12-01T18:00:00Z')
    });
    expect(planned.do).toBe('start');
    if (planned.do !== 'start') return;
    // Between the check's read and its write, `stacktape stage wake` recorded its own request and hold.
    const woken = request(undefined, 'awake', '2026-12-01T18:00:20Z');
    expect(isCurrentRequest(woken, { request: planned.request, observed: undefined })).toBe(false);
    // With the record as the check saw it, the attempt is recorded.
    expect(isCurrentRequest(undefined, { request: planned.request, observed: undefined })).toBe(true);
    expect(
      powerDataOf(withAttempt(undefined, { request: planned.request, attempt: 1, nowMs: at('2026-12-01T18:00:00Z') }))
        .request
    ).toEqual(planned.request);
  });
});

describe('queues that a sleeping service reads from (PR #587 review, finding 4)', () => {
  const jobs = {
    resourceName: 'jobs',
    queueName: 'shop-staging-jobs',
    retentionSeconds: 4 * 86_400,
    consumers: ['worker']
  };

  test('the margin grows with the measured wake time and with the retention', () => {
    // Two wakes, three checks of five minutes, 5 % of the retention.
    expect(queueWakeMarginSeconds({ retentionSeconds: 4 * 86_400, lastWakeSeconds: 300 })).toBe(600 + 900 + 17_280);
    expect(queueWakeMarginSeconds({ retentionSeconds: 4 * 86_400, lastWakeSeconds: undefined })).toBe(
      2400 + 900 + 17_280
    );
  });

  test('a queue is due when its oldest message is within the margin of the retention, never when it is empty', () => {
    const due = (ageSeconds: number | undefined, lastWakeSeconds?: number) =>
      queuesNearRetention({
        queues: [jobs],
        ages: ageSeconds === undefined ? {} : { 'shop-staging-jobs': ageSeconds },
        lastWakeSeconds
      }).length > 0;
    const margin = queueWakeMarginSeconds({ retentionSeconds: jobs.retentionSeconds, lastWakeSeconds: 300 });
    expect(due(jobs.retentionSeconds - margin - 1, 300)).toBe(false);
    expect(due(jobs.retentionSeconds - margin, 300)).toBe(true);
    expect(due(undefined)).toBe(false);
    // No datapoint while a message waits: CloudWatch stopped publishing for the queue, and the message may be old.
    const waitingWithoutAge = (count: number) =>
      queuesNearRetention({ queues: [jobs], ages: {}, waiting: { 'shop-staging-jobs': count }, lastWakeSeconds: 300 });
    expect(waitingWithoutAge(1)).toEqual([jobs]);
    expect(waitingWithoutAge(0)).toEqual([]);
    // A known age decides, whatever the count.
    expect(
      queuesNearRetention({
        queues: [jobs],
        ages: { 'shop-staging-jobs': 60 },
        waiting: { 'shop-staging-jobs': 5 },
        lastWakeSeconds: 300
      })
    ).toEqual([]);
    // A queue that keeps a message for less than the margin wakes the stage as soon as a message waits.
    const short = { ...jobs, retentionSeconds: 600 };
    expect(queuesNearRetention({ queues: [short], ages: { 'shop-staging-jobs': 60 }, lastWakeSeconds: 300 })).toEqual([
      short
    ]);
    expect(queuesNearRetention({ queues: [short], ages: { 'shop-staging-jobs': 0 }, lastWakeSeconds: 300 })).toEqual(
      []
    );
  });

  test('a queue that is due wakes the stage outside the awake hours and over a sleep by hand', () => {
    const night = '2026-12-01T22:00:00Z';
    expect(
      decidePower({ ...asleepStage, positivelyNonProduction: true, data: {}, nowMs: at(night), queueDue: true })
    ).toMatchObject({
      desired: 'awake',
      source: 'queue'
    });
    const asleepByHand = powerDataOf(request(undefined, 'asleep', '2026-12-01T21:00:00Z'));
    expect(
      decidePower({
        ...asleepStage,
        positivelyNonProduction: true,
        data: asleepByHand,
        nowMs: at(night),
        queueDue: true
      }).desired
    ).toBe('awake');
    // Production still comes first: it is awake anyway.
    expect(
      decidePower({ ...asleepStage, positivelyNonProduction: false, data: {}, nowMs: at(night), queueDue: true }).source
    ).toBe('production');
  });

  test('the wake for a queue holds the stage awake, so the run that serves it is still wanted at every round', () => {
    const state: FeatureState = { phase: 'asleep', data: {} };
    const decision = decidePower({
      ...asleepStage,
      positivelyNonProduction: true,
      data: {},
      nowMs: at('2026-12-01T22:00:00Z'),
      queueDue: true
    });
    const planned = planCheck({ decision, state, nowMs: at('2026-12-01T22:00:00Z') });
    expect(planned).toMatchObject({ do: 'start', action: 'wake', request: { source: 'queue' } });
    if (planned.do !== 'start') return;
    const recorded = withAttempt(state, { request: planned.request, attempt: 1, nowMs: at('2026-12-01T22:00:00Z') });
    expect(powerDataOf(recorded).heldAwakeUntil).toBe('2026-12-01T22:30:00.000Z');
    // The workflow does not read the queues; the hold tells it the wake is wanted.
    expect(
      isStillWanted({
        target: 'awake',
        awakeHours,
        stopsDatabase: false,
        positivelyNonProduction: true,
        state: recorded,
        nowMs: at('2026-12-01T22:10:00Z')
      })
    ).toBe(true);
    // The next tick, still due, keeps the same request rather than starting another wake.
    const next = planCheck({
      decision: decidePower({
        ...asleepStage,
        positivelyNonProduction: true,
        data: powerDataOf(recorded),
        nowMs: at('2026-12-01T22:01:00Z'),
        queueDue: true
      }),
      state: recorded,
      nowMs: at('2026-12-01T22:01:00Z')
    });
    expect(next).toEqual({ do: 'nothing', why: 'run-working' });
  });
});

describe('the awake hours wake the stage early enough to have it up at `from`', () => {
  // Wednesday 2 December: 08:00 in Prague is 07:00 UTC.
  const wake = (now: string, data: PowerData = {}, stopsDatabase = true) =>
    decide(now, data, { stopsDatabase, phase: 'asleep' });

  test('before the first wake: 8 minutes early with containers only, 12 with a stopped database', () => {
    expect(wake('2026-12-02T06:51:00Z', {}, false).desired).toBe('asleep');
    expect(wake('2026-12-02T06:52:00Z', {}, false)).toEqual({
      desired: 'awake',
      source: 'schedule',
      cycle: '20261202T065200Z',
      nextChangeAt: '2026-12-02T18:00:00.000Z'
    });
    expect(wake('2026-12-02T06:47:00Z')).toMatchObject({ desired: 'asleep', nextChangeAt: '2026-12-02T06:48:00.000Z' });
    expect(wake('2026-12-02T06:48:00Z')).toMatchObject({ desired: 'awake', cycle: '20261202T064800Z' });
    // The evening is unchanged: the stage goes to sleep at `to`.
    expect(wake('2026-12-02T17:59:00Z').desired).toBe('awake');
    expect(wake('2026-12-02T18:00:00Z').desired).toBe('asleep');
  });

  test('after a wake: as long as it took, a check interval and a minute', () => {
    // 9 minutes: 10 with the minute, then 5 for the check.
    expect(wake('2026-12-02T06:43:00Z', { lastWakeSeconds: 541 }).desired).toBe('asleep');
    expect(wake('2026-12-02T06:44:00Z', { lastWakeSeconds: 541 }).desired).toBe('awake');
    // A wake of a stage that had not finished going to sleep took seconds: the usual time still counts.
    expect(wake('2026-12-02T06:47:00Z', { lastWakeSeconds: 24 }).desired).toBe('asleep');
    // A wake that waited an hour for Fargate Spot capacity counts as 20 minutes.
    expect(wakeLeadMs({ stopsDatabase: true, data: { lastWakeSeconds: 3600 } })).toBe(26 * 60_000);
  });

  test('a database the sleep stops, not one it keeps running, makes the wake start earlier', () => {
    const service = { kind: 'service' as const, resourceName: 'api', logicalId: 'Api' };
    expect(sleepStopsDatabase({ targets: [service] })).toBe(false);
    expect(
      sleepStopsDatabase({ targets: [service, { kind: 'instance', resourceName: 'db', logicalId: 'DbInstance' }] })
    ).toBe(true);
    expect(sleepStopsDatabase({ targets: [service, { kind: 'cluster', resourceName: 'db', logicalId: 'Db' }] })).toBe(
      true
    );
  });

  test('the run of an early wake stays wanted until the stage is up', () => {
    const waking: FeatureState = {
      phase: 'waking',
      data: {
        request: {
          id: 'awake-schedule-20261202T064800Z',
          target: 'awake',
          source: 'schedule',
          at: '2026-12-02T06:48:00.000Z'
        }
      }
    };
    for (const now of ['2026-12-02T06:48:00Z', '2026-12-02T06:55:00Z', '2026-12-02T07:05:00Z']) {
      expect(
        isStillWanted({
          target: 'awake',
          awakeHours,
          stopsDatabase: true,
          positivelyNonProduction: true,
          state: waking,
          nowMs: at(now)
        })
      ).toBe(true);
    }
  });

  test('a sleep by hand lasts until the wake that has the stage up when the awake hours start', () => {
    const slept = withRequest(undefined, {
      target: 'asleep',
      source: 'manual',
      awakeHours,
      stopsDatabase: true,
      positivelyNonProduction: true,
      nowMs: at('2026-12-01T10:00:00Z')
    });
    expect(powerDataOf(slept).heldAsleepUntil).toBe('2026-12-02T06:48:00.000Z');
    expect(powerDataOf(slept).nextChangeAt).toBe('2026-12-02T06:48:00.000Z');
  });

  test('across the change to summer time, and in another time zone', () => {
    // Prague goes forward on 28 March 2027: 08:00 is 07:00 UTC on Friday 26 March and 06:00 UTC on Monday 29 March.
    expect(wake('2027-03-26T06:47:00Z').desired).toBe('asleep');
    expect(wake('2027-03-26T06:48:00Z').desired).toBe('awake');
    expect(wake('2027-03-29T05:47:00Z').desired).toBe('asleep');
    expect(wake('2027-03-29T05:48:00Z').desired).toBe('awake');
    // The weekend has no awake hours, so nothing wakes the stage then.
    expect(wake('2027-03-27T06:48:00Z').desired).toBe('asleep');
    expect(wake('2027-03-28T05:48:00Z').desired).toBe('asleep');
    // 08:00 in Tokyo is 23:00 UTC the day before; Tokyo has no daylight saving time.
    const tokyo = { ...awakeHours, timezone: 'Asia/Tokyo' };
    expect(
      decide('2026-12-01T22:47:00Z', {}, { awakeHours: tokyo, stopsDatabase: true, phase: 'asleep' }).desired
    ).toBe('asleep');
    expect(
      decide('2026-12-01T22:48:00Z', {}, { awakeHours: tokyo, stopsDatabase: true, phase: 'asleep' }).desired
    ).toBe('awake');
  });
});

describe('an awake stage shortly before the awake hours (the early wake must not fight a sleep)', () => {
  test('stays awake when the wake would start within 30 minutes, and sleeps when it is further off', () => {
    // A wake by hand at 04:00 holds the stage until 06:00. The wake by the hours starts at 06:48.
    const woken = powerDataOf(request(undefined, 'awake', '2026-12-02T04:00:00Z'));
    expect(decide('2026-12-02T06:00:00Z', woken, { stopsDatabase: true })).toMatchObject({ desired: 'asleep' });
    // From 06:18 on, a sleep would end before it saved anything.
    expect(decide('2026-12-02T06:18:00Z', woken, { stopsDatabase: true })).toEqual({
      desired: 'awake',
      source: 'schedule',
      cycle: '20261202T064800Z',
      nextChangeAt: '2026-12-02T18:00:00.000Z'
    });
    // A stage that is asleep waits for the wake.
    expect(decide('2026-12-02T06:18:00Z', woken, { stopsDatabase: true, phase: 'asleep' }).desired).toBe('asleep');
    // A sleep that is under way goes on: the wake takes over at 06:48.
    expect(decide('2026-12-02T06:18:00Z', woken, { stopsDatabase: true, phase: 'going-to-sleep' }).desired).toBe(
      'asleep'
    );
  });

  test('a stage woken early by a slow last wake is not put to sleep when that wake was quicker', () => {
    // The last wake took 15 minutes, so today's started at 06:39. It took 6 minutes: from now on the wake starts at
    // 06:48, but the stage is up already.
    const upEarly: PowerData = {
      lastWakeSeconds: 360,
      request: {
        id: 'awake-schedule-20261202T063900Z',
        target: 'awake',
        source: 'schedule',
        at: '2026-12-02T06:39:00.000Z'
      }
    };
    expect(decide('2026-12-02T06:45:00Z', upEarly, { stopsDatabase: true })).toMatchObject({
      desired: 'awake',
      source: 'schedule'
    });
  });

  test('`whenIdle` does not put an unused stage to sleep then either', () => {
    const keeps = (now: string) => awakeHoursKeepAwake({ awakeHours, stopsDatabase: true, data: {}, nowMs: at(now) });
    expect(keeps('2026-12-02T06:17:00Z')).toBe(false);
    expect(keeps('2026-12-02T06:18:00Z')).toBe(true);
    expect(keeps('2026-12-02T12:00:00Z')).toBe(true);
    expect(keeps('2026-12-02T18:00:00Z')).toBe(false);
    // Friday evening: the next wake is on Monday.
    expect(keeps('2026-12-05T06:30:00Z')).toBe(false);
    expect(
      awakeHoursKeepAwake({ awakeHours: undefined, stopsDatabase: true, data: {}, nowMs: at('2026-12-02T06:30:00Z') })
    ).toBe(false);
  });
});
