import { requirePresent } from '../_utils/require-present';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type {
  CacheBehavior,
  DistributionConfig
} from '@stacktape/cloudformation/resources/aws-cloudfront-distribution';
import { cfnResource, type KnownCloudFormationResource } from '@stacktape/cloudformation/resource';
import { getAtt, ref } from '@stacktape/cloudformation/intrinsics';

import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { StpNextjsWeb } from '@domain-services/config-manager/resolved-types/nextjs-web';
import { join } from 'node:path';
import { pathExists } from 'fs-extra';
import { tuiManager } from '@application-services/tui-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { fsPaths } from 'src/config/runtime-paths';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import {
  EDGE_LAMBDA_ENV_ASSET_REPLACER_PLACEHOLDER,
  SSR_ORIGINAL_URI_HEADER
} from '@stacktape/packaging/web/constants';
import { getCfEnvironment, transformIntoCloudformationSubstitutedString } from '@utils/cloudformation';
import {
  getResolvedConnectToEnvironmentVariables,
  mergeConnectToEnvironmentVariables
} from '../_utils/connect-to-helper';
import { getCustomResource, getStpServiceCustomResource } from '../_utils/custom-resource';
import { getDeploymentBucketNameInTemplate } from '../background-resources/deployment-bucket';
import { resolveDirectivesForEnvironmentVariables } from '../_utils/env-vars';
import { getStaticAssetCachePathPatterns } from '../_utils/ssr-web-shared';

export const getHostHeaderRewriteCloudfrontFunction = (nextjsWeb: StpNextjsWeb) => {
  return cfnResource('AWS::CloudFront::Function', {
    Name: awsResourceNames.openNextHostHeaderRewriteFunction(
      nextjsWeb.name,
      calculatedStackOverviewManager.context.stackName,
      calculatedStackOverviewManager.context.region
    ),
    AutoPublish: true,
    // The server wrapper restores a path from x-stacktape-original-uri, which only the SSR web routing function sets.
    FunctionCode: `function handler(event) {
  var request = event.request;
  request.headers['x-forwarded-host'] = request.headers.host;
  delete request.headers['${SSR_ORIGINAL_URI_HEADER}'];
  return request;
}
`,
    FunctionConfig: {
      Comment: nextjsWeb.name,
      Runtime: 'cloudfront-js-1.0'
    }
  });
};

export const getAssetReplacerResource = (nextjsWeb: StpNextjsWeb) => {
  return getStpServiceCustomResource<'assetReplacer'>({
    assetReplacer: {
      bucketName: getDeploymentBucketNameInTemplate(),
      zipFileS3Key: '<<TBD>>',
      replacements: [
        {
          includeFilesPattern: '**/*.@(*js|json|html)',
          searchString: '{{ CACHE_BUCKET_NAME }}',
          replaceString: ref(cfLogicalNames.bucket(nextjsWeb._nestedResources.bucket.name)) as unknown as string
        },
        {
          includeFilesPattern: '**/*.@(*js|json|html)',
          searchString: '{{ CACHE_BUCKET_KEY_PREFIX }}',
          replaceString: '_cache'
        },
        {
          includeFilesPattern: '**/*.@(*js|json|html)',
          searchString: '{{ CACHE_BUCKET_REGION }}',
          replaceString: calculatedStackOverviewManager.context.region
        }
      ]
    }
  });
};

/**
 * Inserts the build's revalidation tags (the `dynamodb-cache.json` bundled into the insert function) into the
 * revalidation table. It runs when the build's data or the table changes; `version` is set to the insert function's
 * artifact digest by {@link getDynamoInsertTemplateOverride}.
 */
export const getDynamoInsertCustomResource = (nextjsWeb: StpNextjsWeb) => {
  return getCustomResource<{ version: string; table: unknown }>({
    serviceToken: getAtt(nextjsWeb._nestedResources.revalidationInsertFunction.cfLogicalName, 'Arn'),
    properties: {
      version: '<<TBD>>',
      table: ref(cfLogicalNames.dynamoGlobalTable(nextjsWeb._nestedResources.revalidationTable.name))
    }
  });
};

// The artifact digest is known only after packaging.
export const getDynamoInsertTemplateOverride =
  (nextjsWeb: StpNextjsWeb) => async (template: CloudFormationTemplate) => {
    const { revalidationInsertFunction } = nextjsWeb._nestedResources;
    const { digest } = deploymentArtifactManager.getLambdaS3UploadInfo({
      artifactName: revalidationInsertFunction.name,
      packaging: revalidationInsertFunction.packaging
    });
    const properties = template.Resources[cfLogicalNames.openNextDynamoInsertCustomResource(nextjsWeb.name)]
      .Properties as { version: string };
    // Without packaging output (synthesis without a build) the insert runs on every deploy, as it always did.
    properties.version = digest ?? String(Date.now());
  };

export const getCacheBehaviourTemplateOverride =
  (nextjsWeb: StpNextjsWeb) => async (template: CloudFormationTemplate) => {
    const assetsDirPath = join(
      fsPaths.absoluteNextjsBuiltProjectFolderPath({
        stpResourceName: nextjsWeb.name,
        invocationId: calculatedStackOverviewManager.context.invocationId
      }),
      'bucket-content',
      '_assets'
    );
    // `synth`, `validate` without `--withPackage` and the template deploy confirms before it builds anything have nothing
    // to read: the template keeps the static-asset placeholder behavior. Every other command has built the app by now,
    // and a missing directory is a failed build it must not deploy past.
    const { command } = calculatedStackOverviewManager.context;
    const buildsNothing =
      command === 'validate' || command === 'synth' || calculatedStackOverviewManager.isPreviewingTemplate;
    if (buildsNothing && !(await pathExists(assetsDirPath))) {
      if (command === 'synth') {
        tuiManager.warn(
          `${nextjsWeb.name}: synth does not build the Next.js app, so the template has a placeholder (<<TBD_STATIC>>) instead of the cache behaviors of its static assets. \`stacktape deploy\` and \`stacktape validate --withPackage\` build the app and add them.`
        );
      }
      return;
    }
    const newCacheBehaviours = (await getStaticAssetCachePathPatterns(assetsDirPath)).map((PathPattern) => ({
      PathPattern
    }));

    for (let distributionIndex = 0; ; distributionIndex += 1) {
      const cfLogicalNameOfResourceToModify = cfLogicalNames.cloudfrontDistribution(nextjsWeb.name, distributionIndex);
      const distribution = template.Resources[cfLogicalNameOfResourceToModify] as
        | KnownCloudFormationResource<'AWS::CloudFront::Distribution'>
        | undefined;
      if (!distribution) {
        break;
      }

      const cacheBehaviors = (distribution.Properties.DistributionConfig as DistributionConfig)
        .CacheBehaviors as CacheBehavior[];
      const staticBehaviourIndex = cacheBehaviors.findIndex(({ PathPattern }) => PathPattern === '<<TBD_STATIC>>');
      if (staticBehaviourIndex === -1) {
        continue;
      }

      const [staticFilesCacheBehaviour] = cacheBehaviors.splice(staticBehaviourIndex, 1);

      // due to override being idempotent, we must search and replace behaviours for given path patterns if they already exist
      newCacheBehaviours.forEach((behaviour) => {
        const existingBehaviourIndex = cacheBehaviors.findIndex(
          ({ PathPattern }) => PathPattern === behaviour.PathPattern
        );
        if (existingBehaviourIndex === -1) {
          cacheBehaviors.push({ ...staticFilesCacheBehaviour, ...behaviour });
          return;
        }
        cacheBehaviors[existingBehaviourIndex] = { ...staticFilesCacheBehaviour, ...behaviour };
      });
    }
  };

export const getDistributionRootObjectTemplateOverride =
  (nextjsWeb: StpNextjsWeb) => async (template: CloudFormationTemplate) => {
    for (let distributionIndex = 0; ; distributionIndex += 1) {
      const cfLogicalNameOfResourceToModify = cfLogicalNames.cloudfrontDistribution(nextjsWeb.name, distributionIndex);
      const distribution = template.Resources[cfLogicalNameOfResourceToModify] as
        | KnownCloudFormationResource<'AWS::CloudFront::Distribution'>
        | undefined;
      if (!distribution) {
        break;
      }
      (distribution.Properties.DistributionConfig as DistributionConfig).DefaultRootObject = '';
    }
  };

/**
 * The asset replacer properties in the final template. A website synthesized without packaging, as in a preview or a
 * test, has no server code yet: its S3 key stays `null`.
 */
type AssetReplacerCustomResourceProperties = {
  assetReplacer?: Omit<NonNullable<StpServiceCustomResourceProperties['assetReplacer']>, 'zipFileS3Key'> & {
    zipFileS3Key: string | null;
  };
};

export const getAssetReplacerTemplateOverride =
  (nextjsWeb: StpNextjsWeb) => async (template: CloudFormationTemplate) => {
    // A Next.js website has either a server function or a server edge function.
    const targetLambda = requirePresent(
      nextjsWeb._nestedResources.serverFunction || nextjsWeb._nestedResources.serverEdgeFunction,
      `server function of ${nextjsWeb.name}`
    );
    const { s3Key } = deploymentArtifactManager.getLambdaS3UploadInfo({
      artifactName: targetLambda.name,
      packaging: targetLambda.packaging
    });

    const assetReplacerCfResourceProperties = template.Resources[
      cfLogicalNames.openNextAssetReplacerCustomResource(nextjsWeb.name)
    ].Properties as AssetReplacerCustomResourceProperties;

    const assetReplacer = requirePresent(
      assetReplacerCfResourceProperties.assetReplacer,
      `asset replacer properties of ${nextjsWeb.name}`
    );
    assetReplacer.zipFileS3Key = s3Key;

    if (nextjsWeb._nestedResources.serverEdgeFunction) {
      const variablesToInject = getResolvedConnectToEnvironmentVariables({
        connectTo: nextjsWeb.connectTo,
        localResolve: false
      });
      const envVars = mergeConnectToEnvironmentVariables(
        await resolveDirectivesForEnvironmentVariables({
          vars: getCfEnvironment(nextjsWeb.environment),
          useLocalResolve: false
        }),
        variablesToInject
      );

      const varsObj = envVars.reduce((acc, { Name, Value }) => {
        acc[Name] = Value;
        return acc;
      }, {});

      assetReplacer.replacements.push({
        includeFilesPattern: 'index-wrap.mjs',
        searchString: EDGE_LAMBDA_ENV_ASSET_REPLACER_PLACEHOLDER,
        replaceString: transformIntoCloudformationSubstitutedString({
          ...varsObj,
          CACHE_BUCKET_NAME: ref(cfLogicalNames.bucket(nextjsWeb._nestedResources.bucket.name)),
          CACHE_BUCKET_KEY_PREFIX: '_cache',
          CACHE_BUCKET_REGION: calculatedStackOverviewManager.context.region,
          REVALIDATION_QUEUE_URL: ref(cfLogicalNames.sqsQueue(nextjsWeb._nestedResources.revalidationQueue.name)),
          REVALIDATION_QUEUE_REGION: calculatedStackOverviewManager.context.region,
          CACHE_DYNAMO_TABLE: ref(cfLogicalNames.dynamoGlobalTable(nextjsWeb._nestedResources.revalidationTable.name))
        }) as unknown as string
      });
    }
    // adding dependency
    const dependentResourceCfLogicalName = nextjsWeb._nestedResources.serverEdgeFunction
      ? cfLogicalNames.customResourceEdgeLambda(nextjsWeb._nestedResources.serverEdgeFunction.name)
      : cfLogicalNames.lambda(
          requirePresent(nextjsWeb._nestedResources.serverFunction, `server function of ${nextjsWeb.name}`).name
        );

    template.Resources[dependentResourceCfLogicalName].DependsOn = (
      (template.Resources[dependentResourceCfLogicalName].DependsOn || []) as string[]
    ).concat(cfLogicalNames.openNextAssetReplacerCustomResource(nextjsWeb.name));
  };
