import { feeBandFor, FREE_PLAN_MONTHLY_LIMIT_USD, flexibleFeeUsd } from '@stacktape/console-api/billing';
import { resourcesOf } from '../../config-resources';
import type { WizardState } from '../../session';
import { estimateOf, money } from '../../steps/review-costs';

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

/** The texts are for an app with a container and a database that stays in the Free plan; `variants` for the others. */
const ROWS: readonly (Row & { variants?: Record<string, RowText> })[] = [
  {
    key: 'team',
    isStrongest: true,
    label: 'Teammates deploy without you',
    line: 'No AWS login needed. You choose who deploys what.',
    account: true,
    without: 'Own AWS login'
  },
  {
    key: 'crash',
    isStrongest: true,
    label: 'Why your app crashed',
    line: 'Plain reason, like out of memory, with the logs before it',
    account: true,
    without: 'Logs in terminal',
    variants: {
      functions: {
        label: 'Why a function failed',
        line: 'Stack trace, request logs, and the deploy it started with',
        account: true,
        without: 'Logs in terminal'
      }
    }
  },
  {
    key: 'rollback',
    isStrongest: true,
    label: 'Undo a bad deploy',
    line: 'See what will change back before you confirm. Data stays.',
    account: 'One click',
    without: 'Terminal rollback'
  },
  {
    key: 'costs',
    isStrongest: false,
    label: 'What each part really costs',
    line: 'Actual AWS charges, updated daily for this app',
    account: true,
    without: 'Monthly estimate'
  },
  {
    key: 'preview',
    isStrongest: false,
    label: 'Test copy per pull request',
    line: 'Gets its own empty database, deleted on merge or close',
    account: true,
    without: false,
    variants: {
      plain: {
        label: 'Test copy per pull request',
        line: 'Updates on each push, deleted on merge or close',
        account: true,
        without: false
      }
    }
  },
  {
    key: 'fee',
    isStrongest: true,
    label: 'Stacktape fee for this app',
    line: 'About {monthly} on AWS. Above $200 a month, we add 29% or less.',
    account: '$0, no card',
    without: 'Free, no limit',
    variants: {
      over: {
        label: 'Stacktape fee for this app',
        line: '{rate} of {monthly} AWS cost, only if you upgrade. No card.',
        account: '{fee}/month',
        without: 'Free, no limit'
      },
      unknown: {
        label: 'Stacktape fee',
        line: 'Above $200 a month on AWS, we add 29% or less. No card.',
        account: 'Free under $200',
        without: 'Free, no limit'
      }
    }
  },
  {
    key: 'access',
    isStrongest: true,
    label: 'Access to your AWS account',
    line: 'The features above need an admin role. Remove it anytime.',
    account: 'Admin if connected',
    without: 'None'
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

/** The rows for this app: what Stacktape costs for it, and what it runs. */
export const comparisonRows = (state: WizardState): Row[] => {
  const types = Object.values(resourcesOf(state)).map(({ type }) => type);
  const total = estimateOf(state)?.total;
  const variantOf: Record<string, string | undefined> = {
    fee: total === undefined ? 'unknown' : total > FREE_PLAN_MONTHLY_LIMIT_USD ? 'over' : undefined,
    crash: types.some((type) => CONTAINERS.has(type)) ? undefined : 'functions',
    preview: types.some((type) => DATABASES.has(type)) ? undefined : 'plain'
  };
  const fill = <T extends Cell>(text: T) =>
    (typeof text === 'string' && total !== undefined
      ? text
          .replace('{monthly}', money(total))
          .replace('{fee}', money(Math.round(flexibleFeeUsd(total))))
          .replace('{rate}', `${feeBandFor(total).percentage}%`)
      : text) as T;
  return ROWS.map(({ key, isStrongest, variants, ...own }) => {
    const { label, line, account, without } = variants?.[variantOf[key] ?? ''] ?? own;
    return { key, isStrongest, label: fill(label), line: fill(line), account: fill(account), without: fill(without) };
  });
};

export const WORDS = {
  caption: 'What you get with a Stacktape account and without one.',
  withAccount: 'With an account',
  withoutAccount: 'Without an account',
  /** What a screen reader says for a check mark and a dash, after the column's head. */
  yes: 'Included',
  no: 'Not included',
  closing:
    'Both deploy the same separate stack. Your other AWS resources stay untouched and never add to the fee.' as string,
  /** Over the form: opens the rows left out, and closes them again. */
  showMore: (count: number) => `Show ${count} more`,
  showFewer: 'Show fewer'
};
