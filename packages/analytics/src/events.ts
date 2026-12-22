export const ANALYTICS_SCHEMA_VERSION = 1;

export const ANALYTICS_EVENTS = {
  marketingCtaClicked: 'marketing_cta_clicked',
  installCommandCopied: 'install_command_copied',
  cliCommandCompleted: 'cli_command_completed',
  stackOperationCompleted: 'stack_operation_completed',
  userSignedUp: 'user_signed_up',
  integrationConnected: 'integration_connected',
  templateCreated: 'template_created',
  projectCreationStarted: 'project_creation_started',
  projectSetupCopied: 'project_setup_copied',
  awsAccountConnectionStarted: 'aws_account_connection_started',
  awsAccountConnectionCompleted: 'aws_account_connection_completed',
  apiKeyCreated: 'api_key_created',
  organizationCreated: 'organization_created',
  stacksAdopted: 'stacks_adopted',
  organizationFirstDeploySucceeded: 'organization_first_deploy_succeeded',
  memberInvited: 'member_invited',
  memberJoined: 'member_joined',
  freeLimitWarningSent: 'free_limit_warning_sent',
  freeLimitExceeded: 'free_limit_exceeded',
  freeGraceStarted: 'free_grace_started',
  deploysPaused: 'deploys_paused',
  subscriptionStarted: 'subscription_started',
  subscriptionCancelled: 'subscription_cancelled',
  stackDeploymentStarted: 'stack_deployment_started',
  initCompleted: 'init_completed',
  initAccountBoxShown: 'init_account_box_shown',
  initAccountSignedUp: 'init_account_signed_up',
  initAccountSignedIn: 'init_account_signed_in',
  initDeployStartedWithoutAccount: 'init_deploy_started_without_account',
  cliConsoleHintShown: 'cli_console_hint_shown'
} as const;

export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS];

export type AnalyticsApp = 'cli' | 'console_api' | 'console_ui' | 'docs' | 'website';
export type AnalyticsEnvironment = 'production' | 'preview' | 'development' | 'local' | (string & {});

export const getCommonEventProperties = ({
  app,
  environment,
  version
}: {
  app: AnalyticsApp;
  environment: AnalyticsEnvironment;
  version?: string | null;
}) => ({
  app,
  environment,
  schema_version: ANALYTICS_SCHEMA_VERSION,
  ...(version ? { app_version: version } : {})
});

export type MarketingAnalyticsEventMap = {
  [ANALYTICS_EVENTS.marketingCtaClicked]: {
    cta:
      | 'sign_up'
      /** The Console's front page, which shows its sign-in. */
      | 'console'
      | 'get_started'
      | 'starter_projects'
      | 'docs'
      | 'pricing'
      | 'github'
      | 'book_call'
      | 'contact';
    /** Where the visitor clicked. Links to the Console's sign-up carry the same value as `utm_content`. */
    placement:
      | 'header'
      | 'home_hero'
      | 'home_closing'
      | 'pricing_plans'
      | 'pricing_managed_spend'
      | 'pricing_closing'
      | 'not_found'
      | 'footer'
      /** Anywhere else on a website page, such as a blog post. */
      | 'content'
      | 'docs_header'
      | 'docs_home_hero'
      | 'docs_home_open_source'
      | 'docs_home_pricing'
      | 'docs_home_closing'
      /** Anywhere else on a docs page. */
      | 'docs_content';
  };
  [ANALYTICS_EVENTS.installCommandCopied]: {
    placement: MarketingAnalyticsEventMap['marketing_cta_clicked']['placement'];
    /** The kind of command, never its text. `agent_prompt` is the home page's setup prompt for coding agents. */
    method: 'npx' | 'npm' | 'pnpm' | 'bun' | 'uv' | 'uvx' | 'curl' | 'powershell' | 'agent_prompt';
  };
};

/** The init wizard's screen with the sign-up box: before a deploy, or after one that failed. */
export type InitAccountScreen = 'deploy' | 'deploy_failed';

/**
 * How someone signed in there: with the box's own form, or in a Console tab. Whether a tab signed in or signed up is
 * only known to the Console, which reports `user_signed_up` with the origin `cli`.
 */
type InitAccountProperties = {
  screen: InitAccountScreen;
  /** `google`, `github` and `console_window` are the wizard's small sign-in window; `browser_tab` is the device flow. */
  method: 'email' | 'google' | 'github' | 'console_window' | 'browser_tab';
  /** Sent from a Stacktape machine (`STP_TELEMETRY_INTERNAL=1`). */
  internal?: boolean;
};

export type ProductAnalyticsEventMap = {
  /** Without an account, only the fields in the CLI's `telemetry-allowlist.ts` are sent. */
  [ANALYTICS_EVENTS.cliCommandCompleted]: {
    /**
     * As typed, such as `aws call`; CLI 4.2 and older sent `aws:call`. Null when the command failed before the CLI read
     * its arguments.
     */
    command: string | null;
    args_keys: string[] | null;
    duration_ms: number;
    outcome: 'success' | 'user_interruption' | 'error';
    error_code?: string;
    /** The CLI's error category, e.g. `CONFIG` or `UNEXPECTED`. */
    error_category?: string;
    /** The deployment phase that failed, such as `BUILD_AND_PACKAGE`. */
    failed_phase?: string;
    /** The code AWS refused a request with, such as `AccessDenied`. */
    aws_error_code?: string;
    /** The CloudFormation types of the resources that failed, such as `AWS::ECS::Service`; `other` for custom types. */
    failed_resource_types?: string[];
    /** The message the user saw, masked like a crash report. Signed-in users only. */
    error_message?: string;
    arch: string;
    is_ci: boolean;
    /** Whether the output went to a terminal. */
    is_tty: boolean;
    ci_provider?: string;
    /** The coding agent that started the command, from the variables agents set in their shells. */
    agent?: string;
    /** A hosted or containerized workspace: `codespaces`, `gitpod`, `devcontainer` or `wsl`. */
    host_kind?: string;
    /** Sent from a Stacktape machine (`STP_TELEMETRY_INTERNAL=1`). */
    internal?: boolean;
    locale: string;
    /** The IANA time zone, such as `Europe/Prague`; absent when the runtime reports none. */
    timezone?: string;
    platform: string;
    /** Null only when the CLI could not read it while reporting a failure. */
    invocation_id: string | null;
    /** `deploy` and `dev`: the resource types in the config, such as `web-service`, when it was loaded. */
    resource_types?: string[];
    /** `deploy` and `dev`: how many resources the config has, when it was loaded. */
    resource_count?: number;
    $groups?: { organization: string };
  };
  [ANALYTICS_EVENTS.stackOperationCompleted]: {
    operation: 'deploy' | 'delete' | 'command';
    success: boolean;
    trigger: string;
    command: string;
    region: string;
    duration_ms: number | null;
    app_version: string | null;
    source: 'cli';
  };
  [ANALYTICS_EVENTS.userSignedUp]: {
    method: 'email' | 'google' | 'github' | 'sso';
    is_invited: boolean;
    /** Where the person came from: the CLI's device sign-in, an invitation, or the site that linked here. */
    origin: 'cli' | 'invitation' | 'website' | 'docs' | 'direct';
    utm_source?: string | string[] | null;
    utm_medium?: string | string[] | null;
    utm_campaign?: string | string[] | null;
    utm_content?: string | string[] | null;
    $groups?: { organization: string };
  };
  [ANALYTICS_EVENTS.integrationConnected]: {
    provider_type: 'aws' | 'bitbucket' | 'github' | 'gitlab' | (string & {});
  };
  [ANALYTICS_EVENTS.templateCreated]: { source: 'console' };
  [ANALYTICS_EVENTS.projectCreationStarted]: {
    source: 'cli' | 'console';
    method: 'empty' | 'git' | 'starter' | (string & {});
    placement: string;
  };
  /** The Console's new project page handed its setup to a terminal or a coding agent. Sent on the click. */
  [ANALYTICS_EVENTS.projectSetupCopied]: {
    /** The `init` command, or the prompt that has a coding agent do the setup. Never the text. */
    what: 'init_command' | 'agent_prompt';
    how: 'copied' | 'shared';
    /** The page's layout: a phone's has no command, and its prompt is written for an agent that runs elsewhere. */
    screen: 'desktop' | 'phone';
    /** The ID of the starter picked on the page, or `null` for the developer's own app. */
    starter: string | null;
    has_aws_account: boolean;
  };
  [ANALYTICS_EVENTS.awsAccountConnectionStarted]: { source: 'cli' | 'console' };
  [ANALYTICS_EVENTS.awsAccountConnectionCompleted]: {
    source: 'cli' | 'console';
    connection_mode: string | null;
    /** False when the organization has connected another AWS account before, even one it disconnected since. */
    is_first_for_organization: boolean;
  };
  [ANALYTICS_EVENTS.apiKeyCreated]: { expiration_days: number | null };
  [ANALYTICS_EVENTS.organizationCreated]: { source: 'cli' | 'console' };
  /** Stacks deployed without an account became visible in the Console. */
  [ANALYTICS_EVENTS.stacksAdopted]: { stack_count: number };
  /** Once per organization. */
  [ANALYTICS_EVENTS.organizationFirstDeploySucceeded]: {
    source: 'cli' | 'console' | 'git';
    trigger: string;
    days_since_sign_up: number;
  };
  [ANALYTICS_EVENTS.memberInvited]: { role: string };
  [ANALYTICS_EVENTS.memberJoined]: { role: string; member_count: number };
  /** The Free spend limit. Shares of the limit only; never an amount of money. */
  [ANALYTICS_EVENTS.freeLimitWarningSent]: { percent_of_limit: number };
  [ANALYTICS_EVENTS.freeLimitExceeded]: Record<string, never>;
  [ANALYTICS_EVENTS.freeGraceStarted]: Record<string, never>;
  [ANALYTICS_EVENTS.deploysPaused]: Record<string, never>;
  [ANALYTICS_EVENTS.subscriptionStarted]: { plan: string };
  [ANALYTICS_EVENTS.subscriptionCancelled]: { plan: string };
  [ANALYTICS_EVENTS.stackDeploymentStarted]: {
    source: 'cli' | 'console';
    trigger: string;
    region: string;
  };
  /**
   * One `stacktape init` session, reported when it ends.
   *
   * Everything here is a category or a count — never a name from the user's repository, never a
   * path, never file contents. The point is to learn where generation succeeds and where it dies:
   * which frameworks fail, whether the repair loop earns its keep, how far people get before they
   * stop.
   */
  [ANALYTICS_EVENTS.initCompleted]: {
    presentation: 'browser' | 'terminal';
    /** Which reader produced the facts. */
    agent: 'claude-code' | 'codex' | 'none' | (string & {});
    /** Legacy preset when one was requested headlessly; browser choices are reported as custom. */
    mode: 'low-cost' | 'standard' | 'production' | 'custom';
    capacity: 'economical' | 'balanced' | 'performance' | null;
    availability: 'single' | 'redundant' | null;
    data_protection: 'lean' | 'protected' | null;
    database_access: 'public' | 'private' | null;
    /** How far the session got before it ended. `opened`: the wizard was opened and no analysis finished. */
    reached: 'opened' | 'analysis_failed' | 'analysed' | 'reviewed' | 'written' | 'deploy_failed' | 'deployed';
    /** `analysis_failed` only: why, as far as a fixed label can say. */
    analysis_failure?: 'agent_limit' | 'agent_exited' | 'other';
    /**
     * Which of the wizard's actions failed at least once, such as `write` or `deploy`; `analysis` for the scan. Signing
     * in to Stacktape or AWS and connecting the AWS account are `sign-in`, `aws-sign-in`, `aws-sso`, `aws-keys` and
     * `console-connection`.
     */
    failed_actions?: string[];
    /** How many times the wizard's page crashed. Each crash is also an `$exception` of its own. */
    page_crashes?: number;
    /** Category labels only, e.g. frameworks and dependency kinds the pipeline already names. */
    frameworks: string[];
    dependency_kinds: string[];
    resource_types: string[];
    service_count: number;
    decision_count: number;
    /** Decisions the user changed away from the recommendation. */
    decisions_changed: number;
    preferences_changed: number;
    gap_count: number;
    analysis_duration_ms: number | null;
    deploy_duration_ms: number | null;
    /** One entry per repair attempt: whether the agent changed the configuration. */
    repairs: boolean[];
    /** The CLI's own result code when a deploy failed, e.g. `DEPLOY_FAILED`. */
    deploy_error_code?: string;
    existing_deployment_tools: string[];
    /** The offered agent was not run because the scan left nothing material open. */
    agent_skipped?: boolean;
    invocation_id?: string;
    /** Sent from a Stacktape machine (`STP_TELEMETRY_INTERNAL=1`). */
    internal?: boolean;
  };
  /** The init wizard showed its sign-up box to someone without an account. Once per screen and session. */
  [ANALYTICS_EVENTS.initAccountBoxShown]: { screen: InitAccountScreen; internal?: boolean };
  [ANALYTICS_EVENTS.initAccountSignedUp]: InitAccountProperties;
  [ANALYTICS_EVENTS.initAccountSignedIn]: InitAccountProperties;
  /** Once per deploy someone without an account started in the init wizard, so a retry counts again. */
  [ANALYTICS_EVENTS.initDeployStartedWithoutAccount]: { screen: InitAccountScreen; internal?: boolean };
  /** The CLI printed a one-line suggestion of the Console to a user without an account. */
  [ANALYTICS_EVENTS.cliConsoleHintShown]: {
    hint: 'first_deploy' | 'stack_lock_of_another_machine';
    /** Sent from a Stacktape machine (`STP_TELEMETRY_INTERNAL=1`). */
    internal?: boolean;
  };
};
