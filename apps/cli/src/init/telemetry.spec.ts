import { describe, expect, test } from 'bun:test';
import type { WizardState } from './server/wizard-server';
import { initTelemetryEvent } from './telemetry';

const state = (changes: Partial<WizardState> = {}): WizardState => ({
  phase: 'ready',
  projectName: 'orders',
  timeline: [],
  answers: {},
  ...changes
});

describe('how far an init session got', () => {
  test('a wizard that was only opened is a result too', () => {
    expect(initTelemetryEvent(state(), { presentation: 'browser' })).toMatchObject({ reached: 'opened' });
  });

  test.each([
    ['Claude Code exited before it finished (exit code 1): Credit balance is too low.', 'agent_limit'],
    ['Codex exited before it finished (exit code 2): no such file /home/jane/orders', 'agent_exited'],
    ["Couldn't read the project.", 'other']
  ] as const)('a failed analysis says why with a fixed label: %s', (error, label) => {
    const event = initTelemetryEvent(state({ phase: 'failed', error }), {
      presentation: 'browser',
      problems: { failedActions: ['analysis'], pageCrashes: 0 }
    });
    expect(event).toMatchObject({
      reached: 'analysis_failed',
      analysis_failure: label,
      failed_actions: ['analysis'],
      page_crashes: 0
    });
    expect(JSON.stringify(event)).not.toContain('jane');
  });
});
