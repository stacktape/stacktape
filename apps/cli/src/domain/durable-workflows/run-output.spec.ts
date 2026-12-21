import { describe, expect, test } from 'bun:test';
import type { DurableHistoryEvent } from './run-history';
import executionFailed from './__fixtures__/execution-retries-failed.json';
import retriesFailed from './__fixtures__/history-retries-failed.json';
import callbackSuccess from './__fixtures__/history-callback-success.json';
import stepWaitStep from './__fixtures__/history-step-wait-step.json';
import { buildRunHistory } from './run-history';
import {
  formatDuration,
  formatRunDetail,
  formatRunSteps,
  toRunDetail,
  toRunSummary,
  versionFromFunctionArn
} from './run-output';

const formatTime = (iso: string) => iso.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

describe('run output', () => {
  test('a run waiting for an answer names the step, never the callback ID', () => {
    const waiting = buildRunHistory(
      (callbackSuccess.Events as DurableHistoryEvent[]).filter(({ EventId }) => (EventId ?? 0) <= 6)
    );
    const callbackId = waiting.steps[0]!.children[0]!.callbackId!;
    expect(callbackId).toStartWith('Ab9hZXiH');
    const detail = toRunDetail({ DurableExecutionName: 'run-1', Status: 'RUNNING' }, waiting);
    expect(detail.waitingCallbacks).toEqual([
      expect.objectContaining({ stepId: waiting.steps[0]!.children[0]!.id, displayName: 'approval (callback)' })
    ]);
    const text = formatRunDetail({ workflowName: 'jobs', detail, history: waiting }, { formatTime });
    expect(JSON.stringify(detail)).not.toContain(callbackId);
    expect(text).not.toContain(callbackId);
    expect(text).toContain(`step id: ${waiting.steps[0]!.children[0]!.id}`);
  });

  test('summary of a listed run', () => {
    expect(
      toRunSummary({
        DurableExecutionArn:
          'arn:aws:lambda:eu-west-1:977946299200:function:fn:2/durable-execution/run-b/8819ee75-b8ed-37a4-bf20-13ad6e628900',
        DurableExecutionName: 'run-b',
        FunctionArn: 'arn:aws:lambda:eu-west-1:977946299200:function:fn:2',
        Status: 'SUCCEEDED',
        StartTimestamp: '2026-11-30T00:53:37.736000+01:00',
        EndTimestamp: '2026-11-30T00:54:29.584000+01:00'
      })
    ).toEqual({
      runId: 'run-b',
      status: 'SUCCEEDED',
      startedAt: '2026-11-29T23:53:37.736Z',
      endedAt: '2026-11-29T23:54:29.584Z',
      durationMs: 51_848,
      codeVersion: '2',
      runArn:
        'arn:aws:lambda:eu-west-1:977946299200:function:fn:2/durable-execution/run-b/8819ee75-b8ed-37a4-bf20-13ad6e628900'
    });
    expect(versionFromFunctionArn('arn:aws:lambda:eu-west-1:1:function:fn')).toBeUndefined();
    expect(
      toRunSummary(
        { DurableExecutionName: 'r', Status: 'RUNNING', StartTimestamp: '2026-11-30T10:00:00Z' },
        Date.parse('2026-11-30T10:00:30Z')
      ).durationMs
    ).toBe(30_000);
  });

  test('a failed run in JSON and as text', () => {
    const history = buildRunHistory(retriesFailed.Events as DurableHistoryEvent[]);
    const detail = toRunDetail(executionFailed, history);
    expect(detail).toMatchObject({
      runId: 'run-fail',
      status: 'FAILED',
      codeVersion: '1',
      input: { fail: true },
      error: { type: 'StepError', message: 'boom from v1' },
      waitingCallbacks: []
    });
    expect(detail.steps[0]).toMatchObject({ name: 'first', kind: 'step', status: 'failed', attempts: 6 });
    expect(detail.invocations).toHaveLength(6);

    expect(formatRunDetail({ workflowName: 'onboarding', detail, history }, { formatTime })).toBe(
      [
        'onboarding run run-fail',
        'Failed · started 2026-11-29 23:53:24 UTC · took 56.5 s · code version 1',
        '',
        'Steps',
        '  failed        first  55.4 s, 6 attempts',
        '                  all 6 attempts failed: Error: boom from v1',
        '',
        'Input',
        '  {',
        '    "fail": true',
        '  }',
        '',
        'Error',
        '  StepError: boom from v1'
      ].join('\n')
    );
  });

  test('a waiting run as text', () => {
    const events = (stepWaitStep.Events as DurableHistoryEvent[]).filter(({ EventId }) => (EventId ?? 0) <= 5);
    const history = buildRunHistory(events);
    const detail = toRunDetail(
      {
        DurableExecutionName: 'run-a',
        Status: 'RUNNING',
        StartTimestamp: '2026-11-30T00:53:24.224000+01:00',
        FunctionArn: 'arn:aws:lambda:eu-west-1:1:function:fn:1',
        InputPayload: '{"order":1}'
      },
      history,
      Date.parse('2026-11-29T23:53:44.224Z')
    );
    expect(formatRunDetail({ workflowName: 'onboarding', detail, history }, { formatTime })).toContain(
      [
        'Steps',
        '  done          first  1 s',
        '                  output: {"code":"v1","at":1795996404818}',
        '  waiting       pause  wait  until 2026-11-29 23:54:15 UTC'
      ].join('\n')
    );
  });

  test('durations', () => {
    expect([450, 1008, 56_508, 61_000, 3 * 86_400_000 + 2 * 3_600_000 + 5000].map(formatDuration)).toEqual([
      '0.5 s',
      '1 s',
      '56.5 s',
      '1 min 1 s',
      '3 d 2 h'
    ]);
  });
});

test('show says when a duration is only a lower bound, and why', () => {
  const history = buildRunHistory([
    { EventType: 'ExecutionStarted', EventId: 1, EventTimestamp: '2026-12-01T12:00:00.000Z', Id: 'run', Name: 'cold' },
    {
      EventType: 'StepStarted',
      EventId: 2,
      EventTimestamp: '2026-12-01T12:00:01.446Z',
      SubType: 'Step',
      Id: 'a',
      Name: 'load-user'
    },
    {
      EventType: 'StepSucceeded',
      EventId: 3,
      EventTimestamp: '2026-12-01T12:00:01.546Z',
      SubType: 'Step',
      Id: 'a',
      Name: 'load-user'
    },
    {
      EventType: 'InvocationCompleted',
      EventId: 4,
      EventTimestamp: '2026-12-01T12:00:01.600Z',
      InvocationCompletedDetails: {
        StartTimestamp: '2026-12-01T12:00:00.046Z',
        EndTimestamp: '2026-12-01T12:00:01.600Z',
        RequestId: 'cold-request'
      }
    }
  ]);
  expect(formatRunSteps(history.steps)).toEqual(['  done          load-user  at least 0.1 s']);
  expect(toRunDetail({ DurableExecutionArn: 'arn', Status: 'RUNNING' } as never, history).steps[0]).toMatchObject({
    durationMs: 100,
    durationIsLowerBound: true
  });
  expect(
    formatRunDetail({ workflowName: 'onboarding', detail: { runId: 'cold', status: 'RUNNING' } as never, history })
  ).toContain('"at least": AWS may have saved the step\'s start late, so the step may have run longer.');
});
