import { describe, expect, test } from 'bun:test';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { valueAt } from '../../../tests/value-at';
import { createNewRolesBesideTheirResources } from './policy-resource-arns';

type Resource = CloudFormationTemplate['Resources'][string];

const tableArn = { 'Fn::GetAtt': ['OrdersGlobalTable', 'Arn'] };
const bucketArn = { 'Fn::GetAtt': ['FilesBucket', 'Arn'] };
const builtTableArn = {
  'Fn::Sub': 'arn:${AWS::Partition}:dynamodb:${AWS::Region}:${AWS::AccountId}:table/app-prod-orders'
};

const role = (...resources: object[]): Resource => ({
  Type: 'AWS::IAM::Role',
  Properties: {
    AssumeRolePolicyDocument: {},
    Policies: [
      { PolicyName: 'access', PolicyDocument: { Statement: [{ Effect: 'Allow', Action: '*', Resource: resources }] } }
    ]
  }
});

const buildTemplate = (roleResource = role(tableArn), tableName: unknown = 'app-prod-orders') => {
  const template: CloudFormationTemplate = {
    AWSTemplateFormatVersion: '2010-09-09',
    Resources: {
      OrdersGlobalTable: { Type: 'AWS::DynamoDB::GlobalTable', Properties: { TableName: tableName } },
      FilesBucket: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'app-prod-files' } },
      EventsStream: { Type: 'AWS::Kinesis::Stream', Properties: { Name: 'app-prod-events' } },
      ApiRole: roleResource,
      ApiFunction: {
        Type: 'AWS::Lambda::Function',
        Properties: {
          Role: { 'Fn::GetAtt': ['ApiRole', 'Arn'] },
          Environment: { Variables: { TABLE: { Ref: 'OrdersGlobalTable' } } }
        },
        DependsOn: ['ApiRole']
      }
    },
    Outputs: {},
    Parameters: {}
  };
  return template;
};

const convert = (
  template: CloudFormationTemplate,
  deployedTemplate?: CloudFormationTemplate,
  stacktapeLogicalNames = new Set(Object.keys(template.Resources))
) => {
  createNewRolesBesideTheirResources({ template, deployedTemplate, stacktapeLogicalNames });
  return template;
};

const allowedResources = (template: CloudFormationTemplate) =>
  valueAt(
    template,
    ['Resources', 'ApiRole', 'Properties', 'Policies', 0, 'PolicyDocument', 'Statement', 0, 'Resource'].join('.')
  );

describe('createNewRolesBesideTheirResources', () => {
  test('a new role names tables, buckets and streams by the ARN built from their name', () => {
    const template = convert(
      buildTemplate(
        role(
          tableArn,
          { 'Fn::Join': ['', [tableArn, '/index/*']] },
          { 'Fn::Join': ['', [bucketArn, '/*']] },
          { 'Fn::GetAtt': 'EventsStream.Arn' }
        )
      )
    );
    expect(allowedResources(template)).toEqual([
      builtTableArn,
      { 'Fn::Join': ['', [builtTableArn, '/index/*']] },
      { 'Fn::Join': ['', [{ 'Fn::Sub': 'arn:${AWS::Partition}:s3:::app-prod-files' }, '/*']] },
      { 'Fn::Sub': 'arn:${AWS::Partition}:kinesis:${AWS::Region}:${AWS::AccountId}:stream/app-prod-events' }
    ]);
  });

  test('what uses the role still waits for every resource the role no longer waits for', () => {
    const template = convert(buildTemplate(role(tableArn, bucketArn)));
    // The function refers to the table itself, and waited for the bucket only through its role.
    expect(template.Resources.ApiFunction.DependsOn).toEqual(['ApiRole', 'FilesBucket']);
    expect(template.Resources.OrdersGlobalTable.DependsOn).toBeUndefined();
  });

  test('a name that Fn::Sub takes from its own map is not a reference to the resource with that name', () => {
    const template = buildTemplate(role(bucketArn));
    template.Resources.ApiFunction.Properties = {
      Role: { 'Fn::GetAtt': ['ApiRole', 'Arn'] },
      Environment: { Variables: { FILES: { 'Fn::Sub': ['${FilesBucket}/${EventsStream}', { FilesBucket: 'text' }] } } }
    };
    convert(template);
    expect(template.Resources.ApiFunction.DependsOn).toEqual(['ApiRole', 'FilesBucket']);
  });

  test('a mapped name leaves an attribute of the resource with that name a reference', () => {
    const template = buildTemplate(role(bucketArn));
    template.Resources.ApiFunction = {
      Type: 'AWS::Lambda::Function',
      Properties: { Role: { 'Fn::Sub': ['${ApiRole.Arn}${ApiRole}', { ApiRole: '' }] } }
    };
    convert(template);
    expect(template.Resources.ApiFunction.DependsOn).toEqual(['FilesBucket']);
  });

  test('a deployed role keeps waiting for its resources, new ones included', () => {
    const deployed = buildTemplate();
    const updated = convert(buildTemplate(role(tableArn, bucketArn)), deployed);
    expect(allowedResources(updated)).toEqual([tableArn, bucketArn]);
    expect(updated.Resources.ApiFunction.DependsOn).toEqual(['ApiRole']);
  });

  test('a role deployed with built ARNs keeps them, so an unchanged config stays unchanged', () => {
    const deployed = convert(buildTemplate(role(tableArn, bucketArn)));
    expect(convert(buildTemplate(role(tableArn, bucketArn)), deployed)).toEqual(deployed);
  });

  test('a deployed role keeps waiting for a table whose name only starts the name of the one it had', () => {
    const deployed = convert(buildTemplate(role(tableArn), 'app-prod-orders-v1'));
    const renamed = convert(buildTemplate(role(tableArn), 'app-prod-orders'), deployed);
    expect(allowedResources(renamed)).toEqual([tableArn]);
  });

  test('user resources, other attributes and names that are not plain text stay as written', () => {
    const streamArn = { 'Fn::GetAtt': ['OrdersGlobalTable', 'StreamArn'] };
    expect(allowedResources(convert(buildTemplate(role(streamArn))))).toEqual([streamArn]);
    expect(allowedResources(convert(buildTemplate(), undefined, new Set()))).toEqual([tableArn]);
    const namedByStack = buildTemplate(role(tableArn), { Ref: 'AWS::StackName' });
    expect(allowedResources(convert(namedByStack))).toEqual([tableArn]);
  });
});
