/**
 * Every word and number of the home page's support section, "Support that answers in minutes".
 *
 * The sample is a Slack channel the acme team shares with Stacktape. The shared channel and the priority for feature
 * requests come with the Flexible and Enterprise plans (`apps/docs/content/stacktape-console/billing-and-subscription.mdx`),
 * which the two pictures say on their bars; priority has no delivery dates. The 12-minute average in the opener is
 * the owner's figure.
 */

export const HEADLINE = { plain: 'Support that answers', taped: 'in minutes' };

export const OPENER = {
  frame: "When something breaks on AWS, a ticket queue and a support bot don't help.",
  claim: 'Ask in a shared Slack channel. The engineers who build Stacktape reply in 12 minutes on average.'
};

/** The plans the shared channel and the request priority come with, said on the bar of each of the two pictures. */
const PLANS = 'Flexible and Enterprise';
const CHANNEL = 'acme-stacktape';

/**
 * The lead: one question and its answer in the team's Slack, nine minutes apart. What the answer says is how a
 * sleeping stage behaves (`apps/docs/content/managing-costs/sleeping-stages.mdx`): with `whenIdle`, a message in a
 * queue that a sleeping service reads wakes the stage, and without it the stage sleeps outside its awake hours and the
 * message waits. In `text`, what stands between backticks is set as code.
 */
export const THREAD = {
  title: 'Engineers in your Slack',
  line: 'Ask about AWS networking, sizing, or deploy issues in a Slack channel shared with your team.',
  workspace: 'Acme',
  channels: ['general', 'deploys', 'aws-costs', 'incidents', CHANNEL],
  channel: CHANNEL,
  plans: PLANS,
  question: { name: 'Nina', initial: 'N', time: '09:14', text: 'Why did staging wake twice last night?' },
  gap: '9 minutes later',
  answer: {
    name: 'Adam',
    initial: 'A',
    role: 'Stacktape engineer',
    time: '09:23',
    text: 'Failed `sync-orders` retries hit `jobQueue` twice. With `whenIdle` enabled, queue messages wake the stage. If those retries can wait until morning, remove it:',
    diff: [{ text: 'sleep:' }, { sign: '-', text: '  whenIdle: true' }]
  }
} as const;

/**
 * The roadmap as a queue with the customer's request at its front. Node.js 26 for functions is a runtime Stacktape
 * has today (`nodejs26.x`). The work behind it is drawn as bars: what it is does not matter here. `width` is how long
 * each bar is, as a share of its row.
 */
export const REQUESTS = {
  title: 'Your feature requests come first',
  line: 'We put customer requests for missing AWS options at the front of the roadmap.',
  label: 'Roadmap',
  plans: PLANS,
  request: { title: 'Node.js 26 for functions', from: `Asked in #${CHANNEL}`, state: 'Shipped' },
  planned: [{ width: 0.62 }, { width: 0.44 }, { width: 0.7 }]
} as const;

/**
 * A config error as the CLI prints it (`apps/cli/src/app/tui-manager/format/errors.ts` and
 * `domain/config-manager/utils/zod-validator.ts`): the kind of error, the file, the resource, the line with what is
 * wrong on it, a hint with the fix, and the lines of the file around it. `frame` is those lines, the wrong one marked.
 */
export const ERRORS = {
  title: 'Errors that point to the fix',
  line: 'The CLI prints the file, resource, and line, with a hint when it knows the fix.',
  command: 'stacktape deploy',
  label: 'Config Validation Error',
  file: 'stacktape.yml',
  resource: 'api',
  lineNumber: 14,
  problem: { says: 'Unknown property:', what: 'memmory' },
  hint: { says: 'Hint: Did you mean', what: 'memory' },
  frame: [
    { number: 13, code: '  cpu: 0.5', wrong: false },
    { number: 14, code: '  memmory: 1024', wrong: true }
  ]
} as const;

/**
 * A row of the starter gallery and one starter opened. The tiles are starter projects in
 * `apps/cli/starter-projects`, each by the stack it sets up; the first is the one picked, and `files` is what its
 * folder holds: the app's code and the Stacktape config beside it.
 */
export const STARTERS = {
  title: '60+ working starter projects',
  line: 'Run `stacktape init --starter-id <id>` to set up a complete app with its Stacktape config.',
  picked: 'nextjs-serverless',
  projects: ['Next.js', 'Hono API', 'FastAPI + Postgres', 'SvelteKit', 'Django + Postgres'],
  files: [
    { name: 'src/', note: 'App code', config: false },
    { name: 'next.config.ts', note: null, config: false },
    { name: 'package.json', note: null, config: false },
    { name: 'stacktape.ts', note: 'Config', config: true }
  ]
} as const;
