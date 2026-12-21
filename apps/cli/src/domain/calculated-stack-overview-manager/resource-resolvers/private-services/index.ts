import { getAtt, join } from '@stacktape/cloudformation/intrinsics';

import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { filterResourcesForDevMode } from '@domain-services/config-manager/dev-mode';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getSimpleServiceDefaultContainerName } from '@stacktape/naming/workload-names';
import { resolveApplicationLoadBalancer } from '../application-load-balancers';
import { resolveContainerWorkload } from '../multi-container-workloads';
import type { ContainerWorkloadServiceConnectIntegration } from '@stacktape/config/events';
import { requirePresent } from '../_utils/require-present';

export const resolvePrivateServices = async () => {
  const privateServices = filterResourcesForDevMode(configManager.privateServices, configManager.deploymentContext);
  if (privateServices.length) {
    // resolve web service container workloads
    privateServices.forEach(({ nameChain, _nestedResources: { containerWorkload, loadBalancer } }) => {
      resolveContainerWorkload({ definition: containerWorkload });
      const serviceConnectEvent = requirePresent(
        containerWorkload.containers.find(({ name }) => name === getSimpleServiceDefaultContainerName()),
        `default container of ${containerWorkload.name}`
      ).events?.find(({ type }) => type === 'service-connect') as ContainerWorkloadServiceConnectIntegration;
      if (serviceConnectEvent) {
        calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
          nameChain: containerWorkload.nameChain,
          paramName: 'address',
          paramValue: `${serviceConnectEvent.properties.alias}:${serviceConnectEvent.properties.containerPort}`
        });
      }
      if (loadBalancer) {
        resolveApplicationLoadBalancer({ definition: loadBalancer });
        // we are also adding URL parameter (which is not by default added on load balancer)
        calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
          nameChain: loadBalancer.nameChain,
          paramName: 'address',
          paramValue: join(':', [
            getAtt(cfLogicalNames.loadBalancer(loadBalancer.name), 'DNSName'),
            `${requirePresent(loadBalancer.listeners, `listeners of ${loadBalancer.name}`)[0].port}`
          ]),
          showDuringPrint: true
        });
      }
      // due to parent hierarchy changes and backward compatibility we need to bring referenceable params and links from child resources to the parent
      const resource = calculatedStackOverviewManager.getStpResource({ nameChain });
      resource.referencableParams = {
        ...resource.referencableParams,
        ...(resource._nestedResources?.containerWorkload?.referencableParams || {}),
        ...(resource._nestedResources?.loadBalancer?.referencableParams || {})
      };
      resource.links = {
        ...resource.links,
        ...(resource._nestedResources?.containerWorkload?.links || {}),
        ...(resource._nestedResources?.loadBalancer?.links || {})
      };
      resource.outputs = {
        ...resource.outputs,
        ...(resource._nestedResources?.containerWorkload?.outputs || {}),
        ...(resource._nestedResources?.loadBalancer?.outputs || {})
      };
    });
  }
};
