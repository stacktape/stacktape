import { describe, expect, test } from 'bun:test';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { applyPermissionsBoundary, explainDeployLimitsDenial } from './permissions-boundary';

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
    expect(explainDeployLimitsDenial(denied)).toContain('deploy limits');
    expect(
      explainDeployLimitsDenial(denied.replace('explicit deny in', 'no identity-based policy in'))
    ).toBeUndefined();
    expect(
      explainDeployLimitsDenial(denied.replace('stacktape-cmxabc123-limits', 'SomeCompanyGuardrail'))
    ).toBeUndefined();
    expect(explainDeployLimitsDenial(undefined)).toBeUndefined();
  });
});
