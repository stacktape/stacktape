import { describe, expect, it } from 'bun:test';
import type { Stack } from '@aws-sdk/client-cloudformation';
import {
  assertDeployTargetExpectation,
  classifyDeployTarget,
  INIT_TARGET_SCHEMA_VERSION,
  parseDeployTargetExpectation,
  type DeployTargetExpectation
} from './stack-expectation';

const target = {
  schemaVersion: INIT_TARGET_SCHEMA_VERSION,
  accountId: '123456789012',
  stackName: 'orders-dev',
  projectName: 'orders',
  stage: 'dev',
  region: 'eu-west-1',
  configSha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
} as const;

const STACK_ID = 'arn:aws:cloudformation:eu-west-1:123456789012:stack/orders-dev/one';

const stack = (overrides: Partial<Stack> = {}): Stack => {
  const result: Stack = {
    StackName: 'orders-dev',
    StackId: STACK_ID,
    StackStatus: 'UPDATE_COMPLETE',
    CreationTime: new Date('2026-01-01T00:00:00.000Z'),
    Description: 'STP-stack_orders_dev_hash',
    Outputs: [{ OutputKey: 'StpDeploymentVersion', OutputValue: 'v000001' }],
    Tags: [
      { Key: 'stp:project-name', Value: 'orders' },
      { Key: 'stp:stage', Value: 'dev' }
    ]
  };
  Object.assign(result, overrides);
  return result;
};

const observation = (value: Stack | null = stack()) =>
  classifyDeployTarget({
    accountId: target.accountId,
    projectName: target.projectName,
    stage: target.stage,
    region: target.region,
    configSha256: target.configSha256,
    stack: value
  });

describe('classifying an init deploy target', () => {
  it('distinguishes an absent target and an updateable Stacktape stack', () => {
    expect(observation(null)).toEqual({ ...target, status: 'absent' });
    expect(observation()).toMatchObject({
      ...target,
      status: 'updateable',
      stackId: STACK_ID,
      stackStatus: 'UPDATE_COMPLETE'
    });
  });

  it('names the resources a stack runs now, when the stack says', () => {
    const described = JSON.stringify({
      resources: {
        api: { resourceType: 'web-service' },
        mainDatabase: { resourceType: 'relational-database' },
        // The stack's own resources, which every real stack lists and no configuration names.
        SHARED_GLOBAL: { resourceType: 'SHARED_GLOBAL' },
        CUSTOM_CLOUDFORMATION: { resourceType: 'CUSTOM_CLOUDFORMATION' }
      }
    });
    const withOutputs = (value: string) =>
      observation(
        stack({
          Outputs: [
            { OutputKey: 'StpDeploymentVersion', OutputValue: 'v000001' },
            { OutputKey: 'StpStackInfoMap', OutputValue: value }
          ]
        })
      );
    expect(withOutputs(described)).toHaveProperty('resources', [
      { name: 'api', type: 'web-service' },
      { name: 'mainDatabase', type: 'relational-database' }
    ]);
    expect(withOutputs('not json')).not.toHaveProperty('resources');
    expect(observation()).not.toHaveProperty('resources');
  });

  // A first deploy creates the artifact resources while the workloads build. When the build or the full update then
  // fails, the retry is still the stage's first deploy.
  it('treats a stack no deploy has completed as absent', () => {
    expect(observation(stack({ StackStatus: 'CREATE_COMPLETE', Outputs: [] }))).toEqual({
      ...target,
      status: 'absent'
    });
    expect(observation(stack({ StackStatus: 'UPDATE_ROLLBACK_COMPLETE', Outputs: undefined }))).toEqual({
      ...target,
      status: 'absent'
    });
    // A stack that has to be deleted or fixed first stays blocked.
    expect(observation(stack({ StackStatus: 'ROLLBACK_COMPLETE', Outputs: [] }))).toMatchObject({
      status: 'blocked',
      reason: 'unsafe-status'
    });
  });

  it('blocks foreign, mismatched, incomplete, in-progress, and failed-create stacks', () => {
    expect(observation(stack({ Description: 'another tool' }))).toMatchObject({
      status: 'blocked',
      reason: 'foreign-stack'
    });
    expect(observation(stack({ Tags: [{ Key: 'stp:project-name', Value: 'another-project' }] }))).toMatchObject({
      status: 'blocked',
      reason: 'identity-mismatch'
    });
    expect(observation(stack({ StackId: undefined }))).toMatchObject({
      status: 'blocked',
      reason: 'incomplete-stack-data'
    });
    expect(observation(stack({ StackStatus: 'UPDATE_IN_PROGRESS' }))).toMatchObject({
      status: 'blocked',
      reason: 'unsafe-status'
    });
    // CloudFormation permits only delete from ROLLBACK_COMPLETE after a failed create; presenting
    // it as an update would collect consent for an operation AWS cannot perform.
    expect(observation(stack({ StackStatus: 'ROLLBACK_COMPLETE' }))).toMatchObject({
      status: 'blocked',
      reason: 'unsafe-status'
    });
  });
});

describe('enforcing the reviewed target inside deploy', () => {
  const approveCreate = (): DeployTargetExpectation => ({ ...target, expected: 'create' });
  const approveUpdate = (stackId: string): DeployTargetExpectation => ({ ...target, expected: 'update', stackId });

  it('allows only the exact approved create or stack-id-bound update', () => {
    expect(() =>
      assertDeployTargetExpectation({
        expectation: approveCreate(),
        observation: observation(null)
      })
    ).not.toThrow();
    expect(() =>
      assertDeployTargetExpectation({
        expectation: approveUpdate(STACK_ID),
        observation: observation()
      })
    ).not.toThrow();

    expect(() =>
      assertDeployTargetExpectation({
        expectation: approveCreate(),
        observation: observation()
      })
    ).toThrow('now exists');
    expect(() =>
      assertDeployTargetExpectation({
        expectation: approveUpdate(`${STACK_ID}-replacement`),
        observation: observation()
      })
    ).toThrow('changed after review');
    expect(() =>
      assertDeployTargetExpectation({
        expectation: approveUpdate(STACK_ID),
        observation: { ...observation(), configSha256: 'b'.repeat(64) }
      })
    ).toThrow('config file changed');
  });

  it('parses a closed expectation shape and rejects malformed input', () => {
    const expected = approveCreate();
    expect(parseDeployTargetExpectation(JSON.stringify(expected))).toEqual(expected);
    expect(() => parseDeployTargetExpectation('{"expected":"anything"}')).toThrow('verify the stack check');
    expect(() => parseDeployTargetExpectation(JSON.stringify({ ...expected, accountId: ' ' }))).toThrow(
      'verify the stack check'
    );
    expect(() => parseDeployTargetExpectation(JSON.stringify({ ...expected, configSha256: 'not-a-digest' }))).toThrow(
      'verify the stack check'
    );
    expect(() => parseDeployTargetExpectation('not json')).toThrow('read the stack check');
  });
});
