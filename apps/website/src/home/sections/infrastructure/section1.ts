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
    name: 'database',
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
  label: 'Proposed by the setup wizard',
  project: 'acme-shop',
  /** The sum of the monthly prices above, at AWS list prices in this region. */
  monthly: RESOURCES.reduce((sum, { monthly }) => sum + monthly, 0),
  region: 'us-east-1'
};

/** The names as the config spells them, in the order of the diagram: the request's way through the stack. */
export const NAMED = ['web', 'api', 'worker', 'database', 'cache', 'jobQueue'] as const;

/**
 * What the generated template holds beyond the six named resources, largest group first. The counts are entries of the
 * template, by CloudFormation type; `holds` names the ones a reader recognises.
 */
export const ADDED = [
  { name: 'Network', count: 22, holds: 'VPC, 3 subnets in 3 zones, route tables, 5 security groups' },
  { name: 'Routing and certificates', count: 17, holds: 'HTTPS gateway, CDN, certificates, DNS' },
  { name: 'Logs and alarms', count: 12, holds: '6 log groups, alarms, event rules' },
  { name: 'Permissions', count: 11, holds: '6 IAM roles, bucket policy, CDN access identity' },
  { name: 'Deployment and scaling', count: 9, holds: 'Clusters, task definitions, scaling policies' },
  { name: 'Other', count: 5, holds: 'Parameter groups, helper function' }
] as const;

export const ADDED_TOTAL = ADDED.reduce((sum, { count }) => sum + count, 0);

/** The same sample as text: lines of YAML config, and lines of the CloudFormation template it becomes. */
export const LINES = { config: 98, template: 4048 };

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count: number) => NUMBER_WORDS[count] ?? String(count);

export const HEAVY_LIFTING = {
  title: 'The heavy lifting is done',
  line: `You name ${inWords(NAMED.length)} resources. Stacktape creates the other ${ADDED_TOTAL}.`,
  named: 'You name',
  added: 'Stacktape creates'
};

/**
 * What is true today of the stack the wizard proposes. Each fact is a label stuck on the part of the small stack it is
 * about, and the rest of the sentence beside it. `on` is that part: the gateway, the two services or the two stores.
 */
export const SAFEGUARDS = {
  title: 'Set up the way a senior AWS engineer would',
  facts: [
    { on: 'gateway', label: 'The only way in', rest: 'The containers accept traffic only from the HTTPS gateway.' },
    { on: 'services', label: 'Own IAM role', rest: 'One per service, limited to what it connects to.' },
    { on: 'services', label: 'Rolling deploys', rest: 'No drop in capacity. Rollback on failure.' },
    { on: 'stores', label: 'No public IP', rest: 'The database is reachable only inside your VPC.' },
    { on: 'stores', label: 'Encrypted', rest: 'Postgres and Redis. Passwords live in AWS Secrets Manager.' }
  ]
} as const;

/**
 * Two snippets in the TypeScript config form. The first sets one engine parameter on the parameter group Stacktape
 * generates for `database` (its logical ID in the measured template is `DatabaseDbParameterGroup`); the dotted path
 * keeps the parameters Stacktape set. The second adds a resource Stacktape has no type for.
 */
export const EXTEND = {
  title: 'Override or extend anything',
  line: 'Everything Stacktape creates is plain CloudFormation. Change any property, or add resources of your own.',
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
