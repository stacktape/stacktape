import { describe, expect, it } from 'bun:test';
import type { WizardState } from './session';
import { fileSleepOf, sleepOffReason } from './stage-sleep';

const stateOf = (yaml: string, edited?: string): WizardState => ({
  phase: 'reviewing',
  projectName: 'shop',
  timeline: [],
  answers: {},
  composition: { resources: {}, provenance: {}, gaps: [], unsetSettings: [], deployable: true, configText: { yaml } },
  ...(edited === undefined ? {} : { configEdit: { yaml: edited } })
});

const ASLEEP = 'stackConfig:\n  sleep:\n    whenIdle: true\n';

describe('the sleep in the file', () => {
  it('is read from the file the page goes by', () => {
    expect(fileSleepOf(stateOf(ASLEEP))).toEqual({ idleMinutes: 30, stageType: undefined });
    expect(fileSleepOf(stateOf('resources: {}\n', ASLEEP))).toBeDefined();
    expect(fileSleepOf(stateOf(ASLEEP, 'resources: {}\n'))).toBeUndefined();
    expect(fileSleepOf(stateOf('stackConfig:\n  sleep: false\n'))).toBeUndefined();
    expect(fileSleepOf(stateOf('stackConfig: ['))).toBeUndefined();
  });

  it('has the idle time the file sets, and none when it only follows the clock', () => {
    expect(fileSleepOf(stateOf(ASLEEP.replace('true', '{ afterMinutes: 45 }')))?.idleMinutes).toBe(45);
    expect(fileSleepOf(stateOf('stackConfig:\n  sleep: { awakeHours: {} }\n'))).toEqual({ stageType: undefined });
  });
});

const reason = (stage: string, stageType?: string) => sleepOffReason({ idleMinutes: 30, stageType }, stage);

describe('a stage that counts as production', () => {
  it('never sleeps, for the reason the deploy gives', () => {
    expect(reason('production')).toEqual({ because: 'of its name', canBeOverridden: true });
    expect(reason('main')).toEqual({ because: 'its name does not say otherwise', canBeOverridden: true });
    expect(reason('dev', 'production')).toEqual({ because: 'stackConfig.stageType says so', canBeOverridden: false });
  });

  it('is not one called dev or staging, or one the file calls non-production', () => {
    expect([reason('dev'), reason('staging'), reason('main', 'non-production')]).toEqual([
      undefined,
      undefined,
      undefined
    ]);
  });
});
