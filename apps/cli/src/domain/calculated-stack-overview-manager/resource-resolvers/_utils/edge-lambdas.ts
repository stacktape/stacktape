import { configManager } from '@domain-services/config-manager';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type {
  StpEdgeLambdaFunction,
  StpHelperEdgeLambdaFunction
} from '@domain-services/config-manager/resolved-types/edge-lambda-functions';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { getLambdaRuntime } from '@domain-services/config-manager/utils/lambdas';
import { resolveConnectToList } from '@domain-services/config-manager/utils/resource-references';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { templateManager } from '@domain-services/template-manager';
import { stpErrors } from '@errors';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { NOT_YET_KNOWN_IDENTIFIER } from 'src/config/constants';
import { getStpServiceCustomResource } from './custom-resource';
import { requirePresent } from './require-present';
import { getPoliciesForRoles } from './role-helpers';
import type { LambdaRuntime } from '@stacktape/config/primitives';

export const getEdgeLambdaBucketCustomResource = () => {
  return getStpServiceCustomResource<'edgeLambdaBucket'>({
    edgeLambdaBucket: { globallyUniqueStackHash: calculatedStackOverviewManager.context.globallyUniqueStackHash }
  });
};

export const getEdgeLambdaCustomResource = (lambdaProps: StpEdgeLambdaFunction | StpHelperEdgeLambdaFunction) => {
  const cfLogicalName = cfLogicalNames.customResourceEdgeLambda(lambdaProps.name);

  const resource = getStpServiceCustomResource<'edgeLambda'>({
    edgeLambda: getEdgeLambdaCustomResourceProperties(lambdaProps)
  });

  // No DependsOn on the edge deployment bucket resource: the edge Lambda creates the bucket itself when it is missing,
  // so it does not wait for another custom-resource round trip. Removing a DependsOn updates no resource.
  templateManager.addFinalTemplateOverrideFn(async (template) => {
    const customResourceProperties = template.Resources[cfLogicalName].Properties as StpServiceCustomResourceProperties;
    const edgeLambda = requirePresent(
      customResourceProperties.edgeLambda,
      `edge Lambda properties of ${cfLogicalName}`
    );
    customResourceProperties.edgeLambda = {
      ...withoutLocalArtifactPaths(edgeLambda),
      artifactS3Key: deploymentArtifactManager.getLambdaS3UploadInfo({
        artifactName: edgeLambda.artifactName,
        packaging: edgeLambda.packaging
      }).s3Key,
      runtime: getLambdaRuntime({
        name: edgeLambda.name,
        packaging: edgeLambda.packaging,
        runtime: edgeLambda.runtime as LambdaRuntime,
        isEdgeFunction: true
      }) as any
    };
  });
  return { cfLogicalName, resource, nameChain: lambdaProps.nameChain };
};

/**
 * The local path of a packaged artifact differs on every command, while its S3 key changes only with its content. A
 * changed property invokes the custom resource, and a new edge Lambda version updates every distribution that uses it
 * (minutes), so the paths stay out of the template.
 */
const withoutLocalArtifactPaths = (
  props: NonNullable<StpServiceCustomResourceProperties['edgeLambda']>
): NonNullable<StpServiceCustomResourceProperties['edgeLambda']> => {
  const { artifactPath: _artifactPath, ...stableProps } = props as typeof props & { artifactPath?: string };
  const packagingProperties = props.packaging?.properties as Record<string, unknown> | undefined;
  if (!packagingProperties) {
    return stableProps as NonNullable<StpServiceCustomResourceProperties['edgeLambda']>;
  }
  const { artifactPath: _packagedArtifactPath, ...stablePackagingProperties } = packagingProperties;
  return {
    ...stableProps,
    packaging: { ...props.packaging, properties: stablePackagingProperties }
  } as NonNullable<StpServiceCustomResourceProperties['edgeLambda']>;
};

const getEdgeLambdaCustomResourceProperties = (lambdaProps: StpEdgeLambdaFunction | StpHelperEdgeLambdaFunction) => {
  const {
    accessToResourcesRequiringRoleChanges,
    accessToAtlasMongoClusterResources,
    accessToResourcesPotentiallyRequiringSecurityGroupCreation,
    accessToAwsServices
  } = resolveConnectToList({
    activeConfig: configManager,
    connectTo: lambdaProps.connectTo,
    stpResourceNameOfReferencer: lambdaProps.name,
    stpResourceTypeOfReferencer: lambdaProps.configParentResourceType
  });
  if (accessToAtlasMongoClusterResources.length || accessToResourcesPotentiallyRequiringSecurityGroupCreation.length) {
    const referencedResource = [
      ...accessToAtlasMongoClusterResources,
      ...accessToResourcesPotentiallyRequiringSecurityGroupCreation
    ][0];
    throw stpErrors.e37({
      stpResourceName: lambdaProps.name,
      referencedResourceStpName: referencedResource.name,
      referencedResourceType: referencedResource.type
    });
  }
  return {
    ...lambdaProps,
    artifactBucketName: awsResourceNames.deploymentBucket(
      calculatedStackOverviewManager.context.globallyUniqueStackHash
    ),
    globallyUniqueStackHash: calculatedStackOverviewManager.context.globallyUniqueStackHash,
    artifactS3Key: NOT_YET_KNOWN_IDENTIFIER,
    lambdaLogGroupName: awsResourceNames.lambdaLogGroup({
      lambdaAwsResourceName: lambdaProps.resourceName,
      edgeLambda: true
    }),
    lambdaRoleResourceName: awsResourceNames.edgeLambdaRole(
      calculatedStackOverviewManager.context.stackName,
      calculatedStackOverviewManager.context.region,
      lambdaProps.name
    ),
    preprocessedRolePolicies: getPoliciesForRoles({
      iamRoleStatements: lambdaProps.iamRoleStatements,
      accessToResourcesRequiringRoleChanges,
      accessToAwsServices
    })
  };
};
