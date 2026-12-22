import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DurableHistoryEvent } from './run-history';
import retriesFailed from './__fixtures__/history-retries-failed.json';
import stepWaitStep from './__fixtures__/history-step-wait-step.json';
import { buildRunHistory, currentStep, flattenRunSteps, pendingCallbacks } from './run-history';

const events = (history: { Events: unknown[] }) => history.Events as DurableHistoryEvent[];
const present = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('Expected a value.');
  return value;
};

describe('history recorded on AWS', () => {
  test('a run with a step, a 50-second wait and a step', () => {
    const run = buildRunHistory(events(stepWaitStep));
    expect(run.status).toBe('SUCCEEDED');
    expect(run.input).toEqual({ value: '{"order":1}', truncated: false });
    expect(JSON.parse(present(run.output).value).second.code).toBe('v1');
    expect(run.runTimeoutSeconds).toBe(3600);
    expect(run.invocations.map(({ requestId }) => requestId)).toEqual([
      '5c104512-1fff-46e7-88b3-2879f6e454a9',
      '39f48b7e-eb1b-4743-a959-6e38464e5fbd'
    ]);

    expect(run.steps.map(({ name, kind, status, attempts }) => ({ name, kind, status, attempts }))).toEqual([
      { name: 'first', kind: 'step', status: 'succeeded', attempts: 1 },
      { name: 'pause', kind: 'wait', status: 'succeeded', attempts: undefined },
      { name: 'second', kind: 'step', status: 'succeeded', attempts: 1 }
    ]);
    const [first, pause, second] = run.steps;
    // The start of each step was checkpointed with its end; the duration runs from the invocation start (first) and
    // from the end of the wait (second).
    expect(first.durationMs).toBe(1008);
    expect(second.durationMs).toBe(39);
    expect(pause).toMatchObject({ waitSeconds: 50, waitUntil: '2026-11-29T23:54:15.426Z', durationMs: 50_000 });
    expect(JSON.parse(present(first.output).value)).toMatchObject({ code: 'v1' });
    expect(currentStep(run)).toBeUndefined();
  });

  test('a step that failed six times', () => {
    const run = buildRunHistory(events(retriesFailed));
    expect(run.status).toBe('FAILED');
    expect(run.error).toEqual({ type: 'StepError', message: 'boom from v1' });
    expect(run.steps).toHaveLength(1);
    const [step] = run.steps;
    expect(step).toMatchObject({ name: 'first', status: 'failed', attempts: 6, nextAttemptAt: undefined });
    expect(step.errors.map(({ attempt }) => attempt)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(step.errors[0]).toEqual({
      type: 'Error',
      message: 'boom from v1',
      attempt: 1,
      at: '2026-11-29T23:53:25.857Z'
    });
    expect(step.durationMs).toBe(Date.parse(present(step.endedAt)) - Date.parse(present(step.startedAt)));
  });

  test('the same failing run while AWS waits before the third attempt', () => {
    const partial = events(retriesFailed).filter(({ EventId }) => (EventId ?? 0) <= 7);
    const run = buildRunHistory(partial);
    expect(run.status).toBe('RUNNING');
    expect(run.steps[0]).toMatchObject({
      status: 'retrying',
      attempts: 2,
      nextAttemptAt: '2026-11-29T23:53:31.940Z'
    });
    expect(currentStep(run)?.name).toBe('first');
  });

  test('a run that was stopped during its wait', () => {
    const stopped: DurableHistoryEvent[] = [
      ...events(stepWaitStep).filter(({ EventId }) => (EventId ?? 0) <= 5),
      {
        EventType: 'ExecutionStopped',
        EventId: 6,
        Id: 'c460fbef-1f6c-326a-aca4-c3b8019df21a',
        EventTimestamp: '2026-11-30T00:53:40.000000+01:00',
        ExecutionStoppedDetails: { Error: { Payload: { ErrorMessage: 'Stopped by the CLI' } } }
      }
    ];
    const run = buildRunHistory(stopped);
    expect(run.status).toBe('STOPPED');
    expect(run.error).toEqual({ message: 'Stopped by the CLI' });
    expect(run.steps.map(({ status }) => status)).toEqual(['succeeded', 'not-finished']);
    expect(currentStep(run)).toBeUndefined();
  });
});

const recorded = (name: string) =>
  buildRunHistory(
    (
      JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', `history-${name}.json`), 'utf8')) as {
        Events: DurableHistoryEvent[];
      }
    ).Events
  );
const tree = (history: ReturnType<typeof buildRunHistory>) =>
  flattenRunSteps(history.steps).map(({ step, depth }) => [depth, step.subType, step.displayName, step.status]);

describe('nested operations recorded on AWS', () => {
  test('waitForCallback answered: a named context with an unnamed callback and submitter', () => {
    const run = recorded('callback-success');
    expect(run.status).toBe('SUCCEEDED');
    expect(tree(run)).toEqual([
      [0, 'WaitForCallback', 'approval', 'succeeded'],
      [1, 'Callback', 'approval (callback)', 'succeeded'],
      [1, 'Step', 'approval (submitter)', 'succeeded'],
      [0, 'Step', 'after-approval', 'succeeded']
    ]);
    const callback = run.steps[0].children[0];
    expect(callback.output).toEqual({ value: '{"approved":true,"by":"alice"}', truncated: false });
    expect(callback.callbackId).toStartWith('Ab9hZXiH');
  });

  test('a callback that is waiting is listed for an answer', () => {
    const partial = recorded('callback-success');
    expect(partial.steps).toHaveLength(2);
    const historyEvents = (
      JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'history-callback-success.json'), 'utf8')) as {
        Events: DurableHistoryEvent[];
      }
    ).Events.filter(({ EventId }) => (EventId ?? 0) <= 6);
    const waiting = buildRunHistory(historyEvents);
    expect(pendingCallbacks(waiting).map(({ displayName }) => displayName)).toEqual(['approval (callback)']);
    expect(currentStep(waiting)?.displayName).toBe('approval (callback)');
  });

  test('waitForCallback that timed out', () => {
    const run = recorded('callback-timeout');
    expect(run.error).toEqual({ type: 'CallbackTimeoutError', message: 'Callback timed out' });
    expect(tree(run).slice(0, 2)).toEqual([
      [0, 'WaitForCallback', 'approval', 'failed'],
      [1, 'Callback', 'approval (callback)', 'timed-out']
    ]);
  });

  test('parallel with a failing branch: the run succeeds and the branch that never ended is not finished', () => {
    const run = recorded('parallel');
    expect(run.status).toBe('SUCCEEDED');
    expect(tree(run)).toEqual([
      [0, 'Parallel', 'fan-out', 'succeeded'],
      [1, 'ParallelBranch', 'branch-ok', 'succeeded'],
      [2, 'Step', 'ok-step', 'succeeded'],
      [1, 'ParallelBranch', 'branch-fails', 'failed'],
      [2, 'Step', 'bad-step', 'failed'],
      [1, 'ParallelBranch', 'branch-waits', 'not-finished'],
      [2, 'Wait', 'short-wait', 'not-finished'],
      [0, 'Step', 'summarize', 'succeeded']
    ]);
  });

  test('map items are nested under the map', () => {
    const run = recorded('map');
    expect(run.steps[0]).toMatchObject({ subType: 'Map', name: 'process-items' });
    expect(run.steps[0].children.map(({ name, subType, children }) => [name, subType, children[0].name])).toEqual([
      ['item-1', 'MapIteration', 'square-1'],
      ['item-2', 'MapIteration', 'square-2'],
      ['item-3', 'MapIteration', 'square-3'],
      ['item-4', 'MapIteration', 'square-4'],
      ['item-5', 'MapIteration', 'square-5']
    ]);
  });

  test('a child context and an invoke of another workflow', () => {
    expect(tree(recorded('child-context'))[0]).toEqual([0, 'RunInChildContext', 'billing', 'succeeded']);
    const [invoke] = recorded('invoke').steps;
    expect(invoke).toMatchObject({
      kind: 'invoke',
      status: 'succeeded',
      invokedFunction: 'stp-dw-spike-01499-leaf:live'
    });
    expect(recorded('invoke-without-permission').steps[0].errors[0].type).toBe('AccessDeniedException');
  });

  test('waitForCondition: each check is an attempt; it is done after the last one', () => {
    const run = recorded('wait-for-condition');
    expect(run.steps[0]).toMatchObject({ subType: 'WaitForCondition', status: 'succeeded', attempts: 3 });
    const historyEvents = (
      JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'history-wait-for-condition.json'), 'utf8')) as {
        Events: DurableHistoryEvent[];
      }
    ).Events.filter(({ EventId }) => (EventId ?? 0) <= 4);
    expect(buildRunHistory(historyEvents).steps[0]).toMatchObject({
      status: 'waiting',
      output: { value: '1' },
      nextAttemptAt: '2026-11-30T01:21:29.034Z'
    });
  });

  test('a paused run, and the same run after two resumes', () => {
    const paused = recorded('pause-paused');
    expect(paused).toMatchObject({ status: 'PAUSED', pauseReason: 'Step "gate" failed attempt 1' });
    expect(paused.steps.map(({ name, status }) => [name, status])).toEqual([
      ['before-gate', 'succeeded'],
      ['gate', 'paused']
    ]);
    expect(currentStep(paused)?.name).toBe('gate');

    const resumed = recorded('pause-resumed');
    expect(resumed.status).toBe('SUCCEEDED');
    expect(resumed.pauseReason).toBeUndefined();
    expect(resumed.steps[1]).toMatchObject({ name: 'gate', status: 'succeeded', attempts: 3 });
    expect(resumed.steps[1].errors).toHaveLength(2);
  });

  test('a crash while the code loads shows only as invocation errors', () => {
    const run = recorded('init-error');
    expect(run.status).toBe('FAILED');
    expect(run.steps).toEqual([]);
    expect(run.invocations).toHaveLength(4);
    expect(run.invocations.every(({ error }) => error?.type === 'Runtime.UserCodeSyntaxError')).toBe(true);
  });

  test('a stopped run leaves its wait open', () => {
    const run = recorded('stopped');
    expect(run.status).toBe('STOPPED');
    expect(run.steps.map(({ status }) => status)).toEqual(['succeeded', 'not-finished']);
  });

  test('events arrive out of order and are sorted by id', () => {
    const historyEvents = (
      JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'history-step-wait-step.json'), 'utf8')) as {
        Events: DurableHistoryEvent[];
      }
    ).Events;
    expect(buildRunHistory(historyEvents.toReversed())).toEqual(buildRunHistory(historyEvents));
  });
});

describe('a step whose start AWS saved late', () => {
  const at = (millis: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, 0, millis)).toISOString();
  let eventId = 0;
  const event = (EventType: string, millis: number, fields: Partial<DurableHistoryEvent> = {}) =>
    ({ EventType, EventId: ++eventId, EventTimestamp: at(millis), ...fields }) as DurableHistoryEvent;
  const step = (phase: 'Started' | 'Succeeded', millis: number, id: string) =>
    event(`Step${phase}`, millis, { SubType: 'Step', Id: id, Name: id });
  const invocation = (from: number, to: number, requestId: string) =>
    event('InvocationCompleted', to, {
      InvocationCompletedDetails: { StartTimestamp: at(from), EndTimestamp: at(to), RequestId: requestId }
    });

  test('the first step of an invocation on a new instance reads as a lower bound; warm steps do not', () => {
    const run = buildRunHistory([
      event('ExecutionStarted', 0, { Id: 'run', Name: 'cold' }),
      step('Started', 1_446, 'load-user'),
      step('Succeeded', 1_546, 'load-user'),
      step('Started', 1_590, 'send-welcome'),
      step('Succeeded', 2_490, 'send-welcome'),
      invocation(46, 2_540, 'cold-request'),
      step('Started', 60_190, 'send-tips'),
      step('Succeeded', 61_590, 'send-tips'),
      invocation(60_000, 61_600, 'warm-request')
    ]);
    expect(
      run.steps.map(({ name, durationMs, durationIsLowerBound }) => ({ name, durationMs, durationIsLowerBound }))
    ).toEqual([
      { name: 'load-user', durationMs: 100, durationIsLowerBound: true },
      { name: 'send-welcome', durationMs: 900, durationIsLowerBound: undefined },
      { name: 'send-tips', durationMs: 1_400, durationIsLowerBound: undefined }
    ]);
  });

  test('a first start saved together with its end is not marked, nor the steps after it', () => {
    const run = buildRunHistory([
      event('ExecutionStarted', 0, { Id: 'run', Name: 'mixed' }),
      step('Started', 1_400, 'instant'),
      step('Succeeded', 1_400, 'instant'),
      step('Started', 1_450, 'flaky'),
      event('StepFailed', 2_450, {
        SubType: 'Step',
        Id: 'flaky',
        Name: 'flaky',
        StepFailedDetails: { RetryDetails: { CurrentAttempt: 1, NextAttemptDelaySeconds: 1 } }
      }),
      invocation(40, 2_500, 'first'),
      step('Started', 4_100, 'flaky'),
      step('Succeeded', 5_100, 'flaky'),
      invocation(3_500, 5_150, 'second')
    ]);
    expect(run.steps.map(({ durationIsLowerBound }) => durationIsLowerBound)).toEqual([undefined, undefined]);
  });
});
