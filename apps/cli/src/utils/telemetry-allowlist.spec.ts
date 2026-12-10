import { describe, expect, test } from 'bun:test';
import { getTimeZone, isCiEnvironment, toAccountFreeTelemetryProperties } from './telemetry-allowlist';

describe('toAccountFreeTelemetryProperties', () => {
  test('keeps only the allowlisted fields', () => {
    expect(
      toAccountFreeTelemetryProperties({
        app: 'cli',
        app_version: '4.0.0',
        command: 'deploy',
        outcome: 'error',
        error_code: 'CONFIG_NEEDS_CONSOLE',
        platform: 'linux',
        arch: 'x64',
        is_ci: false,
        args_keys: ['projectName', 'stage'],
        invocation_id: '2026-11-17T10-00-00-000_abc',
        locale: 'sk-SK',
        timezone: 'Europe/Bratislava',
        stackName: 'shop-production',
        message: 'Stack shop-production failed'
      })
    ).toEqual({
      app: 'cli',
      app_version: '4.0.0',
      command: 'deploy',
      outcome: 'error',
      error_code: 'CONFIG_NEEDS_CONSOLE',
      platform: 'linux',
      arch: 'x64',
      is_ci: false,
      timezone: 'Europe/Bratislava'
    });
  });

  test('leaves out a time zone the runtime did not report', () => {
    expect(toAccountFreeTelemetryProperties({ command: 'deploy', timezone: undefined })).toEqual({ command: 'deploy' });
  });
});

describe('getTimeZone', () => {
  test.each([
    ['Europe/Prague', 'Europe/Prague'],
    ['America/Argentina/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
    ['Etc/GMT+1', 'Etc/GMT+1'],
    // An alias stays as the runtime reported it.
    ['Asia/Calcutta', 'Asia/Calcutta'],
    ['UTC', 'UTC'],
    [undefined, undefined],
    ['', undefined],
    ['Etc/Unknown', undefined],
    ['Mars/Olympus_Mons', undefined],
    ['/home/synthetic-user/zoneinfo', undefined],
    [':/etc/localtime', undefined],
    ['CET-1CEST,M3.5.0,M10.5.0/3', undefined],
    [`Europe/${'x'.repeat(80)}`, undefined]
  ] as const)('%p -> %p', (reported, expected) => {
    expect(getTimeZone(() => reported)).toBe(expected);
  });

  test('a runtime that throws reports no time zone', () => {
    expect(
      getTimeZone(() => {
        throw new RangeError('no ICU data');
      })
    ).toBeUndefined();
  });

  test('reads the time zone of this process', () => {
    expect(getTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('isCiEnvironment', () => {
  test.each([
    [{}, false],
    [{ CI: '' }, false],
    [{ CI: 'false' }, false],
    [{ CI: '0' }, false],
    [{ CI: 'true' }, true],
    [{ CI: '1' }, true]
  ] as const)('%p', (environment, expected) => {
    expect(isCiEnvironment(environment)).toBe(expected);
  });
});
