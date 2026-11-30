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
  statFunction: string;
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
    /** The workflow's `runTimeout`: no run ends later than this after it started. */
    runTimeoutSeconds: number;
    /** The scheduled event's time (ISO 8601, on the minute). */
    time: string;
  };
};
export type AlarmAffectedResourceInfo = {
  displayName: string;
  link: string;
  logLink?: string;
};
export type StpAlarmEnabledResource =
  | StpLambdaFunction
  | StpRelationalDatabase
  | StpHttpApiGateway
  | StpApplicationLoadBalancer
  | StpSqsQueue;
