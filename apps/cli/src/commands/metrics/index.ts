import type { StacktapeCliArgs } from 'src/config/cli/types';
import { tuiManager } from '@application-services/tui-manager';
import type { MetricDataQuery } from '@aws-sdk/client-cloudwatch';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { isAgentMode } from '../_utils/agent-mode';
import { printMetricsChart } from '../_utils/debug-formatters';
import { resolveDeployedEcsService } from '../_utils/deployed-ecs-service';
import { initializeStackServicesForWorkingWithDeployedStack, requiredArg } from '../_utils/initialization';
import { CONTAINER_METRICS, resolveMetricsTarget } from './target';

export const commandMetrics = async () => {
  const { args: capturedArgs, stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false
  });

  const args = capturedArgs as StacktapeCliArgs & {
    metric?: string;
    period?: number;
    stat?: string;
    startTime?: string;
    endTime?: string;
  };
  const { period = 300, stat = 'Average' } = args;
  const resourceName = requiredArg(args, 'resourceName');
  const metric = requiredArg(args, 'metric');
  const stackName = stackContext.stackName;

  const { resource, resourceType, metricConfig, lambdaFunctionName, functionName, otherFunctionNames, nameChain } =
    resolveMetricsTarget({
      stackInfoResources: deployedStackOverviewManager.stackInfoMap?.resources,
      stackResources: stackManager.existingStackResources,
      stackName,
      resourceName
    });
  if (functionName && otherFunctionNames.length && !isAgentMode()) {
    tuiManager.info(
      `Showing the metrics of ${tuiManager.makeBold(functionName)}. ${tuiManager.makeBold(resourceName)} also has ${otherFunctionNames
        .map((name) => tuiManager.makeBold(name))
        .join(', ')}.`
    );
  }

  if (!metricConfig.metrics.includes(metric)) {
    throw new CliError({
      category: 'CLI',
      code: 'METRICS_METRIC_UNSUPPORTED',
      message: `Metric \`${metric}\` is not supported for resource type \`${resourceType}\`.`,
      hints: `Available metrics: ${metricConfig.metrics.map((name) => `\`${name}\``).join(', ')}.`
    });
  }

  // Determine dimensions (AWS resource names)
  const params = resource.referencableParams as Record<string, { value?: string }> | undefined;
  let dimensions: { Name: string; Value: string }[];
  if (metricConfig === CONTAINER_METRICS) {
    // ECS publishes service metrics per cluster, so a query needs both dimensions.
    const { clusterName, serviceName } = resolveDeployedEcsService(nameChain[0]!);
    dimensions = [
      { Name: 'ClusterName', Value: clusterName },
      { Name: 'ServiceName', Value: serviceName }
    ];
  } else {
    let dimensionValue: string;
    if (resourceType === 'relational-database') {
      dimensionValue = params?.instanceId?.value || `${stackName}-${resourceName}`;
    } else if (resourceType === 'http-api-gateway') {
      dimensionValue = params?.apiId?.value || '';
    } else {
      dimensionValue = lambdaFunctionName || `${stackName}-${resourceName}`;
    }
    dimensions = [{ Name: metricConfig.dimensionName, Value: dimensionValue }];
  }

  // Parse time range
  const endTime = args.endTime ? new Date(args.endTime) : new Date();
  let startTime: Date;
  if (args.startTime) {
    // Support relative time like "1h", "30m", "1d"
    const match = args.startTime.match(/^(\d+)([hmds])$/);
    if (match) {
      const [, value, unit] = match;
      const ms = { h: 3600000, m: 60000, d: 86400000, s: 1000 }[unit] || 3600000;
      startTime = new Date(endTime.getTime() - parseInt(value) * ms);
    } else {
      startTime = new Date(args.startTime);
    }
  } else {
    startTime = new Date(endTime.getTime() - 3600000); // Default: 1 hour ago
  }

  // Build metric query
  const metricQuery: MetricDataQuery = {
    Id: 'm1',
    MetricStat: {
      Metric: {
        Namespace: metricConfig.namespace,
        MetricName: metric,
        Dimensions: dimensions
      },
      Period: period,
      Stat: stat
    }
  };

  const results = await awsSdkManager.observability.getMetricData({
    metricQueries: [metricQuery],
    startTime,
    endTime
  });

  const datapoints =
    results[0]?.Timestamps?.map((ts, i) => ({
      timestamp: ts.toISOString(),
      value: results[0].Values?.[i] || 0
    })) || [];

  // Sort by timestamp
  datapoints.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  if (isAgentMode()) {
    tuiManager.info(
      JSON.stringify(
        {
          resource: resourceName,
          metric,
          period,
          stat,
          unit: results[0]?.Label || '',
          datapoints
        },
        null,
        2
      )
    );
  } else {
    printMetricsChart({ metric, resourceName, stat, period, datapoints });
  }

  return null;
};
