/**
 * Every word and number of the home page's support section, "Support that answers in minutes".
 *
 * The sample is a Slack channel the acme team shares with Stacktape. The shared channel and the priority for feature
 * requests come with the Flexible and Enterprise plans (`apps/docs/content/stacktape-console/billing-and-subscription.mdx`);
 * priority has no delivery dates. The 12-minute average is the owner's figure.
 */

export const HEADLINE = { plain: 'Support that answers', taped: 'in minutes' };

export const OPENER = {
  frame: 'Skip the ticket queue and the support bot.',
  claim:
    'Ask in a shared Slack channel and get an answer from the engineers who built Stacktape in 12 minutes on average.'
};

/** The plans both points come with, said once under the section. */
export const PLANS_NOTE = 'Both come with the Flexible and Enterprise plans.';

/**
 * The lead: one question and its answer, nine minutes apart. What the answer says is how a sleeping stage behaves
 * (`apps/docs/content/managing-costs/sleeping-stages.mdx`): with `whenIdle`, a message in a queue that a sleeping
 * service reads wakes the stage, and without it the stage sleeps outside its awake hours and the message waits.
 * In `text`, what stands between backticks is set as code.
 */
export const THREAD = {
  title: 'Engineers in your Slack',
  line: 'Ask AWS networking, sizing or deploy questions in a channel shared with your team.',
  label: 'Shared Slack channel',
  channel: 'acme-stacktape',
  members: 'acme and Stacktape',
  average: '12 min average reply',
  question: { name: 'Nina', initial: 'N', time: '09:14', text: 'Why did staging wake twice last night?' },
  gap: '9 minutes later',
  answer: {
    name: 'Adam',
    initial: 'A',
    role: 'Stacktape engineer',
    time: '09:23',
    text: [
      'Two retries of the failed `sync-orders` job reached `jobQueue`, at 01:12 and 03:12. With `whenIdle`, a queue message wakes the stage.',
      'If retries can wait until 08:00, remove it:'
    ],
    diff: [
      { text: 'stackConfig:' },
      { text: '  sleep:' },
      { text: '    awakeHours:' },
      { text: '      timezone: UTC' },
      { text: "      from: '08:00'" },
      { text: "      to: '18:00'" },
      { sign: '-', text: '    whenIdle: true' }
    ]
  }
} as const;

/**
 * The roadmap as a queue with the customer's request at its front. Node.js 26 for functions is a runtime Stacktape
 * has today (`nodejs26.x`). The line under the queue names the way to set a CloudFormation property before an option
 * for it exists.
 */
export const REQUESTS = {
  title: 'Your feature requests come first',
  line: 'Need an AWS option that is not wrapped yet? Customer requests go to the front of the roadmap.',
  label: 'Roadmap',
  request: { title: 'Node.js 26 for functions', from: 'Asked in #acme-stacktape', state: 'Shipped' },
  queued: ['Planned work', 'Planned work'],
  meanwhile: {
    before: 'Until an option ships,',
    code: 'overrides',
    after: 'sets any CloudFormation property.',
    href: 'https://docs.stacktape.com/configuration/overrides-and-escape-hatches'
  }
} as const;
