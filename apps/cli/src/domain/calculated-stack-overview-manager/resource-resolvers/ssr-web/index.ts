import { requirePresent } from '../_utils/require-present';
import type { StpAstroWeb } from '@domain-services/config-manager/resolved-types/astro-web';
import type { StpNuxtWeb } from '@domain-services/config-manager/resolved-types/nuxt-web';
import type { StpRemixWeb } from '@domain-services/config-manager/resolved-types/remix-web';
import type { StpSolidStartWeb } from '@domain-services/config-manager/resolved-types/solidstart-web';
import type { StpSvelteKitWeb } from '@domain-services/config-manager/resolved-types/sveltekit-web';
import type { StpTanStackWeb } from '@domain-services/config-manager/resolved-types/tanstack-web';
import { join } from 'node:path';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { templateManager } from '@domain-services/template-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { fsPaths } from 'src/config/runtime-paths';
import { filterResourcesForDevMode } from '@domain-services/config-manager/dev-mode';
import { getSsrWebHashedAssetDirectory } from '@domain-services/config-manager/utils/ssr-webs';
import { resolveBucket } from '../buckets';
import { resolveFunction } from '../functions';
import {
  ensureCdnOriginSecret,
  getResponseHeadersPolicyId,
  getSsrWebDistributionTemplateOverride,
  getSsrWebRoutingCloudfrontFunction,
  getWebsiteUrlParams,
  type SsrWebResourceType
} from '../_utils/ssr-web-shared';

type SsrWebResource = StpAstroWeb | StpNuxtWeb | StpSvelteKitWeb | StpSolidStartWeb | StpTanStackWeb | StpRemixWeb;

const resolveSsrWeb = (ssrWeb: SsrWebResource, resourceType: SsrWebResourceType) => {
  const { _nestedResources } = ssrWeb;
  const { bucket, serverFunction } = _nestedResources;

  resolveBucket({ definition: bucket });
  resolveFunction({ lambdaProps: serverFunction });

  // The viewer-request function that routes static paths to the bucket; its code is finished in the override below.
  const routingFunctionCfLogicalName = cfLogicalNames.ssrWebHostHeaderRewriteFunction(ssrWeb.name, resourceType);
  calculatedStackOverviewManager.addCfChildResource({
    cfLogicalName: routingFunctionCfLogicalName,
    nameChain: ssrWeb.nameChain,
    resource: getSsrWebRoutingCloudfrontFunction(
      ssrWeb.name,
      awsResourceNames.ssrWebHostHeaderRewriteFunction(
        ssrWeb.name,
        calculatedStackOverviewManager.context.stackName,
        resourceType
      )
    )
  });
  ensureCdnOriginSecret();

  const buildPath = fsPaths.absoluteSsrWebBuiltProjectFolderPath({
    invocationId: calculatedStackOverviewManager.context.invocationId,
    stpResourceName: ssrWeb.name,
    resourceType
  });
  templateManager.addFinalTemplateOverrideFn(
    getSsrWebDistributionTemplateOverride({
      resourceName: ssrWeb.name,
      routingFunctionCfLogicalName,
      serverFunctionName: serverFunction.name,
      hashedAssetDirectory: getSsrWebHashedAssetDirectory({
        resourceType,
        appDirectoryPath: join(calculatedStackOverviewManager.context.workingDir, ssrWeb.appDirectory || '.')
      }),
      bucketContentPath: `${buildPath}/bucket-content`,
      responseHeadersPolicyId: getResponseHeadersPolicyId(ssrWeb.cdn)
    })
  );

  // Set up referencable params and links
  const resource = calculatedStackOverviewManager.getStpResource({ nameChain: ssrWeb.nameChain });
  // the resolver of the website's server function has already added it as a nested resource
  const cdnResource = requirePresent(resource._nestedResources, `nested resources of ${ssrWeb.name}`).serverFunction;

  resource.referencableParams = getWebsiteUrlParams({
    customDomains: ssrWeb.customDomains,
    cdnUrl: requirePresent(cdnResource.referencableParams.cdnUrl, `CDN URL of ${ssrWeb.name}`)
  });

  resource.links['logs-server'] = cdnResource.links.logs;
};

export const resolveAstroWebs = async () => {
  const astroWebs = filterResourcesForDevMode(configManager.astroWebs, configManager.deploymentContext);
  astroWebs.forEach((astroWeb) => resolveSsrWeb(astroWeb, 'astro-web'));
};

export const resolveNuxtWebs = async () => {
  const nuxtWebs = filterResourcesForDevMode(configManager.nuxtWebs, configManager.deploymentContext);
  nuxtWebs.forEach((nuxtWeb) => resolveSsrWeb(nuxtWeb, 'nuxt-web'));
};

export const resolveSvelteKitWebs = async () => {
  const sveltekitWebs = filterResourcesForDevMode(configManager.sveltekitWebs, configManager.deploymentContext);
  sveltekitWebs.forEach((sveltekitWeb) => resolveSsrWeb(sveltekitWeb, 'sveltekit-web'));
};

export const resolveSolidStartWebs = async () => {
  const solidstartWebs = filterResourcesForDevMode(configManager.solidstartWebs, configManager.deploymentContext);
  solidstartWebs.forEach((solidstartWeb) => resolveSsrWeb(solidstartWeb, 'solidstart-web'));
};

export const resolveTanStackWebs = async () => {
  const tanstackWebs = filterResourcesForDevMode(configManager.tanstackWebs, configManager.deploymentContext);
  tanstackWebs.forEach((tanstackWeb) => resolveSsrWeb(tanstackWeb, 'tanstack-web'));
};

export const resolveRemixWebs = async () => {
  const remixWebs = filterResourcesForDevMode(configManager.remixWebs, configManager.deploymentContext);
  remixWebs.forEach((remixWeb) => resolveSsrWeb(remixWeb, 'remix-web'));
};
