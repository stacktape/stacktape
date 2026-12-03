import { describe, expect, test } from 'bun:test';
import {
  allowCostMetrics,
  allowDeletingLogGroupsOfRemovedRdsInstances,
  allowOnResourcesTaggedWithStack,
  allowOnStackResources,
  allowReadOnly,
  allowTaggingOfResourcesTaggedWithStack,
  allowTagsInheritedFromStackResources,
  allowUnscopedActions,
  assertStackScopedStatements,
  denyLogGroupsOfStackInstances,
  denyOnStackResources,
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

  test('the children of a resource of the stack, and nothing that only starts with its name', () => {
    const tasks = stackResource.childrenOf(
      'arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/${ApiEcsCluster}/'
    );
    expect(allowOnStackResources({ actions: ['ecs:DescribeTasks'], resources: [tasks] })).toEqual({
      Effect: 'Allow',
      Action: ['ecs:DescribeTasks'],
      Resource: [{ 'Fn::Sub': 'arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/${ApiEcsCluster}/*' }]
    } as never);
    // Without the "/" the wildcard would continue the cluster's name.
    expect(() =>
      stackResource.childrenOf('arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/${ApiEcsCluster}')
    ).toThrow('must end with a reference to a resource of the stack and a "/"');
    expect(() =>
      stackResource.childrenOf('arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/main/')
    ).toThrow('must end with a reference');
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
      stackResource.arnFromTemplate('arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:main')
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
        actions: ['lambda:PutFunctionRecursionConfig'],
        resourceArnPatterns: ['arn:aws:lambda:*:*:function:*'],
        stackName: 'shop-staging'
      })
    ).toThrow('must name this account and region');
  });

  test('an ARN that names a resource of the stack cannot be widened to its neighbours', () => {
    // "app-prod" and "app-prod-eu": the database of the second stack starts with the name of the first one's.
    expect(() =>
      stackResource.arnFromTemplate('arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbInstance}*')
    ).toThrow('wildcard');
    expect(() =>
      stackResource.arnFromTemplate('arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbInstance}-?')
    ).toThrow('wildcard');
    expect(() =>
      stackResource.arnFromTemplate('arn:${AWS::Partition}:rds:*:${AWS::AccountId}:db:${MainDbInstance}')
    ).toThrow('wildcard');
  });

  test('a resource that was not made by the builders is refused, although it has their shape', () => {
    const forged = { cfLogicalNames: ['ApiFunction'], arn: 'arn:aws:lambda:*:*:function:*' };
    expect(() =>
      allowOnStackResources({ actions: ['lambda:PutFunctionConcurrency'], resources: [forged as never] })
    ).toThrow('stackResource');
  });

  test('a tag condition is accepted only for an action that was shown to honour it, and never for tagging', () => {
    const patterns = ['arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:*'];
    // Not on the list: nobody has shown on AWS that this action looks at the tag.
    expect(() =>
      allowOnResourcesTaggedWithStack({
        actions: ['rds:RebootDBInstance'],
        resourceArnPatterns: patterns,
        stackName: 'shop-staging'
      })
    ).toThrow('TAG_CONDITION_ACTIONS');
    // A role that may tag could put this stack's name on a resource of another stack, and then change it.
    for (const action of ['rds:AddTagsToResource', 'lambda:TagResource', 'ec2:CreateTags', 'ecs:UntagResource']) {
      expect(() =>
        allowOnResourcesTaggedWithStack({ actions: [action], resourceArnPatterns: patterns, stackName: 'shop-staging' })
      ).toThrow('tag');
    }
  });

  test('tagging by the stack tag: only on what carries it, and the tags that say whose it is only with its own values', () => {
    const patterns = ['arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:*'];
    expect(
      (
        allowTaggingOfResourcesTaggedWithStack({
          actions: ['rds:AddTagsToResource'],
          resourceArnPatterns: patterns,
          stackName: 'shop-staging',
          globallyUniqueStackHash: 'abcd1234'
        }) as { Condition?: unknown }
      ).Condition
    ).toEqual({
      StringEquals: { 'aws:ResourceTag/stp:stack-name': 'shop-staging' },
      StringEqualsIfExists: {
        'aws:RequestTag/stp:stack-name': 'shop-staging',
        'aws:RequestTag/stp:globally-unique-stack-hash': 'abcd1234'
      }
    });
    expect(
      (
        allowTagsInheritedFromStackResources({
          actions: ['rds:AddTagsToResource'],
          resourceArnPatterns: patterns,
          stackName: 'shop-staging'
        }) as { Condition?: unknown }
      ).Condition
    ).toEqual({
      Bool: { 'rds:TagsFromRequest': 'false' },
      StringEquals: { 'aws:ResourceTag/stp:stack-name': 'shop-staging' }
    });
    for (const action of ['lambda:TagResource', 'ec2:CreateTags']) {
      expect(() =>
        allowTaggingOfResourcesTaggedWithStack({
          actions: [action],
          resourceArnPatterns: patterns,
          stackName: 'shop-staging',
          globallyUniqueStackHash: 'abcd1234'
        })
      ).toThrow('TAGGING_ACTIONS_BY_TAG_CONDITION');
    }
  });

  test('a deny names exact resources of the stack and passes the check of a workflow role', () => {
    const deny = denyOnStackResources({
      actions: ['rds:DeleteDBInstance'],
      resources: [
        stackResource.arnFromTemplate('arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbInstance}')
      ]
    });
    expect((deny as { Effect: string }).Effect).toBe('Deny');
    expect(() =>
      assertStackScopedStatements({
        owner: 'the test workflow',
        statements: [deny],
        template: { Resources: { MainDbInstance: { Type: 'AWS::RDS::DBInstance', Properties: {} } } as never }
      })
    ).not.toThrow();
    expect(() =>
      assertStackScopedStatements({
        owner: 'the test workflow',
        statements: [deny],
        template: { Resources: {} }
      })
    ).toThrow('not a resource of this stack');
  });

  test('a deny may take a pattern from a resource of the stack, such as the copies a resize kept; an allow never', () => {
    const kept = stackResource.denyPatternFromTemplate(
      'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${ReportsDbInstance}-old*'
    );
    const deny = denyOnStackResources({ actions: ['rds:DeleteDBInstance'], resources: [kept] });
    expect(() =>
      assertStackScopedStatements({
        owner: 'the test workflow',
        statements: [deny],
        template: { Resources: { ReportsDbInstance: { Type: 'AWS::RDS::DBInstance', Properties: {} } } as never }
      })
    ).not.toThrow();
    expect(() => allowOnStackResources({ actions: ['rds:DeleteDBInstance'], resources: [kept] })).toThrow();
    expect(() =>
      stackResource.denyPatternFromTemplate('arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:*')
    ).toThrow('does not name a resource of the stack');
  });

  describe('deleting the log groups RDS created for the instances a resize removed', () => {
    /** The statement's ARNs as IAM sees them for an instance `app-main` in account 1 of eu-west-1. */
    const resolved = (statement: object) =>
      ((statement as { Resource: { 'Fn::Sub': string }[] }).Resource ?? []).map(({ 'Fn::Sub': text }) =>
        text
          .replace('${AWS::Partition}', 'aws')
          .replace('${AWS::Region}', 'eu-west-1')
          .replace('${AWS::AccountId}', '111111111111')
          .replace('${MainDbInstance}', 'app-main')
      );
    /** IAM's ARN matching: `*` is any run of characters, `?` one. */
    const matches = (pattern: string, arn: string) =>
      new RegExp(
        `^${pattern
          .split('')
          .map((char) => (char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
          .join('')}$`
      ).test(arn);
    const arnOf = (logGroup: string) => `arn:aws:logs:eu-west-1:111111111111:log-group:${logGroup}`;
    const allow = allowDeletingLogGroupsOfRemovedRdsInstances({ instanceLogicalIds: ['MainDbInstance'] });
    const deny = denyLogGroupsOfStackInstances({ instanceLogicalIds: ['MainDbInstance'] });

    test.each([
      // AWS's names, with and without the suffixes IAM may evaluate a log group's ARN with.
      ['/aws/rds/instance/app-main-old1/postgresql', true],
      ['/aws/rds/instance/app-main-old1/postgresql:*', true],
      ['/aws/rds/instance/app-main-green-ihecmr/postgresql', true],
      ['/aws/rds/instance/app-main-green-ihecmr/upgrade:log-stream:', true],
      // The database's own log groups, another database of the stack, and another stack's.
      ['/aws/rds/instance/app-main/postgresql', false],
      ['/aws/rds/instance/app-main/postgresql:*', false],
      ['/aws/rds/instance/app-main2-old1/postgresql', false],
      ['/aws/rds/instance/app-mainx-green-abcdef/postgresql', false],
      ['/aws/rds/instance/other-app-main-old1/postgresql', false],
      ['/aws/rds/cluster/app-main/postgresql', false],
      ['/aws/lambda/app-main-old1', false]
    ])('%s: may delete %p', (logGroup, allowed) => {
      const allowedByAllow = resolved(allow).some((pattern) => matches(pattern, arnOf(logGroup)));
      const deniedByDeny = resolved(deny).some((pattern) => matches(pattern, arnOf(logGroup)));
      expect(allowedByAllow && !deniedByDeny).toBe(allowed);
    });

    test("the deny covers the database's own log groups, and the template must have the instance", () => {
      expect(resolved(deny).some((pattern) => matches(pattern, arnOf('/aws/rds/instance/app-main/postgresql')))).toBe(
        true
      );
      expect(() =>
        assertStackScopedStatements({ owner: 'the test workflow', statements: [allow, deny], template })
      ).not.toThrow();
      expect(() =>
        assertStackScopedStatements({ owner: 'the test workflow', statements: [allow], template: { Resources: {} } })
      ).toThrow('not a resource of this stack');
      // The stage check may only read.
      expect(() =>
        assertStackScopedStatements({ owner: 'the stage check', statements: [allow], template, readOnly: true })
      ).toThrow('may only read');
      expect(() => allowDeletingLogGroupsOfRemovedRdsInstances({ instanceLogicalIds: [] })).toThrow();
    });
  });

  test('a role that may tag a resource of the stack cannot touch the tags that say whose it is', () => {
    const statement = allowOnStackResources({
      actions: ['lambda:TagResource', 'lambda:UntagResource'],
      resources: [stackResource.arnAttribute('ApiFunction')]
    });
    expect((statement as { Condition?: unknown }).Condition).toEqual({
      'ForAllValues:StringNotLike': { 'aws:TagKeys': ['stp:*', 'aws:*'] }
    });
    // Tagging is kept apart from other actions, which do not send tag keys.
    expect(() =>
      allowOnStackResources({
        actions: ['lambda:TagResource', 'lambda:PutFunctionConcurrency'],
        resources: [stackResource.arnAttribute('ApiFunction')]
      })
    ).toThrow('own statement');
  });

  test('an action that AWS cannot limit to a resource is accepted only from a reviewed list', () => {
    expect(() => allowUnscopedActions({ actions: ['rds:StopDBInstance'] })).toThrow(
      'ACTIONS_WITHOUT_RESOURCE_LEVEL_PERMISSIONS'
    );
  });

  test('a statement on tagged resources carries the stack tag condition', () => {
    const statement = allowOnResourcesTaggedWithStack({
      actions: ['lambda:PutFunctionRecursionConfig'],
      resourceArnPatterns: ['arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:*'],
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
    expect(() => allowReadOnly({ actions: ['ecs:UpdateService'] })).toThrow('READ_ONLY_ACTIONS');
    // Reads by name, and each of them hands out a secret, a credential or environment values.
    for (const action of [
      'secretsmanager:GetSecretValue',
      'ssm:GetParameter',
      'lambda:GetFunctionConfiguration',
      'ecs:DescribeTaskDefinition',
      'ecr:GetAuthorizationToken',
      'sts:GetSessionToken',
      'rds:DescribeDBSnapshots'
    ]) {
      expect(() => allowReadOnly({ actions: [action] })).toThrow('READ_ONLY_ACTIONS');
    }
    // A read on every rule of the account would return what other stacks send to their targets. On this stack's own
    // rule it is fine.
    expect(() => allowReadOnly({ actions: ['events:ListTargetsByRule'] })).toThrow('READ_ONLY_ACTIONS');
    expect(() =>
      allowOnStackResources({
        actions: ['events:ListTargetsByRule'],
        resources: [stackResource.arnAttribute('ApiFunction')]
      })
    ).not.toThrow();
    const change = allowOnStackResources({
      actions: ['lambda:PutFunctionConcurrency'],
      resources: [stackResource.arnAttribute('ApiFunction')]
    });
    expect(() =>
      assertStackScopedStatements({ owner: 'the stage check', statements: [change], template, readOnly: true })
    ).toThrow('may only read');
  });
});
