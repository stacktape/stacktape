import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';

type TemplateResource = CloudFormationTemplate['Resources'][string] & {
  Properties?: Record<string, any>;
  DependsOn?: string | string[];
};

const FARGATE_ASSOCIATION_SUFFIX = 'ClusterCapacityProviderAssociationsFargate';

const resourcesOf = (template: CloudFormationTemplate) =>
  Object.entries(template.Resources ?? {}) as [string, TemplateResource][];

/**
 * Keeps the Fargate capacity providers of services that used Spot when a rollback restores a release from before.
 *
 * Such a release has the service on `LaunchType: FARGATE`, and moving a service from a capacity provider strategy back
 * to the launch type makes CloudFormation replace it. The rollback template therefore keeps the deployed association
 * (`<Name>ClusterCapacityProviderAssociationsFargate`) and puts each of its cluster's launch-type services on a
 * strategy with normal capacity only, which is what a deploy without Spot produces for them. Returns the services it
 * changed.
 */
export const keepFargateCapacityProvidersForRollback = ({
  rollbackTemplate,
  deployedTemplate
}: {
  rollbackTemplate: CloudFormationTemplate;
  deployedTemplate: CloudFormationTemplate | undefined;
}) => {
  const changedServices: string[] = [];
  if (!deployedTemplate) return changedServices;
  for (const [associationId, association] of resourcesOf(deployedTemplate)) {
    if (
      association.Type !== 'AWS::ECS::ClusterCapacityProviderAssociations' ||
      !associationId.endsWith(FARGATE_ASSOCIATION_SUFFIX) ||
      rollbackTemplate.Resources[associationId]
    ) {
      continue;
    }
    const cluster = JSON.stringify(association.Properties?.Cluster);
    const services = resourcesOf(rollbackTemplate).filter(
      ([, resource]) =>
        resource.Type === 'AWS::ECS::Service' &&
        JSON.stringify(resource.Properties?.Cluster) === cluster &&
        resource.Properties?.LaunchType === 'FARGATE' &&
        !resource.Properties?.CapacityProviderStrategy
    );
    if (!services.length) continue;
    rollbackTemplate.Resources[associationId] = structuredClone(association);
    for (const [serviceId, service] of services) {
      delete service.Properties!.LaunchType;
      service.Properties!.CapacityProviderStrategy = [{ CapacityProvider: 'FARGATE', Weight: 1 }];
      service.DependsOn = [...[service.DependsOn ?? []].flat(), associationId];
      changedServices.push(serviceId);
    }
  }
  return changedServices;
};

/** ECS services of a template that run every instance on Spot: a FARGATE_SPOT strategy without a normal-capacity base. */
export const findAllSpotServices = (template: CloudFormationTemplate) =>
  resourcesOf(template)
    .filter(([, resource]) => {
      if (resource.Type !== 'AWS::ECS::Service') return false;
      const strategy = (resource.Properties?.CapacityProviderStrategy ?? []) as {
        CapacityProvider?: unknown;
        Base?: unknown;
      }[];
      return (
        strategy.some(({ CapacityProvider }) => CapacityProvider === 'FARGATE_SPOT') &&
        !strategy.some(({ CapacityProvider, Base }) => CapacityProvider === 'FARGATE' && Number(Base) > 0)
      );
    })
    .map(([logicalId]) => logicalId);
