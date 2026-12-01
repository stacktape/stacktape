import { describe, expect, test } from 'bun:test';
import type { StackInfoMap } from '@domain-services/stack-info/types';
import { createMemoryRecordStore } from '@helper-lambdas/stage-runtime/memory-record-store.fixture';
import { buildStageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import {
  type StageStateRecord,
  emptyStageState,
  StaleGenerationError,
  updateFeatureState
} from '@helper-lambdas/stage-runtime/stage-state';
import { CliError } from '@utils/errors';
import {
  type StageReconciler,
  type StageReconcilerContext,
  featuresOfTemplate,
  findDeployedInternalWorkflows,
  reconcileStage
} from './reconcile';

const settings = buildStageSettingsRecord({
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
  alertChannels: [],
  features: { example: {}, 'stage-power': {} }
});

const stackInfo = (withFeature = true): StackInfoMap =>
  ({
    metadata: withFeature ? { stageSettingsRevision: { showDuringPrint: false, value: settings.revision } } : {},
    resources: {
      api: { resourceType: 'function', outputs: {} },
      onboarding: { resourceType: 'durable-workflow', outputs: { functionName: 'shop-staging-onboarding' } },
      ...(withFeature && {
        stp_example: {
          resourceType: 'durable-workflow',
          outputs: {
            functionName: 'shop-staging-stp_example',
            aliasArn: 'arn:aws:lambda:eu-west-1:111111111111:function:shop-staging-stp_example:stp-live',
            stacktapeFeature: 'example'
          }
        }
      })
    },
    customOutputs: {}
  }) as unknown as StackInfoMap;

const stack = { stackName: 'shop-staging', region: 'eu-west-1', accountId: '111111111111' };

const setUp = (features: StageStateRecord['features'] = { example: { phase: 'idle' } }) => {
  const state = createMemoryRecordStore({ body: JSON.stringify({ ...emptyStageState(), generation: 4, features }) });
  const calls: (Pick<StageReconcilerContext, 'operation' | 'removingFeature'> & { feature: string })[] = [];
  const reconciler = (feature: StageReconciler['feature'], body?: StageReconciler['reconcile']): StageReconciler => ({
    feature,
    reconcile: async (context) => {
      calls.push({ feature, operation: context.operation, removingFeature: context.removingFeature });
      await body?.(context);
    }
  });
  const run = (
    overrides: Partial<Parameters<typeof reconcileStage>[0]> & Pick<Parameters<typeof reconcileStage>[0], 'reconcilers'>
  ) =>
    reconcileStage({
      operation: 'deploy',
      featuresAfterOperation: ['example', 'stage-power'],
      deployedStackInfoMap: stackInfo(),
      stack,
      stateStore: state.store,
      readSettings: async () => settings,
      info: () => {},
      ...overrides
    });
  return { state, calls, reconciler, run };
};

describe('the reconcile before a stack operation', () => {
  test('does nothing, and reads nothing, for a stack without a feature', async () => {
    const untouchable = {
      create: async () => {
        throw new Error('no write');
      },
      read: async () => {
        throw new Error('no read');
      },
      replace: async () => {
        throw new Error('no write');
      }
    };
    const { calls, reconciler, run } = setUp();
    const reconciled = await run({
      deployedStackInfoMap: stackInfo(false),
      stateStore: untouchable,
      reconcilers: [reconciler('example')]
    });
    expect(reconciled).toBe(false);
    expect(calls).toEqual([]);
    expect(await run({ deployedStackInfoMap: undefined, stateStore: untouchable, reconcilers: [] })).toBe(false);
  });

  test('moves the generation first, so a run that started earlier can no longer write', async () => {
    const { state, reconciler, run } = setUp();
    let generationSeenByReconciler: number | undefined;
    await run({
      reconcilers: [
        reconciler('example', async () => {
          generationSeenByReconciler = state.json<StageStateRecord>().generation;
        })
      ]
    });
    expect(generationSeenByReconciler).toBe(5);
    await expect(
      updateFeatureState({
        store: state.store,
        feature: 'example',
        expectedGeneration: 4,
        update: () => ({ phase: 'touching' })
      })
    ).rejects.toBeInstanceOf(StaleGenerationError);
  });

  test('runs the reconcilers in their order, and only those of features the stack has', async () => {
    const { calls, reconciler, run } = setUp({ example: { phase: 'idle' }, 'stage-power': { phase: 'asleep' } });
    await run({
      reconcilers: [reconciler('stage-power'), reconciler('spend-stop'), reconciler('example')]
    });
    expect(calls.map(({ feature }) => feature)).toEqual(['stage-power', 'example']);
  });

  test('a reconciler writes its state under the new generation', async () => {
    const { state, reconciler, run } = setUp({ 'stage-power': { phase: 'asleep', before: { desiredCount: 2 } } });
    await run({
      reconcilers: [
        reconciler('stage-power', async ({ state: current, updateState }) => {
          expect(current).toEqual({ phase: 'asleep', before: { desiredCount: 2 } });
          await updateState(() => ({ phase: 'awake' }));
        })
      ]
    });
    expect(state.json<StageStateRecord>()).toMatchObject({
      generation: 5,
      features: { 'stage-power': { phase: 'awake' } }
    });
  });

  test('a feature that is gone after the operation is told so, and its state is removed', async () => {
    const { state, calls, reconciler, run } = setUp({ example: { phase: 'idle' }, 'stage-power': { phase: 'awake' } });
    await run({
      featuresAfterOperation: ['stage-power'],
      reconcilers: [reconciler('example'), reconciler('stage-power')]
    });
    expect(calls).toEqual([
      { feature: 'example', operation: 'deploy', removingFeature: true },
      { feature: 'stage-power', operation: 'deploy', removingFeature: false }
    ]);
    expect(Object.keys(state.json<StageStateRecord>().features)).toEqual(['stage-power']);

    const deleted = setUp({ example: { phase: 'idle' } });
    await deleted.run({ operation: 'delete', reconcilers: [deleted.reconciler('example')] });
    expect(deleted.calls).toEqual([{ feature: 'example', operation: 'delete', removingFeature: true }]);
  });

  test('a reconciler that fails stops the operation, and later reconcilers do not run', async () => {
    const { state, calls, reconciler, run } = setUp({ example: { phase: 'idle' }, 'stage-power': { phase: 'asleep' } });
    const failure = await run({
      operation: 'delete',
      reconcilers: [
        reconciler('stage-power', async () => {
          throw new Error('The database did not start within 10 minutes.');
        }),
        reconciler('example')
      ]
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CliError);
    expect((failure as CliError).code).toBe('STAGE_RECONCILE_FAILED');
    expect((failure as CliError).message).toContain('stage-power');
    expect((failure as CliError).message).toContain('the delete stopped before it changed anything');
    expect(calls.map(({ feature }) => feature)).toEqual(['stage-power']);
    // Nothing was removed: the next attempt starts from the same state.
    expect(Object.keys(state.json<StageStateRecord>().features)).toEqual(['example', 'stage-power']);
  });

  test('a stack whose state record is gone has nothing to bring back', async () => {
    const { state, calls, reconciler, run } = setUp();
    state.set(undefined);
    expect(await run({ reconcilers: [reconciler('example')] })).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('what a stack has', () => {
  test('the internal workflows are the durable workflows with the feature marker', () => {
    expect(findDeployedInternalWorkflows(stackInfo())).toEqual([
      {
        stpResourceName: 'stp_example',
        feature: 'example',
        functionName: 'shop-staging-stp_example',
        aliasArn: 'arn:aws:lambda:eu-west-1:111111111111:function:shop-staging-stp_example:stp-live'
      }
    ]);
    expect(findDeployedInternalWorkflows(stackInfo(false))).toEqual([]);
  });

  test('the features of a release are read from its template', () => {
    expect(featuresOfTemplate({ Resources: { ApiFunction: { Type: 'AWS::Lambda::Function' } } })).toEqual([]);
    expect(
      featuresOfTemplate({
        Resources: {
          StpStageCheckFunction: { Type: 'AWS::Lambda::Function' },
          StpExampleFunction: { Type: 'AWS::Lambda::Function' }
        }
      })
    ).toEqual(['example']);
    // The stage check alone: no feature with a workflow is in that release.
    expect(featuresOfTemplate({ Resources: { StpStageCheckFunction: { Type: 'AWS::Lambda::Function' } } })).toEqual([]);
  });
});
