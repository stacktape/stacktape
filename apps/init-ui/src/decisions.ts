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
  const raw = text(parameters, 'provider', 'another provider');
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
  'stage-intent'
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
          ? `Your project declares this ${dependencyName(parameters)}, but files alone can’t show if it’s already deployed or holds data. We left it alone so your first deploy doesn’t create an empty replacement by accident.`
          : `Your app already has its address, so we left that ${dependencyName(parameters)} alone. Nothing is created and nothing changes.`
        : `This is a separate, empty ${dependencyName(parameters)}. Anything already running on ${providerName(parameters)} is untouched; move data or traffic across only if you need it.`,
    option: (value, parameters) =>
      value === 'point-at-existing'
        ? text(parameters, 'basis') === 'deployment-manifest'
          ? `Use the ${dependencyName(parameters)} already declared on ${providerName(parameters)}`
          : `Keep using ${providerName(parameters)}`
        : 'Create a new one on AWS',
    consequence: (value, parameters) =>
      value === 'point-at-existing'
        ? 'Nothing new is created.'
        : `A separate, empty ${dependencyName(parameters)} is created on AWS.`
  },

  'sqlite-persistence': {
    label: () => 'Keep SQLite data across deploys',
    summary: (_parameters, chosen) =>
      chosen === 'accept-ephemeral'
        ? 'Starting your SQLite file empty on every deploy'
        : 'Keeping your SQLite file on a disk that survives deploys',
    detail: (parameters, chosen) =>
      chosen === 'accept-ephemeral'
        ? `The file lives at ${text(parameters, 'filePath', 'its usual path')} on the app's own disk, which is replaced on every deploy and restart.`
        : `Your app is replaced on every deploy, so its SQLite file goes on an attached disk at ${text(parameters, 'filePath', '/data')}, and the app runs as one copy. Switching to PostgreSQL would need code changes.`,
    option: (value) => (value === 'persistent-volume' ? 'Yes' : 'No, it’s only a cache'),
    consequence: (value) =>
      value === 'persistent-volume'
        ? 'Works without code changes. One copy of your app, a few cents a month for the disk.'
        : 'Nothing is created. The file is empty after every deploy.'
  },

  'local-filesystem-writes': {
    label: () => 'Uploaded files',
    summary: () => 'Putting uploaded files in storage instead of on disk',
    detail: (parameters) =>
      `${text(parameters, 'serviceName', 'Your app')} writes files to its local disk. On AWS, each deploy replaces the app and erases those files, so they go to a storage bucket instead.`,
    option: (value) =>
      value === 'object-storage'
        ? 'Store them in a bucket'
        : value === 'persistent-volume'
          ? 'Keep writing to a disk that survives deploys'
          : 'They are temporary, losing them is fine',
    consequence: (value) =>
      value === 'object-storage'
        ? 'Scales to any size; billed by usage.'
        : value === 'persistent-volume'
          ? 'No code changes, but only one copy of your app can run.'
          : 'Nothing is created.'
  },

  'database-engine-ambiguous': {
    label: () => 'Database',
    summary: (_parameters, chosen) => `Using ${ENGINE_LABELS[chosen] ?? chosen}`,
    detail: (parameters) =>
      `Your code reads ${text(parameters, 'environmentVariableName', 'a database URL')} without naming the database engine, so we picked the most common default.`,
    option: (value) => ENGINE_LABELS[value] ?? value
  },

  'command-unknown': {
    label: () => 'Start command',
    summary: (parameters, chosen) =>
      `Starting ${text(parameters, 'serviceName', 'your app')} with ${text({ chosen }, 'chosen', chosen)}`,
    detail: () => 'This is the command that runs your app. If you start it differently, change it here.',
    option: (value) => value
  },

  'dockerfile-ownership': {
    label: (parameters) => `Build ${text(parameters, 'serviceName', 'the app')}`,
    summary: (parameters, chosen) =>
      chosen === 'stacktape-packaging'
        ? `Packaging ${text(parameters, 'serviceName', 'your app')} with Stacktape instead of the Dockerfile`
        : `Using your Dockerfile for ${text(parameters, 'serviceName', 'your app')}`,
    detail: () =>
      'Your Dockerfile looks standard, so Stacktape’s built-in packaging is selected by default. Your Dockerfile stays untouched in the repo, and you can switch back anytime.',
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
        ? 'It looks like a scheduled job, but nothing in the code says how often. It deploys without a schedule and does not run on its own until you set one, so a guess never runs it against real data.'
        : 'It runs on this schedule after the first deploy.',
    option: (value) => (value === 'none' ? 'No schedule yet' : value)
  },

  'environment-variable-timing': {
    label: (parameters) => `${text(parameters, 'environmentVariableName', 'Setting')} is read`,
    summary: (parameters, chosen) =>
      chosen === 'build-time'
        ? `Baking ${text(parameters, 'environmentVariableName', 'a value')} in when your app is built`
        : `Giving ${text(parameters, 'environmentVariableName', 'a value')} to your app when it starts`,
    detail: (_parameters, chosen) =>
      chosen === 'build-time'
        ? 'Anything a browser can see has to be built into the code. Supplied later, it would just be empty.'
        : 'Server-side values are read when the app starts, which means you can change one without rebuilding.',
    option: (value) => (value === 'build-time' ? 'When the app is built' : 'When the app starts'),
    consequence: (value) =>
      value === 'build-time'
        ? 'For anything the browser reads, such as NEXT_PUBLIC_ and VITE_ variables.'
        : 'For anything only your server reads.'
  },

  'cross-service-target-unknown': {
    label: (parameters) => text(parameters, 'environmentVariableName', 'Address'),
    summary: (parameters, chosen) =>
      `Pointing ${text(parameters, 'environmentVariableName', 'this address')} at ${chosen}`,
    detail: () => 'The real address does not exist until it is deployed, so we fill it in for you at that point.',
    option: (value) => value
  },

  'migration-timing-unknown': {
    label: () => 'Migrations',
    summary: (_parameters, chosen) =>
      chosen === 'deploy-hook'
        ? 'Running your database migrations on every deploy'
        : chosen === 'service-startup'
          ? 'Leaving migrations to run when your app starts'
          : 'Leaving migrations for you to run',
    detail: () => 'Your project has migrations. They have to run against the database before your app serves traffic.',
    option: (value) =>
      value === 'deploy-hook'
        ? 'As part of each deploy'
        : value === 'service-startup'
          ? 'When the app starts (it already does this)'
          : "I'll run them myself",
    consequence: (value) => (value === 'deploy-hook' ? 'Nothing for you to remember.' : undefined)
  },

  'service-deployment-intent': {
    label: (parameters) => `Deploy ${text(parameters, 'serviceName', 'this service')}`,
    summary: (parameters, chosen) =>
      chosen === 'deploy'
        ? `Deploying ${text(parameters, 'serviceName', 'this')}`
        : `Leaving ${text(parameters, 'serviceName', 'this')} out`,
    detail: () => 'This service can run, but it wasn’t clear whether you want to deploy it.',
    option: (value) => (value === 'deploy' ? 'Deploy it' : 'Leave it out')
  },

  'unconfirmed-claim': {
    label: (parameters) => `Uses ${text(parameters, 'claimedValue', 'a detected resource')}`,
    summary: (parameters) => `Including ${text(parameters, 'claimedValue', 'this')}`,
    detail: (parameters) =>
      `We are fairly sure your project uses ${text(parameters, 'claimedValue', 'this')}, but could not point at a line that proves it. Leaving it in costs a little if we are wrong; taking it out breaks your app if we are right.`,
    option: (value) => (value === 'accept' ? 'Yes, include it' : "No, I don't use that"),
    consequence: (value) => (value === 'accept' ? undefined : 'Nothing is created for it.')
  },

  'conflicting-observation': {
    label: (parameters) => text(parameters, 'field', 'Setting'),
    summary: (parameters, chosen) =>
      `Using ${chosen === 'probe' ? text(parameters, 'probeValue', 'the scanned value') : text(parameters, 'agentValue', 'the reviewed value')} for ${text(parameters, 'field', 'one setting')}`,
    detail: (parameters) =>
      `Analysis found conflicting values for ${text(parameters, 'field', 'this')}. We used what your files declare directly.`,
    option: (value, parameters) =>
      value === 'probe'
        ? text(parameters, 'probeValue', 'the scanned value')
        : text(parameters, 'agentValue', 'the reviewed value'),
    consequence: (value) =>
      value === 'probe' ? 'Read straight out of your files.' : 'Concluded from reading the surrounding code.'
  },

  'stage-intent': {
    label: () => 'Stage',
    summary: () => 'Set up as one stage you can throw away',
    detail: () => 'You can add more stages later; each one is completely separate.',
    option: (value) => (value === 'trial' ? 'Just trying it out' : 'This is production')
  }
};
