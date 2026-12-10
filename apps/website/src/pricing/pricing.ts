/**
 * Every word of the pricing page. The facts are the ones billing and its documentation state
 * (packages/console-api/src/billing.ts, apps/docs/content/stacktape-console/billing-and-subscription.mdx); the amounts
 * are computed in `fee.ts`. In a line, what stands between backticks is code.
 */
import { getConsoleUrl, type MarketingPlacement } from '@stacktape/analytics/marketing';
import { billFor, dollars, FREE_LIMIT } from './fee';

const DOCS = 'https://docs.stacktape.com';
const signUp = (placement: MarketingPlacement) => getConsoleUrl({ path: '/sign-up', source: 'website', placement });
const OPEN_SOURCE_CLI = `${DOCS}/getting-started/open-source-cli`;
const BOOK_A_CALL = 'https://cal.com/stacktape/30min';

export const HEAD = {
  title: { plain: 'Priced by AWS spend,', taped: 'never per seat' },
  lead: {
    frame: `The CLI is free. The Console is free up to ${dollars(FREE_LIMIT)} a month of managed AWS spend.`,
    claim: 'Above that, Flexible costs 19–29% of it.'
  },
  console:
    'The Console adds deploy history, costs, alerts, error tracking, uptime checks, Git deployments and access control. Connect existing stacks with `stacktape connect` without redeploying.'
} as const;

export type Plan = {
  /** What the plan is a plan of: the CLI, or the Console. */
  kind: 'CLI' | 'Console';
  name: string;
  price: string;
  note: string;
  lines: string[];
  action: { label: string; href: string; primary?: boolean };
};

/** The four ways to use Stacktape, cheapest first. The Enterprise card's wording is fixed. */
export const PLANS: Plan[] = [
  {
    kind: 'CLI',
    name: 'Open source',
    price: '$0',
    note: 'MIT license. No account.',
    lines: [
      'Deploy, update, roll back and delete stacks',
      'Dev mode, logs and secrets',
      'In your own AWS account, with just your AWS credentials'
    ],
    action: { label: 'Use the CLI without an account', href: OPEN_SOURCE_CLI }
  },
  {
    kind: 'Console',
    name: 'Free',
    price: '$0',
    note: `While managed AWS spend is up to ${dollars(FREE_LIMIT)} a month`,
    lines: [
      'Every Console feature except single sign-on and SCIM',
      'Unlimited team members, deployments and stacks',
      'No credit card'
    ],
    action: { label: 'Create a free account', href: signUp('pricing_plans'), primary: true }
  },
  {
    kind: 'Console',
    name: 'Flexible',
    price: '19–29%',
    note: `Of managed AWS spend, so ${dollars(billFor(1_000).fee)} on ${dollars(1_000)} a month. No spend limit.`,
    lines: [
      'Everything in Free',
      'Single sign-on (SAML or OIDC) and SCIM provisioning',
      'A shared Slack channel with the founders',
      'Your feature requests come first'
    ],
    action: { label: 'See rates', href: '#flexible' }
  },
  {
    kind: 'Console',
    name: 'Enterprise',
    price: 'Custom',
    note: 'For data residency',
    lines: [
      'Everything in Flexible',
      'A single-tenant Console in your AWS account and region',
      'Up to 24×7 premium support'
    ],
    action: { label: 'Book a call', href: BOOK_A_CALL }
  }
];

/** The calculator: what Flexible costs at a month's managed AWS spend. */
export const CALCULATOR = {
  title: { before: 'What', taped: 'Flexible', after: 'costs' },
  opener: {
    frame: "One rate for the whole month's managed AWS spend.",
    claim: 'No seat, deployment or request fees.'
  },
  spendLabel: 'Managed AWS spend a month',
  /** The spend the page shows before anyone moves the slider, and without JavaScript. One of the examples. */
  startSpend: 3_000,
  bandsLabel: 'Rate by monthly managed AWS spend',
  examplesLabel: 'Examples',
  examples: [500, 1_000, 3_000, 8_000, 15_000, 40_000],
  bill: {
    period: 'one month',
    spend: 'Managed AWS spend',
    rate: 'Rate',
    freeRate: `up to ${dollars(FREE_LIMIT)} a month`,
    fee: 'Stacktape fee',
    total: 'Total with AWS'
  },
  note: 'AWS bills you for the infrastructure separately. The Console shows what Flexible would cost you, in dollars, from your own costs. Large or unusual setups can ask for a custom price.'
} as const;

/**
 * What happens when a Free organization passes the limit, as four moments in order. `deploys` says whether new
 * deploys run in that moment; `days` draws the grace period as its seven days.
 */
export const LIMIT = {
  title: { before: 'Over the Free limit, running infrastructure', taped: 'stays up' },
  opener: {
    frame: `The first time a Free organization passes ${dollars(FREE_LIMIT)} in a month, it has a 7-day grace period.`,
    claim: 'You can still delete or roll back stacks and use the rest of the Console.'
  },
  lanes: { deploys: 'New deploys', paused: 'Paused', infrastructure: 'Running infrastructure stays up' },
  moments: [
    {
      title: `${dollars(FREE_LIMIT)} passed`,
      line: 'Stacktape notifies Owners and Admins by email and in the Console.',
      deploys: true,
      days: 0
    },
    { title: '7 days of grace', line: 'Deploys keep working.', deploys: true, days: 7 },
    {
      title: 'Deploys pause',
      line: 'After those seven days, new deploys and new `stacktape dev` sessions pause, including deploys from the CLI.',
      deploys: false,
      days: 0
    },
    {
      title: 'Deploys resume',
      line: 'When you upgrade or the next calendar month starts.',
      deploys: true,
      days: 0
    }
  ],
  later: 'In later months, the pause starts as soon as the organization passes the limit.'
} as const;

/** What the fee and the Free limit are counted from. The account's rows are an example, without amounts. */
export const MANAGED = {
  title: { before: 'What counts as', taped: 'managed AWS spend' },
  opener: {
    frame:
      'The AWS costs of the resources in Stacktape-managed stacks, summed over the AWS accounts connected to your organization.',
    claim: "Other resources in those accounts don't count."
  },
  links: {
    before: 'Plans are chosen and changed in the',
    console: { label: 'Console', href: getConsoleUrl({ source: 'website', placement: 'pricing_managed_spend' }) },
    between: 'See the',
    docs: { label: 'billing documentation', href: `${DOCS}/stacktape-console/billing-and-subscription` },
    after: 'for the details.'
  },
  account: {
    name: 'AWS account',
    state: 'Connected',
    groups: [
      {
        label: 'Stacktape-managed stacks',
        verdict: 'Counts',
        counts: true,
        rows: ['acme-shop-production', 'acme-shop-staging', 'acme-shop-pr-42']
      },
      {
        label: 'Other resources',
        verdict: "Doesn't count",
        counts: false,
        rows: ['data-warehouse', 'legacy-wordpress']
      }
    ]
  }
} as const;

/**
 * The page's three actions again, in the home page's closing arrangement: the free account on the card, the other two
 * under the words.
 */
export const CLOSING = {
  title: { before: 'Start with the CLI or', taped: 'a free account' },
  line: `The CLI needs no account. The Console is free up to ${dollars(FREE_LIMIT)} a month of managed AWS spend.`,
  card: {
    plan: 'Free',
    kind: 'Console',
    price: '$0',
    action: { label: 'Create a free account', href: signUp('pricing_closing') },
    note: 'No credit card required.'
  },
  others: {
    before: 'Or',
    actions: [
      { label: 'Use the CLI without an account', href: OPEN_SOURCE_CLI },
      { label: 'Book a call', href: BOOK_A_CALL }
    ]
  }
} as const;
