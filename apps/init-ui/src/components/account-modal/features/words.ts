/*
 * Every word the six features versions say, the words inside their drawings included, in the copywriter's slots
 * (G, F1 to F6). `{project}`, `{stage}` and the resources' names come from the session.
 */

import type { Scene } from './scene';

/** G1: the sentence under the title, where a version shows it. */
export const LEAD = 'PENDING G1';

/** G2: the small print. */
export const FINE_PRINT = 'PENDING G2';

export type Point = { label: string; line: string };

/** F1: the three lead features as points; also every version's words on a phone. */
export const POINTS: readonly [Point, Point, Point] = [
  { label: 'PENDING F1 one', line: 'PENDING' },
  { label: 'PENDING F1 two', line: 'PENDING' },
  { label: 'PENDING F1 three', line: 'PENDING' }
];

/** The three drawings, one per lead feature. */
export type Drawing = 'incident' | 'preview' | 'resource';

/** F2.1: the three small pictures' labels and lines. */
export const PICTURES: Readonly<Record<Drawing, Point>> = {
  incident: { label: 'PENDING F2a', line: 'PENDING' },
  preview: { label: 'PENDING F2b', line: 'PENDING' },
  resource: { label: 'PENDING F2c', line: 'PENDING' }
};

/** F2.2 (a): inside the incident card. */
export const INCIDENT = {
  title: 'PENDING title',
  severity: 'Critical',
  status: 'Still failing',
  statusLine: 'PENDING status',
  error: 'PENDING error',
  primary: 'Acknowledge',
  secondary: 'Resolve'
};

/** F2.2 (b): inside the pull request's comment. The number of the pull request is an example. */
export const PREVIEW = {
  pullRequest: 12,
  author: 'stacktape',
  commented: 'commented',
  heading: 'PENDING heading',
  addressOf: (scene: Scene) => `${scene.project}-pr-12.example.com`,
  cost: 'PENDING cost'
};

/** F2.2 (c): inside the resource's page. */
export const RESOURCE = {
  state: 'PENDING state',
  actions: ['PENDING one', 'PENDING two', 'PENDING three']
};

/** F3: the Console window's tabs, in order, each with the drawing it shows and the caption under the window. */
export const WINDOW_TABS: ReadonlyArray<{ tab: string; drawing: Drawing; caption: string }> = [
  { tab: 'Incidents', drawing: 'incident', caption: 'PENDING F3 caption one' },
  { tab: 'Previews', drawing: 'preview', caption: 'PENDING F3 caption two' },
  { tab: 'Resources', drawing: 'resource', caption: 'PENDING F3 caption three' }
];

/** F4: the diagram's caption and its three pinned labels. */
export const STACK = {
  caption: 'PENDING F4 caption',
  failing: { label: 'PENDING failing', line: 'PENDING' },
  actions: { label: 'PENDING actions', line: 'PENDING' },
  preview: { label: 'PENDING preview', line: 'PENDING' }
};

/** A cell of the comparison: a yes, a no, or a few words. */
export type Cell = boolean | string;

/** F5: the comparison's column heads and rows, the account's column first. */
export const COMPARISON: { heads: [string, string]; rows: Array<[string, Cell, Cell]> } = {
  heads: ['With an account', 'Without an account'],
  rows: [
    ['PENDING row one', true, true],
    ['PENDING row two', true, false],
    ['PENDING row three', true, false],
    ['PENDING row four', true, false],
    ['PENDING access', 'One IAM role', 'None'],
    ['PENDING price', 'PENDING', 'Free']
  ]
};

/** F6: the lead-in above the strip and its three moments. */
export const AFTER = {
  lead: 'PENDING F6 lead',
  moments: [
    { moment: 'PENDING push', does: 'PENDING' },
    { moment: 'PENDING pull request', does: 'PENDING' },
    { moment: 'PENDING error', does: 'PENDING' }
  ]
};
