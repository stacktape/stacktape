import { requirePresent } from '../require-present';
import { UnexpectedError } from '@utils/errors';
import type { Dimension, MetricDataQuery } from '@stacktape/cloudformation/resources/aws-cloudwatch-alarm';
import { ref } from '@stacktape/cloudformation/intrinsics';
import type { AlarmAffectedResourceInfo } from '@domain-services/config-manager/resolved-types/alarms';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import type { StpResource } from '@domain-services/config-manager/resolved-types/resources';
import type { StpSqsQueue } from '@domain-services/config-manager/resolved-types/sqs-queues';
import type { AlarmDefinition } from '@stacktape/config/alarms';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfEvaluatedLinks } from '@domain-services/calculated-stack-overview-manager/cloudformation-links';
import { consoleLinks } from '@stacktape/naming/console-links';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { snakeCase } from 'change-case';
import { isAuroraCluster } from '../../databases/utils';
import type {
  ComparisonOperator,
  DurableWorkflowAlarmTrigger,
  SqsQueueNotEmptyTrigger,
  StatisticFunction,
  TriggerWithCustomComparison,
  TriggerWithCustomStatFunction
} from '@stacktape/config/alarms';

/** Triggers without properties: their comparison and statistic are fixed. */
const isTypeOnlyTrigger = (
  trigger: AlarmDefinition['trigger']
): trigger is SqsQueueNotEmptyTrigger | DurableWorkflowAlarmTrigger =>
  trigger.type === 'sqs-queue-not-empty' ||
  trigger.type === 'durable-workflow-failed-runs' ||
  trigger.type === 'durable-workflow-timed-out-runs';

export const getComparisonOperator = ({ alarm }: { alarm: AlarmDefinition }) => {
  if (isTypeOnlyTrigger(alarm.trigger)) {
    return defaultComparisonOperators[alarm.trigger.type];
  }
  return (
    (alarm.trigger.properties as TriggerWithCustomComparison).comparisonOperator ||
    defaultComparisonOperators[alarm.trigger.type]
  );
};

export const getStatFunction = ({ alarm }: { alarm: AlarmDefinition }) => {
  if (isTypeOnlyTrigger(alarm.trigger)) {
    const statFunction = defaultStatFunctions[alarm.trigger.type];
    return statFunction && statFunctionMapping[statFunction];
  }
  const statFunction =
    (alarm.trigger.properties as TriggerWithCustomStatFunction).statistic || defaultStatFunctions[alarm.trigger.type];
  return statFunction && statFunctionMapping[statFunction];
};

const defaultComparisonOperators: { [_alarmType in AlarmDefinition['trigger']['type']]: ComparisonOperator } = {
  'lambda-error-rate': 'GreaterThanThreshold',
  'lambda-duration': 'GreaterThanThreshold',
  'database-connection-count': 'GreaterThanThreshold',
  'database-cpu-utilization': 'GreaterThanThreshold',
  'database-free-storage': 'LessThanThreshold',
  'database-read-latency': 'GreaterThanThreshold',
  'database-write-latency': 'GreaterThanThreshold',
  'database-free-memory': 'LessThanThreshold',
  'http-api-gateway-error-rate': 'GreaterThanThreshold',
  'http-api-gateway-latency': 'GreaterThanThreshold',
  'application-load-balancer-error-rate': 'GreaterThanThreshold',
  'application-load-balancer-unhealthy-targets': 'GreaterThanThreshold',
  'sqs-queue-received-messages-count': 'GreaterThanThreshold',
  'sqs-queue-not-empty': 'GreaterThanThreshold',
  'application-load-balancer-custom': 'GreaterThanThreshold',
  'durable-workflow-failed-runs': 'GreaterThanThreshold',
  'durable-workflow-timed-out-runs': 'GreaterThanThreshold'
};

const defaultStatFunctions: { [_alarmType in AlarmDefinition['trigger']['type']]?: StatisticFunction } = {
  'lambda-duration': 'avg',
  'database-connection-count': 'avg',
  'database-cpu-utilization': 'avg',
  'database-free-storage': 'min',
  'database-read-latency': 'avg',
  'database-write-latency': 'avg',
  'database-free-memory': 'avg',
  'http-api-gateway-latency': 'avg',
  'sqs-queue-received-messages-count': 'avg',
  'application-load-balancer-custom': 'avg',
  'durable-workflow-failed-runs': 'sum',
  'durable-workflow-timed-out-runs': 'sum'
};

export const measuringUnits: { [_alarmType in AlarmDefinition['trigger']['type']]: string } = {
  'lambda-error-rate': '%',
  'lambda-duration': 'ms',
  'database-connection-count': '',
  'database-cpu-utilization': '%',
  'database-free-storage': 'MB',
  'database-read-latency': 's',
  'database-write-latency': 's',
  'database-free-memory': 'MB',
  'http-api-gateway-error-rate': '%',
  'http-api-gateway-latency': 'ms',
  'application-load-balancer-error-rate': '%',
  'application-load-balancer-unhealthy-targets': '%',
  'sqs-queue-received-messages-count': '',
  'sqs-queue-not-empty': '',
  'application-load-balancer-custom': '',
  'durable-workflow-failed-runs': '',
  'durable-workflow-timed-out-runs': ''
};

const statFunctionMapping: { [_func in StatisticFunction]: string } = {
  avg: 'Average',
  max: 'Maximum',
  min: 'Minimum',
  sum: 'Sum',
  p90: 'p90',
  p95: 'p95',
  p99: 'p99'
};

export const getAffectedResourceInfo = ({
  alarm,
  resource
}: {
  alarm: AlarmDefinition;
  resource: StpResource;
}): AlarmAffectedResourceInfo => {
  switch (alarm.trigger.type) {
    case 'lambda-duration':
    case 'lambda-error-rate':
    case 'durable-workflow-failed-runs':
    case 'durable-workflow-timed-out-runs': {
      return {
        displayName: resource.nameChain.join('.'),
        link: cfEvaluatedLinks.lambda({
          awsLambdaName: (resource as StpLambdaFunction).resourceName,
          tab: 'monitoring',
          alias: (resource as StpLambdaFunction).aliasLogicalName && awsResourceNames.lambdaStpAlias()
        }) as unknown as string
      };
    }
    case 'database-connection-count':
    case 'database-cpu-utilization':
    case 'database-free-storage':
    case 'database-read-latency':
    case 'database-write-latency':
    case 'database-free-memory': {
      const isCluster = isAuroraCluster({ resource: resource as StpRelationalDatabase });
      const dbIdentifier = isCluster
        ? ref(cfLogicalNames.auroraDbCluster(resource.name))
        : ref(cfLogicalNames.dbInstance(resource.name));
      return {
        displayName: resource.nameChain.join('.'),
        link: cfEvaluatedLinks.relationalDatabase(dbIdentifier, isCluster, 'monitoring') as unknown as string
      };
    }
    case 'http-api-gateway-error-rate':
    case 'http-api-gateway-latency': {
      return {
        displayName: resource.nameChain.join('.'),
        link: cfEvaluatedLinks.httpApiGateway({
          apiId: ref(cfLogicalNames.httpApi(resource.name))
        }) as unknown as string
      };
    }
    case 'application-load-balancer-error-rate':
    case 'application-load-balancer-unhealthy-targets':
    case 'application-load-balancer-custom': {
      return {
        displayName: resource.nameChain.join('.'),
        link: consoleLinks.cloudwatchAlbDashboard(calculatedStackOverviewManager.context.region)
      };
    }
    case 'sqs-queue-received-messages-count':
    case 'sqs-queue-not-empty': {
      const queueAwsName = awsResourceNames.sqsQueue(
        resource.name,
        calculatedStackOverviewManager.context.stackName,
        (resource as StpSqsQueue).fifoEnabled
      );
      return {
        displayName: resource.nameChain.join('.'),
        link: consoleLinks.sqsQueue(
          calculatedStackOverviewManager.context.region,
          calculatedStackOverviewManager.context.accountId,
          queueAwsName
        )
      };
    }
    default: {
      // @note this is to ensure that we handle all possible types, even when new types are added
      const _alarmTriggerCheck: never = alarm.trigger;
      throw new UnexpectedError({ customMessage: `Unknown alarm trigger type in alarm ${alarm.name}.` });
    }
  }
};

export const comparisonOperatorToSymbolMapping: { [_operator in ComparisonOperator]: string } = {
  GreaterThanThreshold: '>',
  GreaterThanOrEqualToThreshold: '>=',
  LessThanOrEqualToThreshold: '<=',
  LessThanThreshold: '<'
};

export const getMetricStatDataQuery = ({
  alarm,
  dimensions,
  metricName,
  metricNamespace,
  returnData,
  statFunction,
  index
}: {
  metricNamespace: string;
  metricName: string;
  dimensions: Dimension[];
  alarm: AlarmDefinition;
  returnData: boolean;
  statFunction: string | undefined;
  index?: number;
}): MetricDataQuery & { Id: string } => {
  return {
    Id: snakeCase(`${metricName}${index !== undefined ? index : ''}`),
    MetricStat: {
      Metric: {
        Namespace: metricNamespace,
        MetricName: metricName,
        Dimensions: dimensions
      },
      Period: alarm.evaluation?.period || 60,
      // Every trigger that builds a metric-stat query has a default statistic in `defaultStatFunctions`.
      Stat: requirePresent(statFunction, `statistic of alarm ${alarm.name}`)
    },
    ReturnData: returnData,
    Label: `${[
      statFunction,
      ...alarm.trigger.type.split('-'),
      'over last',
      alarm.evaluation?.period || 60,
      'seconds'
    ].join(' ')}`
  };
};
