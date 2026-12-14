/**
 * Every word and number of the home page's second section, "The most advanced cost optimization".
 *
 * The sample is acme-shop in us-east-1. Its numbers are illustrations at AWS list prices for 720 hours a month, not
 * measurements:
 *
 * - RDS PostgreSQL: db.t4g.medium $0.065 an hour, db.t4g.small $0.032 an hour.
 * - Fargate x86: $0.04048 per vCPU-hour and $0.004445 per GB-hour. A public IPv4 address: $0.005 an hour.
 * - NAT Gateway: $0.045 an hour per zone. EC2: t4g.nano $0.0042 an hour, c6g.large $0.068 an hour.
 */

export const HEADLINE = { before: 'The', taped: 'most advanced', plain: 'cost optimization' };

export const OPENER = {
  frame: 'Cost dashboards show charts.',
  claim: 'Stacktape gives your team the exact config edit that safely cuts your AWS bill.'
};

const PROJECT = 'acme-shop';

/**
 * The lead: the weekly savings report as it arrives in Slack, in a channel of the team's workspace. A finding says what
 * to change, on which stage, and what it saves a month. Each amount is its own estimate, so the message has no sum. The
 * config edit and the usage behind a finding are not in the message: its one link opens the Console, where they are.
 */
export const SAVINGS = {
  title: 'Savings alerts from real AWS usage',
  line: 'Stacktape reads 14 days of usage daily and sends new ways to save every Monday.',
  workspace: 'Acme',
  channels: ['general', 'deploys', 'aws-costs', 'incidents', 'support'],
  channel: 'aws-costs',
  sender: 'Stacktape',
  sent: 'Monday 08:00',
  heading: '2 new ways to save',
  findings: [
    {
      title: 'Let staging sleep outside 08:00–18:00 UTC (Mon–Fri)',
      stage: `${PROJECT} / staging`,
      monthly: '41.00'
    },
    {
      title: 'Move mainDb from db.t4g.medium to db.t4g.small',
      stage: `${PROJECT} / production`,
      /** $0.065 − $0.032 an hour, for 720 hours. */
      monthly: '23.76'
    }
  ],
  link: 'Open Savings'
} as const;

/**
 * One week of the staging stage as a calendar of seven day rows: awake from 08:00 to 18:00 on working days, and once on
 * Saturday, when a request woke it. The share of the week it sleeps is computed from these hours.
 */
const AWAKE = { from: 8, to: 18 };
/* Late in the day: off-hours, and its label fits on the track before it, also on a phone. */
const VISIT = { from: 20, to: 23 };
const WEEK = [
  { name: 'Mon', awake: AWAKE, visit: false },
  { name: 'Tue', awake: AWAKE, visit: false },
  { name: 'Wed', awake: AWAKE, visit: false },
  { name: 'Thu', awake: AWAKE, visit: false },
  { name: 'Fri', awake: AWAKE, visit: false },
  { name: 'Sat', awake: VISIT, visit: true },
  { name: 'Sun', awake: null, visit: false }
] as const;

const WEEK_HOURS = WEEK.length * 24;
const AWAKE_HOURS = WEEK.reduce((sum, { awake }) => sum + (awake ? awake.to - awake.from : 0), 0);

const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

export const SLEEP = {
  title: 'Stages that sleep',
  line: 'Staging and previews can pause containers and databases when idle, keeping networking and data in place. Opening the URL wakes them anytime.',
  stage: 'staging',
  range: '30 Nov – 6 Dec',
  /** The hours named under the calendar: the day's two ends, and the two the working day runs between. */
  marks: [0, AWAKE.from, AWAKE.to, 24].map((hour) => ({ hour, label: clock(hour) })),
  days: WEEK,
  awake: 'Awake',
  asleep: 'Asleep',
  visit: 'Woke on a request',
  /** Under the hours: what waking costs the person who made that request. */
  /* The word joiners and no-break spaces keep each duration on one line. */
  foot: 'Only the first request waits: 1–\u20602\u00A0min, 4.5–\u20606\u00A0min with a database.',
  share: `${Math.round(((WEEK_HOURS - AWAKE_HOURS) / WEEK_HOURS) * 100)}% of the week`,
  summary: `Staging is awake ${clock(AWAKE.from)} to ${clock(AWAKE.to)} Monday to Friday and ${clock(VISIT.from)} to ${clock(VISIT.to)} Saturday after a request woke it. It sleeps ${WEEK_HOURS - AWAKE_HOURS} of ${WEEK_HOURS} hours. Waking takes 1–2 min, or 4.5–6 min with a database. Production never sleeps.`
};

/**
 * What the usual AWS setup costs against what Stacktape uses, part by part. `part` names the row for assistive
 * technology; the picture shows the two sides. `how` says whether Stacktape does it
 * without being asked or after one line of config. The rows are separate cases and are never added up. The prices are
 * fixed monthly prices before usage, at AWS list prices.
 *
 * - Load balancer: $0.0225 an hour plus two public IPv4 addresses. An HTTP API Gateway has no hourly price.
 * - NAT in two zones: two NAT Gateways against two t4g.nano instances, each with a public IPv4 address.
 * - Six non-production stages: a NAT Gateway each against one shared t4g.nano.
 * - A 2 vCPU, 4 GB service: Fargate x86 against one c6g.large, both with a public IPv4 address. The instance's disk
 *   (about $2.40 a month for 30 GB) is not in its price.
 */
export const CHEAP = {
  title: 'Cheaper AWS from day one',
  line: 'Stacktape skips load balancers and NAT gateways by default, and lets you pick EC2 or ARM.',
  columns: { usual: 'Typical AWS', ours: 'Stacktape' },
  rows: [
    {
      part: 'Public HTTPS endpoint',
      usual: { name: 'Load balancer', price: '~$23/mo' },
      ours: { name: 'HTTP API Gateway', price: '$0/mo', how: 'default' }
    },
    {
      part: 'Outbound internet, 2 zones',
      usual: { name: 'NAT gateways, 2 zones', price: '~$64/mo' },
      ours: { name: '2 EC2 NAT instances', price: '~$14/mo', how: 'one line' }
    },
    {
      part: 'Network for 6 non-production stages',
      usual: { name: '6 VPCs, 6 NAT gateways', price: '~$32/mo each' },
      ours: { name: '1 shared VPC and NAT', price: '~$7.70/mo total', how: 'default' }
    },
    {
      part: 'Service with 2 vCPU, 4 GB',
      usual: { name: 'Fargate, 2 vCPU, 4 GB', price: '~$75/mo' },
      ours: { name: 'EC2, 2 vCPU, 4 GB', price: '~$53/mo + disk', how: 'one line' }
    }
  ]
} as const;

/**
 * Where the tasks of each stage run. A block is one running task. Production keeps one task on on-demand capacity and
 * runs the rest on Fargate Spot; staging and previews run on Spot only. "Up to 70%" is the bound AWS states for
 * Fargate Spot: it has no fixed price, so the picture shows no dollar amounts. `reclaimed` is the number of
 * production's Spot tasks that AWS takes back while the card plays; they return before it ends.
 */
export const SPOT = {
  title: 'Mix on-demand and Spot containers',
  line: 'Spot containers save up to 70%. Production keeps an on-demand base when you opt in.',
  kinds: { onDemand: 'On-demand', spot: 'Spot, up to 70% off' },
  stages: [
    { name: 'production', onDemand: 1, spot: 3, reclaimed: 2, note: 'Stays up if AWS takes Spot back' },
    { name: 'staging', onDemand: 0, spot: 4, reclaimed: 0, note: 'One config line' },
    { name: 'pr-142', onDemand: 0, spot: 2, reclaimed: 0, note: 'On by default for previews' }
  ]
} as const;

/**
 * November's AWS bill of the sample as the Console splits it: the project, its stages, and the resources of the stage
 * that is open. The amounts are illustrations of what AWS billed, usage included, so production is a little above the
 * list-price estimate of the first section. A stage's total is the sum of its lines.
 */
const BILLED = [
  { name: 'api', cost: 81.2 },
  { name: 'mainDb', cost: 55.9 },
  { name: 'worker', cost: 42.75 },
  { name: 'cache', cost: 18.43 },
  { name: 'web', cost: 2.86 },
  { name: 'jobQueue', cost: 0.42 }
];
const BILL_STAGES = [
  { name: 'production', cost: BILLED.reduce((sum, { cost }) => sum + cost, 0), resources: BILLED },
  { name: 'staging', cost: 57.78, resources: [] },
  { name: 'pr-142', cost: 12.6, resources: [] }
];
const dollars = (amount: number) => `$${amount.toFixed(2)}`;

export const BILL = {
  title: 'Spend by project, stage and resource',
  line: 'The Console reads your AWS cost report daily and alerts you when spend passes your budget.',
  project: PROJECT,
  month: 'November 2026',
  total: dollars(BILL_STAGES.reduce((sum, { cost }) => sum + cost, 0)),
  stages: BILL_STAGES.map(({ name, cost, resources }) => ({
    name,
    cost: dollars(cost),
    resources: resources.map((resource) => ({ name: resource.name, cost: dollars(resource.cost) }))
  }))
};

/**
 * Spend protection on a staging stage: a function that only one SQS queue invokes spends far above its normal, so its
 * queue trigger is paused and the messages wait in the queue. The function and its queue are not part of the sample's
 * six resources: the sample's queue feeds a container service, which spend protection only alerts on.
 *
 * The pause is a setting the team turns on, it applies to functions whose only way in is one queue, and it ends by
 * itself after at most 24 hours. It is not a limit on the bill.
 */
export const RUNAWAY = {
  title: 'Pause runaway queues in minutes',
  line: 'Opt-in spend protection can pause a runaway SQS trigger and keep messages in the queue.',
  alert: { what: 'sendEmail spends 40× its normal', rate: '$4.80/h' },
  queue: { name: 'emailQueue', kept: 120, says: 'messages kept' },
  trigger: 'Trigger paused',
  fn: { name: 'sendEmail', says: 'Not invoked' },
  ends: 'The pause ends by itself within 24 hours.'
} as const;
