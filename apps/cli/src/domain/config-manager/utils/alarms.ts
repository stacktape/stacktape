import type {
  AlarmTriggerType,
  StpAlarm,
  StpAlarmEnabledResource
} from '@domain-services/config-manager/resolved-types/alarms';
import type { StpResource, StpResourceType } from '@domain-services/config-manager/resolved-types/resources';
import type { AlarmDefinition } from '@stacktape/config/alarms';
import { getStpNameForAlarm } from '@stacktape/naming/alarm-names';
import isEqual from 'lodash/isEqual';
import { DURABLE_WORKFLOW_RUN_ALARM_MIN_PERIODS, DURABLE_WORKFLOW_RUN_ALARM_PERIOD } from 'src/config/constants';
import type { ConfigManager } from '../index';
import { configErrors } from '../errors';

export const resolveReferenceToAlarm = ({
  activeConfig,
  stpAlarmReference,
  referencedFromType,
  referencedFrom
}: {
  activeConfig: ConfigManager;
  stpAlarmReference: string;
  referencedFromType?: StpResourceType;
  referencedFrom: string;
}) => {
  const stpAlarmReferenceSplit = stpAlarmReference.split('.');
  const alarm = activeConfig.allAlarms.find(({ nameChain }) => isEqual(stpAlarmReferenceSplit, nameChain));

  if (!alarm) {
    throw configErrors.alarmReferenceNotFound({
      alarmReference: stpAlarmReference,
      referencedFrom,
      referencedFromType
    });
  }

  return alarm;
};

export const isGlobalAlarmEligibleForStack = ({
  alarm,
  projectName,
  stage
}: {
  /** An organization alarm as the Console sends it, with both lists. */
  alarm: { forServices: string[]; forStages: string[] };
  projectName: string;
  stage: string;
}) => {
  return (
    (alarm.forServices.includes('*') || alarm.forServices.includes(projectName)) &&
    (alarm.forStages.includes('*') || alarm.forStages.includes(stage))
  );
};

/** The function of a durable workflow takes the workflow's alarms: run alarms besides the function ones. */
const getAlarmResourceType = (resource: StpResource) =>
  'durableConfig' in resource && resource.durableConfig ? 'durable-workflow' : resource.type;

/** Whether an alarm of `triggerType` can watch a resource of the authored `resourceType`. */
export const alarmTypeAppliesToResourceType = (triggerType: string, resourceType: string) =>
  (resourceTypesForAlarmType[triggerType as AlarmTriggerType] ?? []).includes(
    resourceType as StpAlarmEnabledResource['type'] | 'durable-workflow'
  );

const isAlarmTypeEligibleForResource = ({ alarm, resource }: { alarm: AlarmDefinition; resource: StpResource }) => {
  return resourceTypesForAlarmType[alarm.trigger.type].includes(
    getAlarmResourceType(resource) as StpAlarmEnabledResource['type'] | 'durable-workflow'
  );
};

const BUILT_IN_DURABLE_WORKFLOW_TRIGGERS = ['durable-workflow-failed-runs', 'durable-workflow-timed-out-runs'] as const;

/**
 * Every durable workflow raises an alert for a failed or a timed-out run without any configuration. The alarm reaches
 * the Console like any other (and with it the incident path); an alarm the workflow defines with the same trigger
 * replaces the built-in one, for example to add notification channels.
 */
const getBuiltInAlarms = (resource: StpResource): StpAlarm[] => {
  if (getAlarmResourceType(resource) !== 'durable-workflow') return [];
  const definedTriggers = new Set(
    ((resource as StpAlarmEnabledResource).alarms || []).map(({ trigger }) => trigger.type)
  );
  return BUILT_IN_DURABLE_WORKFLOW_TRIGGERS.filter((type) => !definedTriggers.has(type)).map(
    (type) =>
      ({
        trigger: { type },
        nameChain: [...resource.nameChain, 'alarms', 'built-in', type],
        name: getStpNameForAlarm({
          nameChain: resource.nameChain,
          alarmTriggerType: type,
          alarmIndexOrGlobalAlarmName: 'BuiltIn'
        })
      }) as StpAlarm
  );
};

// `disabledGlobalAlarms` lists organization-wide (legacy Console) rules by the name they have in the Console,
// so the check runs before the rule is renamed for the resource.
const isGlobalAlarmEnabledForResource = ({ alarm, resource }: { alarm: AlarmDefinition; resource: StpResource }) => {
  return !((resource as StpAlarmEnabledResource).disabledGlobalAlarms || []).includes(alarm.name);
};

const resourceTypesForAlarmType: {
  [_alarmType in AlarmTriggerType]: (StpAlarmEnabledResource['type'] | 'durable-workflow')[];
} = {
  'application-load-balancer-error-rate': ['application-load-balancer'],
  'application-load-balancer-unhealthy-targets': ['application-load-balancer'],
  'application-load-balancer-custom': ['application-load-balancer'],
  'database-connection-count': ['relational-database'],
  'database-cpu-utilization': ['relational-database'],
  'database-free-memory': ['relational-database'],
  'database-free-storage': ['relational-database'],
  'database-read-latency': ['relational-database'],
  'database-write-latency': ['relational-database'],
  'http-api-gateway-error-rate': ['http-api-gateway'],
  'http-api-gateway-latency': ['http-api-gateway'],
  'lambda-duration': ['function', 'durable-workflow'],
  'lambda-error-rate': ['function', 'durable-workflow'],
  'durable-workflow-failed-runs': ['durable-workflow'],
  'durable-workflow-timed-out-runs': ['durable-workflow'],
  'sqs-queue-received-messages-count': ['sqs-queue'],
  'sqs-queue-not-empty': ['sqs-queue']
};

const validateAlarmNotificationChannels = (alarm: StpAlarm) => {
  // Both kinds are delivered by the Stacktape Console (it holds the credentials), so they need history routing.
  const consoleDelivered = (alarm.notificationChannels || []).find(
    ({ type }) => type === 'console-channel' || type === 'slack-app'
  );
  if (alarm.includeInHistory === false && consoleDelivered) {
    throw configErrors.alarmConsoleChannelRequiresHistory({
      alarmName: alarm.nameChain.join('.'),
      channelType: consoleDelivered.type as 'console-channel' | 'slack-app'
    });
  }
  return alarm;
};

/**
 * A run alarm counts runs per minute, and the minute check writes a minute's count about two minutes after it, so the
 * alarm needs one-minute periods and a window that still holds that minute when the count arrives.
 */
const validateDurableWorkflowRunAlarmEvaluation = (alarm: StpAlarm) => {
  if (!(BUILT_IN_DURABLE_WORKFLOW_TRIGGERS as readonly string[]).includes(alarm.trigger.type)) return alarm;
  const { period, evaluationPeriods, breachedPeriods } = alarm.evaluation ?? {};
  const periods = evaluationPeriods ?? DURABLE_WORKFLOW_RUN_ALARM_MIN_PERIODS;
  if (
    (period !== undefined && period !== DURABLE_WORKFLOW_RUN_ALARM_PERIOD) ||
    periods < DURABLE_WORKFLOW_RUN_ALARM_MIN_PERIODS ||
    (breachedPeriods !== undefined && breachedPeriods > periods)
  ) {
    throw configErrors.durableWorkflowRunAlarmEvaluationInvalid({
      alarmName: alarm.nameChain.join('.'),
      period,
      evaluationPeriods,
      minPeriods: DURABLE_WORKFLOW_RUN_ALARM_MIN_PERIODS,
      breachedPeriods
    });
  }
  return alarm;
};

export const getAlarmsToBeAppliedToResource = ({
  resource,
  globalAlarms
}: {
  resource: StpResource;
  globalAlarms: AlarmDefinition[];
}) => {
  return [
    ...globalAlarms
      .filter((alarm) => isGlobalAlarmEnabledForResource({ alarm, resource }))
      .map(
        (alarm) =>
          ({
            ...alarm,
            nameChain: [...resource.nameChain, 'alarms', alarm.name],
            name: getStpNameForAlarm({
              nameChain: resource.nameChain,
              alarmTriggerType: alarm.trigger.type,
              alarmIndexOrGlobalAlarmName: alarm.name
            })
          }) as StpAlarm
      ),
    ...((resource as StpAlarmEnabledResource).alarms || []).map(
      (alarm, idx) =>
        ({
          ...alarm,
          nameChain: [...resource.nameChain, 'alarms', `${idx}`],
          name: getStpNameForAlarm({
            nameChain: resource.nameChain,
            alarmTriggerType: alarm.trigger.type,
            alarmIndexOrGlobalAlarmName: idx
          })
        }) as StpAlarm
    ),
    ...getBuiltInAlarms(resource)
  ]
    .filter((alarm) => isAlarmTypeEligibleForResource({ alarm, resource }))
    .map(validateAlarmNotificationChannels)
    .map(validateDurableWorkflowRunAlarmEvaluation);
};
