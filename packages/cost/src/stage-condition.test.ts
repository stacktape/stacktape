import { describe, expect, test } from 'bun:test';
import { stageConditionLine, stageConditionValue, typescriptValue } from './stage-condition';

describe('stage condition', () => {
  test('other stages keep the value the stage has now', () => {
    expect(
      stageConditionLine(
        {
          path: ['resources', 'db', 'properties', 'engine', 'properties', 'primaryInstance', 'multiAz'],
          expect: [{ state: 'present', value: true }],
          set: { state: 'present', value: false }
        },
        'staging'
      )
    ).toBe("multiAz: stage === 'staging' ? false : true // other stages: keep the value your config gives them now");
  });

  test('other stages keep the written value a rule expects, and an option only ever left out stays out', () => {
    // Absent listed first means the default; writing the value out keeps it whatever the default is.
    expect(
      stageConditionValue(
        { expect: [{ state: 'absent' }, { state: 'present', value: false }], set: { state: 'present', value: true } },
        'pr-10'
      )
    ).toBe("stage === 'pr-10' ? true : false");
    expect(
      stageConditionValue({ expect: [{ state: 'absent' }], set: { state: 'present', value: 'ha-ec2' } }, 'dev')
    ).toBe("stage === 'dev' ? 'ha-ec2' : undefined");
  });

  test('a stage name is quoted as a string, whatever it holds', () => {
    expect(stageConditionValue({ expect: [{ state: 'absent' }], set: { state: 'absent' } }, "o'brien\\dev")).toBe(
      "stage === 'o\\'brien\\\\dev' ? undefined : undefined"
    );
  });

  test('an object is written as TypeScript, and a long one breaks onto lines as Prettier writes it', () => {
    const sleep = {
      expect: [{ state: 'absent' as const }],
      set: {
        state: 'present' as const,
        value: { awakeHours: { timezone: 'UTC', days: ['mon', 'tue'], from: '08:00', to: '19:00' } }
      }
    };
    expect(stageConditionValue(sleep, 'staging')).toBe(
      "stage === 'staging' ? { awakeHours: { timezone: 'UTC', days: ['mon', 'tue'], from: '08:00', to: '19:00' } } : undefined"
    );
    expect(stageConditionValue(sleep, 'staging', { indent: 4, maxWidth: 100 })).toBe(
      [
        '',
        "      stage === 'staging'",
        "        ? { awakeHours: { timezone: 'UTC', days: ['mon', 'tue'], from: '08:00', to: '19:00' } }",
        '        : undefined'
      ].join('\n')
    );
    expect(stageConditionValue(sleep, 'staging', { indent: 4, maxWidth: 60 })).toBe(
      [
        '',
        "      stage === 'staging'",
        '        ? {',
        '            awakeHours: {',
        "              timezone: 'UTC',",
        "              days: ['mon', 'tue'],",
        "              from: '08:00',",
        "              to: '19:00'",
        '            }',
        '          }',
        '        : undefined'
      ].join('\n')
    );
  });

  test('keys that are not identifiers are quoted', () => {
    expect(typescriptValue({ 'a-b': 1, ok: null, list: [] })).toBe("{ 'a-b': 1, ok: null, list: [] }");
  });
});
