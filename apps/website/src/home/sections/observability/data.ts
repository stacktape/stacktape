/**
 * Every word and number of the home page's observability section, "From alert to fix PR".
 *
 * One afternoon of acme-shop's production stage runs through the first four pictures. Release v000042 (commit 9f3a2c1)
 * goes live at 13:48 and breaks `charge()` for orders without a customer. The errors are grouped into one issue, the
 * incident reaches Slack at 14:02, someone asks for a fix and a draft pull request opens. All the while `GET /health`
 * answers 200, and the scheduled checkout test is what fails. The last two pictures are the same stage on another
 * day: a slow request's trace, and a look into its private database. The values are illustrations.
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
 * The lead: from the incident to a draft pull request. A person asks for the fix, the agent works on the project's
 * runner in the customer's AWS account, and what comes out is a draft that waits for a review: nothing is deployed.
 * `diff` is the change with a line of the function around it on each side.
 */
export const FIX = {
  title: 'Alert to draft fix PR',
  line: 'Claude Code or Codex checks out the live commit on your AWS runner and opens a draft fix PR.',
  incident: { title: `${ERROR.type}: ${ERROR.message}`, action: 'Fix with AI' },
  run: {
    agent: 'Claude Code',
    where: 'on your AWS runner',
    steps: [
      { does: 'Checks out the live commit', detail: RELEASE.commit },
      { does: 'Reads logs and metrics', detail: '' },
      { does: 'Changes the code', detail: '' },
      { does: 'Runs the tests', detail: '38 passed' },
      { does: 'Opens a draft pull request', detail: '' }
    ]
  },
  pullRequest: {
    state: 'Draft',
    repository: 'acme/shop',
    number: 418,
    title: 'Charge guest orders that have no customer record',
    file: ERROR.file,
    diff: [
      { sign: ' ', text: 'export async function charge(order: Order) {' },
      { sign: '-', text: '  const { id } = order.customer;' },
      { sign: '+', text: '  const id = order.customer?.id;' },
      { sign: '+', text: '  if (!id) return chargeGuest(order);' },
      { sign: ' ', text: '  return payments.charge(id, order.total);' }
    ]
  }
} as const;

/**
 * The log lines of `api` around the error, as CloudWatch holds them: the bundle's own position in each stack frame.
 * The picture shows these few of the 214 and what they become.
 */
const ERROR_LINES = [
  { level: 'ERROR', text: `${ERROR.type}: ${ERROR.message}` },
  { level: '', text: `    at Q (${ERROR.bundled})` }
] as const;

const REQUESTS = ['POST /orders 201 84 ms', 'GET /health 200 2 ms', 'GET /products 200 31 ms'] as const;

type LogLine = { time: string; level: string; text: string; error: boolean };

/** A request line, then the error and its frame, a second or two apart from 13:51:07. */
const ERROR_LOGS = REQUESTS.flatMap((request, index) => {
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
  service: SERVICE,
  lines: ERROR_LOGS,
  issue: {
    type: ERROR.type,
    message: ERROR.message,
    bundled: ERROR.bundled.slice(ERROR.bundled.lastIndexOf('/') + 1),
    source: `${ERROR.file}:${ERROR.line}`,
    events: ERROR.events,
    counted: 'events'
  }
} as const;

/**
 * The incident as one message in Slack: three signals held together, the release that was live, and the rollback.
 * In the real message the rollback is chosen from the message's menu and then asks for this confirmation, with the
 * name of who asked, before anything is deployed.
 */
export const INCIDENT = {
  title: 'One Slack card, quick rollback',
  line: 'Related errors, alarms and failed checks arrive as one Slack card, with the live commit and a rollback.',
  channel: 'incidents',
  sender: 'Stacktape',
  sent: '14:02',
  status: 'Open',
  stack: STACK,
  signals: [
    { name: 'Error spike', evidence: `${ERROR.events} events` },
    { name: 'High 5xx alarm', evidence: '8.2% of requests' },
    { name: 'Checkout test failed', evidence: `“${FAILED_STEP}”` }
  ],
  release: { label: 'Live release', version: RELEASE.version, commit: RELEASE.commit },
  rollback: {
    asks: 'Roll back to',
    version: RELEASE.previous,
    by: 'Requested by maria',
    confirm: 'Confirm rollback',
    cancel: 'Cancel'
  }
} as const;

/**
 * The same minute, seen by two monitors: the uptime check of `/health` from three regions, and the scheduled
 * Playwright test that walks through the checkout and fails at its last step. `page` is what the test's browser
 * showed at that step, redrawn.
 */
export const CHECKS = {
  title: 'Health green, checkout broken',
  line: 'Uptime checks from three regions prove the endpoint responds. Scheduled Playwright tests prove users can check out.',
  uptime: { target: 'GET /health', status: '200', fact: 'Up in 3 regions' },
  test: {
    name: 'checkoutFlow',
    kind: 'Playwright, every 5 min',
    verdict: 'Failed',
    steps: ['Open the shop', 'Add to cart', 'Go to checkout', FAILED_STEP],
    page: {
      address: 'acme-shop.com/checkout',
      items: [
        { name: 'Canvas tote', price: '$32.00' },
        { name: 'Enamel mug', price: '$16.00' }
      ],
      total: '$48.00',
      banner: 'Something went wrong',
      button: FAILED_STEP
    }
  }
} as const;

/**
 * One slow request as its trace: the spans of `POST /orders` with when each started and ended, in milliseconds. The
 * query on `mainDb` is most of the request. Traces are stored by X-Ray in the customer's AWS account and are opt-in;
 * a container sends them through the OpenTelemetry SDK, so nothing here calls them automatic.
 */
export const TRACES = {
  title: 'Logs and traces stay in AWS',
  line: 'Read your CloudWatch logs, metrics and X-Ray traces in the Console. No per-GB vendor markup.',
  kind: 'X-Ray trace',
  total: 412,
  unit: 'ms',
  spans: [
    { service: SERVICE, does: 'POST /orders', from: 0, to: 412, slow: false },
    { service: 'cache', does: 'GET cart:1042', from: 6, to: 10, slow: false },
    { service: 'mainDb', does: 'SELECT orders', from: 18, to: 358, slow: true },
    { service: 'jobQueue', does: 'SendMessage', from: 364, to: 382, slow: false }
  ]
} as const;

/**
 * A look into the stage's private database and into a running container, from a terminal. The query runs through
 * the stack's bastion over AWS Systems Manager and accepts only statements that read. The rows are the last three
 * orders, the newest the one that failed.
 */
export const INSPECT = {
  title: 'Inspect production without SSH',
  line: 'Run read-only SQL on a private database or open a shell in a running container over SSM. No SSH keys.',
  stage: `${PROJECT} · ${STAGE}`,
  query: {
    command: 'stacktape query sql mainDb',
    sql: '"select * from orders limit 3"',
    reached: 'Read-only, over SSM',
    columns: ['id', 'status', 'total'],
    rows: [
      ['1042', 'failed', '48.00'],
      ['1041', 'paid', '32.00'],
      ['1040', 'paid', '16.00']
    ]
  },
  shell: 'stacktape container shell api'
} as const;
