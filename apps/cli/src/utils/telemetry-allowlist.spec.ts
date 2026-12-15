import { describe, expect, test } from 'bun:test';
import { ANALYTICS_EVENTS } from '@stacktape/analytics/events';
import {
  ACCOUNT_FREE_TELEMETRY_FIELDS,
  getTimeZone,
  isCiEnvironment,
  toAccountFreeTelemetryProperties
} from './telemetry-allowlist';

/** Written out, so that a field added to the allowlist also has to be added here and to the public telemetry page. */
const common = ['app', 'environment', 'schema_version', 'app_version', 'internal'];
const expectedFields = {
  cli_command_completed: [
    ...common,
    ...['command', 'outcome', 'error_code', 'error_category', 'failed_phase'],
    ...['aws_error_code', 'failed_resource_types', 'duration_ms', 'resource_types', 'resource_count'],
    ...['platform', 'arch', 'is_ci', 'is_tty', 'agent', 'host_kind', 'timezone', 'invocation_id']
  ],
  init_completed: [
    ...common,
    ...['invocation_id', 'presentation', 'agent', 'agent_skipped', 'mode', 'capacity', 'availability'],
    ...[
      'data_protection',
      'database_access',
      'reached',
      'analysis_failure',
      'failed_actions',
      'page_crashes',
      'frameworks',
      'dependency_kinds',
      'resource_types'
    ],
    ...['service_count', 'decision_count', 'decisions_changed', 'preferences_changed', 'gap_count'],
    ...['analysis_duration_ms', 'deploy_duration_ms', 'repairs', 'deploy_error_code', 'existing_deployment_tools'],
    ...['verification', 'verification_passed_services', 'verification_failed_services'],
    ...['verification_inconclusive_services', 'verification_skipped_services']
  ],
  init_account_box_shown: [...common, 'screen'],
  init_deploy_started_without_account: [...common, 'screen'],
  cli_console_hint_shown: [...common, 'hint']
};

/** Every field any event could carry, plus ones that must never leave without an account. */
const everyField = Object.fromEntries(
  [
    ...new Set(Object.values(expectedFields).flat()),
    ...['args_keys', 'locale', 'ci_provider', 'error_message', 'message', 'stackName', 'projectName', '$groups']
  ].map((field) => [field, field === 'frameworks' ? ['express'] : 'value'])
);

describe('toAccountFreeTelemetryProperties', () => {
  test('the allowlist is the one written out above', () => {
    const sorted = (fields: Record<string, readonly string[]>) =>
      Object.fromEntries(Object.entries(fields).map(([event, names]) => [event, names.toSorted()]));
    expect(sorted(ACCOUNT_FREE_TELEMETRY_FIELDS)).toEqual(sorted(expectedFields));
  });

  test.each(Object.entries(expectedFields))('%s carries exactly its allowlisted fields', (event, fields) => {
    expect(Object.keys(toAccountFreeTelemetryProperties(event, everyField)!).toSorted()).toEqual(fields.toSorted());
  });

  test('no other event is sent', () => {
    for (const event of [...Object.values(ANALYTICS_EVENTS), '$exception', '$identify', '$create_alias']) {
      if (event in expectedFields) continue;
      expect(toAccountFreeTelemetryProperties(event, everyField)).toBeUndefined();
    }
  });

  test('leaves out a time zone the runtime did not report', () => {
    expect(
      toAccountFreeTelemetryProperties('cli_command_completed', { command: 'deploy', timezone: undefined })
    ).toEqual({ command: 'deploy' });
  });

  test('a framework named in free text, as a coding agent may, is reported as other', () => {
    expect(
      toAccountFreeTelemetryProperties('init_completed', {
        frameworks: ['express', 'Acme internal platform', 'acme-checkout-service', 'python']
      })
    ).toEqual({ frameworks: ['express', 'other', 'python'] });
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
