import type { KnownCloudFormationResourceType } from '@stacktape/cloudformation/resource';
import type { StackInfoMapResource } from '@domain-services/stack-info/types';
import type {
  CfChildResourceOverview,
  DetailedStackInfoMap,
  DetailedStackResourceInfo,
  StackInfoMap,
  StackMetadata
} from '@domain-services/stack-info/types';
import type { SupportedPrivateCfResourceType } from '@domain-services/cloudformation-registry-manager/types';
import type { ResourceDifference, TemplateDiff } from '@aws-cdk/cloudformation-diff';
import { ResourceImpact } from '@aws-cdk/cloudformation-diff';
import {
  STP_EVENTS_RULE_TYPE,
  STP_SQS_QUEUE_POLICY_TYPE,
  STP_SQS_QUEUE_TYPE
} from '@helper-lambdas/stacktapeServiceLambda/custom-resources/created-resource-properties';
import { PARENT_IDENTIFIER_CUSTOM_CF, PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { serialize } from '@utils/misc';
import { getCloudformationChildResources } from '@utils/stack-info-map';
import { getAllReferencableParams } from '@utils/referenceable-types';

const calculateComplexResourceMap = ({
  calculatedResourceMap,
  deployedResourceMap,
  cfTemplateDiff,
  showSensitiveValues
}: {
  calculatedResourceMap?: StackInfoMap['resources'];
  deployedResourceMap?: StackInfoMap['resources'];
  cfTemplateDiff?: TemplateDiff;
  showSensitiveValues: boolean;
}): { [key: string]: DetailedStackResourceInfo } => {
  const resultResourceMap: { [resourceResourceName: string]: DetailedStackResourceInfo } = {};
  [...Object.keys(calculatedResourceMap || {}), ...Object.keys(deployedResourceMap || {})].forEach(
    (mapResourceName) => {
      resultResourceMap[mapResourceName] = processResource({
        calculatedResourceInfo:
          calculatedResourceMap?.[mapResourceName] && serialize(calculatedResourceMap?.[mapResourceName]),
        deployedResourceInfo:
          deployedResourceMap?.[mapResourceName] && serialize(deployedResourceMap?.[mapResourceName]),
        cfTemplateDiff,
        showSensitiveValues
      });
    }
  );
  return resultResourceMap;
};

const processResource = ({
  calculatedResourceInfo,
  deployedResourceInfo,
  cfTemplateDiff,
  showSensitiveValues
}: {
  calculatedResourceInfo?: StackInfoMapResource;
  deployedResourceInfo?: StackInfoMapResource;
  cfTemplateDiff?: TemplateDiff;
  showSensitiveValues: boolean;
}): DetailedStackResourceInfo => {
  const hasNestedResources = !!(calculatedResourceInfo?._nestedResources || deployedResourceInfo?._nestedResources);
  return {
    status: calculateResourceStatus({ calculatedResourceInfo, deployedResourceInfo }),
    afterUpdateResourceType: calculateResourceAfterDeployType({ calculatedResourceInfo, deployedResourceInfo }),
    cloudformationChildResources: calculateCfChildResourcesOverviews({
      calculatedResourceInfo,
      deployedResourceInfo,
      cfTemplateDiff
    }),
    links: adjustLinks({ calculatedResourceInfo, deployedResourceInfo }),
    outputs: deployedResourceInfo?.outputs || {},
    referenceableParams: adjustReferenceableParams({
      calculatedResourceInfo,
      deployedResourceInfo,
      showSensitiveValues
    }),
    resourceType: resourceTypeOf({ calculatedResourceInfo, deployedResourceInfo }),
    _nestedResources: hasNestedResources
      ? calculateComplexResourceMap({
          calculatedResourceMap: calculatedResourceInfo?._nestedResources,
          deployedResourceMap: deployedResourceInfo?._nestedResources,
          cfTemplateDiff,
          showSensitiveValues
        })
      : undefined
  };
};

const calculateCfChildResourcesOverviews = ({
  calculatedResourceInfo,
  deployedResourceInfo,
  cfTemplateDiff
}: {
  calculatedResourceInfo?: StackInfoMapResource;
  deployedResourceInfo?: StackInfoMapResource;
  cfTemplateDiff?: TemplateDiff;
}): {
  [cfLogicalName: string]: CfChildResourceOverview;
} => {
  const resources: {
    [cfLogicalName: string]: CfChildResourceOverview;
  } = {};
  [
    ...Object.entries(calculatedResourceInfo?.cloudformationChildResources || {}),
    ...Object.entries(deployedResourceInfo?.cloudformationChildResources || {})
  ].forEach(([cfResourceName, { cloudformationResourceType }]) => {
    if (cfTemplateDiff) {
      const diffedResource = cfTemplateDiff.resources.logicalIds.includes(cfResourceName)
        ? cfTemplateDiff.resources.get(cfResourceName)
        : undefined;
      resources[cfResourceName] = {
        status: getChangeImpact(diffedResource),
        cloudformationResourceType: (diffedResource?.oldResourceType ||
          diffedResource?.newResourceType ||
          cloudformationResourceType) as KnownCloudFormationResourceType,
        referenceableParams: getAllReferencableParams(diffedResource?.oldResourceType || cloudformationResourceType),
        afterUpdateResourceType: diffedResource?.resourceTypeChanged
          ? (diffedResource?.newResourceType as KnownCloudFormationResourceType)
          : undefined
      };
    } else {
      // Without a template diff, both resource maps are the deployed one.
      if (!deployedResourceInfo) throw new Error(`Resource ${cfResourceName} is missing from the deployed stack.`);
      resources[cfResourceName] = {
        status: ResourceImpact.NO_CHANGE,
        cloudformationResourceType:
          deployedResourceInfo.cloudformationChildResources[cfResourceName]?.cloudformationResourceType,
        referenceableParams: getAllReferencableParams(
          deployedResourceInfo.cloudformationChildResources[cfResourceName]?.cloudformationResourceType
        )
      };
    }
  });
  return resources;
};

/**
 * CloudFormation's diff library knows no update semantics for custom resource types and reports their property changes
 * as `NO_CHANGE`. A queue, queue policy or rule the service Lambda created is updated in place (its resolver refuses to
 * replace a queue), so a change shows as an update.
 */
const SERVICE_LAMBDA_CREATED_TYPES: ReadonlySet<string> = new Set([
  STP_SQS_QUEUE_TYPE,
  STP_SQS_QUEUE_POLICY_TYPE,
  STP_EVENTS_RULE_TYPE
]);
const getChangeImpact = (diffedResource: ResourceDifference | false | undefined) => {
  if (!diffedResource) return ResourceImpact.NO_CHANGE;
  if (
    diffedResource.changeImpact === ResourceImpact.NO_CHANGE &&
    diffedResource.isDifferent &&
    SERVICE_LAMBDA_CREATED_TYPES.has(diffedResource.newResourceType ?? '')
  ) {
    return ResourceImpact.WILL_UPDATE;
  }
  return diffedResource.changeImpact;
};

const adjustReferenceableParams = ({
  calculatedResourceInfo,
  deployedResourceInfo,
  showSensitiveValues
}: {
  calculatedResourceInfo?: StackInfoMapResource;
  deployedResourceInfo?: StackInfoMapResource;
  showSensitiveValues?: boolean;
}): DetailedStackResourceInfo['referenceableParams'] => {
  const modifiedReferencableParams: DetailedStackResourceInfo['referenceableParams'] = {};
  Object.keys(calculatedResourceInfo?.referencableParams || {}).forEach((paramName) => {
    modifiedReferencableParams[paramName] = '<<unknown>>';
  });
  Object.entries(deployedResourceInfo?.referencableParams || {}).forEach(([paramName, param]) => {
    // The map is read from JSON, which has no undefined values.
    if (!param) return;
    const { value, ssmParameterName } = param;
    if (ssmParameterName && !showSensitiveValues) {
      modifiedReferencableParams[paramName] = '<<OMITTED>>';
    } else {
      modifiedReferencableParams[paramName] = value;
    }
  });
  return modifiedReferencableParams;
};

const adjustLinks = ({
  calculatedResourceInfo,
  deployedResourceInfo
}: {
  calculatedResourceInfo?: StackInfoMapResource;
  deployedResourceInfo?: StackInfoMapResource;
}): { [linkName: string]: string } => {
  const links = {};
  Object.keys(calculatedResourceInfo?.links || {}).forEach((linkName) => {
    links[linkName] = '<<unknown>>';
  });
  const deployedLinks = deployedResourceInfo?.links || {};
  Object.keys(deployedLinks).forEach((linkName) => {
    links[linkName] = deployedLinks[linkName];
  });
  return links;
};

/** Called for each resource of either map, so the resource is in at least one of them. */
const resourceTypeOf = ({
  calculatedResourceInfo,
  deployedResourceInfo
}: {
  calculatedResourceInfo?: StackInfoMapResource;
  deployedResourceInfo?: StackInfoMapResource;
}): DetailedStackResourceInfo['resourceType'] => {
  const resourceType = deployedResourceInfo?.resourceType || calculatedResourceInfo?.resourceType;
  if (!resourceType) throw new Error('A resource is in neither the calculated nor the deployed stack info map.');
  return resourceType;
};

const calculateResourceAfterDeployType = ({
  calculatedResourceInfo,
  deployedResourceInfo
}: {
  calculatedResourceInfo?: StackInfoMapResource;
  deployedResourceInfo?: StackInfoMapResource;
}): DetailedStackResourceInfo['afterUpdateResourceType'] => {
  return calculatedResourceInfo &&
    deployedResourceInfo &&
    calculatedResourceInfo.resourceType !== deployedResourceInfo.resourceType
    ? calculatedResourceInfo.resourceType
    : undefined;
};

const calculateResourceStatus = ({
  calculatedResourceInfo,
  deployedResourceInfo
}: {
  calculatedResourceInfo?: StackInfoMapResource;
  deployedResourceInfo?: StackInfoMapResource;
}): DetailedStackResourceInfo['status'] => {
  if (!calculatedResourceInfo) {
    return 'TO_BE_DELETED';
  }
  if (!deployedResourceInfo) {
    return 'TO_BE_CREATED';
  }
  if (deployedResourceInfo.resourceType === calculatedResourceInfo.resourceType) {
    return 'DEPLOYED';
  }
  return 'TO_BE_REPLACED';
};

export const getCriticalResourcesPotentiallyEndangeredByOperation = ({
  calculatedStackInfoMap,
  deployedStackInfoMap,
  cfTemplateDiff
}: // existingStackResources
{
  calculatedStackInfoMap: StackInfoMap;
  deployedStackInfoMap: StackInfoMap;
  cfTemplateDiff: TemplateDiff;
  // existingStackResources: EnrichedStackResourceInfo[];
}) => {
  const possiblyImpactedResources: {
    stpResourceName: string;
    resourceType: string;
    impactedCfResources: {
      [cfLogicalName: string]: {
        cfResourceType: KnownCloudFormationResourceType | SupportedPrivateCfResourceType;
        impact: ResourceImpact;
      };
    };
  }[] = []; // ResourceWithPhysicalId[] = [];
  const detailedStackInfo = getDetailedStackInfoMap({
    calculatedStackInfoMap,
    deployedStackInfoMap,
    cfTemplateDiff,
    showSensitiveValues: false
  });
  const cfResourceTypesToWatch: string[] = [
    'AWS::RDS::DBCluster',
    'AWS::RDS::DBInstance',
    'AWS::DSQL::Cluster',
    'AWS::DynamoDB::GlobalTable',
    'AWS::DynamoDB::Table',
    'AWS::MSK::ServerlessCluster',
    'AWS::ElastiCache::GlobalReplicationGroup',
    'AWS::ElastiCache::ReplicationGroup',
    'AWS::ElastiCache::ServerlessCache',
    'AWS::Kinesis::Stream',
    'AWS::SQS::Queue',
    // An SQS queue the service Lambda created.
    STP_SQS_QUEUE_TYPE,
    'AWS::S3::Bucket',
    'MongoDB::StpAtlasV1::Cluster',
    'AWS::Cognito::UserPool',
    'Upstash::DatabasesV1::Database',
    'AWS::OpenSearchService::Domain',
    'AWS::EFS::FileSystem'
  ];
  Object.entries(detailedStackInfo.resources).forEach(([stpResourceName, { resourceType }]) => {
    if (stpResourceName === PARENT_IDENTIFIER_SHARED_GLOBAL || stpResourceName === PARENT_IDENTIFIER_CUSTOM_CF) {
      return;
    }
    const allCfChildResources = getCloudformationChildResources({
      resource: detailedStackInfo.resources[stpResourceName]
    });
    const criticalCfResourcesWithDangerousImpact = Object.entries(allCfChildResources).filter(
      ([, { cloudformationResourceType, status: cfResourceStatus }]) => {
        return (
          cfResourceTypesToWatch.includes(cloudformationResourceType) &&
          // for now MAY_REPLACE we do not consider as it triggers lots of false positives
          // all of the critical resources (relational databases, dynamo tables, redis clusters...) are custom named anyway, so they cannot get easily replaced
          (cfResourceStatus === ResourceImpact.WILL_REPLACE || cfResourceStatus === ResourceImpact.WILL_DESTROY)
        ); // cfResourceStatus === ResourceImpact.MAY_REPLACE
      }
    );

    if (criticalCfResourcesWithDangerousImpact.length) {
      possiblyImpactedResources.push({
        stpResourceName,
        resourceType,
        impactedCfResources: criticalCfResourcesWithDangerousImpact.reduce(
          (obj, [cfLogicalName, { cloudformationResourceType, status }]) => ({
            ...obj,
            [cfLogicalName]: { cfResourceType: cloudformationResourceType, impact: status }
          }),
          {}
        )
      });
    }
  });
  return possiblyImpactedResources;
};

export const getDetailedStackInfoMap = ({
  calculatedStackInfoMap,
  deployedStackInfoMap,
  showSensitiveValues,
  cfTemplateDiff
}: {
  calculatedStackInfoMap?: StackInfoMap;
  deployedStackInfoMap?: StackInfoMap;
  showSensitiveValues: boolean;
  cfTemplateDiff?: TemplateDiff;
}): DetailedStackInfoMap => {
  // Callers pass the deployed map, the calculated one with a template diff, or both.
  const resourceMap = cfTemplateDiff ? calculatedStackInfoMap?.resources : deployedStackInfoMap?.resources;
  if (!resourceMap) {
    throw new Error(
      'A detailed stack info map needs the calculated map with a template diff, or else the deployed map.'
    );
  }
  let customOutputs = deployedStackInfoMap?.customOutputs;
  // if we do not have user defined outputs from deployed stack, we go through calculated and list them as unknown
  if (!customOutputs) {
    if (!calculatedStackInfoMap) throw new Error('A detailed stack info map needs a deployed or a calculated map.');
    const unknownOutputs: StackInfoMap['customOutputs'] = {};
    Object.keys(calculatedStackInfoMap.customOutputs).forEach((outputName) => {
      unknownOutputs[outputName] = '<<unknown>>';
    });
    customOutputs = unknownOutputs;
  }
  const metadata: StackMetadata = {
    // @todo
    name: null,
    createdTime: null,
    lastUpdatedTime: null
  };

  Object.entries(deployedStackInfoMap?.metadata || {}).forEach(([metaName, { value }]) => {
    metadata[metaName] = value;
  });

  return {
    metadata,
    customOutputs,
    resources: calculateComplexResourceMap({
      calculatedResourceMap: resourceMap,
      deployedResourceMap: deployedStackInfoMap?.resources,
      cfTemplateDiff,
      showSensitiveValues
    })
  };
};
