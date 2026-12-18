export const PARENT_IDENTIFIER_SHARED_GLOBAL = 'SHARED_GLOBAL';
export const PARENT_IDENTIFIER_CUSTOM_CF = 'CUSTOM_CLOUDFORMATION';
export const NOT_YET_KNOWN_IDENTIFIER = '<<not-yet-known>>';
export const STACKTAPE_SERVICE_CUSTOM_RESOURCE_LAMBDA_IDENTIFIER = 'STACKTAPE_SERVICE_CUSTOM_RESOURCE_LAMBDA';
export const UNKNOWN_CLOUDFORMATION_PRIVATE_TYPE_VERSION_IDENTIFIER = 'unknown';
export const REGIONS_WITH_REGIONAL_CDN_EDGE_LOCATION = [
  'us-east-1',
  'us-east-2',
  'us-west-1',
  'us-west-2',
  'ap-south-1',
  'ap-northeast-1',
  'ap-northeast-2',
  'ap-southeast-1',
  'ap-southeast-2',
  'eu-west-1',
  'eu-west-2',
  'eu-central-1',
  'sa-east-1'
];

export const COMMENT_FOR_STACKTAPE_ZONE = 'STACKTAPE';

export const CF_ESCAPED_DYNAMIC_REFERENCE_START = '#stp-sec#';
export const CF_ESCAPED_DYNAMIC_REFERENCE_END = '#!stp-sec#';
/**
 * Deployment-bucket prefix where a stack's service Lambda records the alarm notifications it sent, so a retried
 * invocation does not send them again. Deploys delete markers older than a day.
 */
export const ALARM_DELIVERY_MARKER_PREFIX = 'alarm-notification-deliveries/';
/**
 * Set to `true` on the service Lambda of a stack with sleep (`stackConfig.sleep`): the Lambda then reads the state
 * record before it sends an alarm, and sends nothing while the stage sleeps.
 */
export const ALARM_STAGE_SLEEPS_ENV = 'STP_STAGE_SLEEPS';

/**
 * Set on the service Lambda in an AWS account connected with deploy limits: the permissions boundary of the IAM roles
 * the Lambda creates (edge functions, uptime prober).
 */
export const PERMISSIONS_BOUNDARY_ENV = 'STP_PERMISSIONS_BOUNDARY';

/**
 * Where a stack's service Lambda counts the durable workflow runs that ended as FAILED or TIMED_OUT, from Lambda's
 * API once a minute. A workflow's run alarms watch these counts besides AWS's own `DurableExecutionFailed` and
 * `DurableExecutionTimedOut` metrics, which AWS does not emit for every run.
 */
export const DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE = 'Stacktape/DurableWorkflows';
export const DURABLE_WORKFLOW_RUN_METRICS = {
  FAILED: { stacktape: 'FailedRuns', aws: 'DurableExecutionFailed' },
  TIMED_OUT: { stacktape: 'TimedOutRuns', aws: 'DurableExecutionTimedOut' }
} as const;
/** Run alarms count runs per minute: the minute check writes one count per minute in which runs ended. */
export const DURABLE_WORKFLOW_RUN_ALARM_PERIOD = 60;
/**
 * A run alarm stays in ALARM until this many minutes in a row had no failed run, so a burst of failures sends one
 * notification and one recovery. It is also the fewest minutes a run alarm may look back: the minute check writes a
 * minute's count about two minutes after it, and AWS's own metric arrived up to three minutes late on 30 Nov 2026.
 */
export const DURABLE_WORKFLOW_RUN_ALARM_MIN_PERIODS = 5;

export const MONGODB_PROVIDER_DEFAULT_CREDENTIALS_ID = 'MONGODB_DEFAULT';
export const UPSTASH_PROVIDER_DEFAULT_CREDENTIALS_ID = 'UPSTASH_DEFAULT';
export const THIRD_PARTY_PROVIDER_CREDENTIALS_REGION = 'eu-west-1';
