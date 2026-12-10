/**
 * Every word and sample value of the home page's section "Local dev that mirrors AWS".
 *
 * The sample is `stacktape dev --stage dev` for acme/shop in us-east-1. Next to the page's sample resources (`web`,
 * `api`, `worker`, `mainDb`, `cache`, `jobQueue`) it has a bucket and a Lambda function, because those are the parts
 * dev mode leaves in AWS. What runs where, the dev box, its prices, the public URL and `--remote-resources` follow
 * `apps/docs/content/local-development/dev-mode-overview.mdx`; the database reset follows
 * `apps/docs/content/using-with-ai/mcp-server-setup.mdx`; the tunnel follows `apps/docs/content/cli/bastion-tunnel.mdx`
 * and prints what `apps/cli/src/commands/bastion-tunnel/index.ts` prints. Nothing here is a measurement of ours except
 * what those pages state.
 */

export const HEADLINE = { before: 'Local dev that', taped: 'mirrors AWS' };

export const OPENER = {
  frame: 'Deploying to AWS just to test one edit slows you and your coding agent down.',
  claim: 'Run your services and databases locally, wired to real AWS, for pennies.'
};

const REGION = 'us-east-1';

/**
 * The lead: the stack as `stacktape dev` splits it. A part has its name in the config, its Stacktape resource type (for
 * the icon) and how dev mode runs it.
 */
export const SPLIT = {
  title: 'Same config, laptop to AWS',
  line: '`stacktape dev` uses your production config. Containers, frontends and databases run locally. The rest is in AWS.',
  command: 'stacktape dev --stage dev',
  local: [
    { name: 'web', type: 'hosting-bucket', runs: 'Vite dev server' },
    { name: 'api', type: 'web-service', runs: 'Docker container' },
    { name: 'worker', type: 'worker-service', runs: 'Docker container' },
    { name: 'mainDb', type: 'relational-database', runs: 'Postgres in Docker' },
    { name: 'cache', type: 'redis', runs: 'Redis in Docker' }
  ],
  aws: {
    name: 'Your AWS account',
    region: REGION,
    parts: [
      { name: 'jobQueue', type: 'sqs-queue', runs: 'SQS queue' },
      { name: 'uploads', type: 'bucket', runs: 'S3 bucket' },
      { name: 'reports', type: 'function', runs: 'Lambda function' }
    ]
  }
} as const;

/**
 * Watch mode after one file is saved, then a reset of the local database. No timing of a rebuild is published, so the
 * picture shows none. The tables are in the order a database lists them.
 */
export const REBUILD = {
  title: 'Rebuild locally, reset in milliseconds',
  line: 'Watch mode rebuilds only the service you edited. A database reset takes milliseconds and keeps your migrations.',
  watch: {
    command: 'stacktape dev --watch',
    saved: 'orders.ts saved',
    services: [
      { name: 'web', state: 'Running', rebuilt: false },
      { name: 'api', state: 'Rebuilt', rebuilt: true },
      { name: 'worker', state: 'Running', rebuilt: false }
    ]
  },
  /** `mainDb` before and after a reset: every row goes, the tables and the migration history stay. */
  reset: {
    database: 'mainDb',
    label: 'reset',
    took: 'in milliseconds',
    kept: 'Kept',
    tables: [
      { name: '_prisma_migrations', rows: 14, kept: true },
      { name: 'customers', rows: 311, kept: false },
      { name: 'orders', rows: 1204, kept: false }
    ]
  }
} as const;

/** The dev box's two states with the docs' own prices, and what runs on the laptops instead of in AWS. */
export const DEV_BOX = {
  title: 'About a cent an hour',
  line: 'Local containers and databases cost $0 on AWS. The shared dev box stops itself after 30 idle minutes.',
  name: 'dev box',
  shared: 'Shared by the team',
  running: { state: 'Running', about: 'about', price: '$0.01', per: 'an hour' },
  idle: { label: 'Idle', minutes: 30, unit: 'min' },
  stopped: { state: 'Stopped', about: 'about', price: '$0.75', per: 'a month' },
  local: { where: 'On your laptop', parts: ['api', 'worker', 'mainDb', 'cache'], price: '$0', per: 'on AWS' }
} as const;

/** A webhook reaches the local `api` through one address. The address is a Lambda function URL in the dev stack. */
export const PUBLIC_URL = {
  title: 'Fixed HTTPS URLs for webhooks',
  line: '`--public` gives a local service a fixed HTTPS URL, so webhooks and deployed Lambdas reach `localhost`.',
  sender: 'Stripe',
  what: 'Webhook',
  fixed: 'Never changes',
  url: { scheme: 'https://', host: `k3vq…2mfa.lambda-url.${REGION}.on.aws` },
  target: { name: 'api', address: 'localhost:3000' },
  request: { line: 'POST /webhooks/stripe', status: '200' }
} as const;

/**
 * The two databases of the sample and where each runs in a session started with the flag. A database named in
 * `--remote-resources` is the deployed one of the dev stack, not another stage's.
 */
export const REMOTE = {
  title: 'Mix local and cloud databases',
  line: 'Databases run in Docker by default. Pass `--remote-resources` to use the deployed one in AWS instead.',
  command: 'stacktape dev',
  flag: '--remote-resources mainDb',
  places: ['In Docker', 'In AWS'],
  databases: [
    { name: 'mainDb', engine: 'Postgres', remote: true },
    { name: 'cache', engine: 'Redis', remote: false }
  ]
} as const;

/**
 * A tunnel to the private production database, and a database client that connects through it. The second line of the
 * terminal is the mapping the command prints.
 */
export const TUNNEL = {
  title: 'Tunnel into private databases',
  line: '`stacktape bastion tunnel` forwards a private database or Redis to `127.0.0.1` over SSM, without SSH keys.',
  command: 'stacktape bastion tunnel mainDb',
  resource: 'mainDb',
  local: { host: '127.0.0.1', port: '5433' },
  client: {
    name: 'New connection',
    connected: 'Connected',
    fields: [
      { label: 'Database', value: 'shop' },
      { label: 'User', value: 'shop_app' }
    ]
  }
} as const;
