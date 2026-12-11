/**
 * Every word and number of the home page's ownership section, "Your AWS account, no lock-in".
 *
 * The sample is the production stage of acme-shop. What each picture says comes from the documentation page
 * "Use the CLI Without an Account" (`apps/docs/content/getting-started/open-source-cli.mdx`), from the pricing page
 * and from the documentation's "What leaves your AWS account" sections.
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
 * the machine. The domain is the team's own: a default `*.stacktape-app.com` domain needs the Console.
 */
export const RUNS = {
  title: 'Your app keeps running without us',
  line: 'Traffic hits AWS directly, and the open-source CLI keeps deploying your CloudFormation stacks.',
  console: { name: 'Stacktape Console', state: 'Disconnected', was: 'Connected' },
  cli: { name: 'Stacktape CLI', license: 'MIT', note: 'Deploys with AWS credentials' },
  account: {
    name: 'Your AWS account',
    state: 'Still serving',
    stack: `${PROJECT}-${STAGE}`,
    stackKind: 'CloudFormation stack',
    /** The account's uptime as a strip of bars, and how far along the strip the Console was disconnected. */
    uptime: { bars: 30, cutAt: 18, cut: 'Console disconnected' },
    parts: [
      { type: 'http-api-gateway', title: 'shop.acme.com', note: 'Your domain' },
      { type: 'web-service', title: 'api', note: 'ECS Fargate' },
      { type: 'relational-database', title: 'mainDb', note: 'RDS Postgres' },
      { type: 'redis', title: 'cache', note: 'ElastiCache' }
    ]
  }
} as const;

/**
 * One month as two invoices. The Flexible rate is the pricing page's first band (`FLEXIBLE_BANDS` in
 * `src/pages/pricing.astro`, a copy of `FEE_BANDS` in `packages/console-api/src/billing.ts`): 29% of managed AWS spend
 * up to $1,000 a month. AWS credits pay AWS charges only.
 */
const MANAGED_SPEND = 1_000;
const FLEXIBLE_RATE = 29;
const dollars = (amount: number) => `$${amount.toLocaleString('en-US')}`;

export const BILL = {
  title: 'AWS bills you, credits apply',
  line: "Stacktape doesn't resell AWS, and our separate bill never charges per seat.",
  month: 'November',
  to: 'Acme, Inc.',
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
        { what: 'Unlimited seats', amount: '$0', mark: null }
      ]
    }
  ]
} as const;

/**
 * The same stack through three commands in a terminal, each with what it means for the stack as a comment.
 * `stacktape connect` never redeploys, renames or replaces anything, and after `stacktape logout` nothing that was
 * deployed changes. `key` marks the command the point is about.
 */
export const PATH = {
  title: 'Add the Console without redeploying',
  line: '`stacktape connect` brings running stacks into the Console untouched, and you can log out anytime.',
  stops: [
    { command: 'stacktape deploy', fact: 'No Stacktape account', key: false },
    { command: 'stacktape connect', fact: 'Nothing redeployed or renamed', key: true },
    { command: 'stacktape logout', fact: 'Nothing changes in AWS', key: false }
  ]
} as const;

/**
 * A deploy job in GitHub Actions, as its log: the steps of the documentation's workflow. The job gets AWS credentials
 * by assuming an IAM role through GitHub's OIDC provider and then runs the CLI. No Stacktape API key is involved, and
 * the CLI does not call the Stacktape API.
 */
export const PIPELINE = {
  title: 'Deploy from CI with AWS OIDC',
  line: 'Run `npx stacktape deploy` from GitHub Actions or GitLab CI without a Stacktape API key.',
  file: 'deploy.yml',
  trigger: 'push to main',
  steps: [
    { name: 'Checkout', log: null, flags: null },
    { name: 'Configure AWS credentials', log: 'IAM role assumed with OIDC', flags: null },
    { name: 'Deploy', log: 'npx stacktape deploy', flags: `--stage ${STAGE}` }
  ],
  secret: { name: 'STACKTAPE_API_KEY', state: 'Not needed' }
} as const;

/**
 * What stays in the AWS account and what goes to the Console once one is connected, as the documentation states it:
 * infrastructure and application data, logs, secrets and package lists stay; error events, check results and security
 * findings go, with known-shape sensitive data masked first.
 */
export const BOUNDARY = {
  title: 'Your app data stays in AWS',
  line: 'Secrets and full logs stay too, while the Console stores errors, findings, deploy history and costs.',
  stays: { label: 'Stays in your AWS account', items: ['App data', 'Full logs', 'Secrets', 'Build artifacts'] },
  goes: {
    label: 'Goes to the Console',
    items: [
      { name: 'Errors', note: 'Secrets masked' },
      { name: 'Uptime check results', note: null },
      { name: 'Security findings', note: null }
    ]
  }
} as const;
