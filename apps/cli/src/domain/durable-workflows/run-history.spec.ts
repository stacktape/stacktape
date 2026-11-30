import { describe, expect, test } from 'bun:test';
import type { DurableHistoryEvent } from './run-history';
import retriesFailed from './__fixtures__/history-retries-failed.json';
import stepWaitStep from './__fixtures__/history-step-wait-step.json';
import { buildRunHistory, currentStep, flattenRunSteps, pendingCallbacks } from './run-history';

const events = (history: { Events: unknown[] }) => history.Events as DurableHistoryEvent[];

describe('history recorded on AWS', () => {
  test('a run with a step, a 50-second wait and a step', () => {
    const run = buildRunHistory(events(stepWaitStep));
    expect(run.status).toBe('SUCCEEDED');
    expect(run.input).toEqual({ value: '{"order":1}', truncated: false });
    expect(JSON.parse(run.output.value).second.code).toBe('v1');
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
    expect(JSON.parse(first.output.value)).toMatchObject({ code: 'v1' });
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
    expect(step.durationMs).toBe(Date.parse(step.endedAt) - Date.parse(step.startedAt));
  });

  test('the same failing run while AWS waits before the third attempt', () => {
    const partial = events(retriesFailed).filter(({ EventId }) => EventId <= 7);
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
      ...events(stepWaitStep).filter(({ EventId }) => EventId <= 5),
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

// Shapes follow the SDK's Event model (ParentId links an operation to the context that started it). Replace them with
// recorded AWS histories once the spike saves them.
describe('nested operations and callbacks', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 10, 30, 10, 0, second));
  let eventId = 0;
  const event = (fields: DurableHistoryEvent): DurableHistoryEvent => ({ EventId: ++eventId, ...fields });
  const history: DurableHistoryEvent[] = [
    event({ EventType: 'ExecutionStarted', Id: 'run', Name: 'run-1', EventTimestamp: at(0) }),
    event({ EventType: 'ContextStarted', SubType: 'Parallel', Id: 'p', Name: 'notify', EventTimestamp: at(1) }),
    event({ EventType: 'ContextStarted', SubType: 'ParallelBranch', Id: 'b1', ParentId: 'p', EventTimestamp: at(1) }),
    event({ EventType: 'ContextStarted', SubType: 'ParallelBranch', Id: 'b2', ParentId: 'p', EventTimestamp: at(1) }),
    event({
      EventType: 'StepStarted',
      SubType: 'Step',
      Id: 's1',
      Name: 'email',
      ParentId: 'b1',
      EventTimestamp: at(2)
    }),
    event({
      EventType: 'StepSucceeded',
      SubType: 'Step',
      Id: 's1',
      Name: 'email',
      ParentId: 'b1',
      EventTimestamp: at(3),
      StepSucceededDetails: { Result: { Payload: '"sent"' }, RetryDetails: { CurrentAttempt: 1 } }
    }),
    event({
      EventType: 'StepStarted',
      SubType: 'Step',
      Id: 's2',
      Name: 'slack',
      ParentId: 'b2',
      EventTimestamp: at(2)
    }),
    event({
      EventType: 'StepFailed',
      SubType: 'Step',
      Id: 's2',
      Name: 'slack',
      ParentId: 'b2',
      EventTimestamp: at(4),
      StepFailedDetails: { Error: { Payload: { ErrorMessage: 'rate limited' } }, RetryDetails: { CurrentAttempt: 1 } }
    }),
    event({ EventType: 'ContextSucceeded', SubType: 'ParallelBranch', Id: 'b1', ParentId: 'p', EventTimestamp: at(4) }),
    event({
      EventType: 'ContextFailed',
      SubType: 'ParallelBranch',
      Id: 'b2',
      ParentId: 'p',
      EventTimestamp: at(4),
      ContextFailedDetails: { Error: { Payload: { ErrorMessage: 'rate limited' } } }
    }),
    event({
      EventType: 'ContextSucceeded',
      SubType: 'Parallel',
      Id: 'p',
      Name: 'notify',
      EventTimestamp: at(5),
      ContextSucceededDetails: { Result: { Payload: '{"successCount":1}' } }
    }),
    event({
      EventType: 'ContextStarted',
      SubType: 'WaitForCallback',
      Id: 'w',
      Name: 'manager-approval',
      EventTimestamp: at(6)
    }),
    event({
      EventType: 'CallbackStarted',
      SubType: 'Callback',
      Id: 'c',
      ParentId: 'w',
      EventTimestamp: at(6),
      CallbackStartedDetails: { CallbackId: 'cb-123', Timeout: 86400 }
    })
  ];

  test('builds a tree and finds the waiting callback', () => {
    const run = buildRunHistory(history);
    expect(run.status).toBe('RUNNING');
    expect(
      flattenRunSteps(run.steps).map(({ step, depth }) => [depth, step.subType, step.name ?? step.id, step.status])
    ).toEqual([
      [0, 'Parallel', 'notify', 'succeeded'],
      [1, 'ParallelBranch', 'b1', 'succeeded'],
      [2, 'Step', 'email', 'succeeded'],
      [1, 'ParallelBranch', 'b2', 'failed'],
      [2, 'Step', 'slack', 'failed'],
      [0, 'WaitForCallback', 'manager-approval', 'running'],
      [1, 'Callback', 'c', 'waiting-for-callback']
    ]);
    expect(
      pendingCallbacks(run).map(({ callbackId, callbackTimeoutSeconds }) => [callbackId, callbackTimeoutSeconds])
    ).toEqual([['cb-123', 86400]]);
    expect(currentStep(run)?.callbackId).toBe('cb-123');
  });

  test('an answered callback carries its result', () => {
    const run = buildRunHistory([
      ...history,
      event({
        EventType: 'CallbackSucceeded',
        SubType: 'Callback',
        Id: 'c',
        ParentId: 'w',
        EventTimestamp: at(9),
        CallbackSucceededDetails: { Result: { Payload: '{"approved":true}' } }
      })
    ]);
    expect(pendingCallbacks(run)).toEqual([]);
    const callback = flattenRunSteps(run.steps).find(({ step }) => step.kind === 'callback').step;
    expect(callback).toMatchObject({ status: 'succeeded', output: { value: '{"approved":true}' }, durationMs: 3000 });
  });
});
