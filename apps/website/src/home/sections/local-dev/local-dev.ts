/**
 * Every word and sample value of the home page's section "Local dev that mirrors AWS".
 *
 * The sample is `stacktape dev --stage dev` for acme/shop in us-east-1. Next to the page's sample resources (`web`,
 * `api`, `worker`, `mainDb`, `cache`, `jobQueue`) it has a bucket and a Lambda function, because those are the parts
 * dev mode leaves in AWS. What runs where, the dev box, its prices and the public URL follow
 * `apps/docs/content/local-development/dev-mode-overview.mdx`; the database reset follows
 * `apps/docs/content/using-with-ai/mcp-server-setup.mdx`. Nothing here is a measurement of ours except what those pages
 * state.
 */

export const HEADLINE = { before: 'Local dev that', taped: 'mirrors AWS' };

export const OPENER = {
  frame: 'Deploying to AWS just to test one edit slows you and your coding agent down.',
  claim: 'Run your services and databases locally, wired to real AWS, for pennies.'
};

const REGION = 'us-east-1';

/**
 * The lead: the stack as `stacktape dev` splits it. A part has its name in the config, its Stacktape resource type (for
 * the icon) and how dev mode runs it. The picture has two rows, and each row is one direction of the
 * wiring: the local services call the real queue and bucket, and the deployed function reaches the local database
 * through the dev box.
 */
export const SPLIT = {
  title: 'Same config, laptop to AWS',
  line: '`stacktape dev` reads your production config and runs containers, frontends and databases locally, the rest in AWS.',
  laptop: {
    name: 'Your laptop',
    command: 'stacktape dev --stage dev',
    services: [
      { name: 'web', type: 'hosting-bucket', runs: 'Vite dev server' },
      { name: 'api', type: 'web-service', runs: 'Docker container' },
      { name: 'worker', type: 'worker-service', runs: 'Docker container' }
    ],
    stores: [
      { name: 'cache', type: 'redis', runs: 'Redis in Docker' },
      { name: 'mainDb', type: 'relational-database', runs: 'Postgres in Docker' }
    ]
  },
  aws: {
    name: 'Your AWS account',
    stack: 'Dev stack',
    region: REGION,
    called: [
      { name: 'jobQueue', type: 'sqs-queue', runs: 'SQS queue' },
      { name: 'uploads', type: 'bucket', runs: 'S3 bucket' }
    ],
    devBox: { name: 'dev box', type: 'bastion', runs: 'Small EC2 instance' },
    fn: { name: 'reports', type: 'function', runs: 'Lambda function' }
  },
  out: 'Calls the real queue and bucket',
  back: { label: 'Encrypted tunnel', rest: 'The function reads your local database' },
  /** One variable of `mainDb`, and its value in each place. The name is the same; only the value changes. */
  variable: {
    lead: 'Your code reads the same variables in both places',
    name: 'STP_MAIN_DB_CONNECTION_STRING',
    local: { where: 'On your laptop', value: 'postgres://…@localhost:5432/shop' },
    deployed: { where: 'Deployed', value: 'postgres://…@….rds.amazonaws.com:5432/shop' }
  }
} as const;

/**
 * Two loops by their steps. No timing is published for either, so the picture counts steps and shows none. `between`
 * marks the steps that stand between an edit and its test.
 */
export const LOOPS = {
  title: 'Rebuild locally, reset in milliseconds',
  line: 'Watch mode rebuilds only the service you edited. A database reset takes milliseconds and keeps your migrations.',
  again: 'Every edit',
  loops: [
    {
      key: 'deploy',
      label: 'Deploy to test',
      steps: [
        { name: 'Edit', between: false },
        { name: 'Package', between: true },
        { name: 'Upload', between: true },
        { name: 'CloudFormation', between: true },
        { name: 'Test', between: false }
      ]
    },
    {
      key: 'dev',
      label: 'stacktape dev --watch',
      steps: [
        { name: 'Edit', between: false },
        { name: 'Rebuild api', between: true },
        { name: 'Test', between: false }
      ]
    }
  ],
  /** `mainDb` before and after a reset: every row goes, the tables and the migration history stay. */
  reset: {
    label: 'Database reset',
    database: 'mainDb',
    took: 'milliseconds',
    tables: [
      { name: 'orders', rows: 1204, kept: false },
      { name: 'customers', rows: 311, kept: false },
      { name: '_prisma_migrations', rows: 14, kept: true }
    ],
    kept: 'Kept'
  }
} as const;

/**
 * A team of four for a month. The left side has no price: no measured cost of a full dev stack is published, so it
 * shows what runs, and bills, around the clock. The right side's figures are the docs' own.
 */
const DEVELOPERS = 4;
const PER_DEVELOPER = [
  { name: 'api', type: 'web-service' },
  { name: 'worker', type: 'worker-service' },
  { name: 'mainDb', type: 'relational-database' },
  { name: 'cache', type: 'redis' }
] as const;

export const COST = {
  title: 'About a cent an hour',
  line: 'Local containers and databases cost $0 on AWS. The shared dev box stops itself after 30 idle minutes.',
  team: `${DEVELOPERS} developers`,
  developers: DEVELOPERS,
  parts: PER_DEVELOPER,
  inAws: {
    label: 'One AWS dev stack per developer',
    count: DEVELOPERS * PER_DEVELOPER.length,
    what: 'containers and databases',
    state: 'Billed 24 hours a day'
  },
  local: {
    label: 'stacktape dev',
    price: '$0',
    what: 'on AWS for what runs on the laptops',
    devBox: {
      name: 'dev box',
      type: 'bastion',
      price: 'about $0.01',
      per: 'an hour for the shared dev box, while someone works',
      stopped: 'Stopped: about $0.75 a month'
    }
  },
  note: 'AWS still bills what the dev stack uses, such as Lambda invocations.'
} as const;

/** Two senders reach the local `api` through one address. The address is a Lambda function URL in the dev stack. */
export const PUBLIC_URL = {
  title: 'Fixed HTTPS URLs for webhooks',
  line: '`--public` gives a local service a fixed HTTPS URL, so webhooks and deployed Lambdas reach `localhost`.',
  senders: [
    { name: 'Stripe', what: 'Webhook', type: null },
    { name: 'reports', what: 'Deployed Lambda', type: 'function' }
  ],
  url: { scheme: 'https://', host: `k3vq…2mfa.lambda-url.${REGION}.on.aws` },
  fixed: 'Never changes',
  target: { name: 'api', address: 'localhost:3000', where: 'On your laptop' },
  flags: [
    { flag: '--password', does: 'asks visitors for a password' },
    { flag: '--websockets', does: 'adds WebSockets' }
  ]
} as const;
