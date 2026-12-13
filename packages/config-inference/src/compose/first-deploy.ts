/**
 * What the init wizard settles for the customer before the first deploy: when the database migration runs, and which
 * secrets the app starts without. Each is a default the Deploy step shows and lets them change.
 */

/** The loose resource shape both the CLI and the page hold. */
type Resources = Record<string, { type?: string; properties?: Record<string, unknown> }>;

/** The variable facts these rules read. */
type VariableFact = { name?: unknown; required?: unknown; evidence?: Array<{ file?: unknown }> };

/**
 * How Stacktape can run a service's migration, from the resource it deploys as. A container service runs it as its
 * release command, in its own image. An SSR site can too, in an image of the whole project that needs Docker to build;
 * otherwise from this machine right after the deploy. Anything else only right after the deploy.
 */
export type MigrationRunner = 'container' | 'site' | 'after-deploy';

const RELEASE_COMMAND_TYPES: ReadonlySet<string> = new Set(['web-service', 'worker-service', 'private-service']);

const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export const migrationRunnerOf = (resources: Resources, service: string | undefined): MigrationRunner => {
  const type = Object.entries(resources).find(
    ([name]) => service !== undefined && squash(name) === squash(service)
  )?.[1]?.type;
  if (type !== undefined && RELEASE_COMMAND_TYPES.has(type)) return 'container';
  if (type?.endsWith('-web') === true) return 'site';
  return 'after-deploy';
};

/** The answer the wizard recommends: before the new version takes traffic wherever that works, else right after. */
export const recommendedMigrationTiming = (
  runner: MigrationRunner,
  dockerAvailable: boolean | undefined
): 'release-command' | 'deploy-hook' =>
  // A container service's release command is what the deploy hook already composes to.
  runner === 'site' && dockerAvailable !== false ? 'release-command' : 'deploy-hook';

/** Words in a variable that name error reporting and analytics: keys the app usually runs without. */
const MONITORING =
  /(^|_)(SENTRY|DATADOG|NEWRELIC|NEW_RELIC|HONEYCOMB|BUGSNAG|ROLLBAR|POSTHOG|SEGMENT|MIXPANEL|AMPLITUDE|LOGROCKET)(_|$)/;

const isWebhookFile = (file: string) => /(^|\/)webhooks?(\/|\.|$)/i.test(file);

/**
 * Why the app may run without this secret, when the analysis gives a reason to think so: the code has a fallback, only a
 * webhook handler reads it, or it is an error-reporting or analytics key. Undefined when nothing says so.
 */
export const maybeUnneededReason = (
  variable: string,
  fact: { required?: unknown } | undefined,
  source: { file: string } | undefined
): string | undefined => {
  if (fact?.required === false) return 'Your code already has a default value for this.';
  const upper = variable.toUpperCase();
  if (/(^|_)WEBHOOKS?(_|$)/.test(upper) || (source !== undefined && isWebhookFile(source.file))) {
    return 'Only webhooks need this. You can add it once you set one up.';
  }
  if (MONITORING.test(upper) || /(^|_)DSN$/.test(upper)) {
    return 'This is for error reporting or analytics. Your app usually runs without it.';
  }
  return undefined;
};

/** Files that check the whole environment when the app starts: without one of their variables it would not start. */
const ENVIRONMENT_CHECK =
  /(^|\/)(env|environment|config|configuration|settings)([._-][a-z0-9._-]*)?\.(ts|mts|js|mjs|cjs|py|rb|go)$|(^|\/)(env|config|settings)\/[^/]+\.(ts|js|py|rb)$/i;

/**
 * Whether the first deploy leaves this secret out: the app looks fine without it, and nothing that checks the whole
 * environment at start reads it.
 */
const canStartWithout = (variable: string, fact: VariableFact | undefined): boolean => {
  if (fact === undefined) return false;
  const files = (fact.evidence ?? []).flatMap((entry) => (typeof entry.file === 'string' ? [entry.file] : []));
  if (files.some((file) => ENVIRONMENT_CHECK.test(file))) return false;
  const source = files.length > 0 && files.every(isWebhookFile) ? { file: files[0]! } : undefined;
  return maybeUnneededReason(variable, fact, source) !== undefined;
};

/**
 * Secrets the first deploy leaves out, by name: every variable that reads one looks optional. `uses` is every variable
 * the configuration sets from a secret it needs; `variables` what the analysis knows about each, by name.
 */
export const secretsToLeaveOut = (
  uses: ReadonlyArray<{ secret: string; variable: string }>,
  variables: readonly VariableFact[]
): string[] => {
  const needed = new Set<string>();
  const optional = new Set<string>();
  for (const { secret, variable } of uses) {
    const fact = variables.find((entry) => entry.name === variable);
    (canStartWithout(variable, fact) ? optional : needed).add(secret);
  }
  return [...optional].filter((name) => !needed.has(name)).toSorted();
};
