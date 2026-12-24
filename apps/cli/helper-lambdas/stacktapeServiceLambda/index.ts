import type {
  AlarmNotificationEventRuleInput,
  DurableWorkflowRunCheckInput
} from '@domain-services/config-manager/resolved-types/alarms';
import type {
  CustomTaggingScheduledRuleInput,
  EcsServiceScheduledMaintenanceRuleInput,
  NatFailoverRuleInput
} from '@domain-services/config-manager/resolved-types/resources';
import type { CloudFormationCustomResourceEvent } from 'aws-lambda';

/**
 * An event needs one of these handlers and one or two AWS clients. Loading all of them took a cold start over a second,
 * so each is loaded when its event arrives.
 */
const handler = async (event, context, callback) => {
  if (isCloudWatchLogsSubscriptionFilterEvent(event)) {
    const { default: issueProcessorHandler } = await import('./issue-processor');
    return issueProcessorHandler(event);
  }
  if (isCloudformationCustomResourceEvent(event)) {
    const { default: customResourcesHandler } = await import('./custom-resources');
    return customResourcesHandler(event, context, callback);
  }
  if (isDurableWorkflowRunCheckEvent(event)) {
    const { default: durableWorkflowRunCheckHandler } = await import('./durable-workflow-runs');
    return durableWorkflowRunCheckHandler(event);
  }
  if (isCloudwatchAlarmNotificationEvent(event)) {
    const { default: alarmNotificationHandler } = await import('./alarm-notifications');
    return alarmNotificationHandler(event);
  }
  if (isEcsServiceScheduledMaintenanceEvent(event)) {
    const { default: ecsServiceScheduledMaintenanceHandler } = await import('./ecs-maintenance');
    return ecsServiceScheduledMaintenanceHandler(event);
  }
  if (isCustomTaggingScheduledEvent(event)) {
    const { default: customTaggingHandler } = await import('./custom-tagger');
    return customTaggingHandler(event);
  }
  if (isNatFailoverEvent(event)) {
    const { default: natFailoverHandler } = await import('./nat-failover');
    return natFailoverHandler(event);
  }
};

const isCloudformationCustomResourceEvent = (event: CloudFormationCustomResourceEvent) => {
  return event.LogicalResourceId && event.RequestId && event.ResponseURL && event.RequestType && event.StackId;
};

const isCloudwatchAlarmNotificationEvent = (event: AlarmNotificationEventRuleInput) => {
  return event.alarmAwsResourceName && event.alarmConfig && event.stackName;
};

const isEcsServiceScheduledMaintenanceEvent = (event: EcsServiceScheduledMaintenanceRuleInput) => {
  return event.ecsServiceArn && event.asgName;
};

const isCustomTaggingScheduledEvent = (event: CustomTaggingScheduledRuleInput) => {
  return event.tagHostedZoneAttributedToCloudMapNamespace && event.tagNetworkInterfaceWithSecurityGroup;
};

const isCloudWatchLogsSubscriptionFilterEvent = (event: { awslogs?: { data?: string } }) => {
  return event.awslogs?.data;
};

const isDurableWorkflowRunCheckEvent = (event: Partial<DurableWorkflowRunCheckInput>) => {
  return event.durableWorkflowRunCheck?.functionName;
};

const isNatFailoverEvent = (event: Partial<NatFailoverRuleInput>) => {
  return event.natFailover;
};

export default handler;
