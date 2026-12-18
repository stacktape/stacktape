import { operationProgress, runDeclared, type Activity } from '@application-services/operation-manager';
import { getCloudfrontDistributionConfigs } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/_utils/cdn';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { isCompositeWebResourceType } from '@utils/composite-web-resources';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';

class CloudfrontManager {
  init = async () => {
    //
  };

  /** Invalidates the caches of the stack's CDNs. `activity` is given when a deploy declared it ahead. */
  invalidateCaches = ({
    activity = operationProgress.declare({ kind: 'INVALIDATE_CACHE', title: 'Invalidating CDN caches' })
  }: { activity?: Activity } = {}) => runDeclared(activity, (begun) => this.#invalidateCaches(begun));

  #invalidateCaches = async (invalidateCacheActivity: Activity) => {
    const stackResources = stackManager.existingStackResources;

    const invalidatedDistributionIds = await Promise.all(
      configManager.allResourcesWithCdnsToInvalidate
        .map((resourceWithCdn) => {
          if (!resourceWithCdn.cdn.customDomains?.length) {
            const distributionId = stackResources.find(
              ({ LogicalResourceId }) =>
                LogicalResourceId ===
                cfLogicalNames.cloudfrontDistribution(
                  (isCompositeWebResourceType(resourceWithCdn.configParentResourceType)
                    ? configManager.findImmediateParent({ nameChain: resourceWithCdn.nameChain })
                    : resourceWithCdn
                  ).name,
                  0
                )
            )?.PhysicalResourceId;
            return distributionId ? [this.#invalidateCache({ distributionId, paths: ['/*'] })] : [];
          }
          return Object.values(getCloudfrontDistributionConfigs(resourceWithCdn)).map((_configuration, index) => {
            const distributionId = stackResources.find(
              ({ LogicalResourceId }) =>
                LogicalResourceId ===
                cfLogicalNames.cloudfrontDistribution(
                  (isCompositeWebResourceType(resourceWithCdn.configParentResourceType)
                    ? configManager.findImmediateParent({ nameChain: resourceWithCdn.nameChain })
                    : resourceWithCdn
                  ).name,
                  index
                )
            )?.PhysicalResourceId;
            return distributionId ? this.#invalidateCache({ distributionId, paths: ['/*'] }) : [];
          });
        })
        .flat(2)
    );

    invalidateCacheActivity.succeed({
      message: 'Invalidation has started but it might take few seconds until all edge locations are invalidated.',
      outcome: { kind: 'count', unit: 'distributions', value: invalidatedDistributionIds.length }
    });
  };

  #invalidateCache = async ({ distributionId, paths }: { distributionId: string; paths: string[] }) => {
    return awsSdkManager.cloudFront.invalidateCache({ distributionId, invalidatePaths: paths });
  };
}

export const cloudfrontManager = compose(skipInitIfInitialized, cancelablePublicMethods)(new CloudfrontManager());
