import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { CliError } from '@utils/errors';
import { PERMISSIONS_BOUNDARY_ENV } from '../config/constants';

type Template = Pick<CloudFormationTemplate, 'Resources'>;

/**
 * An AWS account connected with deploy limits gives Stacktape a role that may create an IAM role only when the role
 * carries the connection's limits policy as its permissions boundary (`deployLimitsPolicyArn` of the connection). So
 * every role a template creates gets it: Stacktape's own, those from `cloudformationResources`, overrides, transforms and
 * CDK constructs. The service Lambda's edge-function and uptime-monitoring resources get it as a property, so a changed
 * boundary updates them and the roles they made earlier. Without a boundary, templates stay exactly as they were.
 */
export const applyPermissionsBoundary = <T extends Template>(template: T, boundaryArn: string | undefined): T => {
  if (!boundaryArn) return template;
  for (const [logicalName, resource] of Object.entries(template.Resources ?? {})) {
    if (resource?.Type === 'AWS::IAM::Role') {
      const properties = (resource.Properties ?? {}) as Record<string, unknown>;
      const existing = properties.PermissionsBoundary;
      if (existing !== undefined && existing !== boundaryArn) {
        throw new CliError({
          category: 'CONFIG',
          code: 'PERMISSIONS_BOUNDARY_CONFLICT',
          message: `IAM role \`${logicalName}\` sets its own permissions boundary. Stacktape's access to this AWS account is limited, so every role it creates must use the connection's boundary (${boundaryArn}).`,
          hints:
            'Remove `PermissionsBoundary` from the role, or deploy with your own AWS credentials instead of the Stacktape connection.'
        });
      }
      resource.Properties = { ...properties, PermissionsBoundary: boundaryArn };
      continue;
    }
    const properties = resource?.Properties as Record<string, unknown> | undefined;
    if (!properties) continue;
    if (Array.isArray(properties.edgeFunctions)) {
      properties.edgeFunctions = properties.edgeFunctions.map((edgeFunction: object) => ({
        ...edgeFunction,
        permissionsBoundaryArn: boundaryArn
      }));
    }
    for (const property of ['edgeLambda', 'uptimeMonitoring']) {
      const value = properties[property];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        properties[property] = { ...value, permissionsBoundaryArn: boundaryArn };
      }
    }
  }
  return template;
};

/**
 * A rollback deploys the template of an earlier release, which may predate the account's limits. It gets the current
 * boundary like a deploy: on its roles, its service Lambda resources, the service Lambda's setting for the roles it
 * creates, and the service Lambda's permission to add the boundary to roles it made before.
 */
export const applyPermissionsBoundaryToRollback = <T extends Template>({
  template,
  boundaryArn,
  serviceLambdaLogicalName,
  serviceLambdaStatements
}: {
  template: T;
  boundaryArn: string | undefined;
  serviceLambdaLogicalName: string;
  serviceLambdaStatements: { Effect: string; Action: string[]; Resource: string[] }[];
}): T => {
  if (!boundaryArn) return template;
  applyPermissionsBoundary(template, boundaryArn);
  const serviceLambda = template.Resources?.[serviceLambdaLogicalName];
  if (serviceLambda?.Type !== 'AWS::Lambda::Function') return template;
  const lambdaProperties = (serviceLambda.Properties ?? {}) as {
    Environment?: { Variables?: Record<string, unknown> };
    Role?: unknown;
  };
  lambdaProperties.Environment = {
    ...lambdaProperties.Environment,
    Variables: { ...lambdaProperties.Environment?.Variables, [PERMISSIONS_BOUNDARY_ENV]: boundaryArn }
  };
  serviceLambda.Properties = lambdaProperties;
  const roleLogicalName = (lambdaProperties.Role as { 'Fn::GetAtt'?: [string, string] } | undefined)?.[
    'Fn::GetAtt'
  ]?.[0];
  const policies = (template.Resources?.[roleLogicalName ?? ''] as { Properties?: { Policies?: unknown } } | undefined)
    ?.Properties?.Policies;
  const document = Array.isArray(policies)
    ? (policies[0] as { PolicyDocument?: { Statement?: unknown } } | undefined)?.PolicyDocument
    : undefined;
  if (document && Array.isArray(document.Statement)) {
    const present = new Set(document.Statement.map((statement) => JSON.stringify(statement)));
    for (const statement of serviceLambdaStatements) {
      if (!present.has(JSON.stringify(statement))) document.Statement.push(statement);
    }
  }
  return template;
};

/** Words AWS uses when the connection's limits policy refuses a request. */
const DEPLOY_LIMITS_POLICY = /policy\/stacktape-[a-z0-9]+-limits/;

/**
 * One sentence for an AWS error caused by the connection's limits, such as creating an `AWS::IAM::User`; undefined for
 * any other error.
 */
export const explainDeployLimitsDenial = (message: string | undefined) =>
  message && DEPLOY_LIMITS_POLICY.test(message) && /explicit deny/.test(message)
    ? "Stacktape's access to this AWS account is limited and doesn't allow this action (such as creating IAM users or access keys, or changing billing). Do this with your own AWS credentials instead."
    : undefined;
