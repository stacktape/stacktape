/**
 * Every word and number of the home page's second section, "The most advanced cost optimization".
 *
 * The sample is the production and staging stages of acme-shop in us-east-1. Its numbers are illustrations at AWS list
 * prices, not measurements, and each picture computes what it shows from the figures here:
 *
 * - Fargate: $0.04048 per vCPU-hour and $0.004445 per GB-hour, 730 hours a month.
 * - RDS PostgreSQL: db.t4g.micro $0.016 an hour, db.t4g.small $0.032 an hour, 20 GB of gp3 storage $2.30 a month.
 * - ElastiCache: cache.t4g.micro $0.016 an hour.
 */

export const HEADLINE = { before: 'The', taped: 'most advanced', plain: 'cost optimization' };

export const OPENER = {
  frame: 'Cost dashboards show charts.',
  claim: 'Stacktape sends your team the exact config edit that safely cuts your AWS bill.'
};

const PROJECT = 'acme-shop';
const REGION = 'us-east-1';

/**
 * The lead: the weekly report as it arrives in Slack. Each amount is its own estimate, so the message has no sum, and
 * the edit is made in the repository: the only link opens the Console.
 */
export const SAVINGS = {
  title: 'Savings with the config edit',
  facts: [
    { label: 'Every day', rest: 'Stacktape checks your real AWS usage.' },
    { label: 'Every week', rest: 'New savings arrive in Slack, each with its exact config change.' }
  ],
  label: 'Weekly savings report',
  channel: 'aws-costs',
  sender: 'Stacktape',
  sent: 'Monday 08:00',
  heading: '2 new ways to save',
  context: ['Costs', '30 Nov – 6 Dec', 'estimates from list prices'],
  findings: [
    {
      title: 'Run api on 0.25 vCPU instead of 0.5',
      stage: `${PROJECT} / production`,
      /** 0.25 vCPU less for 730 hours. */
      monthly: '7.39',
      evidence: 'Peak in 14 days: 0.11 vCPU',
      diff: [
        { text: 'api:' },
        { text: '  resources:' },
        { sign: '-', text: '    cpu: 0.5' },
        { sign: '+', text: '    cpu: 0.25' }
      ]
    },
    {
      title: 'Let staging sleep outside 08:00–18:00',
      stage: `${PROJECT} / staging`,
      monthly: '41',
      evidence: '98% of requests in 14 days came in those hours',
      diff: [
        { text: 'stackConfig:' },
        { sign: '+', text: '  sleep:' },
        { sign: '+', text: '    awakeHours:' },
        { sign: '+', text: '      timezone: UTC' },
        { sign: '+', text: "      from: '08:00'" },
        { sign: '+', text: "      to: '18:00'" }
      ]
    }
  ],
  link: 'Open Costs in Console'
} as const;

/**
 * `stacktape diff` after `mainDb` goes from db.t4g.micro to db.t4g.small, in the words of the CLI's estimate. Whole
 * dollars, as the CLI prints them: mainDb $13.98 → $25.66, the stage's fixed cost $52.69 → $64.37.
 */
export const BEFORE_DEPLOY = {
  title: 'Cost before you deploy',
  line: '`stacktape diff` shows what a change costs per month before anything is created. Each pull request preview gets its cost in a comment.',
  label: 'stacktape diff',
  command: 'stacktape diff --stage production',
  change: { name: 'mainDb', property: 'instanceSize', from: 'db.t4g.micro', to: 'db.t4g.small' },
  estimate: {
    heading: 'Monthly cost estimate at AWS list prices',
    region: REGION,
    fixed: '$64/mo',
    version: 'v000041',
    delta: '+$12/mo',
    resource: { name: 'mainDb', from: '$14/mo', to: '$26/mo' }
  }
} as const;

/**
 * One week of the staging stage, hour by hour: awake from 08:00 to 18:00 on working days, and once on Saturday, when a
 * visit woke it. The share of the week it sleeps is computed from these hours.
 */
const WEEK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const AWAKE = { from: 8, to: 18, days: 5 };
const VISIT = { day: 5, from: 14, to: 17 };

export const SLEEP_WEEK = WEEK_DAYS.map((name, day) => ({
  name,
  /** One entry for each hour of the day: is the stage awake? */
  hours: Array.from({ length: 24 }, (_, hour) =>
    day < AWAKE.days
      ? hour >= AWAKE.from && hour < AWAKE.to
      : day === VISIT.day && hour >= VISIT.from && hour < VISIT.to
  )
}));

const HOURS = SLEEP_WEEK.flatMap(({ hours }) => hours);
const ASLEEP_HOURS = HOURS.filter((awake) => !awake).length;

export const SLEEP = {
  title: 'Stages that sleep',
  line: 'Staging and preview stages sleep when idle, databases included, and wake on the next visit.',
  stage: 'staging',
  share: Math.round((ASLEEP_HOURS / HOURS.length) * 100),
  measure: 'container and database hours',
  detail: `asleep ${ASLEEP_HOURS} of ${HOURS.length} hours`,
  awake: `Awake ${String(AWAKE.from).padStart(2, '0')}:00–${AWAKE.to}:00`,
  asleep: 'Asleep',
  visit: { day: VISIT.day, hour: VISIT.from, label: 'Woke on a visit' }
};

/**
 * Two weeks of daily spend in dollars, by stage. Production steps up on the day `mainDb` is resized, staging is awake
 * on working days only, and previews come and go with pull requests.
 */
export const SPEND_STAGES = [
  { key: 'production', name: 'production' },
  { key: 'staging', name: 'staging' },
  { key: 'previews', name: 'previews' }
] as const;

export const SPEND_DAYS = [
  { day: 'Tue 24 Nov', production: 1.95, staging: 1.1, previews: 0.62 },
  { day: 'Wed 25 Nov', production: 1.93, staging: 1.14, previews: 0.71 },
  { day: 'Thu 26 Nov', production: 1.97, staging: 1.09, previews: 0.44 },
  { day: 'Fri 27 Nov', production: 1.94, staging: 1.11, previews: 0.28 },
  { day: 'Sat 28 Nov', production: 1.88, staging: 0.24, previews: 0 },
  { day: 'Sun 29 Nov', production: 1.87, staging: 0.24, previews: 0 },
  { day: 'Mon 30 Nov', production: 1.93, staging: 1.13, previews: 0.52 },
  { day: 'Tue 1 Dec', production: 1.96, staging: 1.1, previews: 0.83 },
  { day: 'Wed 2 Dec', production: 2.33, staging: 1.12, previews: 0.9 },
  { day: 'Thu 3 Dec', production: 2.3, staging: 1.15, previews: 0.57 },
  { day: 'Fri 4 Dec', production: 2.34, staging: 1.1, previews: 0.36 },
  { day: 'Sat 5 Dec', production: 2.27, staging: 0.36, previews: 0 },
  { day: 'Sun 6 Dec', production: 2.26, staging: 0.24, previews: 0 },
  { day: 'Mon 7 Dec', production: 2.31, staging: 1.12, previews: 0.47 }
] as const;

/**
 * The newest day, opened: what its production stage spent by resource. The rows add up to that part of the day's bar,
 * and `mainDb` is the row the picture calls out.
 */
export const SPEND = {
  title: 'Spend by project, stage and resource',
  line: 'Daily AWS spend, split the way your team thinks about it. Budget alerts go to Slack.',
  project: PROJECT,
  range: 'Daily spend, last 14 days',
  opened: { stage: 'production' },
  rows: [
    { name: 'mainDb', type: 'relational-database', amount: 0.84, marked: true },
    { name: 'api', type: 'web-service', amount: 0.67, marked: false },
    { name: 'cache', type: 'redis', amount: 0.38, marked: false },
    { name: 'worker', type: 'worker-service', amount: 0.3, marked: false },
    { name: 'logs, data transfer', type: null, amount: 0.12, marked: false }
  ]
} as const;
