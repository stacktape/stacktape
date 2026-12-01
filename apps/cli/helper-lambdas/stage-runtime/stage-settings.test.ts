import { describe, expect, test } from 'bun:test';
import {
  type StageSettingsContent,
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
});
