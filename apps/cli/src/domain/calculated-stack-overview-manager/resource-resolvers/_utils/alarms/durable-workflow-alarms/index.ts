import { cfnResource } from '@stacktape/cloudformation/resource';
import { getAtt, sub } from '@stacktape/cloudformation/intrinsics';
import type {
  DurableWorkflowRunStatusChangeInput,
  StpAlarm
} from '@domain-services/config-manager/resolved-types/alarms';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { AlarmDefinition, DurableWorkflowAlarmTrigger } from '@stacktape/config/alarms';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE, DURABLE_WORKFLOW_RUN_METRICS } from 'src/config/constants';
import { getAlarmDescription } from '../descriptions';

/** The run status each run alarm counts. */
const RUN_STATUSES: Record<DurableWorkflowAlarmTrigger['type'], keyof typeof DURABLE_WORKFLOW_RUN_METRICS> = {
  'durable-workflow-failed-runs': 'FAILED',
  'durable-workflow-timed-out-runs': 'TIMED_OUT'
};

export const isDurableWorkflowRunAlarm = (alarm: AlarmDefinition) => alarm.trigger.type in RUN_STATUSES;

/**
 * An alarm stays in ALARM until this many periods in a row had no failed run, so a burst of failures sends one
 * notification and one recovery instead of one per minute.
 */
const DEFAULT_QUIET_PERIODS = 5;

/**
 * Fires when at least one run of the workflow failed (or timed out) within the last evaluation periods.
 *
 * It counts each run twice over: AWS's own metric, and the count the service Lambda keeps from Lambda's
 * `Durable Execution Status Change` events. AWS sometimes does not emit its metric for a failed run (seen on 30 Nov
 * 2026), and the event path can be delayed or fail too. The alarm takes the larger of the two counts per period, so
 * either path alone raises it, and a failure seen by both is still one alarm and one notification.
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
  const period = alarm.evaluation?.period || 60;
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
        Expression: 'MAX([FILL(aws, 0), FILL(events, 0)])',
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
        Id: 'events',
        MetricStat: {
          Metric: {
            Namespace: DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE,
            MetricName: metrics.stacktape,
            Dimensions: dimensions
          },
          Period: period,
          Stat: 'Sum'
        },
        ReturnData: false
      }
    ],
    EvaluationPeriods: alarm.evaluation?.evaluationPeriods || DEFAULT_QUIET_PERIODS,
    DatapointsToAlarm: alarm.evaluation?.breachedPeriods || 1,
    ComparisonOperator: 'GreaterThanThreshold',
    Threshold: 0,
    // No runs ended in the period: nothing failed.
    TreatMissingData: 'notBreaching'
  });
};

/**
 * The EventBridge rule that sends a workflow's FAILED and TIMED_OUT run events to the service Lambda, which counts
 * them for the run alarms. The rule passes on only the workflow, run name, status and times; Lambda's event carries no
 * run input or output either.
 */
export const resolveDurableWorkflowRunEvents = ({
  resource,
  alarms
}: {
  resource: StpLambdaFunction;
  alarms: StpAlarm[];
}) => {
  if (!alarms.some(isDurableWorkflowRunAlarm)) return;
  const { stackName } = calculatedStackOverviewManager.context;
  const functionArn = `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:${resource.resourceName}`;
  const input: DurableWorkflowRunStatusChangeInput = {
    durableWorkflowRunStatusChange: {
      functionName: resource.resourceName,
      workflowName: resource.name,
      runName: '<runName>',
      status: '<status>',
      startTime: '<startTime>',
      endTime: '<endTime>'
    }
  };
  calculatedStackOverviewManager.addCfChildResource({
    nameChain: resource.nameChain,
    cfLogicalName: cfLogicalNames.durableWorkflowRunStatusRule(resource.name),
    resource: cfnResource('AWS::Events::Rule', {
      State: 'ENABLED',
      // Under the alarm-rule prefix, so the shared permission lets the rule invoke the service Lambda.
      Name: awsResourceNames.cloudwatchAlarmNotificationRule(stackName, `${resource.name}-runs`),
      EventPattern: {
        source: ['aws.lambda'],
        'detail-type': ['Durable Execution Status Change'],
        detail: {
          status: ['FAILED', 'TIMED_OUT'],
          // Lambda names the version that ran; the trailing colon keeps `flow` from matching `flow-2`.
          functionArn: [sub(functionArn), { prefix: sub(`${functionArn}:`) }]
        }
      },
      Targets: [
        {
          Id: 'run-alerts',
          Arn: getAtt(configManager.stacktapeServiceLambdaProps.cfLogicalName, 'Arn'),
          InputTransformer: {
            InputPathsMap: {
              runName: '$.detail.durableExecutionName',
              status: '$.detail.status',
              startTime: '$.detail.startTimestamp',
              endTime: '$.detail.endTimestamp'
            },
            InputTemplate: JSON.stringify(input)
          }
        }
      ]
    })
  });
};
