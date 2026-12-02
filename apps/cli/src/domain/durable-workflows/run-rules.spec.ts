import { describe, expect, test } from 'bun:test';
import type { RunStep } from './run-history';
import {
  chooseCallback,
  isMutableRunQualifier,
  isRunOfFunction,
  parseFunctionArn,
  parseRunArn,
  parseSince,
  productionConfirmation,
  stacktapeWorkflowRefusal
} from './run-rules';

const FUNCTION = 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-jobs';
const runArn = (runId: string, version = '3', fn = FUNCTION) => `${fn}:${version}/durable-execution/${runId}/0b1c-uuid`;

describe('--since', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  test.each([
    ['30m', '2026-11-30T11:30:00.000Z'],
    ['24h', '2026-11-29T12:00:00.000Z'],
    ['7d', '2026-11-23T12:00:00.000Z'],
    ['90s', '2026-11-30T11:58:30.000Z'],
    ['2026-11-30T08:00:00Z', '2026-11-30T08:00:00.000Z']
  ])('%s', (value, expected) => {
    expect(parseSince(value, now)?.toISOString()).toBe(expected);
  });
  test('unreadable values', () => {
    expect(parseSince('yesterday', now)).toBeUndefined();
    expect(parseSince('5w', now)).toBeUndefined();
  });
});

describe('ARNs', () => {
  const workflow = { region: 'eu-west-1', accountId: '123456789012', functionName: 'shop-prod-jobs' };

  test('reads function and run ARNs', () => {
    expect(parseFunctionArn(`${FUNCTION}:stp-live`)).toEqual({ ...workflow, qualifier: 'stp-live' });
    expect(parseFunctionArn(FUNCTION)).toEqual(workflow);
    expect(parseRunArn(runArn('run-1'))).toEqual({ ...workflow, qualifier: '3', runId: 'run-1' });
    expect(parseRunArn(runArn('run-1', '$LATEST'))?.qualifier).toBe('$LATEST');
    expect(parseRunArn(FUNCTION)).toBeUndefined();
    expect(parseRunArn('arn:aws:lambda:eu-west-1:123:function:x:1/durable-execution/a/b')).toBeUndefined();
  });

  test.each([
    ['the selected workflow', runArn('run-1'), true],
    ['another function', runArn('run-1', '3', FUNCTION.replace('shop-prod-jobs', 'other-prod-jobs')), false],
    ['a function whose name starts the same', runArn('run-1', '3', `${FUNCTION}-copy`), false],
    ['another account', runArn('run-1', '3', FUNCTION.replace('123456789012', '210987654321')), false],
    ['another region', runArn('run-1', '3', FUNCTION.replace('eu-west-1', 'us-east-1')), false],
    ['a function ARN, not a run', `${FUNCTION}:3`, false],
    ['garbage', 'arn:aws:lambda:x', false]
  ])('a run of %s', (_, arn, expected) => {
    expect(isRunOfFunction(arn, workflow)).toBe(expected);
  });

  test('only a version number pins a run', () => {
    expect(isMutableRunQualifier('3')).toBe(false);
    expect(isMutableRunQualifier('$LATEST')).toBe(true);
    expect(isMutableRunQualifier('stp-live')).toBe(true);
  });
});

describe('callback choice', () => {
  const callback = (id: string, name = 'approval'): RunStep => ({
    id,
    displayName: `${name} (callback)`,
    kind: 'callback',
    status: 'waiting-for-callback',
    callbackId: `secret-${id}`,
    errors: [],
    children: []
  });
  const named = (id: string, name: string): RunStep => ({ ...callback(id, name), name, displayName: name });

  test('the only waiting callback', () => {
    expect(chooseCallback([callback('a')])).toMatchObject({ ok: true, step: { id: 'a', callbackId: 'secret-a' } });
  });
  test('a requested step must wait in this run, by its ID, name or display name', () => {
    const waiting = [named('a', 'manager'), named('b', 'finance')];
    expect(chooseCallback(waiting, 'b')).toMatchObject({ ok: true, step: { id: 'b' } });
    expect(chooseCallback(waiting, 'finance')).toMatchObject({ ok: true, step: { id: 'b' } });
    expect(chooseCallback([callback('c')], 'approval (callback)')).toMatchObject({ ok: true, step: { id: 'c' } });
    expect(chooseCallback(waiting, 'z')).toMatchObject({ ok: false, reason: 'not-waiting' });
  });
  test('two approvals asked at once are chosen by the name the code gave waitForCallback', () => {
    const waiting = [callback('a', 'manager-approval'), callback('b', 'finance-approval')];
    expect(chooseCallback(waiting, 'finance-approval')).toMatchObject({ ok: true, step: { id: 'b' } });
    expect(chooseCallback(waiting, 'manager-approval')).toMatchObject({ ok: true, step: { id: 'a' } });
  });
  test('a name shared by several waiting steps needs the step ID', () => {
    expect(chooseCallback([named('a', 'item'), named('b', 'item')], 'item')).toMatchObject({
      ok: false,
      reason: 'ambiguous'
    });
  });
  test('none or several waiting', () => {
    expect(chooseCallback([])).toMatchObject({ ok: false, reason: 'none-waiting' });
    expect(chooseCallback([callback('a'), callback('b')])).toMatchObject({ ok: false, reason: 'several-waiting' });
  });
});

describe('changing runs in production', () => {
  test.each<[Parameters<typeof productionConfirmation>[0], ReturnType<typeof productionConfirmation>]>([
    [{ production: false, canAsk: false }, 'none'],
    [{ production: true, canAsk: true }, 'ask'],
    // Agent mode, CI and machine output cannot answer a prompt.
    [{ production: true, canAsk: false }, 'refuse'],
    [{ production: true, canAsk: false, autoConfirmOperation: true }, 'none']
  ])('%o → %s', (input, expected) => {
    expect(productionConfirmation(input)).toBe(expected);
  });
});

describe('a workflow Stacktape runs itself', () => {
  test('commands that change runs are refused, with what to use instead', () => {
    expect(
      stacktapeWorkflowRefusal({ workflowName: 'stp_stagePower', stacktapeFeature: 'stage-power', command: 'start' })
    ).toEqual({
      message: '"stp_stagePower" is a workflow that Stacktape runs itself, so `workflow start` cannot be used on it.',
      hint: 'Stacktape puts the stage to sleep and wakes it with this workflow. Use `stacktape stage sleep`, `stacktape stage wake` and `stacktape stage status` instead.'
    });
    // A feature of a newer CLI is refused too: this version cannot know what its runs change.
    expect(
      stacktapeWorkflowRefusal({ workflowName: 'stp_new', stacktapeFeature: 'something-new', command: 'stop' })?.hint
    ).toBe('It belongs to a feature of a newer Stacktape version. Update Stacktape to manage it.');
  });

  test("a user's workflow is not refused", () => {
    expect(
      stacktapeWorkflowRefusal({ workflowName: 'onboarding', stacktapeFeature: undefined, command: 'start' })
    ).toBeUndefined();
  });
});
