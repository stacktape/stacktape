/**
 * Every word and number of the home page's section "Fastest deployments and CI".
 *
 * The times are the published medians in `src/data/deploy-benchmarks.json`, read through `home/benchmarks.ts`: nothing
 * here retypes or derives a measurement. Everything else is the sample project of the page, `acme/shop`.
 */
import { BENCHMARKS, findGroup, toolName } from '../../benchmarks';

export const HEADLINE = { taped: 'Fastest', plain: 'deployments and CI' };

export const OPENER = {
  frame: 'You changed application code, not your VPC.',
  claim: 'Stacktape skips CloudFormation for code-only updates on both ECS containers and Lambda functions.'
};

/** One measured group as the rows of a bar chart, fastest first. */
const rowsOf = (comparisonId: string, viewId: string, app: string) =>
  findGroup(comparisonId, viewId, app)
    .group.values.map(({ tool, median }) => ({
      tool,
      name: toolName(BENCHMARKS, tool),
      seconds: median,
      own: tool === 'stacktape'
    }))
    .sort((a, b) => a.seconds - b.seconds);

export type BenchmarkRow = ReturnType<typeof rowsOf>[number];

/** `4.1`, `63.0`: a median as the benchmark publishes it. */
export const seconds = (value: number) => value.toFixed(1);

const [firstRun] = BENCHMARKS.runs;
const lastRun = BENCHMARKS.runs[BENCHMARKS.runs.length - 1];

/** Where the numbers come from: "Measured 22–23 October 2026." and a link to the method. */
export const SOURCE = {
  text: `Measured ${Number(firstRun.date.slice(-2))}–${lastRun.label}.`,
  link: 'Method and raw data',
  href: BENCHMARKS.source
};

/**
 * The lead: a code change to one container and to 25 functions, against every tool measured. The container comes
 * first. Its Stacktape time was measured with `codeSwap: true`, which is off by default, so the row says so.
 */
export const SPEED = {
  title: 'Containers and functions in seconds',
  line: 'Seconds from starting the deploy until the changed code serves. Median of 10 runs.',
  charts: [
    {
      key: 'container',
      name: 'Container',
      what: 'Node.js service on ECS Fargate',
      note: 'with code swap',
      rows: rowsOf('container-deploy', 'code-change', 'container-node')
    },
    {
      key: 'functions',
      name: 'Functions',
      what: '25 Lambda functions, each handler changed',
      note: null,
      rows: rowsOf('lambda-deploy', 'handler', 'lambda-25')
    }
  ]
};

const PUSH_ALL = rowsOf('git-push', 'warm', 'five-services');
const PUSH_ONE = rowsOf('git-push', 'warm', 'container-node');

/**
 * A push to the repository: the runner in the customer's AWS account builds the three services that changed and
 * leaves the other two. The times are warm pushes (the runner was already running) with code swap on. The picture
 * draws the push it shows, five services of which three changed; the push of one service is a line of text under it.
 */
export const GIT_PUSH = {
  title: `Git push live in ${Math.round(PUSH_ONE[0].seconds)} s`,
  line: 'Push to GitHub, GitLab or Bitbucket. A runner in your AWS account builds only what changed.',
  push: { command: 'git push origin main', repository: 'acme/shop', fact: 'No pipeline file' },
  runner: {
    where: 'Build runner in your AWS account',
    machine: 'c7a.2xlarge',
    facts: 'Its build cache stays on its disk. It stops after 15 idle minutes.',
    built: 'built',
    skipped: 'unchanged',
    services: [
      { name: 'api', changed: true },
      { name: 'worker', changed: true },
      { name: 'checkout', changed: true },
      { name: 'search', changed: false },
      { name: 'emails', changed: false }
    ]
  },
  bars: {
    caption: 'Seconds from git push to live',
    condition: 'Runner already running, code swap on.',
    shown: { name: 'Five services, three changed', rows: PUSH_ALL },
    also: { name: 'One Node.js service', rows: PUSH_ONE }
  }
};

/**
 * The preview stage of pull request 142, as the Console's comments describe it. Its services run on Fargate Spot,
 * which is billed as usage, so the fixed estimate is the database and the cache at AWS list prices in us-east-1:
 *
 * - awake: `mainDb` db.t4g.micro $0.016 an hour for 730 hours and 20 GB of gp3 storage $2.30, `cache`
 *   cache.t4g.micro $0.016 an hour for 730 hours;
 * - asleep: the database is stopped and keeps its storage, the cache keeps running.
 *
 * The receipt is the Console's projection: each estimate divided by 730 hours, times the hours awake and asleep.
 */
const HOURS_PER_MONTH = 730;
const DB_STORAGE = 2.3;
const AWAKE_MONTHLY = 0.016 * HOURS_PER_MONTH + DB_STORAGE + 0.016 * HOURS_PER_MONTH;
const ASLEEP_MONTHLY = DB_STORAGE + 0.016 * HOURS_PER_MONTH;
const LIFETIME = { hours: 39, asleep: 33 };
const PROJECTED =
  (AWAKE_MONTHLY * (LIFETIME.hours - LIFETIME.asleep) + ASLEEP_MONTHLY * LIFETIME.asleep) / HOURS_PER_MONTH;

const usd = (amount: number) => `$${amount.toFixed(2)}`;

export const PREVIEWS = {
  title: 'PR previews that sleep',
  line: 'Every pull request gets its own stack. It sleeps when idle and reports its cost when closed.',
  pullRequest: { title: 'Add gift cards', number: 142, repository: 'acme/shop' },
  author: 'stacktape',
  stage: 'pr-142',
  deployed: {
    heading: 'Deployment successful',
    when: 'Monday',
    resource: 'api',
    url: 'https://pr-142.acme-shop.com',
    estimate: {
      label: 'Estimated cost',
      awake: { amount: usd(AWAKE_MONTHLY), when: 'a month awake' },
      asleep: { amount: usd(ASLEEP_MONTHLY), when: 'a month asleep' }
    }
  },
  /** How a preview runs. The comments do not say it, so it stands under them. */
  runs: 'Previews run on Fargate Spot and sleep after 30 idle minutes.',
  closed: { who: 'maria', what: 'merged the pull request' },
  deleted: {
    heading: 'Deletion successful',
    when: 'Wednesday',
    label: 'What this preview cost',
    kind: 'projection',
    amount: usd(PROJECTED),
    detail: `It existed for ${LIFETIME.hours} hours and slept for ${LIFETIME.asleep} of them.`
  }
};

/**
 * One deploy of production: the release command of version 42 fails, and version 41 never stops serving. The task's
 * lines are what Prisma prints for a migration that fails.
 */
export const MIGRATION = {
  title: 'Failed migrations never hit users',
  line: 'Your migration runs in a one-off task before traffic moves. If it fails, the old version keeps serving.',
  stage: 'production',
  next: {
    version: 'v000042',
    state: 'Migration failed',
    task: 'One-off task',
    command: 'npx prisma migrate deploy',
    error: ['Error: P3018', 'A migration failed to apply.'],
    exit: 'exit code 1',
    after: 'Rollout stopped. v000042 gets no traffic.'
  },
  serving: { version: 'v000041', state: 'Live', fact: 'Serves 100% of requests' }
};
