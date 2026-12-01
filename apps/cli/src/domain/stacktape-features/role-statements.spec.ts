import { describe, expect, test } from 'bun:test';
import {
  allowCostMetrics,
  allowOnResourcesTaggedWithStack,
  allowOnStackResources,
  allowReadOnly,
  assertStackScopedStatements,
  stackResource
} from './role-statements';

const template = {
  Resources: {
    ApiFunction: { Type: 'AWS::Lambda::Function', Properties: {} },
    MainDbInstance: { Type: 'AWS::RDS::DBInstance', Properties: {} }
  }
};

describe('role statements of an internal workflow', () => {
  test('a statement on resources of the stack names them through the template', () => {
    const statement = allowOnStackResources({
      actions: ['lambda:PutFunctionConcurrency'],
      resources: [
        stackResource.arnAttribute('ApiFunction'),
        stackResource.arnFromTemplate('arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbInstance}')
      ]
    });
    expect(statement).toEqual({
      Effect: 'Allow',
      Action: ['lambda:PutFunctionConcurrency'],
      Resource: [
        { 'Fn::GetAtt': ['ApiFunction', 'Arn'] },
        { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbInstance}' }
      ]
    } as never);
    expect(() =>
      assertStackScopedStatements({ owner: 'the example workflow', statements: [statement], template })
    ).not.toThrow();
  });

  test('a resource that is not in the template is refused', () => {
    const statement = allowOnStackResources({
      actions: ['rds:StopDBInstance'],
      resources: [stackResource.ref('SomeoneElsesDbInstance')]
    });
    expect(() =>
      assertStackScopedStatements({ owner: 'the example workflow', statements: [statement], template })
    ).toThrow('SomeoneElsesDbInstance, which is not a resource of this stack');
    expect(() =>
      stackResource.arnFromTemplate('arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:*')
    ).toThrow('does not name a resource of the stack');
  });

  test('a hand-written statement is refused, whatever it says', () => {
    const handWritten = { Effect: 'Allow', Action: ['rds:StopDBInstance'], Resource: ['*'] };
    expect(() =>
      assertStackScopedStatements({ owner: 'the example workflow', statements: [handWritten], template })
    ).toThrow('was not built with the functions in stacktape-features/role-statements.ts');
  });

  test('wildcard actions and resources outside this account and region are refused', () => {
    expect(() =>
      allowOnStackResources({ actions: ['rds:*'], resources: [stackResource.ref('MainDbInstance')] })
    ).toThrow('wildcard');
    expect(() => allowOnStackResources({ actions: ['rds:StopDBInstance'], resources: [] })).toThrow();
    expect(() =>
      allowOnResourcesTaggedWithStack({
        actions: ['rds:DeleteDBInstance'],
        resourceArnPatterns: ['arn:aws:rds:*:*:db:*'],
        stackName: 'shop-staging'
      })
    ).toThrow('must name this account and region');
  });

  test('a statement on tagged resources carries the stack tag condition', () => {
    const statement = allowOnResourcesTaggedWithStack({
      actions: ['rds:DeleteDBInstance'],
      resourceArnPatterns: ['arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:*'],
      stackName: 'shop-staging'
    });
    expect((statement as { Condition?: unknown }).Condition).toEqual({
      StringEquals: { 'aws:ResourceTag/stp:stack-name': 'shop-staging' }
    });
    expect(() =>
      assertStackScopedStatements({ owner: 'the resize workflow', statements: [statement], template })
    ).not.toThrow();
  });

  test('the stage check gets reads and cost metrics, and nothing that changes a resource', () => {
    const reads = allowReadOnly({ actions: ['cloudwatch:GetMetricData', 'ecs:DescribeServices'] });
    const metrics = allowCostMetrics();
    expect(() =>
      assertStackScopedStatements({ owner: 'the stage check', statements: [reads, metrics], template, readOnly: true })
    ).not.toThrow();
    expect((metrics as { Condition?: unknown }).Condition).toEqual({
      StringEquals: { 'cloudwatch:namespace': 'Stacktape/Cost' }
    });
    expect(() => allowReadOnly({ actions: ['ecs:UpdateService'] })).toThrow('is not a read');
    const change = allowOnStackResources({
      actions: ['lambda:PutFunctionConcurrency'],
      resources: [stackResource.arnAttribute('ApiFunction')]
    });
    expect(() =>
      assertStackScopedStatements({ owner: 'the stage check', statements: [change], template, readOnly: true })
    ).toThrow('may only read');
  });
});
