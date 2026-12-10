import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { EnrichedStackResourceInfo } from './types';
import { ExpectedError } from '@utils/errors';

export type DeletionProtectedResource = {
  logicalId: string;
  resourceType: string;
  physicalId: string;
  /** The config resource that owns it (`mainDatabase`), when the deployed stack info names one. */
  resourceName?: string;
};

type TemplateResource = { Type?: string; DeletionPolicy?: unknown; Properties?: Record<string, unknown> };

const refTarget = (value: unknown) =>
  value && typeof value === 'object' && 'Ref' in value && typeof value.Ref === 'string' ? value.Ref : undefined;

const isOn = (value: unknown) => value === true || value === 'true';

/**
 * The deployed resources that deletion protection keeps CloudFormation from deleting with the stack. `delete` refuses
 * to start while any exists, because everything it does first (emptying buckets, scaling services down, deleting the
 * other resources) cannot be undone, and the stack would end in DELETE_FAILED with the protected resource left.
 *
 * For an RDS instance or Aurora cluster, the state AWS reports decides. When it could not be read, the deployed
 * template decides: Stacktape's deletion-protection custom resource for it (`deletionProtection: true`) or its own
 * `DeletionProtection` property. Other resource types count when the deployed template sets `DeletionProtection` or
 * `DeletionProtectionEnabled` (for example DSQL clusters, or DynamoDB tables in `cloudformationResources`).
 *
 * The template of a stack whose delete failed can no longer change, so protection turned off in AWS afterwards would
 * not show in it. For such a stack only the state AWS reports counts. A resource that CloudFormation keeps
 * (`DeletionPolicy: Retain`) is not deleted, so it never counts.
 */
export const findDeletionProtectedResources = ({
  resources,
  template,
  stackStatus,
  resourceNameOf = () => undefined
}: {
  resources: EnrichedStackResourceInfo[];
  template: Pick<CloudFormationTemplate, 'Resources'> | undefined;
  stackStatus: string | undefined;
  /** The config resource that owns a CloudFormation logical ID. */
  resourceNameOf?: (logicalId: string) => string | undefined;
}): DeletionProtectedResource[] => {
  const templateIsCurrent = stackStatus !== 'DELETE_FAILED';
  const templateResources = (template?.Resources || {}) as Record<string, TemplateResource>;
  const protectedByStacktape = new Set(
    Object.values(templateResources).flatMap(({ Properties }) => {
      const target = Properties?.setDatabaseDeletionProtection as
        | { instanceId?: unknown; clusterId?: unknown }
        | undefined;
      return [refTarget(target?.instanceId), refTarget(target?.clusterId)].filter((id) => id !== undefined);
    })
  );
  return resources.flatMap(
    ({ LogicalResourceId, ResourceType, PhysicalResourceId, rdsInstanceDetail, auroraClusterDetail }) => {
      if (!LogicalResourceId || !ResourceType || !PhysicalResourceId) return [];
      const deployed = templateResources[LogicalResourceId];
      if (deployed?.DeletionPolicy === 'Retain' || deployed?.DeletionPolicy === 'RetainExceptOnCreate') return [];
      const properties = deployed?.Properties || {};
      const live =
        ResourceType === 'AWS::RDS::DBInstance'
          ? rdsInstanceDetail
          : ResourceType === 'AWS::RDS::DBCluster'
            ? auroraClusterDetail
            : undefined;
      const isProtected = live
        ? !!live.DeletionProtection
        : templateIsCurrent &&
          (protectedByStacktape.has(LogicalResourceId) ||
            isOn(properties.DeletionProtection) ||
            isOn(properties.DeletionProtectionEnabled) ||
            (ResourceType === 'AWS::Cognito::UserPool' && properties.DeletionProtection === 'ACTIVE'));
      if (!isProtected) return [];
      const resourceName = resourceNameOf(LogicalResourceId);
      return [
        {
          logicalId: LogicalResourceId,
          resourceType: ResourceType,
          physicalId: PhysicalResourceId,
          ...(resourceName ? { resourceName } : {})
        }
      ];
    }
  );
};

const RDS_RELEASE_COMMANDS: Record<string, (physicalId: string) => string> = {
  'AWS::RDS::DBInstance': (id) => `aws rds modify-db-instance --db-instance-identifier ${id}`,
  'AWS::RDS::DBCluster': (id) => `aws rds modify-db-cluster --db-cluster-identifier ${id}`
};

const describeResource = ({ resourceName, resourceType, physicalId, logicalId }: DeletionProtectedResource) => {
  const what =
    resourceType === 'AWS::RDS::DBInstance'
      ? 'RDS instance'
      : resourceType === 'AWS::RDS::DBCluster'
        ? 'Aurora cluster'
        : resourceType;
  return resourceName ? `\`${resourceName}\` (${what} ${physicalId})` : `${logicalId} (${what} ${physicalId})`;
};

/**
 * The error `delete` stops with, before it has changed anything.
 *
 * The message itself says which resource blocks the delete and the exact command that releases it, because a delete
 * the Console runs for a closed pull request reports only the message, not the hints.
 */
export const getDeletionProtectionError = ({
  stackName,
  stackStatus,
  region,
  awsAccountId,
  resources
}: {
  stackName: string;
  stackStatus: string | undefined;
  region: string;
  /** The account the stack is in. The command must run with credentials for this account. */
  awsAccountId: string;
  resources: DeletionProtectedResource[];
}) => {
  // AWS reports the protection of an RDS instance or Aurora cluster, and the check reads it, so turning the protection
  // off in AWS releases the delete at once, even for a stack whose delete failed and that can no longer be deployed.
  const releasable = resources.filter(({ resourceType }) => RDS_RELEASE_COMMANDS[resourceType]);
  const viaConfig = resources.filter(({ resourceType }) => !RDS_RELEASE_COMMANDS[resourceType]);
  const configNames = [
    ...new Set(releasable.flatMap(({ resourceName }) => (resourceName ? [`\`${resourceName}\``] : [])))
  ].join(', ');
  const lines = [
    `Unable to delete stack "${stackName}". Deletion protection is on for:`,
    ...resources.map((resource) => `- ${describeResource(resource)}`),
    'Nothing was deleted.',
    ...(releasable.length
      ? [
          '',
          `Turn the protection off in AWS account ${awsAccountId}, with credentials for that account, then run the delete again:`,
          ...releasable.map(
            ({ resourceType, physicalId }) =>
              `  ${RDS_RELEASE_COMMANDS[resourceType](physicalId)} --no-deletion-protection --apply-immediately --region ${region}`
          )
        ]
      : []),
    ...(viaConfig.length && stackStatus !== 'DELETE_FAILED'
      ? [
          '',
          `Deploy this stage with \`deletionProtection: false\` on ${viaConfig.map(describeResource).join(', ')}, then run the delete again. For a resource in \`cloudformationResources\`, set its \`DeletionProtection\` or \`DeletionProtectionEnabled\` property to false.`
        ]
      : []),
    ...(configNames
      ? [
          '',
          `To keep previews and other non-production stages deletable, set \`deletionProtection: production\` on ${configNames} in the config: it protects production stages only.`
        ]
      : [])
  ];
  return new ExpectedError('STACK', lines.join('\n'));
};
