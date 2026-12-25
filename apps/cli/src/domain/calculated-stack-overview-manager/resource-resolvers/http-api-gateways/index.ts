import { requirePresent } from '../_utils/require-present';
import { getAtt, join } from '@stacktape/cloudformation/intrinsics';
import type { StacktapeResourceOutput } from '@domain-services/stack-info/types';
import type { StpHttpApiGateway } from '@domain-services/config-manager/resolved-types/http-api-gateways';
import { defaultLogRetentionDays } from '@config';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { getAllIntegrationsForHttpApiGateway } from '@domain-services/config-manager/utils/http-api-gateways';
import { domainManager } from '@domain-services/domain-manager';
import { templateManager } from '@domain-services/template-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfEvaluatedLinks } from '@domain-services/calculated-stack-overview-manager/cloudformation-links';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { resolveAlarmsForResource } from '../_utils/alarms';
import {
  getCachePolicyHash,
  getCdnDefaultDomainCustomResource,
  getCloudfrontCustomizedCachePolicyResource,
  getCloudfrontCustomizedOriginRequestPolicyResource,
  getCloudfrontDefaultDynamicCachePolicyResource,
  getCloudfrontDefaultDynamicOriginRequestPolicyResource,
  getCloudfrontDefaultStaticCachePolicyResource,
  getCloudfrontDefaultStaticOriginRequestPolicyResource,
  getCloudfrontDistributionConfigs,
  getCloudfrontDistributionResource,
  getCloudfrontDnsRecord,
  getCloudfrontOriginAccessIdentityResource,
  getOriginRequestPolicyHash,
  hasEnabledCdn,
  isCustomCachePolicyNeeded,
  isCustomOriginRequestPolicyNeeded
} from '../_utils/cdn';
import { getResourcesNeededForLogForwarding } from '../_utils/log-forwarding';
import {
  getHttpApi,
  getHttpApiDnsRecord,
  getHttpApiDomainMapping,
  getHttpApiDomainNameResource,
  getHttpApiGatewayDefaultDomainCustomResource,
  getHttpApiAwsDomain,
  getHttpApiGatewayVpcLinkResource,
  getHttpApiGatewayVpcLinkSecurityGroupResource,
  getHttpApiLogGroup,
  getHttpApiStage,
  resolveHttpApiDomainConfiguration,
  transformIntegrationsForResourceOutput
} from './utils';

export const resolveHttpApiGateways = async () => {
  configManager.httpApiGateways.forEach((definition) => {
    resolveHttpApiGateway(definition);
  });
};

export const resolveHttpApiGateway = (definition: StpHttpApiGateway) => {
  const { stackName } = calculatedStackOverviewManager.context;
  const { name, nameChain } = definition;

  resolveAlarmsForResource({ resource: definition });

  calculatedStackOverviewManager.addCfChildResource({
    cfLogicalName: cfLogicalNames.httpApi(name),
    nameChain,
    resource: getHttpApi(definition)
  });
  calculatedStackOverviewManager.addCfChildResource({
    cfLogicalName: cfLogicalNames.httpApiStage(name),
    nameChain,
    resource: getHttpApiStage({ stpHttpApiName: name, httpApiConfig: definition })
  });
  if (!definition?.logging?.disabled) {
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.httpApiLogGroup(name),
      nameChain,
      resource: getHttpApiLogGroup({
        httpApiUserResourceName: name,
        retentionDays: definition.logging?.retentionDays || defaultLogRetentionDays.httpApiGateway,
        logClass: definition.logging?.logClass
      })
    });
    calculatedStackOverviewManager.addStacktapeResourceLink({
      linkName: 'logs-gateway-access',
      nameChain,
      linkValue: cfEvaluatedLinks.logGroup(awsResourceNames.httpApiLogGroup({ stackName, stpResourceName: name }))
    });
    if (definition.logging?.logForwarding) {
      getResourcesNeededForLogForwarding({
        resource: definition,
        logGroupCfLogicalName: cfLogicalNames.httpApiLogGroup(name),
        logForwardingConfig: definition.logging?.logForwarding,
        logClass: definition.logging?.logClass
      }).forEach(({ cfLogicalName, cfResource }) => {
        if (!templateManager.getCfResourceFromTemplate(cfLogicalName)) {
          calculatedStackOverviewManager.addCfChildResource({
            nameChain,
            cfLogicalName,
            resource: cfResource
          });
        }
      });
    }
  }
  // we are creating VPC link if we are using httpApi events on container workloads
  if (configManager.httpApiGatewayContainerWorkloadsAssociations[name]?.length) {
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.httpApiVpcLinkSecurityGroup(name),
      nameChain,
      resource: getHttpApiGatewayVpcLinkSecurityGroupResource({ stpHttpApiGatewayName: name })
    });
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.httpApiVpcLink(name),
      nameChain,
      resource: getHttpApiGatewayVpcLinkResource({ stpHttpApiGatewayName: name })
    });
  }
  if (definition.configParentResourceType === 'http-api-gateway') {
    const integrationsOutput: StacktapeResourceOutput<'http-api-gateway'> = {
      integrations: transformIntegrationsForResourceOutput({
        gatewayIntegrations: getAllIntegrationsForHttpApiGateway({ activeConfig: configManager, resource: definition }),
        resource: definition
      })
    };
    calculatedStackOverviewManager.addStacktapeResourceOutput<'http-api-gateway'>({
      nameChain,
      output: integrationsOutput
    });
  }
  if (definition?.customDomains?.length) {
    const allCustomDomains: string[] = [];
    definition.customDomains.forEach((domainConfig) => {
      const { certificateArn, domainName, createDnsRecord } = resolveHttpApiDomainConfiguration(domainConfig);
      allCustomDomains.push(domainName);
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.httpApiDomain(domainName),
        resource: getHttpApiDomainNameResource(domainName, certificateArn),
        nameChain
      });
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.httpApiDomainMapping(domainName),
        resource: getHttpApiDomainMapping({
          apiDomainResourceLogicalName: cfLogicalNames.httpApiDomain(domainName),
          stpHttpApiName: name
        }),
        nameChain
      });
      if (createDnsRecord) {
        domainManager.validateDomainUsability(domainName);
        calculatedStackOverviewManager.addCfChildResource({
          cfLogicalName: cfLogicalNames.dnsRecord(domainName),
          resource: getHttpApiDnsRecord({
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
      paramValue: allCustomDomains.join(', '),
      showDuringPrint: false
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'customDomainUrl',
      paramValue: `https://${allCustomDomains[0]}`,
      showDuringPrint: true
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'customDomainUrls',
      paramValue: allCustomDomains.map((domainName) => `https://${domainName}`).join(', '),
      showDuringPrint: true
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'canonicalDomain',
      paramValue: join(
        ',',
        allCustomDomains.map((domainName) => getAtt(cfLogicalNames.httpApiDomain(domainName), 'RegionalDomainName'))
      ),
      showDuringPrint: definition.customDomains?.some(({ disableDnsRecordCreation }) => disableDnsRecordCreation)
    });
  } else if (!configManager.consoleConnected) {
    // Without the Console there is no `*.stacktape-app.com` default domain: the API keeps its own AWS URL.
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'domain',
      paramValue: getHttpApiAwsDomain(name),
      showDuringPrint: false
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'url',
      paramValue: getAtt(cfLogicalNames.httpApi(name), 'ApiEndpoint'),
      showDuringPrint: true
    });
  } else {
    const defaultDomainName = domainManager.getDefaultDomainForResource({ stpResourceName: name });
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.httpApiDefaultDomain(name),
      resource: getHttpApiDomainNameResource(
        defaultDomainName,
        getAtt(cfLogicalNames.customResourceDefaultDomainCert(), 'certArn')
      ),
      nameChain
    });
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.httpApiDefaultDomainMapping(name),
      resource: getHttpApiDomainMapping({
        apiDomainResourceLogicalName: cfLogicalNames.httpApiDefaultDomain(name),
        stpHttpApiName: name
      }),
      nameChain
    });
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.customResourceDefaultDomain(name),
      resource: getHttpApiGatewayDefaultDomainCustomResource({ resource: definition }),
      nameChain
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'domain',
      paramValue: defaultDomainName,
      showDuringPrint: false
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'url',
      paramValue: `https://${defaultDomainName}`,
      showDuringPrint: true
    });
  }
  if (definition && hasEnabledCdn(definition)) {
    // origin identity access START
    // here we determine if cdn attached to this api gateway is also targeting some bucket
    // if so, we will create identity for this cdn (one identity for all "possible" distributions)
    if (
      Object.values(configManager.simplifiedCdnAssociations.bucket).some((resourcesTargetingBucket) =>
        resourcesTargetingBucket.includes(name)
      )
    ) {
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.cloudfrontOriginAccessIdentity(name),
        nameChain,
        resource: getCloudfrontOriginAccessIdentityResource(name)
      });
    }
    // origin identity access END

    // cache policies START
    // first we are dealing with cache policy which will be used for default cache behaviour
    if (
      definition.cdn?.cachingOptions &&
      isCustomCachePolicyNeeded({
        cachingOptions: definition.cdn?.cachingOptions,
        originType: definition.type,
        stpResourceName: name,
        stackName
      })
    ) {
      const cachePolicyLogicalName = cfLogicalNames.cloudfrontCustomCachePolicy(
        name,
        getCachePolicyHash({
          cachingOptions: definition.cdn.cachingOptions,
          originType: definition.type,
          stpResourceName: name,
          stackName
        })
      );
      if (!templateManager.getCfResourceFromTemplate(cachePolicyLogicalName)) {
        calculatedStackOverviewManager.addCfChildResource({
          cfLogicalName: cachePolicyLogicalName,
          nameChain,
          resource: getCloudfrontCustomizedCachePolicyResource({
            stpResourceName: name,
            cachingOptions: definition.cdn.cachingOptions,
            originType: definition.type,
            stackName
          })
        });
      }
    } else if (
      !definition.cdn.cachingOptions?.cachePolicyId &&
      !templateManager.getCfResourceFromTemplate(cfLogicalNames.cloudfrontDefaultCachePolicy('DefDynamic'))
    ) {
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.cloudfrontDefaultCachePolicy('DefDynamic'),
        nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL],
        resource: getCloudfrontDefaultDynamicCachePolicyResource(stackName)
      });
    }
    // now we deal with policies from route rewrites
    if (definition.cdn?.routeRewrites) {
      definition.cdn.routeRewrites.forEach((routeRewriteRule) => {
        const routeRewriteType = routeRewriteRule.routeTo?.type || definition.type;
        if (
          routeRewriteRule.cachingOptions &&
          isCustomCachePolicyNeeded({
            cachingOptions: routeRewriteRule.cachingOptions,
            originType: routeRewriteType,
            stpResourceName: name,
            stackName
          })
        ) {
          const cachePolicyLogicalName = cfLogicalNames.cloudfrontCustomCachePolicy(
            name,
            getCachePolicyHash({
              cachingOptions: routeRewriteRule.cachingOptions,
              originType: routeRewriteType,
              stpResourceName: name,
              stackName
            })
          );
          if (!templateManager.getCfResourceFromTemplate(cachePolicyLogicalName)) {
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: cachePolicyLogicalName,
              nameChain,
              resource: getCloudfrontCustomizedCachePolicyResource({
                stpResourceName: name,
                cachingOptions: routeRewriteRule.cachingOptions,
                originType: routeRewriteType,
                stackName
              })
            });
          }
        } else if (!routeRewriteRule.cachingOptions?.cachePolicyId) {
          if (
            routeRewriteType === 'bucket' &&
            !templateManager.getCfResourceFromTemplate(cfLogicalNames.cloudfrontDefaultCachePolicy('DefStatic'))
          ) {
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: cfLogicalNames.cloudfrontDefaultCachePolicy('DefStatic'),
              nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL],
              resource: getCloudfrontDefaultStaticCachePolicyResource(stackName)
            });
          } else if (
            !templateManager.getCfResourceFromTemplate(cfLogicalNames.cloudfrontDefaultCachePolicy('DefDynamic'))
          ) {
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: cfLogicalNames.cloudfrontDefaultCachePolicy('DefDynamic'),
              nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL],
              resource: getCloudfrontDefaultDynamicCachePolicyResource(stackName)
            });
          }
        }
      });
    }
    // cache policies END

    // request policies START
    // first we are dealing with origin request policy which will be used for default cache behaviour
    if (
      definition.cdn?.forwardingOptions &&
      isCustomOriginRequestPolicyNeeded({
        forwardingOptions: definition.cdn?.forwardingOptions,
        originType: definition.type,
        stackName
      })
    ) {
      const originRequestPolicyLogicalName = cfLogicalNames.cloudfrontCustomOriginRequestPolicy(
        name,
        getOriginRequestPolicyHash({
          forwardingOptions: definition.cdn.forwardingOptions,
          originType: definition.type,
          stpResourceName: name,
          stackName
        })
      );
      if (!templateManager.getCfResourceFromTemplate(originRequestPolicyLogicalName)) {
        calculatedStackOverviewManager.addCfChildResource({
          cfLogicalName: originRequestPolicyLogicalName,
          nameChain,
          resource: getCloudfrontCustomizedOriginRequestPolicyResource({
            stpResourceName: name,
            forwardingOptions: definition.cdn.forwardingOptions,
            originType: definition.type,
            stackName
          })
        });
      }
    } else if (
      !definition.cdn.forwardingOptions?.originRequestPolicyId &&
      !templateManager.getCfResourceFromTemplate(cfLogicalNames.cloudfrontDefaultOriginRequestPolicy('DefDynamic'))
    ) {
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.cloudfrontDefaultOriginRequestPolicy('DefDynamic'),
        nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL],
        resource: getCloudfrontDefaultDynamicOriginRequestPolicyResource(stackName)
      });
    }
    // now we deal with policies from route rewrites
    if (definition.cdn?.routeRewrites) {
      definition.cdn.routeRewrites.forEach((routeRewriteRule) => {
        const routeRewriteType = routeRewriteRule.routeTo?.type || definition.type;
        if (
          routeRewriteRule.forwardingOptions &&
          isCustomOriginRequestPolicyNeeded({
            forwardingOptions: routeRewriteRule.forwardingOptions,
            originType: routeRewriteType,
            stackName
          })
        ) {
          const originRequestPolicyLogicalName = cfLogicalNames.cloudfrontCustomOriginRequestPolicy(
            name,
            getOriginRequestPolicyHash({
              forwardingOptions: routeRewriteRule.forwardingOptions,
              originType: routeRewriteType,
              stpResourceName: name,
              stackName
            })
          );
          if (!templateManager.getCfResourceFromTemplate(originRequestPolicyLogicalName)) {
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: originRequestPolicyLogicalName,
              nameChain,
              resource: getCloudfrontCustomizedOriginRequestPolicyResource({
                stpResourceName: name,
                forwardingOptions: routeRewriteRule.forwardingOptions,
                originType: routeRewriteType,
                stackName
              })
            });
          }
        } else if (!routeRewriteRule.forwardingOptions?.originRequestPolicyId) {
          if (
            routeRewriteType === 'bucket' &&
            !templateManager.getCfResourceFromTemplate(cfLogicalNames.cloudfrontDefaultOriginRequestPolicy('DefStatic'))
          ) {
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: cfLogicalNames.cloudfrontDefaultOriginRequestPolicy('DefStatic'),
              nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL],
              resource: getCloudfrontDefaultStaticOriginRequestPolicyResource(stackName)
            });
          } else if (
            !templateManager.getCfResourceFromTemplate(
              cfLogicalNames.cloudfrontDefaultOriginRequestPolicy('DefDynamic')
            )
          ) {
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: cfLogicalNames.cloudfrontDefaultOriginRequestPolicy('DefDynamic'),
              nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL],
              resource: getCloudfrontDefaultDynamicOriginRequestPolicyResource(stackName)
            });
          }
        }
      });
    }
    // origin request policies END

    // actual distributions START
    if (!definition.cdn.customDomains?.length) {
      // Without the Console the distribution keeps its own cloudfront.net domain.
      const cdnDefaultDomainName =
        configManager.consoleConnected &&
        domainManager.getDefaultDomainForResource({ stpResourceName: name, cdn: true });
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.cloudfrontDistribution(name, 0),
        nameChain,
        resource: getCloudfrontDistributionResource({
          stpResourceName: name,
          cdnCompatibleResource: definition,
          defaultOriginType: definition.type,
          customDomains: cdnDefaultDomainName ? [cdnDefaultDomainName] : undefined,
          certificateArn: cdnDefaultDomainName
            ? getAtt(cfLogicalNames.customResourceDefaultDomainCert(), 'usEast1CertArn')
            : undefined
        })
      });
      if (cdnDefaultDomainName) {
        calculatedStackOverviewManager.addCfChildResource({
          cfLogicalName: cfLogicalNames.customResourceDefaultDomain(name, true),
          nameChain,
          resource: getCdnDefaultDomainCustomResource({ resource: definition, domainName: cdnDefaultDomainName })
        });
      }
      calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
        nameChain,
        paramName: 'cdnUrl',
        paramValue: cdnDefaultDomainName
          ? `https://${cdnDefaultDomainName}`
          : join('', ['https://', getAtt(cfLogicalNames.cloudfrontDistribution(name, 0), 'DomainName')]),
        showDuringPrint: true
      });
      calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
        paramName: 'cdnDomain',
        nameChain,
        paramValue: cdnDefaultDomainName || getAtt(cfLogicalNames.cloudfrontDistribution(name, 0), 'DomainName'),
        showDuringPrint: false
      });
      calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
        paramName: 'cdnCanonicalDomain',
        nameChain,
        paramValue: getAtt(cfLogicalNames.cloudfrontDistribution(name, 0), 'DomainName'),
        showDuringPrint: false
      });
      calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
        paramName: 'cdnCanonicalUrl',
        nameChain,
        paramValue: join('', ['https://', getAtt(cfLogicalNames.cloudfrontDistribution(name, 0), 'DomainName')]),
        showDuringPrint: false
      });
    } else {
      const cloudfrontDistributions = Object.values(getCloudfrontDistributionConfigs(definition));
      const allCustomCdnDomains: string[] = [];
      cloudfrontDistributions.forEach(({ domains: domainSet, certificateArn, disableDns }, index) => {
        const domains = Array.from(domainSet);
        const cloudfrontDistributionIndex = index;
        allCustomCdnDomains.push(...domains);
        calculatedStackOverviewManager.addCfChildResource({
          cfLogicalName: cfLogicalNames.cloudfrontDistribution(name, cloudfrontDistributionIndex),
          nameChain,
          resource: getCloudfrontDistributionResource({
            stpResourceName: name,
            cdnCompatibleResource: definition,
            defaultOriginType: definition.type,
            customDomains: domains,
            certificateArn
          })
        });
        if (!disableDns) {
          domains.forEach((domain) => {
            domainManager.validateDomainUsability(domain);
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: cfLogicalNames.dnsRecord(domain),
              nameChain,
              resource: getCloudfrontDnsRecord(domain, definition, cloudfrontDistributionIndex)
            });
          });
        }
      });
      if (allCustomCdnDomains.length) {
        calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
          nameChain,
          paramName: 'cdnCustomDomainUrls',
          paramValue: allCustomCdnDomains.map((domainName) => `https://${domainName}`).join(', '),
          showDuringPrint: true
        });
        calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
          paramName: 'cdnCustomDomains',
          nameChain,
          paramValue: allCustomCdnDomains.join(', '),
          showDuringPrint: false
        });
        calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
          paramName: 'cdnDomain',
          nameChain,
          paramValue: getAtt(cfLogicalNames.cloudfrontDistribution(name, 0), 'DomainName'),
          showDuringPrint: false
        });
        calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
          paramName: 'cdnCanonicalDomain',
          nameChain,
          paramValue: join(
            ',',
            cloudfrontDistributions.map((_, idx) =>
              getAtt(cfLogicalNames.cloudfrontDistribution(name, idx), 'DomainName')
            )
          ),
          showDuringPrint: cloudfrontDistributions.some(({ disableDns }) => disableDns)
        });
        calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
          paramName: 'cdnCanonicalUrl',
          nameChain,
          paramValue: join(
            ',',
            cloudfrontDistributions.map((_, idx) =>
              join('', ['https://', getAtt(cfLogicalNames.cloudfrontDistribution(name, idx), 'DomainName')])
            )
          ),
          showDuringPrint: false
        });
      }
    }
    // actual distributions END
  }
};
