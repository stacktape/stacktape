/**
 * Every word and number of the home page's section "Fastest deployments and CI".
 *
 * The deploy times are the published medians in `src/data/deploy-benchmarks.json`, read through `home/benchmarks.ts`:
 * nothing here retypes or derives a measurement. The pauses of a database resize are the ones the docs publish
 * (`apps/docs/content/resources/databases/relational-database.mdx`). Everything else is the sample project of the page,
 * `acme/shop`, and is an illustration.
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

/** `4.1`, `63.0`: a median as the benchmark publishes it. */
export const seconds = (value: number) => value.toFixed(1);

const [firstRun] = BENCHMARKS.runs;
const lastRun = BENCHMARKS.runs[BENCHMARKS.runs.length - 1];

/**
 * The lead: a code change to one container and to 25 functions, against every tool measured. The container comes
 * first. Its Stacktape time was measured with `codeSwap: true`, which is off by default, so the row says so. `brief`
 * is `what` for a narrow card. `source` says when the times were measured and links to the method and the raw data.
 */
export const SPEED = {
  title: 'Containers and functions in seconds',
  line: 'Seconds from deploy start until your changed code is live. Median of 10 runs.',
  charts: [
    {
      name: 'Container',
      what: 'Node.js service on ECS Fargate',
      brief: 'Node.js on ECS Fargate',
      note: 'with code swap',
      rows: rowsOf('container-deploy', 'code-change', 'container-node')
    },
    {
      name: 'Functions',
      what: '25 Lambda functions, each handler changed',
      brief: '25 Lambda functions',
      note: null,
      rows: rowsOf('lambda-deploy', 'handler', 'lambda-25')
    }
  ],
  source: {
    text: `Measured ${Number(firstRun.date.slice(-2))}–${lastRun.label}.`,
    link: 'Method and raw data',
    href: BENCHMARKS.source
  }
};

const [PUSH_ALL] = rowsOf('git-push', 'warm', 'five-services');
const [PUSH_ONE] = rowsOf('git-push', 'warm', 'container-node');

/**
 * A push to the repository: the runner in the customer's AWS account builds the three services that changed and
 * leaves the other two. Both times are warm pushes (the runner was already running) with code swap on: the title's is
 * the push of one Node.js service, the picture's the push it draws, five services of which three changed.
 */
export const GIT_PUSH = {
  title: `Git push live in ${Math.round(PUSH_ONE.seconds)} s`,
  line: 'Push to GitHub, GitLab or Bitbucket. A runner in your AWS account builds only what changed.',
  command: 'git push origin main',
  repository: 'acme/shop',
  branch: 'main',
  live: { says: 'Live in', seconds: Math.round(PUSH_ALL.seconds) },
  built: 'built',
  skipped: 'unchanged',
  services: [
    { name: 'api', changed: true },
    { name: 'worker', changed: true },
    { name: 'checkout', changed: true },
    { name: 'search', changed: false },
    { name: 'emails', changed: false }
  ]
} as const;

/**
 * The preview stage of pull request 142 over its 39 hours, of which it was awake for six: after its deploy, for one
 * review and before the merge. Its services run on Fargate Spot, which is billed as usage, so the fixed estimate is
 * the database and the cache at AWS list prices in us-east-1:
 *
 * - awake: `mainDb` db.t4g.micro $0.016 an hour for 730 hours and 20 GB of gp3 storage $2.30, `cache`
 *   cache.t4g.micro $0.016 an hour for 730 hours;
 * - asleep: the database is stopped and keeps its storage, the cache keeps running.
 *
 * The cost is the Console's projection: each estimate divided by 730 hours, times the hours awake and asleep. It is
 * not a reconciled bill, so the comment calls it a projection.
 */
const HOURS_PER_MONTH = 730;
const DB_STORAGE = 2.3;
const AWAKE_MONTHLY = 0.016 * HOURS_PER_MONTH + DB_STORAGE + 0.016 * HOURS_PER_MONTH;
const ASLEEP_MONTHLY = DB_STORAGE + 0.016 * HOURS_PER_MONTH;
const LIFETIME = 39;
const AWAKE = [
  { from: 0, to: 2 },
  { from: 19, to: 22 },
  { from: 38, to: 39 }
];
const AWAKE_HOURS = AWAKE.reduce((sum, { from, to }) => sum + to - from, 0);
const PROJECTED = (AWAKE_MONTHLY * AWAKE_HOURS + ASLEEP_MONTHLY * (LIFETIME - AWAKE_HOURS)) / HOURS_PER_MONTH;

export const PREVIEWS = {
  title: 'PR previews that sleep',
  line: 'Every pull request gets its own stack. It sleeps when idle and reports its cost when closed.',
  pullRequest: { title: 'Add gift cards', number: 142, repository: 'acme/shop' },
  author: 'stacktape',
  stage: 'pr-142',
  deployed: { does: 'deployed to', when: 'Mon', url: 'pr-142.acme-shop.com' },
  slept: { says: `Asleep ${LIFETIME - AWAKE_HOURS} of ${LIFETIME} hours`, hours: LIFETIME, awake: AWAKE },
  merged: { who: 'maria', does: 'merged the pull request', when: 'Wed' },
  receipt: { label: 'What this preview cost', kind: 'projection', amount: `about $${PROJECTED.toFixed(2)}` }
};

/**
 * One deploy of production: the release command of version 42 fails in its one-off task, and version 41 never stops
 * serving. The task's lines are what Prisma prints for a migration that fails.
 */
export const MIGRATION = {
  title: 'Failed migrations never hit users',
  line: 'Your migration runs in a one-off task before traffic moves. If it fails, the old version keeps serving.',
  next: {
    version: 'v000042',
    task: 'One-off task',
    state: 'Migration failed',
    command: 'npx prisma migrate deploy',
    error: ['Error: P3018', 'A migration failed to apply.'],
    exit: 'exit code 1',
    after: 'Rollout stopped. v000042 gets no traffic.'
  },
  serving: { version: 'v000041', state: 'Live', fact: 'Serves 100% of requests' }
} as const;

/**
 * The releases of production after a rollback, newest first. A rollback is a new release that redeploys an earlier
 * one from what was stored for it, so the list grows by one and the release in between stays in it. It restores code,
 * config and static files, not the database's schema, and only releases that are still stored.
 */
export const ROLLBACK = {
  title: 'Roll back without rebuilding',
  /** Backticks mark code. */
  line: '`stacktape rollback` redeploys an earlier release from its stored images and bundles. No checkout, no rebuild.',
  stage: 'production',
  command: 'stacktape rollback',
  releases: [
    { version: 'v000043', what: 'Rollback to v000041', state: 'Live', kind: 'live' },
    { version: 'v000042', what: 'Add gift cards', state: 'Rolled back', kind: 'undone' },
    { version: 'v000041', what: 'Fix cart totals', state: '', kind: 'source' },
    { version: 'v000040', what: 'Faster search', state: '', kind: 'older' },
    { version: 'v000039', what: 'Order emails', state: '', kind: 'older' }
  ]
} as const;

/**
 * The same change of size on one timeline, done two ways. The pauses are the measured ranges the docs publish for RDS
 * (PostgreSQL and MySQL, small databases without load); the picture draws each at the middle of its range, on a
 * timeline of five minutes. Only Stacktape's range is written; the plain resize's break is drawn to scale and called
 * minutes. The whole resize takes 20 to 40 minutes in the background, which the picture does not show and the words
 * do not deny.
 */
const TIMELINE_SECONDS = 300;
const resizeWay = (name: string, says: string, pause: [number, number], startsAt: number, range?: string) => ({
  name,
  says,
  range: range ?? `${pause[0]}–${pause[1]} s`,
  from: startsAt / TIMELINE_SECONDS,
  to: (startsAt + (pause[0] + pause[1]) / 2) / TIMELINE_SECONDS
});

export const RESIZE = {
  title: 'Resize a live database',
  line: 'Change the size of a Postgres, MySQL or Aurora database. Writes pause for seconds, not minutes.',
  database: 'mainDb',
  sizes: { from: 'db.t4g.medium', to: 'db.t4g.small' },
  ours: resizeWay('With Stacktape', 'Writes pause', [13, 16], 140),
  plain: resizeWay('Plain resize', 'No connections for', [113, 152], 90, 'minutes')
};
