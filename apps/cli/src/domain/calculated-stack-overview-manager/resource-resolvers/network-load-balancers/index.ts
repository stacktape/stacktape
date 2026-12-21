import { requirePresent } from '../_utils/require-present';
import { getAtt, ref } from '@stacktape/cloudformation/intrinsics';
import type { StpNetworkLoadBalancer } from '@domain-services/config-manager/resolved-types/network-load-balancer';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { domainManager } from '@domain-services/domain-manager';
import { cfEvaluatedLinks } from '@domain-services/calculated-stack-overview-manager/cloudformation-links';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import {
  getNetworkLoadBalancer,
  getNetworkLoadBalancerDefaultDomainCustomResource,
  getNetworkLoadBalancerDnsRecord,
  getNetworkLoadBalancerListeners,
  getNetworkLoadBalancerSecurityGroup
} from './utils';

export const resolveNetworkLoadBalancers = async () => {
  const { networkLoadBalancers } = configManager;

  networkLoadBalancers.forEach((definition: StpNetworkLoadBalancer) => {
    resolveNetworkLoadBalancer({ definition });
  });
};

export const resolveNetworkLoadBalancer = ({ definition }: { definition: StpNetworkLoadBalancer }) => {
  const { name, nameChain } = definition;

  calculatedStackOverviewManager.addCfChildResource({
    cfLogicalName: cfLogicalNames.loadBalancer(name),
    resource: getNetworkLoadBalancer(name, definition),
    nameChain
  });

  calculatedStackOverviewManager.addCfChildResource({
    cfLogicalName: cfLogicalNames.loadBalancerSecurityGroup(name),
    resource: getNetworkLoadBalancerSecurityGroup(name, definition),
    nameChain
  });

  // adding monitoring link
  calculatedStackOverviewManager.addStacktapeResourceLink({
    linkName: definition.configParentResourceType !== 'network-load-balancer' ? 'metrics-load-balancer' : 'metrics',
    nameChain,
    linkValue: cfEvaluatedLinks.loadBalancers({ lbArn: ref(cfLogicalNames.loadBalancer(name)), tab: 'monitoring' })
  });

  getNetworkLoadBalancerListeners(name, definition).forEach(({ cfLogicalName, resource }) => {
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName,
      resource,
      nameChain
    });
  });

  const usesCustomCerts = definition.listeners?.some(({ customCertificateArns }) => customCertificateArns?.length);
  calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
    nameChain,
    paramName: 'canonicalDomain',
    paramValue: getAtt(cfLogicalNames.loadBalancer(name), 'DNSName'),
    showDuringPrint:
      (!definition.customDomains?.length ||
        definition.customDomains.some(({ disableDnsRecordCreation }) => disableDnsRecordCreation)) &&
      definition.listeners?.some(({ customCertificateArns }) => customCertificateArns?.length)
  });

  if (definition.customDomains?.length) {
    const allCustomDomains: string[] = [];
    definition.customDomains.forEach(({ domainName, disableDnsRecordCreation }) => {
      allCustomDomains.push(domainName);
      if (!disableDnsRecordCreation) {
        domainManager.validateDomainUsability(domainName);
        calculatedStackOverviewManager.addCfChildResource({
          cfLogicalName: cfLogicalNames.dnsRecord(domainName),
          resource: getNetworkLoadBalancerDnsRecord(name, {
            fullyQualifiedDomainName: domainName,
            hostedZoneId: requirePresent(
              domainManager.getDomainStatus(domainName).hostedZoneInfo?.HostedZone?.Id,
              `hosted zone ID of ${domainName}`
            )
          }),
          nameChain
        });
      }
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'customDomains',
      paramValue: allCustomDomains.join(',')
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'domain',
      paramValue: getAtt(cfLogicalNames.loadBalancer(name), 'DNSName')
    });
  } else if (usesCustomCerts || !configManager.consoleConnected) {
    // Without the Console there is no `*.stacktape-app.com` default domain: the load balancer keeps its AWS name.
    // Validation refuses a TLS listener without a certificate, so only TCP and UDP listeners get here.
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'domain',
      paramValue: getAtt(cfLogicalNames.loadBalancer(name), 'DNSName')
    });
  } else {
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.customResourceDefaultDomain(name),
      resource: getNetworkLoadBalancerDefaultDomainCustomResource({ resource: definition }),
      nameChain
    });

    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'domain',
      paramValue: domainManager.getDefaultDomainForResource({ stpResourceName: name })
    });
  }
};
