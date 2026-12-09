import type { CloudformationChildResourceOverview, NormalizedStackInfoMap } from './contracts';

/**
 * A resource Stacktape adds to a stage for a feature of its own, such as the spend stop workflow (`stp_spendStop`). It
 * is not one the developer wrote, so the lists of a stage's resources leave it out; it still costs money and still runs.
 */
export const isStacktapeOwnResource = (name: string) => name.startsWith('stp_');

/**
 * The resources the developer's config declares, with their nested children flattened. Stacktape's own resources stay
 * out unless `includeStacktapeOwn` asks for them: a cost list keeps them, so its rows still add up to the stage's total.
 */
export const getUserResourcesFromStackInfoMap = (
  stackInfoMap: NormalizedStackInfoMap | null,
  { includeStacktapeOwn = false }: { includeStacktapeOwn?: boolean } = {}
) => {
  if (!stackInfoMap) {
    return [];
  }

  const {
    CUSTOM_CLOUDFORMATION: _customCloudformation,
    SHARED_GLOBAL: _sharedGlobal,
    ...otherResources
  } = stackInfoMap.resources;

  return Object.entries(otherResources)
    .map(([name, data]) => Object.assign({ name }, data))
    .filter(
      ({ name, resourceType }) =>
        name !== 'stacktapeServiceLambda' &&
        resourceType !== 'CUSTOM_CLOUDFORMATION' &&
        resourceType !== 'SHARED_GLOBAL' &&
        (includeStacktapeOwn || !isStacktapeOwnResource(name))
    )
    .map((resource) => {
      let nestedCloudformationResources: {
        [logicalName: string]: Omit<CloudformationChildResourceOverview, 'status' | 'referenceableParams'>;
      } = {};

      for (const nestedResource of Object.values(resource['_nestedResources'] ?? {})) {
        Object.assign(nestedCloudformationResources, nestedResource.cloudformationChildResources);
      }

      return Object.assign({}, resource, {
        cloudformationChildResources: {
          ...resource.cloudformationChildResources,
          ...nestedCloudformationResources
        }
      });
    });
};

export type StackInfoQuickLink = {
  resourceName: string;
  url: string;
  resourceType: string;
};

const QUICK_LINK_RESOURCE_TYPES = new Set([
  'http-api-gateway',
  'websocket-api-gateway',
  'bucket',
  'application-load-balancer',
  'web-service',
  'hosting-bucket',
  'nextjs-web'
]);

export const getQuickLinks = (stackInfoMap: NormalizedStackInfoMap | null): StackInfoQuickLink[] =>
  getUserResourcesFromStackInfoMap(stackInfoMap).flatMap((resource) => {
    if (!QUICK_LINK_RESOURCE_TYPES.has(resource.resourceType)) {
      return [];
    }

    const firstUrl = [
      resource.referenceableParams.cdnCustomDomainUrls,
      resource.referenceableParams.cdnUrl,
      resource.referenceableParams.customDomainUrls,
      resource.referenceableParams.url
    ].find((parameter) => typeof parameter?.value === 'string');

    // Several custom domains are one comma-separated value; the link opens the first.
    const url = typeof firstUrl?.value === 'string' ? firstUrl.value.split(',')[0]!.trim() : '';
    return url
      ? [
          {
            resourceName: resource.name,
            url,
            resourceType: resource.resourceType
          }
        ]
      : [];
  });

export type StackInfoResourceLink = {
  resourceName: string;
  linkName: string;
  linkValue: string;
  resourceType: string;
};

const getResourcesWithSpecificLinks = ({
  linkNamePrefix,
  stackInfoMap
}: {
  linkNamePrefix: 'logs' | 'metrics';
  stackInfoMap: NormalizedStackInfoMap | null;
}): StackInfoResourceLink[] =>
  getUserResourcesFromStackInfoMap(stackInfoMap).flatMap(({ name, links, resourceType }) =>
    Object.entries(links ?? {})
      .filter(([linkName]) => linkName.startsWith(linkNamePrefix))
      .map(([linkName, linkValue]) => ({
        resourceName: name,
        linkName,
        linkValue: linkValue as string,
        resourceType
      }))
  );

export const getResourcesWithMetrics = ({ stackInfoMap }: { stackInfoMap: NormalizedStackInfoMap | null }) =>
  getResourcesWithSpecificLinks({ linkNamePrefix: 'metrics', stackInfoMap });

export const getResourcesWithLogs = ({ stackInfoMap }: { stackInfoMap: NormalizedStackInfoMap | null }) =>
  getResourcesWithSpecificLinks({ linkNamePrefix: 'logs', stackInfoMap }).map((resource) =>
    Object.assign({}, resource, {
      logGroupName: resource.linkValue.split('/log-group/')[1]!.replaceAll('%252F', '/')
    })
  );

/** What a name lookup reads from a stack-info resource. The wire and the normalized shapes both have it. */
export type StackInfoResourceNode = {
  resourceType: string;
  cloudformationChildResources: Record<string, { cloudformationResourceType: string }>;
  _nestedResources?: Record<string, StackInfoResourceNode>;
};

export type StackInfoResourceMatch<Resource extends StackInfoResourceNode = StackInfoResourceNode> = {
  /** `['web', 'serverFunction']` for the server function of a web resource named `web`. */
  nameChain: string[];
  resource: Resource;
};

const capitalizeFirstLetter = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/**
 * The name Stacktape gives a nested resource in AWS names: `webServerFunction` for `['web', 'serverFunction']`.
 * Some nested resources of services drop their last segment; those share the parent's name, which a lookup finds
 * first.
 */
const stacktapeNameOfNameChain = (nameChain: string[]) =>
  `${nameChain[0]}${nameChain.slice(1).map(capitalizeFirstLetter).join('')}`;

const nestedResourcesOf = <Resource extends StackInfoResourceNode>(resource: Resource) =>
  Object.entries((resource['_nestedResources'] ?? {}) as Record<string, Resource>);

/**
 * Finds a deployed resource by the name a user types: a top-level name (`web`), the referenceable name of a nested
 * resource (`web.serverFunction`) or the Stacktape name of a nested resource (`webServerFunction`), which appears in
 * AWS resource names.
 */
export const findStackInfoResource = <Resource extends StackInfoResourceNode>({
  resources,
  resourceName
}: {
  resources: Record<string, Resource> | undefined;
  resourceName: string;
}): StackInfoResourceMatch<Resource> | null => {
  if (!resources || !resourceName) return null;

  const nameChain = resourceName.split('.');
  let resource: Resource | undefined = resources[nameChain[0]!];
  for (const segment of nameChain.slice(1)) {
    resource = resource?.['_nestedResources']?.[segment] as Resource | undefined;
  }
  if (resource) return { nameChain, resource };

  const findByStacktapeName = (chain: string[], candidate: Resource): StackInfoResourceMatch<Resource> | null => {
    if (chain.length > 1 && stacktapeNameOfNameChain(chain) === resourceName) {
      return { nameChain: chain, resource: candidate };
    }
    for (const [nestedName, nested] of nestedResourcesOf(candidate)) {
      const match = findByStacktapeName([...chain, nestedName], nested);
      if (match) return match;
    }
    return null;
  };
  for (const [topLevelName, topLevelResource] of Object.entries(resources)) {
    const match = findByStacktapeName([topLevelName], topLevelResource);
    if (match) return match;
  }
  return null;
};

export const LAMBDA_FUNCTION_RESOURCE_TYPES = ['function', 'durable-workflow'];

/** The nested function that serves the requests of a composite web resource (`astro-web`, `nextjs-web`, ...). */
const SERVER_FUNCTION_NESTED_NAME = 'serverFunction';

/**
 * The Lambda function behind a resource: the resource itself, or the server function of a composite web resource.
 * `nestedFunctionNames` lists the referenceable names of the functions nested in the resource (`web.imageFunction`),
 * so a command can tell the user which other names it accepts.
 */
export const getLambdaFunctionOfResource = <Resource extends StackInfoResourceNode>(
  match: StackInfoResourceMatch<Resource>
): { lambdaFunction: StackInfoResourceMatch<Resource> | null; nestedFunctionNames: string[] } => {
  const nestedFunctions = nestedResourcesOf(match.resource).filter(([, nested]) =>
    LAMBDA_FUNCTION_RESOURCE_TYPES.includes(nested.resourceType)
  );
  const nestedFunctionNames = nestedFunctions.map(([nestedName]) => [...match.nameChain, nestedName].join('.'));
  if (LAMBDA_FUNCTION_RESOURCE_TYPES.includes(match.resource.resourceType)) {
    return { lambdaFunction: match, nestedFunctionNames };
  }
  const serverFunction = nestedFunctions.find(([nestedName]) => nestedName === SERVER_FUNCTION_NESTED_NAME);
  return {
    lambdaFunction: serverFunction
      ? { nameChain: [...match.nameChain, serverFunction[0]], resource: serverFunction[1] }
      : null,
    nestedFunctionNames
  };
};

const lambdaFunctionNameFromArn = (arn: unknown) => {
  if (typeof arn !== 'string') return undefined;
  // arn:aws:lambda:<region>:<account>:function:<name>[:<qualifier>]
  return arn.split(':function:')[1]?.split(':')[0] || undefined;
};

/**
 * The deployed names of a Lambda function resource, read from what AWS reports instead of re-derived from the
 * Stacktape name, which AWS name length limits can shorten. `functionArn` is the resource's `arn` referenceable
 * parameter; without it, the function's CloudFormation physical id is used.
 */
export const getDeployedLambdaFunctionNames = ({
  resource,
  physicalResources,
  functionArn
}: {
  resource: StackInfoResourceNode;
  physicalResources: { LogicalResourceId?: string; PhysicalResourceId?: string }[];
  functionArn?: unknown;
}): { functionName?: string; logGroupName?: string } => {
  const physicalIdsOf = (cloudformationResourceType: string) =>
    Object.entries(resource.cloudformationChildResources)
      .filter(([, child]) => child.cloudformationResourceType === cloudformationResourceType)
      .map(
        ([logicalId]) =>
          physicalResources.find((candidate) => candidate.LogicalResourceId === logicalId)?.PhysicalResourceId
      )
      .filter((physicalId): physicalId is string => Boolean(physicalId));

  const functionPhysicalIds = physicalIdsOf('AWS::Lambda::Function');
  const functionName =
    lambdaFunctionNameFromArn(functionArn) ?? (functionPhysicalIds.length === 1 ? functionPhysicalIds[0] : undefined);
  const lambdaLogGroups = physicalIdsOf('AWS::Logs::LogGroup').filter((name) => name.startsWith('/aws/lambda/'));
  const logGroupName =
    lambdaLogGroups.find((name) => name === `/aws/lambda/${functionName}`) ??
    (lambdaLogGroups.length === 1 ? lambdaLogGroups[0] : undefined);
  return {
    ...(functionName ? { functionName } : {}),
    ...(logGroupName ? { logGroupName } : {})
  };
};
