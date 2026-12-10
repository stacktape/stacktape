import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { CliError } from '@utils/errors';

/**
 * Template rules for services that use Fargate capacity providers because of `resources.useSpotInstances`.
 *
 * A service moves from `LaunchType: FARGATE` to a capacity provider strategy in place. Moving it back to the launch type
 * makes CloudFormation replace the service, and moving it between Fargate and EC2 capacity providers changes the
 * cluster's providers while tasks still use them. Every path that submits a template (deploy, fast deploy, `dev`,
 * rollback) checks it with `validateFargateCapacityTransitions` against the deployed template.
 */

type TemplateResource = CloudFormationTemplate['Resources'][string] & {
  Properties?: Record<string, any>;
  DependsOn?: string | string[];
};
type StrategyItem = { CapacityProvider?: unknown; Base?: unknown; Weight?: unknown };

const FARGATE_PROVIDERS = ['FARGATE', 'FARGATE_SPOT'];
/** The end of every association `cfLogicalNames.ecsFargateCapacityProviderAssociation` names. */
const FARGATE_ASSOCIATION_SUFFIX = 'ClusterCapacityProviderAssociationsFargate';

const resourcesOf = (template: CloudFormationTemplate) =>
  Object.entries(template.Resources ?? {}) as [string, TemplateResource][];
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/**
 * A service's strategy as this feature writes it: a plain array of plain entries. Anything else (absent, or wrapped
 * in an intrinsic such as `Fn::If` by a transform) reads as empty, so it never counts as Spot or EC2 history.
 */
const strategyOf = (resource: TemplateResource | undefined): StrategyItem[] => {
  const strategy: unknown = resource?.Properties?.CapacityProviderStrategy;
  return Array.isArray(strategy) && strategy.every(isPlainObject) ? (strategy as StrategyItem[]) : [];
};
/** Whether a service has any capacity provider strategy at all, also one this feature cannot read. */
const hasStrategy = (resource: TemplateResource | undefined) => {
  const strategy: unknown = resource?.Properties?.CapacityProviderStrategy;
  return strategy !== undefined && !(Array.isArray(strategy) && strategy.length === 0);
};
const dependenciesOf = (resource: TemplateResource) => [resource.DependsOn ?? []].flat();
const ecsService = (template: CloudFormationTemplate | undefined, serviceId: string) => {
  const resource = template?.Resources?.[serviceId] as TemplateResource | undefined;
  return resource?.Type === 'AWS::ECS::Service' ? resource : undefined;
};

/**
 * The association this feature added for a service: one the service depends on, of the service's own cluster, named by
 * `cfLogicalNames.ecsFargateCapacityProviderAssociation`. A raw resource with that name is not one, because Stacktape's
 * service never depends on it.
 */
const spotAssociationOf = (template: CloudFormationTemplate, service: TemplateResource) =>
  dependenciesOf(service).find((id) => {
    const association = template.Resources?.[id] as TemplateResource | undefined;
    return (
      id.endsWith(FARGATE_ASSOCIATION_SUFFIX) &&
      association?.Type === 'AWS::ECS::ClusterCapacityProviderAssociations' &&
      JSON.stringify(association.Properties?.Cluster) === JSON.stringify(service.Properties?.Cluster)
    );
  });

/**
 * Whether a template's service runs on Fargate capacity providers because of this feature: a strategy of `FARGATE` or
 * `FARGATE_SPOT` and a dependency on the association the feature added. Both are written only for a service that used
 * Spot, so a raw resource with any logical ID cannot make an unrelated service look like one.
 */
export const usesSpotCapacityProviders = (template: CloudFormationTemplate | undefined, serviceId: string) => {
  const service = ecsService(template, serviceId);
  if (!service || !template) return false;
  const strategy = strategyOf(service);
  return (
    strategy.length > 0 &&
    strategy.every(({ CapacityProvider }) => FARGATE_PROVIDERS.includes(CapacityProvider as string)) &&
    Boolean(spotAssociationOf(template, service))
  );
};

/** Whether a template's service runs on an EC2 capacity provider (`instanceTypes`): a strategy item that is not Fargate. */
export const usesEc2CapacityProvider = (template: CloudFormationTemplate | undefined, serviceId: string) =>
  strategyOf(ecsService(template, serviceId)).some(
    ({ CapacityProvider }) => !FARGATE_PROVIDERS.includes(CapacityProvider as string)
  );

/**
 * Refuses a template that would move a service between capacity setups in a way AWS does not do in place: from Spot
 * capacity providers back to the launch type (a new service) or to EC2 instances, or from EC2 instances to Spot capacity
 * providers (the cluster's providers change while tasks use them).
 */
export const validateFargateCapacityTransitions = ({
  previousTemplate,
  candidateTemplate,
  describeService = (serviceId) => `ECS service \`${serviceId}\``,
  spotFromPreviewDefaults = false
}: {
  previousTemplate: CloudFormationTemplate | undefined;
  candidateTemplate: CloudFormationTemplate;
  describeService?: (serviceId: string) => string;
  /** Whether a preview deploy put services on Spot because their config leaves `useSpotInstances` out. */
  spotFromPreviewDefaults?: boolean;
}) => {
  if (!previousTemplate) return;
  for (const [serviceId] of resourcesOf(previousTemplate)) {
    const candidate = ecsService(candidateTemplate, serviceId);
    if (!candidate || !ecsService(previousTemplate, serviceId)) continue;
    const subject = describeService(serviceId);
    if (usesSpotCapacityProviders(previousTemplate, serviceId)) {
      if (usesEc2CapacityProvider(candidateTemplate, serviceId)) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_SPOT_SERVICE_TO_EC2',
          message: `${subject} runs on Fargate capacity providers because it used \`resources.useSpotInstances\`. It cannot move to EC2 instances (\`resources.instanceTypes\`) in place.`,
          hints:
            'Give the resource a new name to create a new service on EC2 instances; Stacktape removes the old service in the same deploy.'
        });
      }
      if (!hasStrategy(candidate)) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_SPOT_SERVICE_TO_LAUNCH_TYPE',
          message: `${subject} runs on Fargate capacity providers because it used \`resources.useSpotInstances\`. This template puts it back on the Fargate launch type, which makes AWS replace the service.`,
          hints:
            'Keep the capacity provider strategy: a deploy without `resources.useSpotInstances` keeps it with normal capacity only. Check `overrides` and transforms of the service.'
        });
      }
    }
    if (
      usesEc2CapacityProvider(previousTemplate, serviceId) &&
      usesSpotCapacityProviders(candidateTemplate, serviceId)
    ) {
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'CONFIG_SPOT_SERVICE_FROM_EC2',
        message: `${subject} runs on EC2 instances now. It cannot move to Fargate and to Spot (\`resources.useSpotInstances\`) in the same deploy.`,
        hints: spotFromPreviewDefaults
          ? 'This preview deploy turns Spot on by itself because the config leaves `resources.useSpotInstances` out. Set `useSpotInstances: false` on the service for one deploy, then remove it to let the next preview deploy turn Spot on.'
          : 'Deploy it on Fargate without `resources.useSpotInstances` first, then turn Spot on in a second deploy.'
      });
    }
  }
};

/**
 * Keeps the Fargate capacity providers of services that used Spot when a rollback restores a release from before.
 *
 * Such a release has the service on `LaunchType: FARGATE`. The rollback template keeps the deployed association and
 * puts the service on a strategy with normal capacity only, which is what a deploy without Spot produces for it.
 * Returns the services it changed.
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
  for (const [serviceId, service] of resourcesOf(rollbackTemplate)) {
    if (
      service.Type !== 'AWS::ECS::Service' ||
      service.Properties?.LaunchType !== 'FARGATE' ||
      hasStrategy(service) ||
      !usesSpotCapacityProviders(deployedTemplate, serviceId)
    ) {
      continue;
    }
    const associationId = spotAssociationOf(deployedTemplate, ecsService(deployedTemplate, serviceId)!)!;
    const association = deployedTemplate.Resources[associationId] as TemplateResource;
    // The release must still have the cluster the association names.
    if (JSON.stringify(service.Properties.Cluster) !== JSON.stringify(association.Properties?.Cluster)) continue;
    rollbackTemplate.Resources[associationId] ??= structuredClone(deployedTemplate.Resources[associationId]);
    delete service.Properties.LaunchType;
    service.Properties.CapacityProviderStrategy = [{ CapacityProvider: 'FARGATE', Weight: 1 }];
    service.DependsOn = [...new Set([...dependenciesOf(service), associationId])];
    changedServices.push(serviceId);
  }
  return changedServices;
};

/**
 * ECS services of a template that can run every instance on Spot: Spot gets tasks (a weight or a base above zero) and
 * no `FARGATE` base keeps any on normal capacity.
 */
export const findAllSpotServices = (template: CloudFormationTemplate) =>
  resourcesOf(template)
    .filter(([, resource]) => {
      if (resource.Type !== 'AWS::ECS::Service') return false;
      const strategy = strategyOf(resource);
      const usesSpot = strategy.some(
        ({ CapacityProvider, Base, Weight }) =>
          CapacityProvider === 'FARGATE_SPOT' && (Number(Weight ?? 0) > 0 || Number(Base ?? 0) > 0)
      );
      const keepsNormalBase = strategy.some(
        ({ CapacityProvider, Base }) => CapacityProvider === 'FARGATE' && Number(Base ?? 0) > 0
      );
      return usesSpot && !keepsNormalBase;
    })
    .map(([logicalId]) => logicalId);
