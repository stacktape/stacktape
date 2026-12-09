/**
 * Every word and number of the home page's first section, "Optimal AWS infrastructure".
 *
 * The sample is acme-shop, the stack `stacktape init` proposes in the main picture (`diagram.css`
 * documents the config and how each price is computed). The resource counts are measured on the CloudFormation template
 * the CLI generates for exactly that config (public repository at f44eec092, a new `acme-shop-prod` stack in us-east-1,
 * connected to the Console): 82 entries under `Resources`, one for each of the six named resources and 76 more. Replace
 * the numbers here when the sample or the CLI changes; the pictures and the sentences are computed from them.
 */

export const HEADLINE = { taped: 'Optimal', plain: 'AWS infrastructure' };

export const OPENER = {
  frame: 'AWS has more than 200 services. Your app needs a handful.',
  claim: 'Stacktape reads your code and designs your infrastructure like a senior DevOps team would.'
};

/** The section's points in the order of the rail's cards, each with the short name the index shows for it. */
export const POINTS = [
  { id: 'p1', name: 'Setup wizard' },
  { id: 'p2', name: 'Heavy lifting' },
  { id: 'p3', name: 'Override' },
  { id: 'a2', name: 'Import' },
  { id: 'a3', name: 'Docker check' },
  { id: 'a4', name: 'Durable workflows' }
] as const;

/**
 * The six resources of the sample, in the order of the cost list: what each is, the AWS service behind it, what it costs and
 * where it was found.
 */
export const RESOURCES = [
  {
    name: 'api',
    type: 'web-service',
    title: 'API service',
    aws: 'ECS Fargate',
    monthly: 78,
    usage: true,
    why: 'Fastify server',
    where: 'api/src/server.ts:9'
  },
  {
    name: 'mainDb',
    type: 'relational-database',
    title: 'Postgres database',
    aws: 'Amazon RDS',
    monthly: 55,
    usage: false,
    why: 'Postgres driver',
    where: 'api/package.json:21'
  },
  {
    name: 'worker',
    type: 'worker-service',
    title: 'Worker service',
    aws: 'ECS Fargate',
    monthly: 43,
    usage: false,
    why: 'Queue consumer',
    where: 'worker/src/index.ts:6'
  },
  {
    name: 'cache',
    type: 'redis',
    title: 'Redis cache',
    aws: 'ElastiCache',
    monthly: 18,
    usage: false,
    why: 'Redis client',
    where: 'api/package.json:24'
  },
  {
    name: 'web',
    type: 'hosting-bucket',
    title: 'Website',
    aws: 'S3 and CloudFront',
    monthly: 0,
    usage: true,
    why: 'Vite app',
    where: 'web/package.json:7'
  },
  {
    name: 'jobQueue',
    type: 'sqs-queue',
    title: 'SQS queue',
    aws: 'Amazon SQS',
    monthly: 0,
    usage: true,
    why: 'SQS client',
    where: 'api/package.json:12'
  }
] as const;

export const PROPOSAL = {
  title: 'Proposed by the setup wizard',
  /** Backticks mark code. */
  line: 'Run `stacktape init` locally to see your AWS stack, monthly cost, and why each part is there.',
  project: 'acme-shop',
  /** The sum of the monthly prices above, at AWS list prices in this region. */
  monthly: RESOURCES.reduce((sum, { monthly }) => sum + monthly, 0),
  region: 'us-east-1'
};

/**
 * What the generated template holds beyond the six named resources: five decisions a team would otherwise make and
 * build itself, each with the number of template entries behind it, and the entries that belong to none of them. Every
 * decision is true of the stack the wizard proposes for production (`acme-shop-prod`), not of a bare CLI config.
 */
export const SET_UP = [
  { decision: 'VPC across 3 availability zones', count: 22 },
  { decision: 'HTTPS gateway and CDN in front', count: 17 },
  { decision: 'Own IAM role per service', count: 11 },
  { decision: 'Rolling deploys and autoscaling', count: 9 },
  { decision: 'Logs and alarms from day one', count: 12 }
] as const;

export const SET_UP_REST = { what: 'Config and helper resources', count: 5 };

export const SET_UP_TOTAL = SET_UP.reduce((sum, { count }) => sum + count, SET_UP_REST.count);

export const HEAVY_LIFTING = {
  title: 'The AWS heavy lifting, done right',
  line: `You name ${RESOURCES.length} app resources, and Stacktape wires ${SET_UP_TOTAL} more like a senior AWS engineer.`,
  named: { count: RESOURCES.length, what: 'you name' },
  setUp: { count: SET_UP_TOTAL, what: 'set up for you' }
};

/**
 * Two edits in the TypeScript config, and where each lands in the template Stacktape generates.
 *
 * The first sets one engine parameter on the parameter group Stacktape generates for a database named `database`, as
 * this sample's database was called before it was renamed `mainDb`: its logical ID in the measured template is
 * `DatabaseDbParameterGroup`, and the dotted path keeps the parameters Stacktape set. The second adds a resource
 * Stacktape has no type for. `hot` is the line of each edit that carries the change.
 *
 * `resources` is a part of the measured template's resource list, with the two entries the edits touch: `~` marks the
 * one that changed and `+` the one that was added, as a version control status would.
 */
export const EXTEND = {
  title: 'Override or extend anything',
  line: 'Everything Stacktape creates is plain CloudFormation. Change any property, or add resources of your own.',
  file: 'stacktape.ts',
  edits: [
    {
      code: ['overrides: {', '  DatabaseDbParameterGroup: {', "    'Parameters.max_connections': '200'"],
      hot: 2
    },
    {
      code: ['cloudformationResources: {', '  ordersTopic: {', "    Type: 'AWS::SNS::Topic',"],
      hot: 1
    }
  ],
  template: 'CloudFormation template',
  resources: [
    { id: 'DatabaseDbParameterGroup', type: 'AWS::RDS::DBParameterGroup', mark: '~' },
    { id: 'ordersTopic', type: 'AWS::SNS::Topic', mark: '+' },
    { id: 'DatabaseDbInstance', type: 'AWS::RDS::DBInstance', mark: '' },
    { id: 'DatabaseSecurityGroup', type: 'AWS::EC2::SecurityGroup', mark: '' }
  ]
} as const;

/**
 * The sample as a `render.yaml`, entry by entry, and the resource of the sample the wizard proposes for each. The
 * wizard reads the file; it does not connect to Render, Fly.io or a running Compose project, and moves no data.
 */
export const IMPORT = {
  title: 'Import Render, Fly, or Compose',
  /** Backticks mark code. */
  line: 'Point `stacktape init` at `render.yaml`, `fly.toml` or `docker-compose.yml` and get the AWS equivalent.',
  files: ['render.yaml', 'fly.toml', 'docker-compose.yml'],
  groups: [
    {
      key: 'services',
      entries: [
        { lines: ['type: web', 'name: api'], resource: 'api' },
        { lines: ['type: worker', 'name: worker'], resource: 'worker' },
        { lines: ['type: keyvalue', 'name: cache'], resource: 'cache' }
      ]
    },
    { key: 'databases', entries: [{ lines: ['name: mainDb', 'plan: basic-1gb'], resource: 'mainDb' }] }
  ]
} as const;

/**
 * The wizard's optional check "Try it on this machine first": after one click it builds and starts each service in
 * Docker, and a start that fails holds the deploy. Here `api` passes both steps and `worker` builds but does not start.
 */
export const DOCKER_CHECK = {
  title: 'Verified in Docker before touching AWS',
  line: 'One click in the wizard builds and starts your services in Docker. A failed start holds the deploy.',
  name: 'Try it on this machine first',
  steps: ['Build', 'Start'],
  services: [
    { name: 'api', passed: 2, result: 'Passed', error: '' },
    { name: 'worker', passed: 1, result: 'Failed', error: "Cannot find module './dist/index.js'" }
  ],
  deploy: 'Deploy to AWS',
  held: 'Held until worker starts'
} as const;

/**
 * One run of a durable workflow that follows up on an order: two steps that finished, a wait in progress, and a step
 * that has not started. Waiting costs nothing, which is the card's one teal thing.
 */
export const WORKFLOW = {
  title: 'Durable workflows, zero idle compute',
  line: 'Run multi-step jobs, 366-day waits, and human approvals in TypeScript on AWS Lambda durable functions.',
  name: 'orderFollowUp',
  run: 'Run for order 1042',
  steps: [
    { name: 'charge-card', state: 'done', note: '0.8 s' },
    { name: 'send-receipt', state: 'done', note: '0.3 s' },
    { name: 'wait 3 days', state: 'waiting', note: '$0 while it waits' },
    { name: 'ask-for-review', state: 'next', note: 'Not started' }
  ]
} as const;
