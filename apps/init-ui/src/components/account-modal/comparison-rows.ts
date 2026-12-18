import { resourcesOf } from '../../config-resources';
import type { WizardState } from '../../session';

/** A cell: a check mark (`true`), a dash (`false`) or at most three words. */
export type Cell = boolean | string;

type RowText = {
  /** At most 30 characters, as a person would say it. */
  label: string;
  /** The quiet line under the label, at most about 60 characters: what the label leaves open. */
  line: string;
  account: Cell;
  without: Cell;
};

export type Row = RowText & {
  key: string;
  /** One of the strongest rows, all that shows over the form until the table is opened. */
  isStrongest: boolean;
};

/** The texts are for an app with a container and a database; `variants` for the others. */
const ROWS: readonly (Row & { variants?: Record<string, RowText> })[] = [
  {
    key: 'preview',
    isStrongest: true,
    label: 'Preview app per pull request',
    line: 'Own link and database. Sleeps when idle, deleted on merge.',
    account: true,
    without: 'Own pipeline',
    variants: {
      plain: {
        label: 'Preview app per pull request',
        line: 'Own link in the PR. Sleeps when idle, deleted on merge.',
        account: true,
        without: 'Own pipeline'
      }
    }
  },
  {
    key: 'team',
    isStrongest: true,
    label: 'Your whole team can deploy',
    line: 'And read logs, no AWS logins. You set access per project.',
    account: true,
    without: 'Own AWS login'
  },
  {
    key: 'crash',
    isStrongest: true,
    label: 'Why your app or worker crashed',
    line: 'Plain reason, like out of memory, with the logs before it',
    account: true,
    without: 'Logs in terminal',
    variants: {
      functions: {
        label: 'New function errors, one list',
        line: 'Stack trace, logs of that run, the deploy it started with',
        account: true,
        without: 'Logs in terminal'
      }
    }
  },
  {
    key: 'alert',
    isStrongest: true,
    label: 'Slack tells you what broke',
    line: 'New errors or alarms, and which deploy was live',
    account: true,
    without: 'Your own alarms'
  },
  {
    key: 'rollback',
    isStrongest: true,
    label: 'Roll back in browser or Slack',
    line: 'See who deployed what, and what you undo. Data is kept.',
    account: true,
    without: 'In the terminal'
  },
  {
    key: 'costs',
    isStrongest: false,
    label: 'What each part really costs',
    line: 'Each service and database, daily, next to last month',
    account: true,
    without: 'Monthly estimate'
  },
  {
    key: 'push',
    isStrongest: false,
    label: 'Deploys when you merge',
    line: 'Any branch to any stage. No pipeline file to maintain.',
    account: true,
    without: 'Own pipeline file'
  }
];

const CONTAINERS = new Set([
  'web-service',
  'private-service',
  'worker-service',
  'multi-container-workload',
  'batch-job'
]);
const DATABASES = new Set(['relational-database', 'dynamo-db-table', 'mongo-db-atlas-cluster']);

/** The rows for this app, worded for what it runs. */
export const comparisonRows = (state: WizardState): Row[] => {
  const types = Object.values(resourcesOf(state)).map(({ type }) => type);
  const variantOf: Record<string, string | undefined> = {
    crash: types.some((type) => CONTAINERS.has(type)) ? undefined : 'functions',
    preview: types.some((type) => DATABASES.has(type)) ? undefined : 'plain'
  };
  return ROWS.map(({ key, isStrongest, variants, ...own }) => {
    const { label, line, account, without } = variants?.[variantOf[key] ?? ''] ?? own;
    return { key, isStrongest, label, line, account, without };
  });
};

export const WORDS = {
  caption: 'What you get with a Stacktape account and without one.',
  withAccount: 'With an account',
  withoutAccount: 'Without an account',
  /** What a screen reader says for a check mark and a dash, after the column's head. */
  yes: 'Included',
  no: 'Not included',
  /** What an account costs. */
  closing:
    'Free while your Stacktape apps cost under $200 a month on AWS. No card, no seat fee. Above that, 29% or less: $1,000 on AWS adds $290.',
  /** Over the form: opens the rows left out, and closes them again. */
  showMore: (count: number) => `Show ${count} more`,
  showFewer: 'Show fewer'
};
