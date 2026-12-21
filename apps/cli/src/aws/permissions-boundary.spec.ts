import { describe, expect, test } from 'bun:test';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import {
  applyPermissionsBoundary,
  applyPermissionsBoundaryToRollback,
  explainDeployLimitsDenial
} from './permissions-boundary';

const BOUNDARY = 'arn:aws:iam::123456789012:policy/stacktape-cmxabc123-limits';

const template = (): CloudFormationTemplate => ({
  Resources: {
    StacktapeRole: {
      Type: 'AWS::IAM::Role',
      Properties: { AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [] } }
    },
    // A role from `cloudformationResources` or a CDK construct, already given this boundary by an earlier pass.
    CustomRole: {
      Type: 'AWS::IAM::Role',
      Properties: { AssumeRolePolicyDocument: {}, PermissionsBoundary: BOUNDARY }
    },
    RoleWithoutProperties: { Type: 'AWS::IAM::Role' },
    Bucket: { Type: 'AWS::S3::Bucket', Properties: { BucketName: 'b' } },
    Policy: { Type: 'AWS::IAM::ManagedPolicy', Properties: { PolicyDocument: {} } }
  }
});

describe('permissions boundary of roles in an account connected with deploy limits', () => {
  test('without a boundary the template stays byte for byte the same', () => {
    const before = JSON.stringify(template());
    expect(JSON.stringify(applyPermissionsBoundary(template(), undefined))).toBe(before);
  });

  test('every IAM role gets the boundary, and nothing else changes', () => {
    const result = applyPermissionsBoundary(template(), BOUNDARY);
    const boundaries = Object.fromEntries(
      Object.entries(result.Resources).map(([id, resource]) => [
        id,
        (resource.Properties as { PermissionsBoundary?: string } | undefined)?.PermissionsBoundary
      ])
    );
    expect(boundaries).toEqual({
      StacktapeRole: BOUNDARY,
      CustomRole: BOUNDARY,
      RoleWithoutProperties: BOUNDARY,
      Bucket: undefined,
      Policy: undefined
    });
    expect(result.Resources.StacktapeRole!.Properties).toMatchObject({ AssumeRolePolicyDocument: {} });
  });

  test("a role with a boundary of its own is refused before anything is deployed, with the role's name", () => {
    const own = template();
    (own.Resources.CustomRole!.Properties as Record<string, unknown>).PermissionsBoundary =
      'arn:aws:iam::aws:policy/PowerUserAccess';
    expect(() => applyPermissionsBoundary(own, BOUNDARY)).toThrow(/`CustomRole` sets its own permissions boundary/);
  });

  test('only an explicit deny by the limits policy is explained', () => {
    const denied =
      'User: arn:aws:sts::123456789012:assumed-role/stacktape-cmxabc123/stp-cli_u is not authorized to perform: iam:CreateUser on resource: arn:aws:iam::123456789012:user/x with an explicit deny in an identity-based policy: arn:aws:iam::123456789012:policy/stacktape-cmxabc123-limits';
    expect(explainDeployLimitsDenial(denied)).toContain("Stacktape's access to this AWS account is limited");
    expect(
      explainDeployLimitsDenial(denied.replace('explicit deny in', 'no identity-based policy in'))
    ).toBeUndefined();
    expect(
      explainDeployLimitsDenial(denied.replace('stacktape-cmxabc123-limits', 'SomeCompanyGuardrail'))
    ).toBeUndefined();
    expect(explainDeployLimitsDenial(undefined)).toBeUndefined();
  });

  test('the service Lambda resources that create roles carry the boundary, so a changed boundary updates them', () => {
    const withServiceResources = (): CloudFormationTemplate => ({
      Resources: {
        EdgeFunctions: {
          Type: 'Custom::StacktapeServiceLambda',
          Properties: { edgeFunctions: [{ name: 'a' }, { name: 'b' }] }
        },
        EdgeLambda: {
          Type: 'AWS::CloudFormation::CustomResource',
          Properties: { edgeLambda: { name: 'c' } }
        },
        UptimeMonitoring: {
          Type: 'Custom::StacktapeServiceLambda',
          Properties: { uptimeMonitoring: { stackName: 's' } }
        }
      }
    });
    const before = JSON.stringify(withServiceResources());
    expect(JSON.stringify(applyPermissionsBoundary(withServiceResources(), undefined))).toBe(before);
    const result = applyPermissionsBoundary(withServiceResources(), BOUNDARY);
    expect(result.Resources.EdgeFunctions!.Properties).toEqual({
      edgeFunctions: [
        { name: 'a', permissionsBoundaryArn: BOUNDARY },
        { name: 'b', permissionsBoundaryArn: BOUNDARY }
      ]
    });
    expect(result.Resources.EdgeLambda!.Properties).toEqual({
      edgeLambda: { name: 'c', permissionsBoundaryArn: BOUNDARY }
    });
    expect(result.Resources.UptimeMonitoring!.Properties).toEqual({
      uptimeMonitoring: { stackName: 's', permissionsBoundaryArn: BOUNDARY }
    });
  });

  test("a rollback template from before the limits gets the boundary, and the service Lambda's setting and permission", () => {
    const statement = { Effect: 'Allow', Action: ['iam:PutRolePermissionsBoundary'], Resource: ['arn:role/s-*'] };
    const release = (): CloudFormationTemplate => ({
      Resources: {
        ...template().Resources,
        ServiceLambda: {
          Type: 'AWS::Lambda::Function',
          Properties: {
            Role: { 'Fn::GetAtt': ['ServiceLambdaRole', 'Arn'] },
            Environment: { Variables: { STACK_NAME: 's' } }
          }
        },
        ServiceLambdaRole: {
          Type: 'AWS::IAM::Role',
          Properties: { Policies: [{ PolicyName: 'p', PolicyDocument: { Statement: [{ Effect: 'Allow' }] } }] }
        }
      }
    });
    const options = { serviceLambdaLogicalName: 'ServiceLambda', serviceLambdaStatements: [statement] };
    const before = JSON.stringify(release());
    expect(
      JSON.stringify(applyPermissionsBoundaryToRollback({ template: release(), boundaryArn: undefined, ...options }))
    ).toBe(before);
    const result = applyPermissionsBoundaryToRollback({ template: release(), boundaryArn: BOUNDARY, ...options });
    expect(result.Resources.StacktapeRole!.Properties).toMatchObject({ PermissionsBoundary: BOUNDARY });
    expect(result.Resources.ServiceLambda!.Properties).toMatchObject({
      Environment: { Variables: { STACK_NAME: 's', STP_PERMISSIONS_BOUNDARY: BOUNDARY } }
    });
    const role = result.Resources.ServiceLambdaRole!.Properties;
    expect(role).toHaveProperty('PermissionsBoundary', BOUNDARY);
    expect(role).toHaveProperty(['Policies', 0, 'PolicyDocument', 'Statement'], [{ Effect: 'Allow' }, statement]);
    // Applying it again, as a later step may, adds nothing twice.
    applyPermissionsBoundaryToRollback({ template: result, boundaryArn: BOUNDARY, ...options });
    expect(role).toHaveProperty(['Policies', 0, 'PolicyDocument', 'Statement', 'length'], 2);
  });
});
