import type { AlarmNotificationEventRuleInput } from '@domain-services/config-manager/resolved-types/alarms';
import type { AlarmDefinition } from '@stacktape/config/alarms';
import { capitalizeFirstLetter } from '@utils/misc';

const getCustomMetricFromAlarm = (alarm: AlarmDefinition) => {
  return alarm.trigger.type === 'application-load-balancer-custom' ? alarm.trigger.properties.metric : undefined;
};

/** What a durable workflow's run alarms report: the run outcome, not a metric comparison. */
const DURABLE_WORKFLOW_CAUSES: Partial<Record<AlarmDefinition['trigger']['type'], [one: string, many: string]>> = {
  'durable-workflow-failed-runs': ['A run failed', 'runs failed'],
  'durable-workflow-timed-out-runs': ['A run timed out', 'runs timed out']
};

/**
 * How many runs ended in the breaching periods, from CloudWatch's state reason, for example `Threshold Crossed: 1 out
 * of the last 5 datapoints [3.0 (30/11/26 10:01:00)] was greater than the threshold (0.0) ...`. Undefined when the
 * reason does not list them.
 */
export const getRunCount = (alarmDetail: Pick<AlarmNotificationEventRuleInput, 'stateReason'>) => {
  const datapoints = alarmDetail.stateReason?.match(/\[([^\]]*)\]/u)?.[1];
  if (!datapoints) return undefined;
  const values = [...datapoints.matchAll(/(\d+(?:\.\d+)?) \(/gu)].map(([, value]) => Number(value));
  const count = Math.round(values.reduce((sum, value) => sum + value, 0));
  return count > 0 ? count : undefined;
};

export const getCauseString = ({ alarmDetail }: { alarmDetail: AlarmNotificationEventRuleInput }) => {
  const durableWorkflowCause = DURABLE_WORKFLOW_CAUSES[alarmDetail.alarmConfig.trigger.type];
  if (durableWorkflowCause) {
    const count = getRunCount(alarmDetail);
    return count && count > 1 ? `${count} ${durableWorkflowCause[1]} ` : `${durableWorkflowCause[0]} `;
  }
  const customMetric = getCustomMetricFromAlarm(alarmDetail.alarmConfig);
  const monitoredMetric = customMetric
    ? `${alarmDetail.statFunction} ${customMetric}`
    : capitalizeFirstLetter(
        `${alarmDetail.statFunction ? `${alarmDetail.statFunction} ` : ''}${alarmDetail.alarmConfig.trigger.type.replace(
          /-/g,
          ' '
        )}`
      );
  const comparisonSymbol =
    alarmDetail.alarmConfig.trigger.type === 'sqs-queue-not-empty'
      ? undefined
      : alarmDetail.comparisonOperator === 'GreaterThanThreshold'
        ? '>'
        : alarmDetail.comparisonOperator === 'GreaterThanOrEqualToThreshold'
          ? '≥'
          : alarmDetail.comparisonOperator === 'LessThanThreshold'
            ? '<'
            : alarmDetail.comparisonOperator === 'LessThanOrEqualToThreshold'
              ? '≤'
              : undefined;

  const unit = alarmDetail.measuringUnit || '';
  const threshold = getThresholdValue({ alarm: alarmDetail.alarmConfig });
  return `${monitoredMetric}${comparisonSymbol ? ` ${comparisonSymbol} ${threshold}${unit}` : ''} `;
};

const getThresholdValue = ({ alarm }: { alarm: AlarmDefinition }) => {
  switch (alarm.trigger.type) {
    case 'lambda-error-rate':
    case 'database-cpu-utilization':
    case 'http-api-gateway-error-rate':
    case 'application-load-balancer-error-rate':
    case 'application-load-balancer-unhealthy-targets':
      return alarm.trigger.properties.thresholdPercent;
    case 'database-connection-count':
    case 'sqs-queue-received-messages-count':
      return alarm.trigger.properties.thresholdCount;
    case 'database-free-storage':
    case 'database-free-memory':
      return alarm.trigger.properties.thresholdMB;
    case 'database-read-latency':
    case 'database-write-latency':
      return alarm.trigger.properties.thresholdSeconds;
    case 'lambda-duration':
    case 'http-api-gateway-latency':
      return alarm.trigger.properties.thresholdMilliseconds;
    case 'sqs-queue-not-empty':
      return '';
    case 'application-load-balancer-custom':
      return alarm.trigger.properties.threshold;
    default:
      return null;
  }
};
