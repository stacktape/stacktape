import type { CloudFormationValue } from '@stacktape/cloudformation/intrinsics';
import type { StpApplicationLoadBalancer } from '@domain-services/config-manager/resolved-types/application-load-balancers';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { StpHttpApiGateway } from '@domain-services/config-manager/resolved-types/http-api-gateways';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import type { StpSqsQueue } from '@domain-services/config-manager/resolved-types/sqs-queues';
import type {
  AlarmDefinition as ConfigAlarmDefinition,
  AlarmTrigger as ConfigAlarmTrigger,
  ComparisonOperator
} from '@stacktape/config/alarms';

export interface StpAlarm extends ConfigAlarmDefinition {
  nameChain: string[];
}
export type AlarmTriggerType = ConfigAlarmTrigger['type'];
export type AlarmNotificationEventRuleInput = {
  sourceEventId: string;
  description: string;
  time: string;
  stateValue: string;
  /** The state the alarm left. An OK after INSUFFICIENT_DATA is a first evaluation, not a recovery. */
  previousStateValue?: string;
  alarmAwsResourceName: string;
  stackName: string;
  alarmConfig: ConfigAlarmDefinition;
  affectedResource: AlarmAffectedResourceInfo;
  comparisonOperator: ComparisonOperator;
  measuringUnit: string;
  alarmLink: string;
  /** Absent for triggers that have no statistic, such as error-rate alarms. */
  statFunction?: string;
  /** CloudWatch's reason for the state change. Only durable workflow run alarms pass it, to tell how many runs ended. */
  stateReason?: string;
};
/** What the service Lambda receives once a minute for each durable workflow, to count its failed and timed-out runs. */
export type DurableWorkflowRunCheckInput = {
  durableWorkflowRunCheck: {
    /** The workflow's function name, set by the deploy. The metric dimension. */
    functionName: string;
    /** The Stacktape resource name of the workflow. */
    workflowName: string;
    /** The scheduled event's time (ISO 8601, on the minute). */
    time: string;
  };
};
export type AlarmAffectedResourceInfo = {
  displayName: string;
  link: string;
  logLink?: string;
};
/** The event rule input as the deploy writes it: CloudFormation resolves the links to strings before the rule fires. */
export type AlarmNotificationEventRuleInputTemplate = Omit<
  AlarmNotificationEventRuleInput,
  'alarmLink' | 'affectedResource' | 'alarmConfig'
> & {
  alarmConfig: ConfigAlarmDefinition | SyntheticTestAlarmConfig;
  alarmLink: CloudFormationValue<string>;
  affectedResource: AlarmAffectedResourceInfoTemplate;
};
/**
 * The alarm a synthetic test's failure raises. It is not written in the config, and carries only the fields the
 * notification pipeline reads.
 */
export type SyntheticTestAlarmConfig = Pick<ConfigAlarmDefinition, 'name' | 'notificationChannels'> & {
  trigger: { type: 'synthetic-test-failure'; properties: Record<string, never> };
};
export type AlarmAffectedResourceInfoTemplate = Omit<AlarmAffectedResourceInfo, 'link'> & {
  link: CloudFormationValue<string>;
};
export type StpAlarmEnabledResource =
  | StpLambdaFunction
  | StpRelationalDatabase
  | StpHttpApiGateway
  | StpApplicationLoadBalancer
  | StpSqsQueue;
