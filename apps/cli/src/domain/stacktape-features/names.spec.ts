import { describe, expect, test } from 'bun:test';
import { STACKTAPE_FEATURES } from '@helper-lambdas/stage-runtime/contracts';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import {
  findUserResourceWithSameLogicalIds,
  internalWorkflowResourceName,
  isInternalResourceName,
  STAGE_CHECK_RESOURCE_NAME
} from './names';

const internalNames = [...STACKTAPE_FEATURES.map(internalWorkflowResourceName), STAGE_CHECK_RESOURCE_NAME];

describe('names of what Stacktape adds for a feature', () => {
  test('are in a namespace no user resource name can be in', () => {
    expect(internalNames).toEqual([
      'stp_example',
      'stp_stagePower',
      'stp_databaseResize',
      'stp_spendStop',
      'stp_stageCheck'
    ]);
    for (const name of internalNames) {
      // A user's resource name must be alphanumeric (`validateResourceNames`).
      expect(/^[a-z0-9]+$/i.test(name)).toBe(false);
      expect(isInternalResourceName(name)).toBe(true);
    }
    expect(isInternalResourceName('stpSomething')).toBe(false);
  });

  test('give function names that no user function of any stack can have, within 64 characters', () => {
    for (const name of internalNames) {
      const functionName = awsResourceNames.lambda(name, 'shop-staging');
      expect(functionName).toBe(`shop-staging-${name}`);
      // A user's function is `<stack>-<alphanumeric>`: its last part never has an underscore.
      expect(functionName.split('-').at(-1)).toContain('_');
      expect(awsResourceNames.lambda(name, 'x'.repeat(60)).length).toBeLessThanOrEqual(64);
    }
  });

  test('a user resource whose CloudFormation names would be the same is found', () => {
    expect(cfLogicalNames.lambda('stp_stagePower')).toBe(cfLogicalNames.lambda('stpStagePower'));
    expect(
      findUserResourceWithSameLogicalIds({ internalNames, userResourceNames: ['api', 'StpStagePower', 'db'] })
    ).toEqual({ userResourceName: 'StpStagePower', internalName: 'stp_stagePower' });
    // An existing stack may use `stp...` names freely: only an exact clash is refused.
    expect(
      findUserResourceWithSameLogicalIds({ internalNames, userResourceNames: ['stpWorker', 'stpStage', 'stagePower'] })
    ).toBeUndefined();
  });

  test('the logical IDs of the stage check are stable', () => {
    expect(cfLogicalNames.stageCheckScheduleRule()).toBe('StpStageCheckRule');
    expect(cfLogicalNames.stageCheckScheduleRulePermission()).toBe('StpStageCheckPermission');
    expect(cfLogicalNames.lambda(STAGE_CHECK_RESOURCE_NAME)).toBe('StpStageCheckFunction');
    expect(cfLogicalNames.lambda(internalWorkflowResourceName('stage-power'))).toBe('StpStagePowerFunction');
  });
});
