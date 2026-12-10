/**
 * What the Deploy step still needs from the customer, and what a deploy over a running stack changes.
 *
 * Pure functions over the session state, so the rules are checked with tables rather than through a browser.
 */

import type { ConfigResources } from '../../config-resources';
import type { SecretEntry } from '../../secrets-model';
import type { WizardState } from '../../session';

export type SectionId = 'aws' | 'secrets' | 'migrations';

type Target = NonNullable<WizardState['deployTarget']>;

/** One thing the customer still has to do: what it is called, and the control that does it (an element id). */
export type Todo = { section: SectionId | 'summary'; text: string; field: string };

/** The ids of the controls a todo points at. */
export const FIELD = {
  aws: 'deploy-aws-path',
  stage: 'deploy-stage',
  stack: 'deploy-stack',
  migration: 'deploy-migration-choice',
  removals: 'deploy-removals',
  secret: (name: string) => `secret-value-${name}`
} as const;

/** Why a stack the deploy would go to is in the way, by what gets it out of the way. */
export type StackProblem = 'name-taken' | 'busy' | 'broken' | 'unchecked';

export const stackProblemOf = (target: WizardState['deployTarget']): StackProblem | undefined => {
  if (target?.status === 'unverified') return 'unchecked';
  if (target?.status !== 'blocked') return undefined;
  if (target.reason === 'foreign-stack' || target.reason === 'identity-mismatch') return 'name-taken';
  return target.reason === 'unsafe-status' && target.stackStatus?.endsWith('_IN_PROGRESS') === true ? 'busy' : 'broken';
};

/**
 * Everything left for the customer, in the order of the page. The Deploy button goes to the first one. What is being
 * checked by itself is not in the list.
 */
export const deployTodos = ({
  aws,
  stage,
  target,
  missingSecrets,
  canSaveSecrets,
  needsMigrationChoice,
  needsRemovalConsent
}: {
  /** `checking` while the credentials or the account are being looked up. */
  aws: 'checking' | 'connected' | 'missing' | 'expired' | 'refused';
  stage: string;
  target: WizardState['deployTarget'];
  /** The secrets that have no value yet. */
  missingSecrets: readonly SecretEntry[];
  /** False when the CLI cannot save secrets from the page: they are created with commands. */
  canSaveSecrets: boolean;
  needsMigrationChoice: boolean;
  needsRemovalConsent: boolean;
}): Todo[] => {
  const todos: Todo[] = [];
  if (aws === 'missing') todos.push({ section: 'aws', field: FIELD.aws, text: 'connect AWS' });
  if (aws === 'expired') todos.push({ section: 'aws', field: FIELD.aws, text: 'sign in to AWS again' });
  if (aws === 'refused') todos.push({ section: 'aws', field: FIELD.aws, text: 'use an AWS login that works' });
  if (aws === 'connected') {
    if (stage === '') todos.push({ section: 'aws', field: FIELD.stage, text: 'enter a stage name' });
    else {
      const problem = stackProblemOf(target);
      if (problem === 'name-taken') {
        todos.push({ section: 'aws', field: FIELD.stage, text: 'pick another stage name' });
      } else if (problem === 'broken') {
        todos.push({ section: 'aws', field: FIELD.stack, text: 'fix the stack that is in the way' });
      } else if (problem === 'unchecked') {
        todos.push({ section: 'aws', field: FIELD.stack, text: 'check the stack again' });
      }
    }
  }
  if (!canSaveSecrets && missingSecrets.length > 0) {
    todos.push({ section: 'secrets', field: 'deploy-secrets', text: 'create the secrets in AWS' });
  } else if (aws === 'connected') {
    for (const entry of missingSecrets) {
      todos.push({ section: 'secrets', field: FIELD.secret(entry.name), text: `enter ${entry.variable}` });
    }
  }
  if (needsMigrationChoice) {
    todos.push({ section: 'migrations', field: FIELD.migration, text: 'choose when migrations run' });
  }
  if (needsRemovalConsent) {
    todos.push({ section: 'summary', field: FIELD.removals, text: 'confirm what is deleted' });
  }
  return todos;
};

/** "Next: enter STRIPE_SECRET_KEY", with how many things are left when there are more. */
export const todoText = (todos: readonly Todo[]): { count: string | undefined; next: string } => ({
  count: todos.length > 1 ? `${todos.length} things left.` : undefined,
  next: todos[0]?.text ?? ''
});

/** Resources whose deletion deletes data people put there. A site's files are built again, so they are not here. */
const HOLDS_DATA: ReadonlySet<string> = new Set([
  'relational-database',
  'mongo-db-atlas-cluster',
  'dynamo-db-table',
  'redis-cluster',
  'upstash-redis',
  'bucket',
  'efs-filesystem',
  'open-search-domain',
  'user-auth-pool',
  'sqs-queue',
  'convex'
]);

export type ChangedResource = { name: string; type: string; holdsData: boolean };

/**
 * What an update adds to and removes from the stack, by name; a name whose type changed is both. Undefined when the
 * stack does not say what it runs. Removed resources that hold data come first.
 */
export const stackChanges = (
  target: Extract<Target, { status: 'updateable' }>,
  resources: ConfigResources
): { added: ChangedResource[]; removed: ChangedResource[] } | undefined => {
  if (target.resources === undefined) return undefined;
  const running = new Map(target.resources.map(({ name, type }) => [name, type]));
  const named = (name: string, type: string): ChangedResource => ({ name, type, holdsData: HOLDS_DATA.has(type) });
  return {
    added: Object.entries(resources)
      .filter(([name, { type }]) => running.get(name) !== type)
      .map(([name, { type }]) => named(name, type)),
    removed: [...running]
      .filter(([name, type]) => resources[name]?.type !== type)
      .map(([name, type]) => named(name, type))
      .toSorted((left, right) => Number(right.holdsData) - Number(left.holdsData))
  };
};

/**
 * Whole-dollar amounts that add up to their rounded total: each is rounded down, and the dollars left over go to the
 * amounts that lost the most. An amount under a dollar keeps its cents, as the total does.
 */
export const addUp = (amounts: Readonly<Record<string, number>>, total: number): Record<string, number> => {
  const entries = Object.entries(amounts);
  const rounded = new Map(entries.map(([name, amount]) => [name, Math.floor(amount)]));
  let missing = Math.round(total) - [...rounded.values()].reduce((sum, amount) => sum + amount, 0);
  for (const [name] of entries.toSorted(([, left], [, right]) => (right % 1) - (left % 1))) {
    if (missing <= 0) break;
    rounded.set(name, rounded.get(name)! + 1);
    missing -= 1;
  }
  return Object.fromEntries(rounded);
};

/**
 * A stage name as it is typed: lower case, with spaces, slashes, dots and underscores as dashes and anything else
 * dropped. `isChanged` says the name is not what was typed, so the page can say which characters work.
 */
export const cleanStage = (typed: string): { stage: string; isChanged: boolean } => {
  const lower = typed.toLowerCase();
  const stage = lower
    .replace(/[\s/._]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-/, '')
    .slice(0, 12);
  return { stage, isChanged: stage !== lower };
};
