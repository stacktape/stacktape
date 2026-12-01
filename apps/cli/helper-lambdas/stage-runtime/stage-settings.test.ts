import { describe, expect, test } from 'bun:test';
import {
  type StageSettingsContent,
  assertPersistableSettings,
  buildStageSettingsRecord,
  parseStageSettings,
  StageSettingsError
} from './stage-settings';

const content: StageSettingsContent = {
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
  alertChannels: [{ type: 'console-channel', properties: { channelName: 'ops' } }],
  features: { example: { targetFunctionArn: 'arn:aws:lambda:eu-west-1:111111111111:function:shop-staging-api' } }
};

describe('the stage settings record', () => {
  test('the revision depends on the content and not on the order of its keys', () => {
    const reordered = {
      features: content.features,
      alertChannels: content.alertChannels,
      stageType: { positivelyNonProduction: true, source: 'name', type: 'non-production' },
      stack: { region: 'eu-west-1', stage: 'staging', projectName: 'shop', name: 'shop-staging' },
      formatVersion: 1
    } as StageSettingsContent;
    const { revision } = buildStageSettingsRecord(content);
    expect(revision).toMatch(/^[0-9a-f]{20}$/);
    expect(buildStageSettingsRecord(reordered).revision).toBe(revision);
    expect(
      buildStageSettingsRecord({ ...content, stageType: { ...content.stageType, type: 'production' } }).revision
    ).not.toBe(revision);
  });

  test('a record is read only under the revision it was written for', () => {
    const record = buildStageSettingsRecord(content);
    expect(parseStageSettings(JSON.stringify(record), record.revision)).toEqual(record);
    expect(() => parseStageSettings(JSON.stringify(record), 'another-revision')).toThrow(StageSettingsError);
    expect(() => parseStageSettings(JSON.stringify({ ...record, formatVersion: 2 }), record.revision)).toThrow(
      StageSettingsError
    );
    expect(() => parseStageSettings('{', record.revision)).toThrow(StageSettingsError);
  });

  test('a record whose content was changed under its name is refused', () => {
    const record = buildStageSettingsRecord(content);
    // Someone edits the object in the bucket and leaves its key and its revision field as they were.
    const edited = {
      ...record,
      stageType: { ...record.stageType, positivelyNonProduction: true, type: 'non-production' }
    };
    const production = buildStageSettingsRecord({
      ...content,
      stageType: { type: 'production', source: 'explicit', positivelyNonProduction: false }
    });
    const tampered = { ...edited, revision: production.revision };
    expect(() => parseStageSettings(JSON.stringify(tampered), production.revision)).toThrow(/does not match/u);
    expect(() =>
      parseStageSettings(
        JSON.stringify({ ...record, features: { example: { targetFunctionArn: 'other' } } }),
        record.revision
      )
    ).toThrow(/does not match/u);
  });

  test('a record of the wrong shape is refused', () => {
    const shaped = (change: Record<string, unknown>) => {
      const changed = buildStageSettingsRecord({ ...content, ...change } as StageSettingsContent);
      return () => parseStageSettings(JSON.stringify(changed), changed.revision);
    };
    expect(shaped({})).not.toThrow();
    expect(shaped({ stack: { name: 'shop-staging' } })).toThrow(StageSettingsError);
    expect(shaped({ stageType: { type: 'non-production', source: 'name' } })).toThrow(StageSettingsError);
    expect(shaped({ alertChannels: [{ type: 'webhook', properties: { url: 'https://example.com/hook' } }] })).toThrow(
      StageSettingsError
    );
    expect(shaped({ features: { example: 'on' } })).toThrow(StageSettingsError);
  });

  test('a feature persists only the fields it declared, and nothing that looks like a credential or a reference', () => {
    const allowed = ['targetFunctionArn', 'holdSeconds'];
    expect(() =>
      assertPersistableSettings('example', { targetFunctionArn: 'arn', holdSeconds: 5 }, allowed)
    ).not.toThrow();
    expect(() => assertPersistableSettings('example', { targetFunctionArn: 'arn', environment: [] }, allowed)).toThrow(
      /environment/u
    );
    expect(() => assertPersistableSettings('example', { targetFunctionArn: { Ref: 'MyFunction' } }, allowed)).toThrow(
      /CloudFormation/u
    );
    expect(() =>
      assertPersistableSettings('example', { targetFunctionArn: { nested: { dbPassword: 'x' } } }, allowed)
    ).toThrow(/dbPassword/u);
    expect(() =>
      assertPersistableSettings('example', { targetFunctionArn: "$Secret('db.password')" }, allowed)
    ).toThrow(/directive/u);
    expect(() => assertPersistableSettings('example', { targetFunctionArn: undefined }, allowed)).toThrow(/JSON/u);
  });
});
