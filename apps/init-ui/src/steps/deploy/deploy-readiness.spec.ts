import { describe, expect, it } from 'bun:test';
import type { SecretEntry } from '../../secrets-model';
import { cleanStage, deployTodos, stackChanges, stackProblemOf, todoText } from './deploy-readiness';

const secret = (variable: string): SecretEntry => ({
  name: variable.toLowerCase(),
  variable,
  kind: 'secret',
  canGenerate: false
});
const place = { stage: 'dev', region: 'eu-west-1', stackName: 'shop-dev', accountId: '1', projectName: 'shop' };
type Target = Parameters<typeof stackProblemOf>[0];
type Blocked = Extract<NonNullable<Target>, { status: 'blocked' }>;
type Updateable = Extract<NonNullable<Target>, { status: 'updateable' }>;
const blocked = (reason: Blocked['reason'], stackStatus?: string): Blocked => ({
  ...place,
  status: 'blocked',
  reason,
  ...(stackStatus === undefined ? {} : { stackStatus })
});
const updateable = (resources?: Array<{ name: string; type: string }>): Updateable => ({
  ...place,
  status: 'updateable',
  stackId: 'id',
  stackStatus: 'UPDATE_COMPLETE',
  ...(resources === undefined ? {} : { resources })
});

const ready = {
  aws: 'connected',
  stage: 'dev',
  target: { ...place, status: 'absent' } satisfies Target,
  missingSecrets: [],
  canSaveSecrets: true,
  needsMigrationChoice: false,
  needsRemovalConsent: false
} as const;
const todos = (change: Partial<Parameters<typeof deployTodos>[0]>) =>
  deployTodos({ ...ready, ...change }).map((todo) => todo.text);

describe('what is left before the deploy', () => {
  it('is nothing when everything is there', () => {
    expect(todos({})).toEqual([]);
  });

  it('is each thing once, in the order of the page', () => {
    expect(
      todos({
        stage: '',
        missingSecrets: [secret('STRIPE_SECRET_KEY'), secret('RESEND_API_KEY')],
        needsMigrationChoice: true,
        needsRemovalConsent: true
      })
    ).toEqual([
      'enter a stage name',
      'enter STRIPE_SECRET_KEY',
      'enter RESEND_API_KEY',
      'choose when migrations run',
      'confirm what will be deleted'
    ]);
  });

  it('does not ask for secrets before there is an AWS account to save them in', () => {
    expect(todos({ aws: 'missing', missingSecrets: [secret('A')] })).toEqual(['sign in to AWS']);
    expect(todos({ aws: 'undecided', missingSecrets: [secret('A')] })).toEqual(['choose an AWS account']);
    expect(todos({ aws: 'expired' })).toEqual(['sign in to AWS again']);
  });

  it('does not ask the customer for what the page is checking', () => {
    expect(todos({ aws: 'checking', target: undefined })).toEqual([]);
    expect(todos({ target: blocked('unsafe-status', 'UPDATE_IN_PROGRESS') })).toEqual([]);
  });

  it('says one thing when one is left, and how many when there are more', () => {
    expect(todoText(deployTodos({ ...ready, stage: '' }))).toEqual({ count: undefined, next: 'enter a stage name' });
    expect(todoText(deployTodos({ ...ready, stage: '', needsMigrationChoice: true })).count).toBe('2 steps left.');
  });
});

describe('what a stack in the way needs', () => {
  it.each([
    [blocked('foreign-stack'), 'name-taken'],
    [blocked('identity-mismatch'), 'name-taken'],
    [blocked('unsafe-status', 'DELETE_IN_PROGRESS'), 'busy'],
    [blocked('unsafe-status', 'ROLLBACK_COMPLETE'), 'broken'],
    [{ ...place, status: 'unverified', detail: '' } satisfies Target, 'unchecked'],
    [updateable(), undefined],
    [undefined, undefined]
  ] as const)('%p → %p', (target, expected) => {
    expect(stackProblemOf(target)).toBe(expected);
  });
});

describe('what an update changes', () => {
  const resources = { app: { type: 'web-service', properties: {} }, files: { type: 'bucket', properties: {} } };
  it('lists what it adds and removes, with what holds data first', () => {
    const running = [
      { name: 'app', type: 'web-service' },
      { name: 'worker', type: 'worker-service' },
      { name: 'db', type: 'relational-database' }
    ];
    expect(stackChanges(updateable(running), resources)).toEqual({
      added: [{ name: 'files', type: 'bucket', holdsData: true }],
      removed: [
        { name: 'db', type: 'relational-database', holdsData: true },
        { name: 'worker', type: 'worker-service', holdsData: false }
      ]
    });
  });

  it('a name that became another type is removed and added', () => {
    const changes = stackChanges(updateable([{ name: 'app', type: 'function' }]), resources);
    expect(changes?.removed.map(({ name, type }) => `${name} ${type}`)).toEqual(['app function']);
    expect(changes?.added.map(({ name }) => name)).toEqual(['app', 'files']);
  });

  it('is unknown when the stack does not say what it runs', () => {
    expect(stackChanges(updateable(), resources)).toBeUndefined();
  });
});

describe('a typed stage name', () => {
  it.each([
    ['dev', 'dev', false],
    ['Dev', 'dev', false],
    ['feature/login', 'feature-logi', true],
    ['-prod', 'prod', true],
    ['staging_2', 'staging-2', true],
    ['', '', false]
  ])('%p → %p', (typed, stage, isChanged) => {
    expect(cleanStage(typed)).toEqual({ stage, isChanged });
  });
});
