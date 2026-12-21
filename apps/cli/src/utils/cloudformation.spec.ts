import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { StackResourceSummary } from '@aws-sdk/client-cloudformation';
import {
  replaceCloudformationRefFunctionsWithCfPhysicalIds,
  transformIntoCloudformationSubstitutedString
} from './cloudformation';

// A property whose value cannot be mapped (a `null`, or an array or object holding one, or a `Ref` to a resource the
// stack does not have) is left out of the result. Templates customers deploy today were generated that way, so these
// outputs must not change: a different template means a resource update on the customer's next deploy.
describe('CloudFormation value traversal', () => {
  let rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  beforeEach(() => {
    rejections = [];
    process.on('unhandledRejection', onRejection);
  });
  afterEach(() => {
    process.off('unhandledRejection', onRejection);
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  test('a substituted payload leaves out null values and the properties that contain them', async () => {
    expect(transformIntoCloudformationSubstitutedString({ type: 'refresh', cursor: null })).toEqual({
      'Fn::Sub': '{"type":"refresh"}'
    });
    expect(
      transformIntoCloudformationSubstitutedString({
        list: [1, null, 'x'],
        kept: 'kept',
        nested: { keep: 1, gone: null },
        deep: { inner: { gone: null } },
        items: [1, 2, { gone: null }],
        zero: 0,
        empty: ''
      })
    ).toEqual({
      'Fn::Sub': '{"kept":"kept","nested":{"keep":1},"deep":{"inner":{}},"items":[1,2,{}],"zero":0,"empty":""}'
    });
    // A reference inside a left-out array still names a substitution, as before.
    expect(
      transformIntoCloudformationSubstitutedString({ a: { Ref: 'X' }, b: [{ Ref: 'Y' }, null], c: 'after' })
    ).toEqual({
      'Fn::Sub': ['{"a":"${sub0}","c":"after"}', { sub0: { Ref: 'X' }, sub1: { Ref: 'Y' } }]
    });
    await settle();
    expect(rejections).toEqual([]);
  });

  test('references are replaced with physical IDs, leaving out values that cannot be resolved', async () => {
    const resources = [{ LogicalResourceId: 'X', PhysicalResourceId: 'physical-x' }] as StackResourceSummary[];
    expect(
      replaceCloudformationRefFunctionsWithCfPhysicalIds(
        {
          a: { Ref: 'X' },
          missing: { Ref: 'Missing' },
          gone: null,
          list: [{ Ref: 'X' }, null],
          deep: { keep: { Ref: 'X' }, refs: [{ Ref: 'Missing' }] },
          count: 3
        },
        resources
      )
    ).toEqual({ a: 'physical-x', deep: { keep: 'physical-x' }, count: 3 });
    expect(replaceCloudformationRefFunctionsWithCfPhysicalIds([{ Ref: 'X' }, { gone: null }], resources)).toEqual([
      'physical-x',
      {}
    ]);
    await settle();
    expect(rejections).toEqual([]);
  });
});
