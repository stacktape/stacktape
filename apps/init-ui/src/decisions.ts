/**
 * Every word the wizard says about a decision it made for you.
 *
 * This file replaced a set of *questions*, and the change is more than wording. A question stops
 * someone and demands they understand something before they can continue. A decision that has
 * already been made can be read in two seconds, ignored, or changed — and it only has to be
 * understood by the people who care.
 *
 * The reader is a developer who has shipped things, probably on Heroku or Vercel, and has never had
 * to think about an availability zone. So: no instance classes, no "provisioned throughput", no
 * "ephemeral filesystem". Say what will happen to their app, in the words they would use.
 *
 * The wording still lives here rather than coming from the analysis, for the same reason as before:
 * an agent that reads untrusted files must never be able to put a sentence in front of a user.
 */

import { STAGE_SLEEP_DECISION } from '@stacktape/config-inference/compose/stage-sleep';

export type DecisionCopy = {
  /** The row's name in the settings list: a few words, the same whatever was chosen. */
  label: (parameters: Record<string, unknown>) => string;
  /** What we did, as a statement. */
  summary: (parameters: Record<string, unknown>, chosen: string) => string;
  /** Why, and what it means for them. One sentence, no jargon. */
  detail: (parameters: Record<string, unknown>, chosen: string) => string;
  /** The label for each alternative, for the control that changes it. */
  option: (value: string, parameters: Record<string, unknown>) => string;
  /** What choosing that alternative would mean. Optional; shown under the label. */
  consequence?: (value: string, parameters: Record<string, unknown>) => string | undefined;
};

const text = (parameters: Record<string, unknown>, key: string, fallback = ''): string =>
  typeof parameters[key] === 'string' ? (parameters[key] as string) : fallback;

const PROVIDER_LABELS: Record<string, string> = {
  supabase: 'Supabase',
  neon: 'Neon',
  planetscale: 'PlanetScale',
  railway: 'Railway',
  render: 'Render',
  heroku: 'Heroku',
  upstash: 'Upstash',
  'mongodb-atlas': 'MongoDB Atlas',
  aws: 'AWS',
  'self-hosted': 'your own server'
};

const ENGINE_LABELS: Record<string, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mssql: 'SQL Server',
  mongodb: 'MongoDB',
  sqlite: 'SQLite'
};

const providerName = (parameters: Record<string, unknown>): string => {
  const raw = text(parameters, 'provider', 'your current host');
  return PROVIDER_LABELS[raw] ?? raw;
};

const dependencyName = (parameters: Record<string, unknown>): string => {
  const kind = text(parameters, 'dependencyKind', 'database');
  return (
    {
      postgres: 'database',
      mysql: 'database',
      mssql: 'database',
      mongodb: 'database',
      redis: 'cache',
      'object-storage': 'storage bucket',
      dynamodb: 'table',
      queue: 'queue',
      topic: 'topic',
      amqp: 'message broker',
      search: 'search index',
      kafka: 'event stream'
    }[kind] ?? kind
  );
};

/**
 * "Neon database": the name of a dependency the app keeps where it is, for the list of what this deploy does not
 * create. Undefined for every other decision and for the choice to create a new one.
 */
export const keptDependencyLabel = (decision: {
  kind: string;
  chosen: string;
  parameters: Record<string, unknown>;
}): string | undefined => {
  if (decision.kind !== 'external-database-disposition' || decision.chosen !== 'point-at-existing') return undefined;
  const provider = text(decision.parameters, 'provider');
  const known = provider === 'self-hosted' ? undefined : PROVIDER_LABELS[provider];
  return `${known ?? 'Existing'} ${dependencyName(decision.parameters)}`;
};

/**
 * The order decisions are listed in: what changes which resources exist first, then where data lives, then how one
 * resource is built and run. A kind not named here goes last.
 */
const CONSEQUENCE_ORDER: readonly string[] = [
  'external-database-disposition',
  'service-deployment-intent',
  'unconfirmed-claim',
  'database-engine-ambiguous',
  'sqlite-persistence',
  'local-filesystem-writes',
  'migration-timing-unknown',
  'cross-service-target-unknown',
  'environment-variable-timing',
  'schedule-unknown',
  'command-unknown',
  'conflicting-observation',
  'dockerfile-ownership',
  'stage-intent',
  STAGE_SLEEP_DECISION
];

export const consequenceRank = (kind: string): number => {
  const index = CONSEQUENCE_ORDER.indexOf(kind);
  return index === -1 ? CONSEQUENCE_ORDER.length : index;
};

export const DECISION_COPY: Record<string, DecisionCopy> = {
  'external-database-disposition': {
    label: (parameters) => `Existing ${dependencyName(parameters)}`,
    summary: (parameters, chosen) =>
      chosen === 'point-at-existing'
        ? text(parameters, 'basis') === 'deployment-manifest'
          ? `Not creating a second ${dependencyName(parameters)} beside the one declared on ${providerName(parameters)}`
          : `Keeping the ${dependencyName(parameters)} your app already points to on ${providerName(parameters)}`
        : `Creating a new ${dependencyName(parameters)} on AWS`,
    detail: (parameters, chosen) =>
      chosen === 'point-at-existing'
        ? text(parameters, 'basis') === 'deployment-manifest'
          ? `Your deployment files declare this ${dependencyName(parameters)}, but files can't show if it already exists or holds data. Stacktape won't create one so your first deploy doesn't make an empty replacement.`
          : `Stacktape won't create a new ${dependencyName(parameters)} or change your existing one. The Deploy step will ask for its address as a secret.`
        : `Stacktape will create a separate, empty ${dependencyName(parameters)} on AWS. No data is copied, and nothing on ${providerName(parameters)} is changed.`,
    option: (value, parameters) =>
      value === 'point-at-existing'
        ? text(parameters, 'basis') === 'deployment-manifest'
          ? `Use the ${dependencyName(parameters)} declared on ${providerName(parameters)}`
          : `Keep ${providerName(parameters)}`
        : 'Create new on AWS',
    consequence: (value, parameters) =>
      value === 'point-at-existing'
        ? "Stacktape won't create a new one or touch yours. Your app uses its address."
        : `Stacktape creates a separate, empty ${dependencyName(parameters)} on AWS. No data is copied.`
  },

  'sqlite-persistence': {
    label: () => 'Keep SQLite data across deploys',
    summary: (_parameters, chosen) =>
      chosen === 'accept-ephemeral'
        ? 'Starting your SQLite file empty on every deploy'
        : 'Keeping your SQLite file on a disk that survives deploys',
    detail: (parameters, chosen) =>
      chosen === 'accept-ephemeral'
        ? `The SQLite file stays at ${text(parameters, 'filePath', 'its usual path')} on the app's own disk, so it is empty again after every deploy or restart.`
        : `Your SQLite file goes on an attached disk at ${text(parameters, 'filePath', '/data')} so it stays through deploys and restarts. Your app runs as one copy, and the disk costs a few cents a month.`,
    option: (value) => (value === 'persistent-volume' ? 'Yes' : 'No, reset on deploy'),
    consequence: (value) =>
      value === 'persistent-volume'
        ? 'The file stays on an attached disk for a few cents a month. Your app runs as one copy.'
        : 'Stacktape creates no extra disk. The SQLite file is empty again after every deploy.'
  },

  'local-filesystem-writes': {
    label: () => 'Uploaded files',
    summary: () => 'Putting uploaded files in storage instead of on disk',
    detail: (parameters) =>
      `${text(parameters, 'serviceName', 'Your app')} writes files to its local disk. On AWS, each deploy replaces the app and erases those files. This choice doesn't change your config yet, so ${text(parameters, 'serviceName', 'your app')} still writes locally.`,
    option: (value) =>
      value === 'object-storage'
        ? 'Store in a bucket (not wired up yet)'
        : value === 'persistent-volume'
          ? 'Keep on an attached disk (not wired up yet)'
          : 'Temporary files (erased on each deploy)',
    consequence: (value) =>
      value === 'object-storage'
        ? 'Scales to any size; billed by usage.'
        : value === 'persistent-volume'
          ? 'No code changes, but only one copy of your app can run.'
          : 'Nothing is created.'
  },

  'database-engine-ambiguous': {
    label: () => 'Database engine',
    summary: (_parameters, chosen) => `Using ${ENGINE_LABELS[chosen] ?? chosen}`,
    detail: (parameters) =>
      `Your code reads ${text(parameters, 'environmentVariableName', 'a database URL')} without naming the database engine, so the wizard picked one. Change it if your app uses a different engine.`,
    option: (value) => ENGINE_LABELS[value] ?? value
  },

  'command-unknown': {
    label: () => 'Start command',
    summary: (parameters, chosen) =>
      `Starting ${text(parameters, 'serviceName', 'your app')} with ${text({ chosen }, 'chosen', chosen)}`,
    detail: () => '',
    option: (value) => value
  },

  'dockerfile-ownership': {
    label: (parameters) => `Build ${text(parameters, 'serviceName', 'the app')}`,
    summary: (parameters, chosen) =>
      chosen === 'stacktape-packaging'
        ? `Packaging ${text(parameters, 'serviceName', 'your app')} with Stacktape instead of the Dockerfile`
        : `Using your Dockerfile for ${text(parameters, 'serviceName', 'your app')}`,
    detail: () =>
      'Both options build the same app. Your Dockerfile stays untouched in your repository either way, and you can switch between them anytime.',
    option: (value) => (value === 'stacktape-packaging' ? 'Stacktape packaging' : 'Your Dockerfile')
  },

  'schedule-unknown': {
    label: (parameters) => `${text(parameters, 'serviceName', 'Job')} schedule`,
    summary: (parameters, chosen) =>
      chosen === 'none'
        ? `No schedule for ${text(parameters, 'serviceName', 'this job')} yet`
        : `Running ${text(parameters, 'serviceName', 'this job')} on a schedule (${chosen})`,
    detail: (_parameters, chosen) =>
      chosen === 'none'
        ? "This looks like a scheduled job, but the code doesn't say how often it should run. Until you set a schedule, it deploys without one and won't run on its own."
        : 'The job will run on this schedule after you deploy.',
    option: (value) => (value === 'none' ? 'No schedule' : value)
  },

  'environment-variable-timing': {
    label: (parameters) => `${text(parameters, 'environmentVariableName', 'Setting')} is read`,
    summary: (parameters, chosen) =>
      chosen === 'build-time'
        ? `Baking ${text(parameters, 'environmentVariableName', 'a value')} in when your app is built`
        : `Giving ${text(parameters, 'environmentVariableName', 'a value')} to your app when it starts`,
    detail: (_parameters, chosen) =>
      chosen === 'build-time'
        ? 'Variables the browser reads are copied into the built code, such as NEXT_PUBLIC_ and VITE_. Changing one requires a rebuild.'
        : 'Server-side variables are read when the app starts, so you can change their values without rebuilding.',
    option: (value) => (value === 'build-time' ? 'At build time' : 'When it starts'),
    consequence: (value) =>
      value === 'build-time'
        ? 'Use this for values the browser reads, such as NEXT_PUBLIC_ and VITE_ variables.'
        : 'Use this for values only your server reads.'
  },

  'cross-service-target-unknown': {
    label: (parameters) => text(parameters, 'environmentVariableName', 'Address'),
    summary: (parameters, chosen) =>
      `Pointing ${text(parameters, 'environmentVariableName', 'this address')} at ${chosen}`,
    detail: () => 'The real address does not exist until it is deployed, so we fill it in for you at that point.',
    option: (value) => value
  },

  'migration-timing-unknown': {
    label: () => 'Database migrations',
    summary: (_parameters, chosen) =>
      chosen === 'deploy-hook'
        ? 'Running your database migrations on every deploy'
        : chosen === 'service-startup'
          ? 'Leaving migrations to run when your app starts'
          : 'Leaving migrations for you to run',
    detail: () =>
      'Your project has database migrations that create or update tables. Choose whether Stacktape runs them on deploy or you run them yourself.',
    option: (value) =>
      value === 'deploy-hook'
        ? 'With each deploy'
        : value === 'service-startup'
          ? 'When the app starts'
          : 'Run manually',
    consequence: (value) =>
      value === 'deploy-hook'
        ? "Stacktape runs your migration command as part of a deploy. You don't have to."
        : undefined
  },

  'service-deployment-intent': {
    label: (parameters) => `Deploy ${text(parameters, 'serviceName', 'this service')}`,
    summary: (parameters, chosen) =>
      chosen === 'deploy'
        ? `Deploying ${text(parameters, 'serviceName', 'this')}`
        : `Leaving ${text(parameters, 'serviceName', 'this')} out`,
    detail: () =>
      "This folder can run, or it may be a local tool or example. Leaving it out won't create an AWS resource or delete code.",
    option: (value) => (value === 'deploy' ? 'Deploy it' : 'Leave it out')
  },

  'unconfirmed-claim': {
    label: (parameters) => `Uses ${text(parameters, 'claimedValue', 'a detected resource')}`,
    summary: (parameters) => `Including ${text(parameters, 'claimedValue', 'this')}`,
    detail: (parameters) =>
      `The coding agent thinks your project uses ${text(parameters, 'claimedValue', 'this')}, but no line of code confirms it. Keeping it adds an AWS resource you may not need. Removing it can break your app if it actually needs ${text(parameters, 'claimedValue', 'it')}.`,
    option: (value) => (value === 'accept' ? 'Yes, include it' : 'No, leave it out'),
    consequence: (value) => (value === 'accept' ? undefined : "Stacktape won't create a resource for it.")
  },

  'conflicting-observation': {
    label: (parameters) => text(parameters, 'field', 'Setting'),
    summary: (parameters, chosen) =>
      `Using ${chosen === 'probe' ? text(parameters, 'probeValue', 'the scanned value') : text(parameters, 'agentValue', 'the reviewed value')} for ${text(parameters, 'field', 'one setting')}`,
    detail: (parameters) =>
      `Your project files and the coding agent disagreed on ${text(parameters, 'field', 'this')}. The wizard used the value from your files.`,
    option: (value, parameters) =>
      value === 'probe'
        ? text(parameters, 'probeValue', 'the scanned value')
        : text(parameters, 'agentValue', 'the reviewed value'),
    consequence: (value) =>
      value === 'probe'
        ? 'The wizard read this directly from your project files.'
        : 'The coding agent inferred this from your code.'
  },

  [STAGE_SLEEP_DECISION]: {
    label: () => 'Sleep when unused',
    summary: (_parameters, chosen) =>
      chosen === 'on' ? 'Stopping the stage while nobody uses it' : 'Keeping the stage awake all month',
    detail: (parameters) => {
      const databases = typeof parameters.databases === 'number' ? parameters.databases : 0;
      const stops = `containers${databases === 0 ? '' : databases === 1 ? ' and database' : ' and databases'}`;
      const minutes = typeof parameters.minutes === 'number' ? parameters.minutes : 30;
      // How long a wake takes, as measured on AWS (the sleeping stages page of the docs).
      const wake = databases === 0 ? '2 minutes' : '5–6 minutes';
      return parameters.hasSeparateSite === true
        ? `On non-production stages, your ${stops} go to sleep after ${minutes} minutes without API requests. The site keeps loading. The next API request starts waking them, and API calls fail for about ${wake} until they're ready. AWS still charges for things like database storage, load balancers, and resources that stay running.`
        : `On non-production stages, your ${stops} go to sleep after ${minutes} minutes without requests. The next request wakes them in about ${wake}. AWS still charges for things like database storage, load balancers, and resources that stay running.`;
    },
    option: (value) => (value === 'on' ? 'On' : 'Off')
  },

  'stage-intent': {
    label: () => 'Stage',
    summary: () => 'Set up as one stage you can throw away',
    detail: () => 'You can add more stages later; each one is completely separate.',
    option: (value) => (value === 'trial' ? 'Just trying it out' : 'This is production')
  }
};
