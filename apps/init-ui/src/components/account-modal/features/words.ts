/*
 * Every word the six features versions say, the words inside their drawings included, in the copywriter's slots
 * (G, F1 to F6; `neon-modal-features.md`, 15 Dec). `{project}`, `{stage}` and the resources' names come from the
 * session. G1, a sentence under the title, is "none" in every version.
 */

import type { Scene } from './scene';

/** G2: the small print, in every version but the comparison, which has rows for the price and the access. */
export const FINE_PRINT =
  'Free up to $200/month of managed AWS spend. This deploy connects your AWS account by adding one IAM role.';

export type Point = { label: string; line: string };

/** F1: the three lead features as points; also the versions with pictures, on a phone. */
export const POINTS: readonly [Point, Point, Point] = [
  { label: 'Error tracking, no SDK', line: 'Grouped from logs by release, with Slack and email alerts.' },
  { label: 'GitHub deploys and PR previews', line: 'Builds in your AWS. Previews sleep and delete on close.' },
  {
    label: 'Operate without the AWS console',
    line: 'Read logs, invoke functions, open container shells, and browse tables.'
  }
];

/** The drawings, one per feature: the three lead ones, and the costs the Console window has a tab for. */
export type Drawing = 'incident' | 'preview' | 'resource' | 'costs';

/** F2.1: the three small pictures' labels and lines. */
export const PICTURES: Readonly<Record<Exclude<Drawing, 'costs'>, Point>> = {
  incident: { label: 'Error alerts, no SDK', line: 'Grouped from logs; alerts go to Slack or email.' },
  preview: { label: 'GitHub deploys and previews', line: 'Builds in your AWS; previews delete when PRs close.' },
  resource: { label: 'Skip the AWS console', line: 'Open logs, invoke functions, browse tables, or retry queues.' }
};

/** The tag in the corner of a drawing whose numbers are made up. */
export const EXAMPLE = 'Example';

/** F2.2 (a) and F3 tab 1: inside the incident. */
export const INCIDENT = {
  title: 'API error rate above 5%',
  severity: 'Critical',
  status: 'Still failing',
  statusRest: '12m · since release v4',
  error: 'TypeError: Cannot read properties of undefined',
  events: '34 events · Open in Logs',
  button: 'Acknowledge'
};

/** F2.2 (b) and F3 tab 2: inside Stacktape's comment on a pull request. Its number and amounts are examples. */
export const PREVIEW = {
  pullRequest: 14,
  /** The comment's sender, in the three pictures; the window's tab says where it is instead. */
  sender: 'stacktape',
  where: 'GitHub',
  liveLabel: 'Preview live:',
  addressOf: (scene: Scene) => `https://pr-14.${scene.project}.example`,
  cost: 'Estimated preview cost: about $0.42 (asleep for 19 hours)',
  deletes: 'Deletes automatically when this PR closes.'
};

/** What a resource's page offers, by what the resource is, so the buttons stay true for the one shown. */
export type ResourceKind = 'container' | 'function' | 'database' | 'bucket' | 'queue';

/** F2.2 (c) and F3 tab 3: inside a resource's page. */
export const RESOURCE = {
  actions: {
    container: ['Logs', 'Open shell', 'Restart', 'Stop reason'],
    function: ['Logs', 'Invoke', 'Saved events', 'Settings'],
    database: ['Tables', 'Logs', 'Settings'],
    bucket: ['Files', 'Logs', 'Settings'],
    queue: ['Failed messages', 'Retry', 'Logs']
  } satisfies Record<ResourceKind, string[]>,
  health: 'Healthy',
  state: 'Running'
};

/** F3 tab 4: inside the costs. The amounts are examples, the largest on the project's first resource. */
export const COSTS = {
  page: 'Costs',
  total: '$31.40 this month',
  budget: 'Budget $50',
  /** Spent and budget, for the bar under the total. */
  share: 31.4 / 50,
  amounts: ['$28.10', '$3.30'],
  footnote: 'Updated daily from AWS'
};

/** F3: the Console window's tabs, in order, each with the drawing it shows and the caption under the window. */
export const WINDOW_TABS: ReadonlyArray<{ tab: string; drawing: Drawing; caption: string }> = [
  { tab: 'Errors', drawing: 'incident', caption: 'Errors grouped from logs with no SDK. Alert via Slack or email.' },
  { tab: 'GitHub deploys', drawing: 'preview', caption: 'Push to deploy in your AWS; every PR gets a preview.' },
  {
    tab: 'Resources',
    drawing: 'resource',
    caption: 'Operate every resource in one place, without opening the AWS console.'
  },
  { tab: 'Costs', drawing: 'costs', caption: 'Track AWS spend by project, stage, and resource, with budget alerts.' }
];

/** F4: the diagram's caption and its three pinned labels. */
export const STACK = {
  captionOf: (scene: Scene) => `Your ${scene.project} stack in the Console after this deploy.`,
  failing: { label: 'Errors grouped, no SDK', line: 'Tied to release; Slack or email' },
  preview: { label: 'GitHub push and PR previews', line: 'Sleeps when idle, deletes on close' },
  operated: { label: 'Skip the AWS console', line: 'Logs, shell, invoke, and database tables' },
  /** The diagram's own mark under the failing resource, as the Console words it. */
  incident: 'Open incident'
};

/** A cell of the comparison: a yes, a no, or a few words. */
export type Cell = boolean | string;

/** F5: the comparison's column heads and rows, the account's column first. */
export const COMPARISON: { heads: [string, string]; rows: Array<[string, Cell, Cell]> } = {
  heads: ['With an account', 'Without an account'],
  rows: [
    ['Same app and AWS resources', true, true],
    ['Error tracking, no SDK', true, false],
    ['GitHub deploys and PR previews', true, false],
    ['Resource pages (no AWS console)', true, false],
    ['Stacktape access to AWS', 'One IAM role', 'None'],
    ['Stacktape price (managed AWS)', 'Free up to $200/mo', 'Free']
  ]
};

/** F6: the lead-in above the strip and its three moments. */
export const AFTER = {
  lead: 'After this deploy',
  moments: [
    { moment: 'An error hits your logs', does: 'Groups it by release, no SDK; alerts Slack or email.' },
    { moment: 'You push to GitHub', does: 'Builds in your AWS; each PR gets a preview stack.' },
    { moment: 'You debug a live resource', does: 'Logs, test invokes, shells, and tables without the AWS console.' }
  ]
};
