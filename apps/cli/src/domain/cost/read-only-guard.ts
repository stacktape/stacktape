import type { Pluggable } from '@aws-sdk/types';

/**
 * The only AWS operations `stacktape cost` sends, by client. A read that is not listed (EC2's `GetConsoleScreenshot`
 * wakes an instance) is refused as firmly as a write: a new read in the scan must be added here on purpose.
 */
export const COST_SCAN_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  CloudFormationClient: ['DescribeStacks', 'ListStackResources'],
  S3Client: ['GetObject'],
  ECSClient: ['DescribeServices', 'DescribeTaskDefinition', 'ListServiceDeployments', 'DescribeServiceRevisions'],
  AutoScalingClient: ['DescribeAutoScalingGroups'],
  ApplicationAutoScalingClient: ['DescribeScalableTargets'],
  EC2Client: ['DescribeNatGateways'],
  ElasticLoadBalancingV2Client: ['DescribeLoadBalancers'],
  ApiGatewayV2Client: ['GetApi'],
  LambdaClient: ['GetFunctionConfiguration'],
  CloudWatchLogsClient: ['DescribeLogGroups'],
  RDSClient: ['DescribeDBInstances', 'DescribeDBClusters', 'DescribeEvents'],
  CloudWatchClient: ['GetMetricData'],
  STSClient: ['GetCallerIdentity']
};

/**
 * Refuses every AWS operation outside `COST_SCAN_OPERATIONS`, whatever code path sends it through the client.
 * `stacktape cost` adds it to each client it creates, so anything else fails locally instead of reaching AWS.
 */
export const readOnlyGuard: Pluggable<object, object> = {
  applyToStack: (stack) => {
    stack.add(
      (next, context) => async (args) => {
        const client = String(context.clientName ?? '');
        const operation = String(context.commandName ?? '').replace(/Command$/, '');
        if (!COST_SCAN_OPERATIONS[client]?.includes(operation)) {
          throw Object.assign(new Error(`stacktape cost only reads; it refused to send ${operation}.`), {
            name: 'CostScanWriteRefused'
          });
        }
        return next(args);
      },
      { step: 'initialize', name: 'stacktapeCostReadOnly', priority: 'high' }
    );
  }
};
