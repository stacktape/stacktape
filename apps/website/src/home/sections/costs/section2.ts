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
  claim: 'Stacktape finds the savings in your real AWS usage and sends them to your team.'
};

const PROJECT = 'acme-shop';

/**
 * The lead: the weekly savings report as it arrives in Slack. Each amount is its own estimate, so the message has no
 * sum. The config edit is not in the message: its one link opens the Console, where the edit is.
 *
 * The line of evidence under each finding is drawn ahead of the product: the Console's Savings page shows it today,
 * the Slack card does not print it yet.
 */
export const SAVINGS = {
  title: 'Automatic savings from real AWS usage',
  line: 'Every day Stacktape checks your last 14 days of AWS usage. Safe savings go to your Slack.',
  found: 'Found automatically',
  channel: 'aws-costs',
  sender: 'Stacktape',
  sent: 'Monday 08:00 UTC',
  heading: '2 new ways to save',
  context: ['Costs', '30 Nov – 6 Dec', 'estimates from list prices'],
  findings: [
    {
      title: 'Let staging sleep outside 08:00–18:00 UTC (Mon–Fri)',
      stage: `${PROJECT} / staging`,
      monthly: '41.00',
      evidence: '0 requests outside those hours in 14 days'
    },
    {
      title: 'Move mainDb from db.t4g.medium to db.t4g.small',
      stage: `${PROJECT} / production`,
      /** $0.065 − $0.032 an hour, for 720 hours. */
      monthly: '23.76',
      evidence: 'Peak CPU 18% in 14 days, 62% of memory free'
    }
  ],
  link: 'Open Costs in Console'
} as const;

/**
 * One week of the staging stage as a calendar of seven day rows: awake from 08:00 to 18:00 on working days, and once on Saturday, when a
 * visit woke it. The share of the week it sleeps is computed from these hours.
 */
const AWAKE = { from: 8, to: 18 };
const VISIT = { from: 13, to: 16 };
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
  line: 'Staging and previews stop their containers and databases off-hours, and wake on the next visit.',
  stage: 'staging',
  range: '30 Nov – 6 Dec',
  /** The hours named under the calendar: the day's two ends, and the two the working day runs between. */
  marks: [0, AWAKE.from, AWAKE.to, 24].map((hour) => ({ hour, label: clock(hour) })),
  days: WEEK,
  awake: 'Awake',
  asleep: 'Asleep',
  visit: 'Woke on a visit',
  share: `${Math.round(((WEEK_HOURS - AWAKE_HOURS) / WEEK_HOURS) * 100)}% of the week`,
  never: 'Production never sleeps.',
  summary: `Awake ${clock(AWAKE.from)} to ${clock(AWAKE.to)} from Monday to Friday and for three hours on Saturday after a visit. Asleep ${WEEK_HOURS - AWAKE_HOURS} of ${WEEK_HOURS} hours.`
};

/**
 * What the usual AWS setup costs against what Stacktape uses, part by part. `how` says whether Stacktape does it
 * without being asked or after one line of config. The rows are separate cases and are never added up.
 *
 * - Load balancer: $0.0225 an hour plus two public IPv4 addresses. An HTTP API Gateway has no hourly price.
 * - NAT in two zones: two NAT Gateways against two t4g.nano instances, each with a public IPv4 address.
 * - Six non-production stages: a NAT Gateway each against one shared t4g.nano.
 * - A 2 vCPU, 4 GB service: Fargate x86 against one c6g.large, both with a public IPv4 address. The instance's disk
 *   (about $2.40 a month for 30 GB) is not in its price.
 */
export const CHEAP = {
  title: 'Engineered cheap from day one',
  line: 'No load balancer or NAT Gateway unless you ask for one. EC2 or ARM is one config line.',
  columns: { part: 'What you need', usual: 'Typical AWS setup', ours: 'Stacktape' },
  rows: [
    {
      part: 'Public HTTPS endpoint',
      usual: { name: 'Load balancer', price: '~$23/mo' },
      ours: { name: 'HTTP API Gateway', price: '$0/mo', how: 'default' }
    },
    {
      part: 'Outbound internet, 2 zones',
      usual: { name: '2 NAT Gateways', price: '~$64/mo' },
      ours: { name: '2 small EC2 instances', price: '~$14/mo', how: 'one config line' }
    },
    {
      part: 'Network for 6 test stages',
      usual: { name: '6 VPCs, 6 NAT Gateways', price: '~$32/mo each' },
      ours: { name: '1 shared VPC and NAT', price: '~$7.70/mo in total', how: 'default' }
    },
    {
      part: 'Service with 2 vCPU, 4 GB',
      usual: { name: 'Fargate', price: '~$75/mo' },
      ours: { name: 'EC2 instance', price: '~$53/mo + disk', how: 'one config line' }
    }
  ],
  note: 'Fixed prices before usage. AWS list prices, us-east-1.'
} as const;

/**
 * Where the tasks of each stage run. A block is one running task. Production keeps one task on on-demand capacity and
 * runs the rest on Fargate Spot; staging and previews run on Spot only. "Up to 70%" is the bound AWS states for
 * Fargate Spot: it has no fixed price, so the picture shows no dollar amounts.
 */
export const SPOT = {
  title: 'Mix on-demand with Spot compute',
  line: 'Production keeps an on-demand base. Extra tasks, staging and previews run on Spot.',
  discount: 'Spot: up to 70% off',
  unit: 'One block is one running task',
  kinds: { onDemand: 'On-demand', spot: 'Spot' },
  stages: [
    { name: 'production', onDemand: 1, spot: 3, note: 'Stays up if AWS takes Spot back' },
    { name: 'staging', onDemand: 0, spot: 4, note: 'One config line' },
    { name: 'pr-142', onDemand: 0, spot: 2, note: 'On by default for previews' }
  ]
} as const;
