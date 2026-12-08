/**
 * Every word and number of the home page's ownership section, "Your AWS account, no lock-in".
 *
 * The sample is the production stage of acme-shop. What each picture says comes from the documentation page
 * "Use the CLI Without an Account" (`apps/docs/content/getting-started/open-source-cli.mdx`) and from the pricing page.
 */

export const HEADLINE = { plain: 'Your AWS account,', taped: 'no lock-in' };

export const OPENER = {
  frame: "Your uptime shouldn't depend on ours.",
  claim: 'Everything runs in your AWS account and keeps running without Stacktape.'
};

const PROJECT = 'acme-shop';
const STAGE = 'production';

/**
 * The lead: the Console disconnected, the stack still serving, and the CLI still deploying with the AWS credentials on
 * the machine. `lost` is what goes away with the Console, in the documentation's words. The domain is the team's own:
 * a default `*.stacktape-app.com` domain needs the Console.
 */
export const RUNS = {
  title: 'Keeps running without us',
  line: 'Plain CloudFormation in your AWS account. Disconnect the Console and keep deploying with the MIT-licensed CLI.',
  console: {
    name: 'Stacktape Console',
    state: 'Disconnected',
    lostLabel: 'What you lose',
    lost: ['Git deployments', 'Error tracking', 'Guardrails']
  },
  account: {
    name: 'Your AWS account',
    state: 'Still serving',
    stack: `${PROJECT}-${STAGE}`,
    stackKind: 'CloudFormation stack',
    parts: [
      { type: 'http-api-gateway', title: 'shop.acme.com', note: 'Your domain' },
      { type: 'web-service', title: 'api', note: 'ECS Fargate' },
      { type: 'relational-database', title: 'mainDb', note: 'RDS Postgres' },
      { type: 'redis', title: 'cache', note: 'ElastiCache' }
    ]
  },
  cli: {
    name: 'Stacktape CLI',
    license: 'MIT',
    note: 'No account. Your AWS keys.',
    commands: [`stacktape deploy --stage ${STAGE}`, `stacktape rollback --stage ${STAGE}`]
  }
} as const;

/**
 * One month as two invoices. The Flexible rate is the pricing page's first band (`FLEXIBLE_BANDS` in
 * `src/pages/pricing.astro`, a copy of `FEE_BANDS` in `packages/console-api/src/billing.ts`): 29% of managed AWS spend
 * up to $1,000 a month. The Free plan covers managed spend up to $200 a month. AWS credits pay AWS charges only.
 */
const MANAGED_SPEND = 1_000;
const FLEXIBLE_RATE = 29;
const FREE_LIMIT = 200;
const dollars = (amount: number) => `$${amount.toLocaleString('en-US')}`;

export const BILL = {
  title: 'AWS bills you, credits apply',
  line: 'AWS bills you directly, so startup credits apply. Seats are always unlimited.',
  month: 'November',
  invoices: [
    {
      from: 'AWS',
      total: dollars(MANAGED_SPEND),
      rows: [
        { what: 'Your AWS usage', amount: dollars(MANAGED_SPEND), mark: null },
        { what: 'Eligible AWS charges', amount: null, mark: 'Credits apply' }
      ]
    },
    {
      from: 'Stacktape',
      total: dollars((MANAGED_SPEND * FLEXIBLE_RATE) / 100),
      rows: [
        {
          what: `Flexible, ${FLEXIBLE_RATE}% of ${dollars(MANAGED_SPEND)}`,
          amount: dollars((MANAGED_SPEND * FLEXIBLE_RATE) / 100),
          mark: null
        },
        { what: 'Seats, unlimited', amount: '$0', mark: null },
        { what: 'AWS that Stacktape does not manage', amount: '$0', mark: null }
      ]
    }
  ],
  free: { name: 'Free plan', amount: '$0', rest: `while managed AWS spend is up to ${dollars(FREE_LIMIT)} a month.` }
} as const;

/**
 * The same stack through three commands, as three numbered steps. `stacktape connect` never redeploys, renames or
 * replaces anything, and after `stacktape logout` nothing that was deployed changes. `key` marks the step the point is
 * about.
 */
export const PATH = {
  title: 'Add Console with zero redeploy',
  line: 'Start with the CLI alone, connect the Console later, and log out anytime.',
  stops: [
    { command: 'stacktape deploy', fact: 'No account', key: false },
    { command: 'stacktape connect', fact: 'Nothing redeployed or renamed', key: true },
    { command: 'stacktape logout', fact: 'Workloads untouched', key: false }
  ]
} as const;
