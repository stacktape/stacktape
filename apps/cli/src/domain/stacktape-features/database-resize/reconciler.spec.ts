import { describe, expect, test } from 'bun:test';
import {
  type AutoResizeData,
  emptyAutoResizeData,
  readAutoResizeData,
  type ResizeProposal
} from '@helper-lambdas/databaseResize/contract';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import type { StackOperationKind } from '../reconcile';
import { autoResizeReconciler } from './reconciler';

const proposal = (overrides: Partial<ResizeProposal>): ResizeProposal =>
  ({
    proposalId: 'p1',
    resourceName: 'main',
    direction: 'down',
    fromClass: 'db.t4g.small',
    toClass: 'db.t4g.micro',
    approval: 'pending',
    state: 'proposed',
    dueAt: '2026-12-06T03:00:00.000Z',
    startedAt: null,
    ...overrides
  }) as ResizeProposal;

const reconcile = async ({
  data,
  operation = 'deploy',
  removingFeature = false,
  stateExtra = {}
}: {
  data: AutoResizeData | Record<string, unknown>;
  operation?: StackOperationKind;
  removingFeature?: boolean;
  stateExtra?: Partial<FeatureState>;
}) => {
  let state: FeatureState | undefined = { phase: 'idle', data: data as Record<string, unknown>, ...stateExtra };
  const messages: string[] = [];
  await autoResizeReconciler.reconcile({
    operation,
    removingFeature,
    stack: { stackName: 'shop-prod', region: 'eu-west-1', accountId: '1' },
    settings: undefined,
    state,
    updateState: async (update) => {
      const next = update(structuredClone(state));
      if (next) state = next;
    },
    updateOtherState: async () => undefined,
    info: (message) => messages.push(message),
    canFinishLater: () => {},
    cannotFinishLater: () => {},
    settingsAfterOperation: undefined,
    signal: new AbortController().signal,
    deadline: Date.now() + 60_000,
    stateWasReset: false
  });
  return { state: state!, data: readAutoResizeData(state!.data)!, messages };
};

describe('what a deploy, rollback or delete does with autoResize', () => {
  test('a deploy keeps the proposals; one that waits for approval is named with its command', async () => {
    const { data, messages } = await reconcile({ data: { ...emptyAutoResizeData(), proposals: [proposal({})] } });
    expect(data.proposals[0]!.state).toBe('proposed');
    expect(messages.join('\n')).toContain('stacktape database approve p1');
  });

  test('turning autoResize off leaves the proposals and the watch: a deploy that rolls back must find them', async () => {
    const before = {
      ...emptyAutoResizeData(),
      proposals: [proposal({})],
      databases: {
        main: { watch: { proposalId: 'p0', since: '', until: '', backTo: 'db.t4g.small', movedTo: 'db.t4g.micro' } }
      }
    };
    const { data, messages } = await reconcile({ removingFeature: true, data: before });
    expect(data).toEqual(before);
    expect(messages.join('\n')).toContain('will not happen once this deploy succeeds');
  });

  test('a move that is half-way is named; the deploy’s resize hook finishes or refuses it', async () => {
    const running = proposal({ state: 'running', startedAt: '2026-12-01T10:00:00.000Z' });
    const { data, state, messages } = await reconcile({
      data: { ...emptyAutoResizeData(), proposals: [running] },
      stateExtra: { operation: { id: 'move-p1', kind: 'resize', startedAt: '', dueBy: '' } }
    });
    expect(data.proposals[0]!.state).toBe('running');
    expect(state.operation?.id).toBe('move-p1');
    expect(messages.join('\n')).toContain('was moving main from db.t4g.small to db.t4g.micro');
  });

  test('an operation no running move carries any more is cleared', async () => {
    const { state } = await reconcile({
      data: { ...emptyAutoResizeData(), proposals: [proposal({ state: 'ended' })] },
      stateExtra: { phase: 'resizing', operation: { id: 'move-p1', kind: 'resize', startedAt: '', dueBy: '' } }
    });
    expect(state.operation).toBeUndefined();
    expect(state.phase).toBe('idle');
  });

  test('a state written by a newer version stops the operation before it changes anything', async () => {
    await expect(reconcile({ data: { formatVersion: 2 } })).rejects.toThrow('newer version of Stacktape');
  });
});
