import { cfnResource } from '@stacktape/cloudformation/resource';
import { getAtt } from '@stacktape/cloudformation/intrinsics';
import type { DurableWorkflowRunCheckInput, StpAlarm } from '@domain-services/config-manager/resolved-types/alarms';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { AlarmDefinition, DurableWorkflowAlarmTrigger } from '@stacktape/config/alarms';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import {
  DURABLE_WORKFLOW_RUN_ALARM_MIN_PERIODS,
  DURABLE_WORKFLOW_RUN_ALARM_PERIOD,
  DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE,
  DURABLE_WORKFLOW_RUN_METRICS
} from 'src/config/constants';
import { getAlarmDescription } from '../descriptions';

/** The run status each run alarm counts. */
const RUN_STATUSES: Record<DurableWorkflowAlarmTrigger['type'], keyof typeof DURABLE_WORKFLOW_RUN_METRICS> = {
  'durable-workflow-failed-runs': 'FAILED',
  'durable-workflow-timed-out-runs': 'TIMED_OUT'
};

export const isDurableWorkflowRunAlarm = (alarm: AlarmDefinition) => alarm.trigger.type in RUN_STATUSES;

/**
 * Fires when at least one run of the workflow failed (or timed out) within the last evaluation periods.
 *
 * It counts each run twice over: AWS's own metric, and the count the service Lambda takes from Lambda's API once a
 * minute (see `resolveDurableWorkflowRunCheck`). AWS does not emit its metric for every failed run (seen on 30 Nov
 * 2026), and the check lags about two minutes behind. Both series carry the minute the runs ended, and the alarm takes
 * the larger of the two counts per minute, so either source alone raises it, and a run seen by both is one breaching
 * minute, one alarm and one notification. The check's series is read with Maximum: a check repeated for a minute
 * writes the same count again, which Maximum does not add up.
 */
export const getDurableWorkflowRunsAlarm = ({
  alarm,
  resource
}: {
  alarm: AlarmDefinition;
  resource: StpLambdaFunction;
}) => {
  const triggerType = alarm.trigger.type as DurableWorkflowAlarmTrigger['type'];
  const metrics = DURABLE_WORKFLOW_RUN_METRICS[RUN_STATUSES[triggerType]];
  const period = DURABLE_WORKFLOW_RUN_ALARM_PERIOD;
  const dimensions = [{ Name: 'FunctionName', Value: resource.resourceName }];
  return cfnResource('AWS::CloudWatch::Alarm', {
    AlarmName: awsResourceNames.cloudwatchAlarm(calculatedStackOverviewManager.context.stackName, alarm.name),
    AlarmDescription:
      alarm.description ||
      getAlarmDescription({
        stackName: calculatedStackOverviewManager.context.stackName,
        stpResourceName: resource.name,
        triggerType,
        comparisonOperator: 'GreaterThanThreshold',
        threshold: 0,
        statFunction: 'Sum'
      }),
    Metrics: [
      {
        Id: 'runs',
        Label: metrics.stacktape,
        Expression: 'MAX([FILL(aws, 0), FILL(checked, 0)])',
        ReturnData: true
      },
      {
        Id: 'aws',
        MetricStat: {
          Metric: { Namespace: 'AWS/Lambda', MetricName: metrics.aws, Dimensions: dimensions },
          Period: period,
          Stat: 'Sum'
        },
        ReturnData: false
      },
      {
        Id: 'checked',
        MetricStat: {
          Metric: {
            Namespace: DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE,
            MetricName: metrics.stacktape,
            Dimensions: dimensions
          },
          Period: period,
          Stat: 'Maximum'
        },
        ReturnData: false
      }
    ],
    EvaluationPeriods: alarm.evaluation?.evaluationPeriods || DURABLE_WORKFLOW_RUN_ALARM_MIN_PERIODS,
    DatapointsToAlarm: alarm.evaluation?.breachedPeriods || 1,
    ComparisonOperator: 'GreaterThanThreshold',
    Threshold: 0,
    // No runs ended in the period: nothing failed.
    TreatMissingData: 'notBreaching'
  });
};

/**
 * A rule that has the service Lambda check the workflow's ended runs once a minute. It lists the runs that ended as
 * FAILED or TIMED_OUT in the minute before the previous one (Lambda's API, which has every run) and writes their number
 * for that minute to the run alarms' Stacktape count. Lambda's own `DurableExecutionFailed` metric and its `Durable Execution Status
 * Change` events miss some failed runs (16 of 22 reached either on 30 Nov 2026), so they cannot be the only source.
 */
export const resolveDurableWorkflowRunCheck = ({
  resource,
  alarms
}: {
  resource: StpLambdaFunction;
  alarms: StpAlarm[];
}) => {
  if (!alarms.some(isDurableWorkflowRunAlarm) || !resource.durableConfig) return;
  const { stackName } = calculatedStackOverviewManager.context;
  const input: DurableWorkflowRunCheckInput = {
    durableWorkflowRunCheck: {
      functionName: resource.resourceName,
      workflowName: resource.name,
      time: '<time>'
    }
  };
  calculatedStackOverviewManager.addCfChildResource({
    nameChain: resource.nameChain,
    cfLogicalName: cfLogicalNames.durableWorkflowRunCheckRule(resource.name),
    resource: cfnResource('AWS::Events::Rule', {
      State: 'ENABLED',
      // Under the alarm-rule prefix, so the shared permission lets the rule invoke the service Lambda.
      Name: awsResourceNames.cloudwatchAlarmNotificationRule(stackName, `${resource.name}-run-check`),
      ScheduleExpression: 'rate(1 minute)',
      Targets: [
        {
          Id: 'run-check',
          Arn: getAtt(configManager.stacktapeServiceLambdaProps.cfLogicalName, 'Arn'),
          InputTransformer: {
            // The scheduled event's time, on the minute: it names the minute the check counts.
            InputPathsMap: { time: '$.time' },
            InputTemplate: JSON.stringify(input)
          }
        }
      ]
    })
  });
};
