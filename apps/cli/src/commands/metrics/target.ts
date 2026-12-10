import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import type { StackInfoMap, StackInfoMapResource } from '@domain-services/stack-info/types';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { getStpNameForResource } from '@stacktape/naming/stacktape-resource-names';
import {
  findStackInfoResource,
  getDeployedLambdaFunctionNames,
  getLambdaFunctionOfResource
} from '@stacktape/stack-info/selectors';
import { CliError } from '@utils/errors';

export type MetricConfig = { namespace: string; dimensionName: string; metrics: string[] };

export const CONTAINER_METRICS: MetricConfig = {
  namespace: 'AWS/ECS',
  dimensionName: 'ServiceName',
  metrics: ['CPUUtilization', 'MemoryUtilization']
};

// Metric configurations by resource type
export const METRIC_CONFIGS: Record<string, MetricConfig> = {
  function: {
    namespace: 'AWS/Lambda',
    dimensionName: 'FunctionName',
    metrics: ['Invocations', 'Errors', 'Duration', 'Throttles', 'ConcurrentExecutions']
  },
  'web-service': CONTAINER_METRICS,
  'private-service': CONTAINER_METRICS,
  'worker-service': CONTAINER_METRICS,
  'multi-container-workload': CONTAINER_METRICS,
  'relational-database': {
    namespace: 'AWS/RDS',
    dimensionName: 'DBInstanceIdentifier',
    metrics: ['CPUUtilization', 'DatabaseConnections', 'FreeStorageSpace', 'ReadLatency', 'WriteLatency']
  },
  // HTTP APIs publish `4xx` and `5xx`; `4XXError` and `5XXError` are REST API metrics.
  'http-api-gateway': {
    namespace: 'AWS/ApiGateway',
    dimensionName: 'ApiId',
    metrics: ['Count', '4xx', '5xx', 'Latency', 'IntegrationLatency']
  }
};

export type MetricsTarget = {
  nameChain: string[];
  resource: StackInfoMapResource;
  resourceType: string;
  metricConfig: MetricConfig;
  /** The deployed function name, the `FunctionName` dimension of a function target. */
  lambdaFunctionName?: string;
  /** The function charted when the name selected a composite resource: `web.serverFunction` for `web`. */
  functionName?: string;
  /** The composite's other functions, which `stacktape metrics` also accepts. */
  otherFunctionNames: string[];
};

const listNames = (names: string[]) => names.map((name) => `\`${name}\``).join(', ');

/**
 * Resolves the resource a user names (`web`, `web.serverFunction` or `webServerFunction`) to what its metrics are read
 * from. A composite web resource without metrics of its own charts its server function.
 */
export const resolveMetricsTarget = ({
  stackInfoResources,
  stackResources,
  stackName,
  resourceName
}: {
  stackInfoResources: StackInfoMap['resources'] | undefined;
  stackResources: EnrichedStackResourceInfo[];
  stackName: string;
  resourceName: string;
}): MetricsTarget => {
  const match = findStackInfoResource({ resources: stackInfoResources, resourceName });
  if (!match) {
    throw new CliError({
      category: 'NON_EXISTING_RESOURCE',
      code: 'METRICS_RESOURCE_NOT_FOUND',
      message: `No resource named \`${resourceName}\` was found in the stack.`,
      hints:
        'A nested resource is named after its parent, for example `web.serverFunction` for the server function of a web resource named `web`.'
    });
  }

  const { lambdaFunction, nestedFunctionNames } = getLambdaFunctionOfResource(match);
  const target = !METRIC_CONFIGS[match.resource.resourceType] && lambdaFunction ? lambdaFunction : match;
  const resourceType = target.resource.resourceType as string;
  const metricConfig = METRIC_CONFIGS[resourceType];
  if (!metricConfig) {
    throw new CliError({
      category: 'UNSUPPORTED_RESOURCE',
      code: 'METRICS_RESOURCE_TYPE_UNSUPPORTED',
      message: `Metrics are not supported for resource type \`${resourceType}\`.`,
      hints: [
        `Supported resource types: ${listNames(Object.keys(METRIC_CONFIGS))}.`,
        ...(nestedFunctionNames.length
          ? [`\`${resourceName}\` has these functions, which support metrics: ${listNames(nestedFunctionNames)}.`]
          : [])
      ]
    });
  }

  const functionName = target.nameChain.join('.');
  const lambdaFunctionName =
    resourceType === 'function'
      ? (getDeployedLambdaFunctionNames({
          resource: target.resource,
          physicalResources: stackResources,
          functionArn: target.resource.referencableParams?.arn?.value
        }).functionName ??
        awsResourceNames.lambda(
          getStpNameForResource({
            nameChain: target.nameChain,
            parentResourceType: stackInfoResources?.[target.nameChain[0]!]?.resourceType
          }),
          stackName
        ))
      : undefined;
  return {
    nameChain: target.nameChain,
    resource: target.resource,
    resourceType,
    metricConfig,
    ...(lambdaFunctionName ? { lambdaFunctionName } : {}),
    ...(target !== match ? { functionName } : {}),
    otherFunctionNames: target !== match ? nestedFunctionNames.filter((name) => name !== functionName) : []
  };
};
