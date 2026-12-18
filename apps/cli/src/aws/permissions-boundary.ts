import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { CliError } from '@utils/errors';

/**
 * An AWS account connected with deploy limits gives Stacktape a role that may create an IAM role only when the role
 * carries the connection's limits policy as its permissions boundary (`deployLimitsPolicyArn` of the connection). So
 * every role a template creates gets it: Stacktape's own, those from `cloudformationResources`, overrides, transforms and
 * CDK constructs. Without a boundary, templates stay exactly as they were.
 */
export const applyPermissionsBoundary = <T extends Pick<CloudFormationTemplate, 'Resources'>>(
  template: T,
  boundaryArn: string | undefined
): T => {
  if (!boundaryArn) return template;
  for (const [logicalName, resource] of Object.entries(template.Resources ?? {})) {
    if (resource?.Type !== 'AWS::IAM::Role') continue;
    const properties = (resource.Properties ?? {}) as Record<string, unknown>;
    const existing = properties.PermissionsBoundary;
    if (existing !== undefined && existing !== boundaryArn) {
      throw new CliError({
        category: 'CONFIG',
        code: 'PERMISSIONS_BOUNDARY_CONFLICT',
        message: `IAM role \`${logicalName}\` sets its own permissions boundary. This AWS account is connected with deploy limits, so every role Stacktape creates in it must use the connection's boundary (${boundaryArn}).`,
        hints:
          'Remove `PermissionsBoundary` from the role, or deploy with credentials of your own instead of the connection.'
      });
    }
    resource.Properties = { ...properties, PermissionsBoundary: boundaryArn };
  }
  return template;
};

/** Words AWS uses when the connection's limits policy refuses a request. */
const DEPLOY_LIMITS_POLICY = /policy\/stacktape-[a-z0-9]+-limits/;

/**
 * One sentence for an AWS error caused by the deploy limits, such as creating an `AWS::IAM::User`; undefined for any
 * other error.
 */
export const explainDeployLimitsDenial = (message: string | undefined) =>
  message && DEPLOY_LIMITS_POLICY.test(message) && /explicit deny/.test(message)
    ? 'This AWS account is connected to Stacktape with deploy limits, which do not allow this action (for example IAM users, access keys, billing or account settings). Do it with your own AWS credentials instead.'
    : undefined;
