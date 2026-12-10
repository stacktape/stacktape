import { describe, expect, test } from 'bun:test';
import { rerunRunId } from './rerun.js';

const FUNCTION = 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-jobs';
const runArn = (name: string, version = '3', uuid = '0b1c-uuid') =>
  `${FUNCTION}:${version}/durable-execution/${name}/${uuid}`;
const RUN_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

describe('rerunRunId', () => {
  test.each([
    ['onboarding-u_1', /^onboarding-u_1-rerun-[0-9a-z]{16}$/],
    ['x'.repeat(64), new RegExp(`^${'x'.repeat(41)}-rerun-[0-9a-z]{16}$`)]
  ])('%s', (name, expected) => {
    const id = rerunRunId(runArn(name));
    expect(id).toMatch(expected);
    expect(RUN_NAME.test(id)).toBe(true);
  });

  test('a rerun of a rerun replaces the suffix', () => {
    const first = rerunRunId(runArn('onboarding-u_1'));
    const second = rerunRunId(runArn(first, '4', 'other-uuid'));
    expect(second).toMatch(/^onboarding-u_1-rerun-[0-9a-z]{16}$/);
    expect(second).not.toBe(first);
  });

  test('the same original always gets the same ID', () => {
    expect(rerunRunId(runArn('run-1'))).toBe(rerunRunId(runArn('run-1')));
  });

  test('different originals get different IDs: one name on two versions, and a later run with the same name', () => {
    const ids = new Set([runArn('run-1'), runArn('run-1', '4'), runArn('run-1', '3', 'later-uuid')].map(rerunRunId));
    expect(ids.size).toBe(3);
  });

  test('10,000 originals whose names share their first 64 characters get 10,000 IDs', () => {
    const prefix = 'p'.repeat(64);
    const ids = new Set(Array.from({ length: 10_000 }, (_, index) => rerunRunId(runArn(prefix, '1', `uuid-${index}`))));
    expect(ids.size).toBe(10_000);
  });

  test('refuses anything that is not a run ARN', () => {
    expect(() => rerunRunId('run-1')).toThrow(TypeError);
    expect(() => rerunRunId(`${FUNCTION}:3`)).toThrow(TypeError);
  });
});
