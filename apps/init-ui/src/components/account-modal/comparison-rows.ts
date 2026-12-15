import type { IconType } from 'react-icons';
import { BiDollarCircle, BiGitBranch, BiLockAlt, BiPulse } from 'react-icons/bi';

/** A cell: a check mark (`true`), a dash (`false`) or at most three words. */
export type Cell = boolean | string;

export type Row = {
  /** At most five words. */
  label: string;
  /** One line behind the row's help mark: a setup step, or what the label alone leaves open. */
  detail?: string;
  account: Cell;
  without: Cell;
  /** One of the strongest rows, all that shows over the form until the table is opened. */
  isStrongest?: boolean;
};

type Group = { head: string; icon: IconType; rows: Row[] };

/** The table's groups, in the order a person about to deploy cares about. Add or remove a row here. */
export const GROUPS: readonly Group[] = [
  {
    head: 'Deploy and ship',
    icon: BiGitBranch,
    rows: [
      { label: 'Same deploy to your AWS', account: true, without: true, isStrongest: true },
      { label: 'Code deploys in seconds', account: true, without: true },
      {
        label: 'GitHub push deploys',
        detail: 'Connect GitHub and add a rule; builds run in your AWS.',
        account: true,
        without: false
      },
      {
        label: 'PR previews with cost receipt',
        detail: 'Add a PR rule; previews sleep when idle and delete on close.',
        account: true,
        without: false,
        isStrongest: true
      }
    ]
  },
  {
    head: 'Debug and operate',
    icon: BiPulse,
    rows: [
      { label: 'Live diagram of your stack', account: true, without: false },
      {
        label: 'Error tracking, no SDK',
        detail: 'Groups log errors by deploy; added during a signed-in deploy.',
        account: true,
        without: false,
        isStrongest: true
      },
      { label: 'Run functions with real events', account: true, without: false },
      {
        label: 'Incidents handled in Slack',
        detail: 'Install the Slack app for one live message per grouped incident.',
        account: true,
        without: false
      }
    ]
  },
  {
    head: 'Costs and security',
    icon: BiDollarCircle,
    rows: [
      { label: 'Price before every deploy', account: true, without: true },
      {
        label: 'Real AWS bill per resource',
        detail: 'Actual daily AWS spend; first numbers arrive about a day later.',
        account: true,
        without: false
      },
      { label: '11 security checks per deploy', account: true, without: true },
      { label: 'Nightly vulnerability checks', account: true, without: false }
    ]
  },
  {
    head: 'Access and price',
    icon: BiLockAlt,
    rows: [
      { label: 'Stacktape access to AWS', account: 'One IAM role', without: 'None', isStrongest: true },
      {
        label: 'Stacktape price (managed AWS)',
        detail: 'Free up to $200/month of managed AWS spend; CLI is MIT-licensed.',
        account: 'Free under $200/mo',
        without: 'Free (MIT)',
        isStrongest: true
      }
    ]
  }
];

export const WORDS = {
  caption: 'Features, AWS access, and price with and without a Stacktape account.',
  withAccount: 'With an account',
  withoutAccount: 'Without an account',
  /** What a screen reader says for a check mark and a dash, after the column's head. */
  yes: 'Included',
  no: 'Not included',
  closing: 'Also in the Console: queue retries, nightly savings, and CloudTrail audit logs.',
  /** Over the form: opens the rows left out, and closes them again. */
  showMore: (count: number) => `Show ${count} more features`,
  showFewer: 'Show fewer features'
};
