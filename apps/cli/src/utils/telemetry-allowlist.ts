import { ANALYTICS_EVENTS, type ProductAnalyticsEventMap } from '@stacktape/analytics/events';

/** Added to every event: which app and build sent it, and whether it ran on one of Stacktape's own machines. */
const COMMON_FIELDS = ['app', 'environment', 'schema_version', 'app_version', 'internal'] as const;

/**
 * What the CLI may report without a Stacktape account: only these events, each with only these fields. They are fixed
 * labels, counts, durations and random IDs: never project, stack, stage or account names or IDs, paths, configuration,
 * argument values or error messages. The distinct ID is the random install ID.
 */
export const ACCOUNT_FREE_TELEMETRY_FIELDS = {
  [ANALYTICS_EVENTS.cliCommandCompleted]: [
    ...COMMON_FIELDS,
    'command',
    'outcome',
    'error_code',
    'error_category',
    // Labels AWS and Stacktape define: the deployment phase that failed, AWS's error code (`AccessDenied`) and the
    // CloudFormation types of the failed resources (`AWS::ECS::Service`).
    'failed_phase',
    'aws_error_code',
    'failed_resource_types',
    'duration_ms',
    // `deploy` and `dev` only: which types of resources the config has, and how many resources.
    'resource_types',
    'resource_count',
    'platform',
    'arch',
    'is_ci',
    'is_tty',
    'agent',
    'host_kind',
    // The IANA time zone, such as `Europe/Prague`.
    'timezone',
    // Random for each run.
    'invocation_id'
  ],
  [ANALYTICS_EVENTS.initCompleted]: [
    ...COMMON_FIELDS,
    'invocation_id',
    'presentation',
    'agent',
    'agent_skipped',
    'mode',
    'capacity',
    'availability',
    'data_protection',
    'database_access',
    'reached',
    'analysis_failure',
    'failed_actions',
    'page_crashes',
    'frameworks',
    'dependency_kinds',
    'resource_types',
    'service_count',
    'decision_count',
    'decisions_changed',
    'preferences_changed',
    'gap_count',
    'analysis_duration_ms',
    'deploy_duration_ms',
    'repairs',
    'deploy_error_code',
    'existing_deployment_tools',
    'verification',
    'verification_passed_services',
    'verification_failed_services',
    'verification_inconclusive_services',
    'verification_skipped_services'
  ],
  [ANALYTICS_EVENTS.initAccountBoxShown]: [...COMMON_FIELDS, 'screen'],
  [ANALYTICS_EVENTS.initDeployStartedWithoutAccount]: [...COMMON_FIELDS, 'screen'],
  [ANALYTICS_EVENTS.cliConsoleHintShown]: [...COMMON_FIELDS, 'hint']
} as const satisfies Partial<Record<keyof ProductAnalyticsEventMap, readonly string[]>>;

/**
 * The framework and language labels the init pipeline assigns. A coding agent that reads the repository can name a
 * framework in its own words, so without an account anything else is reported as `other`.
 */
const KNOWN_FRAMEWORK_LABELS = new Set([
  // JavaScript
  ...['angular', 'astro', 'express', 'fastify', 'fresh', 'gatsby', 'hono', 'koa', 'nestjs', 'nextjs', 'nuxt', 'react'],
  ...['remix', 'solid-start', 'sveltekit', 'tanstack-start', 'vite', 'vue'],
  // Other languages
  ...['actix', 'aspnet', 'axum', 'chi', 'django', 'echo', 'fastapi', 'fiber', 'flask', 'gin', 'gorilla', 'hanami'],
  ...['laravel', 'micronaut', 'phoenix', 'quarkus', 'rails', 'rocket', 'sanic', 'sinatra', 'slim', 'spring-boot'],
  ...['starlette', 'streamlit', 'symfony', 'tornado', 'warp', 'wordpress', 'aws-sam'],
  // Languages, reported where no framework was found
  ...['dotnet', 'elixir', 'go', 'java', 'javascript', 'php', 'python', 'ruby', 'rust', 'swift', 'typescript', 'unknown']
]);

const toKnownFrameworks = (frameworks: unknown) =>
  Array.isArray(frameworks)
    ? [
        ...new Set(
          frameworks.map((framework) => (KNOWN_FRAMEWORK_LABELS.has(framework) ? (framework as string) : 'other'))
        )
      ]
    : undefined;

/** The properties of an event reported without an account, or undefined for an event that is never sent without one. */
export const toAccountFreeTelemetryProperties = (
  event: string,
  properties: Record<string, unknown>
): Record<string, unknown> | undefined => {
  const fields: readonly string[] | undefined = (ACCOUNT_FREE_TELEMETRY_FIELDS as Record<string, readonly string[]>)[
    event
  ];
  return (
    fields &&
    Object.fromEntries(
      fields
        .map((field) => [field, field === 'frameworks' ? toKnownFrameworks(properties[field]) : properties[field]])
        .filter(([, value]) => value !== undefined)
    )
  );
};

/** `CI` set to anything but `false` or `0`. */
export const isCiEnvironment = (environment: NodeJS.ProcessEnv = process.env) =>
  Boolean(environment.CI) && !['false', '0'].includes(environment.CI!.toLowerCase());

const ianaTimeZonePattern = /^[A-Za-z][\w+-]*(?:\/[\w+-]+)*$/;

/**
 * The machine's IANA time zone, such as `Europe/Prague`, or `undefined` when the runtime reports none or something that
 * is not a time zone name (a custom `TZ` value, ICU's `Etc/Unknown`).
 */
export const getTimeZone = (
  resolve: () => string | undefined = () => Intl.DateTimeFormat().resolvedOptions().timeZone
) => {
  try {
    const timeZone = resolve();
    if (typeof timeZone !== 'string' || timeZone.length > 64 || !ianaTimeZonePattern.test(timeZone)) return undefined;
    if (timeZone === 'Etc/Unknown') return undefined;
    // Throws for a name the runtime does not know.
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return timeZone;
  } catch {
    return undefined;
  }
};

/**
 * Raised whenever the CLI starts to send more without an account, so that every install sees the notice again before it
 * does. Version 1 is the notice of CLI 4.0 to 4.2, version 2 the one before the init wizard's sign-up box.
 */
export const TELEMETRY_NOTICE_VERSION = 3;

/** What the first-run notice says; it is shown once, before anything is sent. */
export const TELEMETRY_NOTICE =
  'Stacktape sends anonymous usage data to improve the CLI: the command, how long it took, how it ended (for a failure: the error code and category, the AWS error code, the deployment phase and the types of the failed AWS resources), the types and number of resources you deploy, how `stacktape init` went, what types of things it found and where its page crashed, which Console hints and sign-up boxes you saw, the CLI version, your OS, architecture and time zone, whether it runs in a terminal, CI, a hosted workspace or a coding agent, and random IDs of this install and run. It never sends names or IDs of your projects, stacks, stages or AWS accounts, and never paths, configuration or error messages. Your approximate location (country and city) is derived from your IP address, which is not stored. If you sign in later, this data is linked to your user. To turn it off, set STP_DISABLE_TELEMETRY=1 or DO_NOT_TRACK=1.';
