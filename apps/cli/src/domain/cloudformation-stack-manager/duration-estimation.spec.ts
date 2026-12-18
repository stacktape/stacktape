import { describe, expect, test } from 'bun:test';
import type { StackResourceSummary } from '@aws-sdk/client-cloudformation';
import { getStackDeploymentEstimate } from './duration-estimation';

type Resources = { [logicalId: string]: { Type: string; Properties?: Record<string, unknown>; DependsOn?: string } };

const creating = (resources: Resources) =>
  getStackDeploymentEstimate({ cfStackAction: 'create', template: { Resources: resources } as never });

const secondsFor = (
  action: 'create' | 'update' | 'delete',
  Type: string,
  Properties: Record<string, unknown> = {}
): number | undefined => {
  const template = { Resources: { Resource: { Type, Properties } } } as never;
  return getStackDeploymentEstimate({
    cfStackAction: action,
    template,
    oldTemplate: template,
    existingStackResources: [{ LogicalResourceId: 'Resource', ResourceType: Type }] as StackResourceSummary[],
    ...(action === 'update' && { resourceLogicalNames: ['Resource'] })
  }).resourceEstimatesSeconds.Resource;
};

describe('how long one resource usually takes', () => {
  test('is what was measured for the resources people wait for', () => {
    expect(
      secondsFor('create', 'AWS::RDS::DBInstance', { DBInstanceClass: 'db.t4g.micro', AllocatedStorage: '20' })
    ).toBe(580);
    expect(secondsFor('create', 'AWS::CloudFront::Distribution')).toBe(190);
    expect(secondsFor('create', 'AWS::ECS::Service', { LaunchType: 'FARGATE' })).toBe(95);
    expect(secondsFor('update', 'AWS::ECS::Service', { LaunchType: 'FARGATE', LoadBalancers: [{}] })).toBe(205);
    expect(secondsFor('create', 'AWS::Lambda::Function')).toBe(10);
    expect(secondsFor('create', 'Custom::StpEventsRule')).toBe(5);
  });

  test('depends on the settings that were measured to matter', () => {
    expect(secondsFor('create', 'AWS::Lambda::Function', { VpcConfig: { SubnetIds: ['subnet-1'] } })).toBe(230);
    expect(secondsFor('create', 'AWS::RDS::DBInstance', { DBClusterIdentifier: 'cluster' })).toBe(460);
    expect(secondsFor('create', 'AWS::ECS::Service', { CapacityProviderStrategy: [{ CapacityProvider: 'ec2' }] })).toBe(
      265
    );
    expect(secondsFor('create', 'AWS::ECS::Service', { LaunchType: 'FARGATE', DesiredCount: 3 })).toBe(155);
  });

  test('is nothing for a type that takes seconds, and for one never seen', () => {
    expect(secondsFor('create', 'AWS::ECS::TaskDefinition')).toBeUndefined();
    expect(secondsFor('delete', 'AWS::Lambda::Function')).toBeUndefined();
    expect(secondsFor('create', 'AWS::Some::NewType')).toBeUndefined();
  });

  test('a delete is estimated from the type alone, as a deployed stack lists no properties', () => {
    expect(secondsFor('delete', 'AWS::CloudFront::Distribution')).toBe(175);
    expect(secondsFor('delete', 'AWS::ECS::Service')).toBe(160);
  });
});

describe('an update', () => {
  test('creates what it adds and deletes what it removes, each with its own time', () => {
    const cdn = { Type: 'AWS::CloudFront::Distribution', Properties: {} };
    const { resourceEstimatesSeconds } = getStackDeploymentEstimate({
      cfStackAction: 'update',
      oldTemplate: { Resources: { Kept: cdn, Removed: cdn } } as never,
      template: { Resources: { Kept: cdn, Added: cdn } } as never,
      resourceLogicalNames: ['Kept', 'Added', 'Removed']
    });
    expect(resourceEstimatesSeconds).toEqual({ Kept: 125, Added: 190, Removed: 175 });
  });
});

describe('how long the whole operation takes', () => {
  test('is the slowest chain of resources that wait for each other, not the sum of all', () => {
    const { totalSeconds, resourceEstimatesSeconds } = creating({
      ApiRole: { Type: 'AWS::IAM::Role' },
      ApiFunction: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['ApiRole', 'Arn'] } } },
      Cdn: { Type: 'AWS::CloudFront::Distribution' },
      Database: { Type: 'AWS::RDS::DBInstance', Properties: { AllocatedStorage: 20 } },
      Migration: { Type: 'Custom::Migration', DependsOn: 'Database' }
    });
    expect(resourceEstimatesSeconds).toEqual({ ApiRole: 25, ApiFunction: 10, Cdn: 190, Database: 580, Migration: 5 });
    expect(totalSeconds).toBe(585);
  });
});
