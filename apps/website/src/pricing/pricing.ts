/**
 * Every word of the pricing page. The facts are the ones billing and its documentation state
 * (packages/console-api/src/billing.ts, apps/docs/content/stacktape-console/billing-and-subscription.mdx); the amounts
 * are computed in `fee.ts`. In a line, what stands between backticks is code.
 */
import { getConsoleUrl, type MarketingPlacement } from '@stacktape/analytics/marketing';
import { billFor, dollars, FREE_LIMIT } from './fee';

const DOCS = 'https://docs.stacktape.com';
const signUp = (placement: MarketingPlacement) => getConsoleUrl({ path: '/sign-up', source: 'website', placement });
const OPEN_SOURCE_CLI = `${DOCS}/without-an-account/overview`;
const BOOK_A_CALL = 'https://cal.com/stacktape/30min';

export const HEAD = {
  title: { plain: 'Priced by AWS spend,', taped: 'never per seat' },
  lead: {
    frame: `The CLI is free, and the Console is free up to ${dollars(FREE_LIMIT)}/month of managed AWS spend.`,
    claim: 'Above that, Flexible costs 19–29%.'
  },
  console:
    'The Console adds Git deployments, deploy history, costs, alerts, error tracking, uptime checks and team access. Run `stacktape connect` to bring in existing stacks without redeploying.'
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

/** The four ways to use Stacktape, cheapest first. */
export const PLANS: Plan[] = [
  {
    kind: 'CLI',
    name: 'Open source',
    price: '$0',
    note: 'The CLI is MIT-licensed and needs no account.',
    lines: [
      'Deploy, update, roll back and delete stacks',
      'Dev mode, logs, metrics and secrets',
      'Runs in your own AWS account with your AWS credentials'
    ],
    action: { label: 'Use the CLI without an account', href: OPEN_SOURCE_CLI }
  },
  {
    kind: 'Console',
    name: 'Free',
    price: '$0',
    note: `Up to ${dollars(FREE_LIMIT)}/month of managed AWS spend`,
    lines: [
      'Every Console feature except single sign-on and SCIM',
      'Unlimited team members, deployments and stacks',
      'No credit card, never expires'
    ],
    action: { label: 'Create a free account', href: signUp('pricing_plans'), primary: true }
  },
  {
    kind: 'Console',
    name: 'Flexible',
    price: '19–29%',
    note: `Of managed AWS spend, so ${dollars(billFor(1_000).fee)} on ${dollars(1_000)}/month, with no cap.`,
    lines: [
      'Everything in Free',
      'Single sign-on (SAML or OIDC) and SCIM provisioning',
      'Shared Slack channel with the engineers who build Stacktape',
      'Your feature requests come first'
    ],
    action: { label: 'See rates', href: '#flexible' }
  },
  {
    kind: 'Console',
    name: 'Enterprise',
    price: 'Custom',
    note: 'For teams that need data residency',
    lines: [
      'Everything in Flexible',
      'Single-tenant Console in your AWS account, by agreement',
      'Support hours agreed in your contract'
    ],
    action: { label: 'Book a call', href: BOOK_A_CALL }
  }
];

/** The calculator: what Flexible costs at a month's managed AWS spend. */
export const CALCULATOR = {
  title: { before: 'Calculate your', taped: 'Stacktape fee' },
  opener: {
    frame: 'Flexible applies one rate to your full managed AWS spend each month.',
    claim: 'We never charge per seat, per deploy, or per request.'
  },
  spendLabel: 'Monthly managed AWS spend',
  /** The spend the page shows before anyone moves the slider, and without JavaScript. One of the examples. */
  startSpend: 3_000,
  bandsLabel: 'Rate by monthly managed AWS spend',
  examplesLabel: 'Examples',
  examples: [500, 1_000, 3_000, 8_000, 15_000, 40_000],
  bill: {
    period: 'Per month',
    spend: 'Managed AWS spend',
    rate: 'Rate',
    freeRate: `up to ${dollars(FREE_LIMIT)} a month`,
    fee: 'Stacktape fee',
    total: 'Total with AWS'
  },
  note: "AWS bills you directly, and totals exclude tax. The Console estimates your Flexible fee from your managed AWS spend. If these rates don't fit, we can agree on a custom rate."
} as const;

/**
 * What happens when a Free organization passes the limit, as four moments in order. `deploys` says whether new
 * deploys run in that moment; `days` draws the grace period as its seven days.
 */
export const LIMIT = {
  title: { before: 'Over the Free limit, your stacks', taped: 'keep running' },
  opener: {
    frame: `Stacktape never charges or upgrades you automatically when you pass ${dollars(FREE_LIMIT)}.`,
    claim: 'Even during a pause, you can still roll back or delete stacks and use the Console.'
  },
  lanes: { deploys: 'New deploys', paused: 'Paused', infrastructure: 'Your stacks keep running' },
  moments: [
    {
      title: `Over ${dollars(FREE_LIMIT)}`,
      line: 'Stacktape emails Owners and Admins and shows a banner in the Console.',
      deploys: true,
      days: 0
    },
    {
      title: '7 days of grace',
      line: 'Deploys keep working for up to 7 days, within the same month, the first time your organization passes the Free limit.',
      deploys: true,
      days: 7
    },
    {
      title: 'Deploys pause',
      line: "New Git and Console deploys pause, and a signed-in CLI can't deploy or start `stacktape dev`. Running deploys finish.",
      deploys: false,
      days: 0
    },
    {
      title: 'Deploys resume',
      line: 'Upgrade to Flexible to deploy right away, or wait until the 1st of next month.',
      deploys: true,
      days: 0
    }
  ],
  later: 'In later months, deploys pause as soon as your organization passes the Free limit.'
} as const;

/** What the fee and the Free limit are counted from. The account's rows are an example, without amounts. */
export const MANAGED = {
  title: { before: 'What counts as', taped: 'managed AWS spend' },
  opener: {
    frame: 'Stacktape adds up what AWS charges for Stacktape-managed stacks across your connected AWS accounts.',
    claim: "Other resources in those accounts don't count."
  },
  links: {
    before: 'Owners and Admins choose or change plans in the',
    console: { label: 'Console', href: getConsoleUrl({ source: 'website', placement: 'pricing_managed_spend' }) },
    between: 'See the',
    docs: { label: 'billing documentation', href: `${DOCS}/stacktape-console/billing-and-subscription` },
    after: 'for details.'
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
  line: `The CLI needs no account, and the Console is free up to ${dollars(FREE_LIMIT)}/month of managed AWS spend.`,
  card: {
    plan: 'Free',
    kind: 'Console',
    price: '$0',
    action: { label: 'Create a free account', href: signUp('pricing_closing') },
    note: "You don't need a credit card to sign up."
  },
  others: {
    before: 'Or',
    actions: [
      { label: 'Use the CLI without an account', href: OPEN_SOURCE_CLI },
      { label: 'Book a call', href: BOOK_A_CALL }
    ]
  }
} as const;
