/**
 * Every word and number of the home page's first section, "Optimal AWS infrastructure".
 *
 * The sample is acme-shop, the stack `stacktape init` proposes in the main picture (`structures/b/ui/Designs.astro`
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

/** The six resources of the sample, in the order of the cost list: what each is, what it costs and where it was found. */
export const RESOURCES = [
  {
    name: 'api',
    type: 'web-service',
    title: 'API service',
    monthly: 78,
    usage: true,
    why: 'Fastify server',
    where: 'api/src/server.ts:9'
  },
  {
    name: 'mainDb',
    type: 'relational-database',
    title: 'Postgres database',
    monthly: 55,
    usage: false,
    why: 'Postgres driver',
    where: 'api/package.json:21'
  },
  {
    name: 'worker',
    type: 'worker-service',
    title: 'Worker service',
    monthly: 43,
    usage: false,
    why: 'Queue consumer',
    where: 'worker/src/index.ts:6'
  },
  {
    name: 'cache',
    type: 'redis',
    title: 'Redis cache',
    monthly: 18,
    usage: false,
    why: 'Redis client',
    where: 'api/package.json:24'
  },
  {
    name: 'web',
    type: 'hosting-bucket',
    title: 'Website',
    monthly: 0,
    usage: true,
    why: 'Vite app',
    where: 'web/package.json:7'
  },
  {
    name: 'jobQueue',
    type: 'sqs-queue',
    title: 'SQS queue',
    monthly: 0,
    usage: true,
    why: 'SQS client',
    where: 'api/package.json:12'
  }
] as const;

export const PROPOSAL = {
  title: 'Proposed by the setup wizard',
  /** Backticks mark code. */
  line: 'Run `stacktape init` locally to see your proposed AWS stack, monthly cost, and matching code.',
  project: 'acme-shop',
  /** The sum of the monthly prices above, at AWS list prices in this region. */
  monthly: RESOURCES.reduce((sum, { monthly }) => sum + monthly, 0),
  region: 'us-east-1'
};

/**
 * The six resources as the config names them, in the order of the diagram: the request's way through the stack. This is
 * all the reader writes.
 */
export const NAMED = [
  { name: 'web', what: 'Static site' },
  { name: 'api', what: 'Web service, 2–4 tasks' },
  { name: 'worker', what: 'Worker service, 2 tasks' },
  { name: 'mainDb', what: 'Postgres 16' },
  { name: 'cache', what: 'Redis' },
  { name: 'jobQueue', what: 'SQS queue' }
] as const;

/**
 * What the generated template holds beyond the six named resources: five decisions a team would otherwise make and
 * build itself, each with the number of template entries behind it, and the entries that belong to none of them. Every
 * decision is true of the stack the wizard proposes for production (`acme-shop-prod`), not of a bare CLI config.
 */
export const SET_UP = [
  { decision: 'VPC across 3 availability zones', plain: 'The database is reachable only from inside it.', count: 22 },
  { decision: 'HTTPS gateway and CDN in front', plain: 'Containers accept traffic only from the gateway.', count: 17 },
  {
    decision: 'Own IAM role per service',
    plain: 'Postgres and Redis encrypted. Passwords in Secrets Manager.',
    count: 11
  },
  {
    decision: 'Rolling deploys and autoscaling',
    plain: 'Failed deploys roll back. Database deletion is blocked.',
    count: 9
  },
  {
    decision: 'Logs and alarms from day one',
    plain: 'Alarms for slow responses and low database storage.',
    count: 12
  }
] as const;

export const SET_UP_REST = { what: 'Parameter groups and helpers', count: 5 };

export const SET_UP_TOTAL = SET_UP.reduce((sum, { count }) => sum + count, SET_UP_REST.count);

/** The same sample as text: lines of YAML config, and lines of the CloudFormation template it becomes. */
export const LINES = { config: 98, template: 4048 };

export const HEAVY_LIFTING = {
  title: 'The AWS heavy lifting, done right',
  line: `You name ${NAMED.length} app resources, and Stacktape wires ${SET_UP_TOTAL} more like a senior AWS engineer.`,
  named: { what: 'resources you write', lines: `${LINES.config} lines of config` },
  setUp: {
    what: 'AWS resources Stacktape sets up for you',
    lines: `${LINES.template.toLocaleString('en-US')} lines of CloudFormation`
  }
};

/**
 * Two snippets in the TypeScript config form, as they stood before this sample's database was renamed `mainDb`. The
 * first sets one engine parameter on the parameter group Stacktape generates for a database named `database` (its
 * logical ID in the measured template is `DatabaseDbParameterGroup`); the dotted path keeps the parameters Stacktape
 * set. The second adds a resource Stacktape has no type for. `file` is the config file both are part of.
 */
export const EXTEND = {
  title: 'Override or extend anything',
  line: 'Everything Stacktape creates is plain CloudFormation. Change any property, or add resources of your own.',
  file: 'stacktape.ts',
  snippets: [
    {
      name: 'overrides',
      does: 'Change any property',
      code: `const database = new RelationalDatabase({
  // ...the config the wizard wrote
  overrides: {
    DatabaseDbParameterGroup: {
      'Parameters.max_connections': '200'
    }
  }
});`,
      marked: [3, 4, 5, 6, 7]
    },
    {
      name: 'cloudformationResources',
      does: 'Add resources of your own',
      code: `export default defineConfig(() => ({
  // ...your six resources
  cloudformationResources: {
    ordersTopic: {
      Type: 'AWS::SNS::Topic',
      Properties: { TopicName: 'orders' }
    }
  }
}));`,
      marked: [3, 4, 5, 6, 7, 8]
    }
  ]
} as const;
