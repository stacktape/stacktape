import { requirePresent } from '../_utils/require-present';
import { tuiManager } from '@application-services/tui-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { templateManager } from '@domain-services/template-manager';
import { filterResourcesForDevMode } from '@domain-services/config-manager/dev-mode';

import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';

import { resolveBucket } from '../buckets';
import { resolveDynamoDbTable } from '../dynamo-db-tables';
import { resolveEdgeLambdaFunction } from '../edge-lambda-functions';
import { resolveFunction } from '../functions';
import { resolveSqsQueue } from '../sqs-queues';
import {
  addOriginVerificationToFunction,
  applyWebDistributionSettings,
  ensureCdnOriginSecret,
  getResourceDistributions,
  getResponseHeadersPolicyId,
  getWebsiteUrlParams
} from '../_utils/ssr-web-shared';
import {
  getAssetReplacerResource,
  getAssetReplacerTemplateOverride,
  getCacheBehaviourTemplateOverride,
  getDistributionRootObjectTemplateOverride,
  getDynamoInsertCustomResource,
  getDynamoInsertTemplateOverride,
  getHostHeaderRewriteCloudfrontFunction
} from './utils';

export const resolveNextjsWebs = async () => {
  const nextjsWebs = filterResourcesForDevMode(configManager.nextjsWebs, configManager.deploymentContext);
  nextjsWebs.forEach((nextjsWeb) => {
    const {
      _nestedResources: {
        bucket,
        imageFunction,
        revalidationFunction,
        revalidationQueue,
        serverEdgeFunction,
        serverFunction,
        warmerFunction,
        revalidationTable,
        revalidationInsertFunction
      }
    } = nextjsWeb;
    if (nextjsWeb.useEdgeLambda) {
      tuiManager.warn(
        `nextjs-web "${nextjsWeb.name}": \`useEdgeLambda\` is deprecated. Lambda@Edge cuts off uploads over 1 MB without an error, and server responses over 1 MB fail. Remove the option to run the server in your region instead.`
      );
    }
    resolveBucket({ definition: bucket });
    resolveFunction({ lambdaProps: imageFunction });
    resolveFunction({ lambdaProps: revalidationFunction });
    resolveSqsQueue({ resource: revalidationQueue });
    resolveDynamoDbTable({ resource: revalidationTable });
    resolveFunction({ lambdaProps: revalidationInsertFunction });
    if (serverEdgeFunction) {
      resolveEdgeLambdaFunction({ lambdaProps: serverEdgeFunction });
    }
    if (serverFunction) {
      resolveFunction({ lambdaProps: serverFunction });
    }
    if (warmerFunction) {
      resolveFunction({ lambdaProps: warmerFunction });
    }

    // adding Cloudfront function since Cloudfront function is currently not supported as a first grade Stacktape resource
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.openNextHostHeaderRewriteFunction(nextjsWeb.name),
      nameChain: nextjsWeb.nameChain,
      resource: getHostHeaderRewriteCloudfrontFunction(nextjsWeb)
    });

    // adding asset replacer
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.openNextAssetReplacerCustomResource(nextjsWeb.name),
      nameChain: nextjsWeb.nameChain,
      resource: getAssetReplacerResource(nextjsWeb)
    });

    // adding dynamo db provider inserter
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.openNextDynamoInsertCustomResource(nextjsWeb.name),
      nameChain: nextjsWeb.nameChain,
      resource: getDynamoInsertCustomResource(nextjsWeb)
    });

    // all paths in public assets are NOT known before packaging (and not during config loading)
    // therefore the cache behaviors can only be set during template override
    templateManager.addFinalTemplateOverrideFn(getCacheBehaviourTemplateOverride(nextjsWeb));

    // artifact s3 key which needs asset replacement is NOT known before packaging
    // also injected environment variables (which asset replacer takes care of for edge lambda) are NOT known before all resolving is done
    templateManager.addFinalTemplateOverrideFn(getAssetReplacerTemplateOverride(nextjsWeb));

    // distribution default root object override
    templateManager.addFinalTemplateOverrideFn(getDistributionRootObjectTemplateOverride(nextjsWeb));

    // the revalidation data is part of the insert function's artifact, which is NOT known before packaging
    templateManager.addFinalTemplateOverrideFn(getDynamoInsertTemplateOverride(nextjsWeb));

    // CloudFront sends the stack's origin secret to the server and image function URLs, which reject requests without
    // it. The edge server function has no URL.
    ensureCdnOriginSecret();
    const verifiedFunctionNames = [serverFunction?.name, imageFunction.name].filter((name): name is string => !!name);
    const responseHeadersPolicyId = getResponseHeadersPolicyId(nextjsWeb.cdn);
    templateManager.addFinalTemplateOverrideFn(async (template) => {
      applyWebDistributionSettings({
        distributions: getResourceDistributions(template, nextjsWeb.name),
        verifiedFunctionNames,
        responseHeadersPolicyId
      });
      verifiedFunctionNames.forEach((name) =>
        addOriginVerificationToFunction({ template, lambdaCfLogicalName: cfLogicalNames.lambda(name) })
      );
    });

    const resource = calculatedStackOverviewManager.getStpResource({ nameChain: nextjsWeb.nameChain });
    // The resolvers of the website's server function and bucket have already added them as nested resources.
    const nestedResources = requirePresent(resource._nestedResources, `nested resources of ${nextjsWeb.name}`);
    const cdnResource = nestedResources.serverFunction || nestedResources.bucket;

    resource.referencableParams = getWebsiteUrlParams({
      customDomains: nextjsWeb.customDomains,
      cdnUrl: cdnResource.referencableParams.cdnUrl
    });

    if (nestedResources.serverEdgeFunction) {
      Object.entries(nestedResources.serverEdgeFunction.links).forEach(([linkName, linkValue]) => {
        if (linkName.startsWith('logs')) {
          resource.links[`${linkName}-server`] = linkValue;
        }
      });
    } else {
      resource.links['logs-server'] = nestedResources.serverFunction.links.logs;
    }
  });
};
