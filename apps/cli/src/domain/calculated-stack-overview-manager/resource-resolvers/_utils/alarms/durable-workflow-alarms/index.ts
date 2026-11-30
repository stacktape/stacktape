import { cfnResource } from '@stacktape/cloudformation/resource';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { AlarmDefinition, DurableWorkflowAlarmTrigger } from '@stacktape/config/alarms';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { getAlarmDescription } from '../descriptions';

/** The Lambda metric each run alarm counts. */
const RUN_METRICS: Record<DurableWorkflowAlarmTrigger['type'], string> = {
  'durable-workflow-failed-runs': 'DurableExecutionFailed',
  'durable-workflow-timed-out-runs': 'DurableExecutionTimedOut'
};

/** Fires when at least one run of the workflow failed (or timed out) within the evaluation period. */
export const getDurableWorkflowRunsAlarm = ({
  alarm,
  resource
}: {
  alarm: AlarmDefinition;
  resource: StpLambdaFunction;
}) => {
  const triggerType = alarm.trigger.type as DurableWorkflowAlarmTrigger['type'];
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
    Namespace: 'AWS/Lambda',
    MetricName: RUN_METRICS[triggerType],
    Dimensions: [{ Name: 'FunctionName', Value: resource.resourceName }],
    Statistic: 'Sum',
    Period: alarm.evaluation?.period || 60,
    EvaluationPeriods: alarm.evaluation?.evaluationPeriods || 1,
    DatapointsToAlarm: alarm.evaluation?.breachedPeriods,
    ComparisonOperator: 'GreaterThanThreshold',
    Threshold: 0,
    // No runs ended in the period: nothing failed.
    TreatMissingData: 'notBreaching'
  });
};
