/**
 * Where a command ran, as categories: which coding agent or CI system started it and what kind of machine it is. A
 * failure reads differently when an agent in a sandbox hit it than when a person at a terminal did. Only the fixed
 * labels below are reported, never a value taken from the environment.
 */

type Environment = Record<string, string | undefined>;

const isSet = (value: string | undefined) => Boolean(value) && !['false', '0'].includes(value!.toLowerCase());

/** Variables the agents set in the shells they start. The first match wins. */
const CODING_AGENTS: readonly (readonly [string, (environment: Environment) => boolean])[] = [
  ['claude-code', (environment) => isSet(environment.CLAUDECODE) || Boolean(environment.CLAUDE_CODE_ENTRYPOINT)],
  ['cursor', (environment) => isSet(environment.CURSOR_AGENT)],
  [
    'codex',
    (environment) =>
      Boolean(environment.CODEX_SANDBOX || environment.CODEX_SANDBOX_NETWORK_DISABLED || environment.CODEX_THREAD_ID)
  ],
  ['gemini-cli', (environment) => isSet(environment.GEMINI_CLI)],
  ['opencode', (environment) => isSet(environment.OPENCODE)],
  ['amp', (environment) => Boolean(environment.AMP_CURRENT_THREAD_ID) || environment.AGENT === 'amp'],
  ['goose', (environment) => environment.AGENT === 'goose'],
  ['replit', (environment) => Boolean(environment.REPL_ID)],
  // The conventions for agents this list does not name. Their value is free text, so only the fact is reported.
  ['other', (environment) => Boolean(environment.AI_AGENT || environment.AGENT)]
];

export const detectCodingAgent = (environment: Environment = process.env) =>
  CODING_AGENTS.find(([, matches]) => matches(environment))?.[0];

const CI_PROVIDERS: readonly (readonly [string, string])[] = [
  ['github-actions', 'GITHUB_ACTIONS'],
  ['gitlab-ci', 'GITLAB_CI'],
  ['bitbucket-pipelines', 'BITBUCKET_BUILD_NUMBER'],
  ['circleci', 'CIRCLECI'],
  ['buildkite', 'BUILDKITE'],
  ['aws-codebuild', 'CODEBUILD_BUILD_ID'],
  ['azure-pipelines', 'TF_BUILD'],
  ['jenkins', 'JENKINS_URL']
];

/** The CI system, `other` for one this list does not name, undefined outside CI. */
export const detectCiProvider = (environment: Environment = process.env) =>
  CI_PROVIDERS.find(([, variable]) => Boolean(environment[variable]))?.[0] ??
  (isSet(environment.CI) ? 'other' : undefined);

const HOST_KINDS: readonly (readonly [string, string])[] = [
  ['codespaces', 'CODESPACES'],
  ['gitpod', 'GITPOD_WORKSPACE_ID'],
  ['devcontainer', 'REMOTE_CONTAINERS'],
  ['wsl', 'WSL_DISTRO_NAME']
];

/** A hosted or containerized workspace, where files, Docker and credentials behave differently from a laptop. */
export const detectHostKind = (environment: Environment = process.env) =>
  HOST_KINDS.find(([, variable]) => Boolean(environment[variable]))?.[0];

/**
 * Stacktape's own machines set `STP_TELEMETRY_INTERNAL=1`, so the runs of maintainers and their agents can be told
 * apart from customers' even before anyone has signed in. A shell can be started without the variable, so the CLI also
 * remembers it on the machine (`rememberedOnMachine`); `STP_TELEMETRY_INTERNAL=0` takes it back for a run.
 */
export const isInternalRun = ({
  environment = process.env,
  rememberedOnMachine = false
}: { environment?: Environment; rememberedOnMachine?: boolean } = {}) =>
  environment.STP_TELEMETRY_INTERNAL ? isSet(environment.STP_TELEMETRY_INTERNAL) : rememberedOnMachine;

/** The context properties of a signed-in event. Absent keys mean "not detected". */
export const getRunContextProperties = (environment: Environment = process.env) => {
  const agent = detectCodingAgent(environment);
  const ciProvider = detectCiProvider(environment);
  const hostKind = detectHostKind(environment);
  return {
    arch: process.arch,
    is_ci: Boolean(ciProvider),
    is_tty: Boolean(process.stdout.isTTY),
    ...(ciProvider ? { ci_provider: ciProvider } : {}),
    ...(agent ? { agent } : {}),
    ...(hostKind ? { host_kind: hostKind } : {})
  };
};

let configResourceTypes: string[] | undefined;

/** Called with each configuration that passed validation, so every type is one Stacktape defines. */
export const recordConfigResources = (resources: Record<string, { type: string }> | undefined) => {
  configResourceTypes = resources && Object.values(resources).map(({ type }) => type);
};

/** What `deploy` and `dev` ran on: the resource types in their config and how many resources it has, never a name. */
export const getConfigResourceProperties = (command: string | null) =>
  configResourceTypes && command !== null && ['deploy', 'dev'].includes(command)
    ? { resource_types: [...new Set(configResourceTypes)].toSorted(), resource_count: configResourceTypes.length }
    : {};

const PUBLIC_CLOUDFORMATION_TYPE = /^(?:AWS|Stacktape)(?:::[A-Za-z0-9]{1,64}){2,3}$/;
let failedStackResourceTypes: string[] = [];

/** Called with the CloudFormation types of the resources that made a stack operation fail. */
export const recordFailedStackResources = (types: (string | undefined)[]) => {
  // A type from the user's own registry can be named after them.
  failedStackResourceTypes = [
    ...new Set(types.map((type) => (type && PUBLIC_CLOUDFORMATION_TYPE.test(type) ? type : 'other')))
  ].toSorted();
};

/** The code AWS refused a request with, such as `AccessDenied`, from the AWS SDK error inside `error`. */
const getAwsErrorCode = (error: unknown) => {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    // Only the AWS SDK's service errors have `$metadata`, and their name is a code AWS defines.
    if ('$metadata' in current && /^[A-Za-z][A-Za-z0-9.]{2,79}$/.test(current.name)) return current.name;
    current = current.cause;
  }
  return undefined;
};

/** Where and why a command failed, as labels AWS and Stacktape define: never a message, a name or an ID. */
export const getFailureProperties = ({ error, phase }: { error: unknown; phase: string | undefined }) => {
  const awsErrorCode = getAwsErrorCode(error);
  return {
    ...(phase ? { failed_phase: phase } : {}),
    ...(awsErrorCode ? { aws_error_code: awsErrorCode } : {}),
    ...(failedStackResourceTypes.length ? { failed_resource_types: failedStackResourceTypes } : {})
  };
};

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
const ERROR_MESSAGE_LIMIT = 1000;

/** An error message as one plain line of bounded length. Masking is the caller's: see `redactErrorTelemetryText`. */
export const toTelemetryErrorMessage = (message: string) => {
  const plain = message.replace(ANSI_ESCAPE, '').replace(/\s+/g, ' ').trim();
  return plain.length > ERROR_MESSAGE_LIMIT ? `${plain.slice(0, ERROR_MESSAGE_LIMIT)}…` : plain;
};

/**
 * Categories whose messages describe AWS, the stack, the account or the CLI itself. The others quote what the user
 * wrote or ran: configuration snippets (an environment variable's value next to its name), source code, hook and build
 * output. No masking can tell a secret in those from ordinary text, so their messages are never sent.
 */
const CATEGORIES_WITH_REPORTABLE_MESSAGE = new Set([
  'API_KEY',
  'API_SERVER',
  'AWS',
  'AWS_ACCOUNT',
  'BUDGET',
  'CLI',
  'CLOUDFORMATION',
  'CREDENTIALS',
  'DEPLOYMENT',
  'DOMAIN_MANAGEMENT',
  'EXISTING_STACK',
  'LIMIT_EXCEEDED',
  'LOGIN',
  'MISSING_OUTPUT',
  'MISSING_PREREQUISITE',
  'NON_EXISTING_RESOURCE',
  'NON_EXISTING_STACK',
  'QUOTA',
  'STACK',
  'STACK_MONITORING',
  'SUBSCRIPTION_REQUIRED',
  'UNEXPECTED'
]);

export const hasReportableErrorMessage = (category: string) => CATEGORIES_WITH_REPORTABLE_MESSAGE.has(category);
