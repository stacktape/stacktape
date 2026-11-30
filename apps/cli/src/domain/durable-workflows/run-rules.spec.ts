import { describe, expect, test } from 'bun:test';
import type { RunStep } from './run-history';
import { chooseCallback, parseSince, rerunRunId, RUN_ID_PATTERN } from './run-rules';

describe('rerun ids', () => {
  const random = () => 'ffffffffffff';
  test.each([
    ['onboarding-u_1', 'onboarding-u_1-rerun-thnxtr'],
    ['onboarding-u_1-rerun-abc123', 'onboarding-u_1-rerun-thnxtr'],
    ['x'.repeat(64), `${'x'.repeat(51)}-rerun-thnxtr`],
    ['0f2a6c4e-3b1d-4c5e-9f7a-1b2c3d4e5f60', '0f2a6c4e-3b1d-4c5e-9f7a-1b2c3d4e5f60-rerun-thnxtr']
  ])('%s → %s', (runId, expected) => {
    const rerun = rerunRunId(runId, random);
    expect(rerun).toBe(expected);
    expect(RUN_ID_PATTERN.test(rerun)).toBe(true);
  });

  test('two reruns of one run get different ids', () => {
    expect(rerunRunId('run-1')).not.toBe(rerunRunId('run-1'));
  });
});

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

describe('callback choice', () => {
  const callback = (callbackId: string): RunStep => ({
    id: callbackId,
    displayName: 'approval (callback)',
    kind: 'callback',
    status: 'waiting-for-callback',
    callbackId,
    errors: [],
    children: []
  });
  test('the only waiting callback', () => {
    expect(chooseCallback([callback('a')])).toEqual({ ok: true, callbackId: 'a' });
  });
  test('a requested callback must wait in this run', () => {
    expect(chooseCallback([callback('a'), callback('b')], 'b')).toEqual({ ok: true, callbackId: 'b' });
    expect(chooseCallback([callback('a')], 'z')).toMatchObject({ ok: false, reason: 'not-in-run' });
  });
  test('none or several waiting', () => {
    expect(chooseCallback([])).toMatchObject({ ok: false, reason: 'none-waiting' });
    expect(chooseCallback([callback('a'), callback('b')])).toMatchObject({ ok: false, reason: 'several-waiting' });
  });
});
