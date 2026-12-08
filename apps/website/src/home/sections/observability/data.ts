/**
 * Every word and number of the home page's observability section, "From alert to fix PR".
 *
 * One afternoon of acme-shop's production stage runs through the four pictures. Release v000042 (commit 9f3a2c1) goes
 * live at 13:48 and breaks `charge()` for orders without a customer. The errors are grouped into one issue, the
 * incident reaches Slack at 14:02, someone asks for a fix at 14:06 and a draft pull request is open at 14:19. All the
 * while `GET /health` answers 200, and the scheduled checkout test is what fails. The values are illustrations.
 */

export const HEADLINE = { plain: 'From alert to', taped: 'fix PR' };

export const OPENER = {
  frame: 'CloudWatch is painful and Datadog is overkill.',
  claim: 'Read logs, errors, and traces straight from your AWS account, and turn outages into a reviewable fix PR.'
};

const PROJECT = 'acme-shop';
const STAGE = 'production';
const STACK = `${PROJECT} / ${STAGE}`;
const SERVICE = 'api';

/** The release that was live, and the one deployed before it. */
const RELEASE = { version: 'v000042', previous: 'v000041', commit: '9f3a2c1' };

/** The error of the afternoon: where the bundle says it was thrown, and where the source map says it was. */
const ERROR = {
  type: 'TypeError',
  message: "Cannot read properties of undefined (reading 'id')",
  file: 'src/orders/charge.ts',
  line: 42,
  bundled: '/var/task/index.js:1:4821',
  events: 214
};

const FAILED_STEP = 'Place order';

/**
 * The lead: the way from the incident to a draft pull request, as three stops on one line. A person asks for the fix,
 * the agent works on the project's runner in the customer's AWS account, and what comes out waits for a review.
 */
export const FIX = {
  title: 'Alert to draft fix PR',
  line: 'Claude Code or Codex checks out the live commit on your AWS runner and opens a draft fix PR.',
  incident: {
    time: '14:02',
    label: 'Incident opens',
    status: 'Open',
    title: `${ERROR.type}: ${ERROR.message}`,
    stack: STACK,
    release: RELEASE.version,
    commit: RELEASE.commit,
    action: 'Fix with AI'
  },
  run: {
    time: '14:06',
    label: 'You click Fix with AI',
    agent: 'Claude Code',
    where: 'on your runner',
    place: 'In your AWS account',
    fact: 'No AWS keys',
    steps: [
      { does: 'Checks out the live commit', detail: RELEASE.commit, code: true, passed: false },
      { does: 'Reads logs and metrics', detail: 'read-only, masked', code: false, passed: false },
      { does: 'Changes the code', detail: ERROR.file, code: true, passed: false },
      { does: 'Runs the tests', detail: '38 passed', code: false, passed: true }
    ]
  },
  pullRequest: {
    time: '14:19',
    label: 'Draft PR opens',
    state: 'Draft',
    repository: 'acme/shop',
    number: 418,
    title: 'Charge guest orders that have no customer record',
    branch: 'stacktape/fix-4k7q2',
    base: 'main',
    file: ERROR.file,
    diff: [
      { sign: '-', text: 'const { id } = order.customer;' },
      { sign: '+', text: 'const id = order.customer?.id;' },
      { sign: '+', text: 'if (!id) return chargeGuest(order);' }
    ],
    fact: 'Nothing deployed'
  },
  next: 'You review and merge'
} as const;

/**
 * The log lines of `api` around the error, as CloudWatch holds them: the bundle's own position in each stack frame.
 * The picture shows these few of the 214 and what they become.
 */
const ERROR_LINES = [
  { level: 'ERROR', text: `${ERROR.type}: ${ERROR.message}` },
  { level: '', text: `    at Q (${ERROR.bundled})` }
] as const;

const REQUESTS = [
  'POST /orders 201 84 ms',
  'GET /health 200 2 ms',
  'GET /products 200 31 ms',
  'GET /health 200 3 ms',
  'GET /cart 200 12 ms'
] as const;

type LogLine = { time: string; level: string; text: string; error: boolean };

/**
 * A request line, then the error and its frame, a second or two apart from 13:51:07. The picture shows the first
 * few of these lines and fades out: there are 214 such errors.
 */
export const ERROR_LOGS = REQUESTS.flatMap((request, index) => {
  const seconds = 7 + index * 3;
  const at = (offset: number) => `13:51:${String(seconds + offset).padStart(2, '0')}`;
  const lines: LogLine[] = [{ time: at(0), level: 'INFO', text: request, error: false }];
  for (const line of ERROR_LINES) lines.push({ time: at(2), level: line.level, text: line.text, error: true });
  return lines;
});

export const ERRORS = {
  title: 'Errors grouped, zero SDK',
  line: 'Stacktape finds runtime errors in your logs and maps stack traces to your TypeScript. No Sentry, no SDK.',
  source: 'CloudWatch logs',
  issue: {
    type: ERROR.type,
    message: ERROR.message,
    bundled: ERROR.bundled.slice(ERROR.bundled.lastIndexOf('/') + 1),
    source: `${ERROR.file}:${ERROR.line}`,
    where: [PROJECT, STAGE, SERVICE],
    events: ERROR.events,
    counted: 'events',
    since: 'since 24m ago'
  }
} as const;

/**
 * The incident as one card in Slack: three signals, the release that was live, the AI assessment that follows within
 * about two minutes, and what the card lets you do. A rollback asks for a confirmation inside the card first.
 */
export const INCIDENT = {
  title: 'One Slack card, quick rollback',
  line: 'Related errors, alarms and failed checks arrive as one Slack card, with the live commit and a rollback.',
  channel: 'incidents',
  sender: 'Stacktape',
  sent: '14:02',
  status: 'Open',
  heading: `${ERROR.type}: ${ERROR.message}`,
  stack: STACK,
  signals: [
    { name: 'Error spike', evidence: `${ERROR.events} events in ${ERROR.file.slice(ERROR.file.lastIndexOf('/') + 1)}` },
    { name: 'High 5xx alarm', evidence: `${SERVICE}: 8.2% of requests` },
    { name: 'Checkout test failed', evidence: `at “${FAILED_STEP}”` }
  ],
  release: {
    label: 'Live release',
    version: RELEASE.version,
    commit: RELEASE.commit,
    deployed: 'deployed 14 min before it opened'
  },
  assessment: {
    label: 'AI assessment',
    after: '2 min later',
    text: `The errors began 3 minutes after ${RELEASE.version} went live. All of them come from ${ERROR.file.slice(ERROR.file.lastIndexOf('/') + 1)}:${ERROR.line}.`
  },
  actions: ['Acknowledge', 'Mute 1 hour'],
  rollback: { action: `Roll back to ${RELEASE.previous}`, fact: 'Asks first' }
} as const;

/**
 * The same minute, seen by two monitors: the uptime check of `/health` from three regions, and the scheduled
 * Playwright test that walks through the checkout. The failed step keeps its screenshot in the stack's bucket.
 */
export const CHECKS = {
  title: 'Health green, checkout broken',
  line: 'Uptime checks from three regions prove the endpoint responds. Scheduled Playwright tests prove users can check out.',
  uptime: {
    kind: 'Uptime check',
    target: 'GET /health',
    status: '200',
    verdict: 'Up',
    fact: 'Up in 3 regions',
    regions: [
      { name: 'us-east-1', latency: '41 ms' },
      { name: 'eu-west-1', latency: '118 ms' },
      { name: 'ap-southeast-1', latency: '203 ms' }
    ]
  },
  test: {
    kind: 'Scheduled Playwright test',
    name: 'checkoutFlow',
    schedule: 'every 5 min',
    verdict: 'Failed',
    steps: ['Open the shop', 'Add to cart', 'Go to checkout', FAILED_STEP],
    error: 'Timed out waiting for “Order confirmed”',
    screenshot: {
      file: '04-place-order-failed.png',
      fact: 'Saved in your S3',
      page: {
        shop: 'acme shop',
        heading: 'Checkout',
        items: [
          { name: 'Canvas tote', price: '$32.00' },
          { name: 'Enamel mug', price: '$16.00' }
        ],
        total: '$48.00',
        banner: 'Something went wrong',
        button: FAILED_STEP
      }
    }
  }
} as const;
