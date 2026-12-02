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
  reconcileStage,
  settingsRevisionOfTemplate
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
  const body = JSON.stringify({ ...emptyStageState(), generation: 4, features });
  const state = createMemoryRecordStore({ body });
  const backup = createMemoryRecordStore({ body });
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
      backupStore: backup.store,
      readSettings: async () => settings,
      info: (message) => messages.push(message),
      resetLostState: false,
      ...overrides
    });
  const messages: string[] = [];
  return { state, backup, calls, messages, reconciler, run };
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
        }),
        reconciler('stage-power')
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
        }),
        reconciler('example')
      ]
    });
    expect(state.json<StageStateRecord>()).toMatchObject({
      generation: 5,
      features: { 'stage-power': { phase: 'awake' } }
    });
  });

  test('a feature that is gone after the operation is told so; its state stays until the operation succeeded', async () => {
    const { state, calls, reconciler, run } = setUp({ example: { phase: 'idle' }, 'stage-power': { phase: 'awake' } });
    await run({
      featuresAfterOperation: ['stage-power'],
      reconcilers: [reconciler('example'), reconciler('stage-power')]
    });
    expect(calls).toEqual([
      { feature: 'example', operation: 'deploy', removingFeature: true },
      { feature: 'stage-power', operation: 'deploy', removingFeature: false }
    ]);
    // A deploy that fails and rolls back brings the feature back: it must find what it knew. The state goes when the
    // command settles after a success (`keepStateOfReleaseInEffect`).
    expect(Object.keys(state.json<StageStateRecord>().features)).toEqual(['example', 'stage-power']);

    const deleted = setUp({ example: { phase: 'idle' } });
    await deleted.run({
      operation: 'delete',
      reconcilers: [deleted.reconciler('example'), deleted.reconciler('stage-power')]
    });
    expect(deleted.calls).toEqual([
      { feature: 'example', operation: 'delete', removingFeature: true },
      { feature: 'stage-power', operation: 'delete', removingFeature: true }
    ]);
    // A delete keeps the state: it goes with the stack, once CloudFormation accepted the delete. A delete that stops
    // before that leaves a stage whose features still know what they changed (PR #587 review, finding 1).
    expect(Object.keys(deleted.state.json<StageStateRecord>().features)).toEqual(['example']);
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
    expect((failure as CliError).message).toContain('the delete stopped before it changed the stack');
    expect(calls.map(({ feature }) => feature)).toEqual(['stage-power']);
    // Nothing was removed: the next attempt starts from the same state.
    expect(Object.keys(state.json<StageStateRecord>().features)).toEqual(['example', 'stage-power']);
  });

  test('names the deployed release as the one in effect, and ends the hold of whichever run wrote last', async () => {
    const { state, reconciler, run } = setUp();
    state.set(
      JSON.stringify({
        ...state.json<StageStateRecord>(),
        settingsRevision: 'a-release-whose-deploy-died',
        writer: { tenureId: 't-1', holderId: 'run-1', feature: 'example' }
      })
    );
    await run({ reconcilers: [reconciler('example'), reconciler('stage-power')] });
    const record = state.json<StageStateRecord>();
    expect(record.settingsRevision).toBe(settings.revision);
    expect(record.writer).toBeUndefined();
  });

  test('a feature this version has no reconciler for stops the command before the state changes', async () => {
    // A newer Stacktape turned on sleep. This version knows the example feature only.
    const { state, calls, reconciler, run } = setUp({ example: { phase: 'idle' }, 'stage-power': { phase: 'asleep' } });
    const before = state.get();
    const refused = await run({ reconcilers: [reconciler('example')] }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CliError);
    expect((refused as CliError).code).toBe('STAGE_FEATURE_NEEDS_NEWER_STACKTAPE');
    expect((refused as CliError).message).toContain('stage-power');
    expect(calls).toEqual([]);
    // Not even the generation: the sleeping stage keeps everything it needs to be woken by the right version.
    expect(state.get()).toBe(before);

    // The same when only the deployed stack names the feature: a workflow this version has never heard of.
    const future = stackInfo();
    (future.resources as Record<string, unknown>).stp_future = {
      resourceType: 'durable-workflow',
      outputs: { functionName: 'f', aliasArn: 'a', stacktapeFeature: 'a-future-feature' }
    };
    const unknown = await run({
      deployedStackInfoMap: future,
      reconcilers: [reconciler('example'), reconciler('stage-power')]
    }).catch((error: unknown) => error);
    expect((unknown as CliError).code).toBe('STAGE_FEATURE_NEEDS_NEWER_STACKTAPE');
    expect((unknown as CliError).message).toContain('a-future-feature');
    expect(state.get()).toBe(before);
  });

  test('a lost state record stops the command, and is not replaced by an empty one', async () => {
    // Someone deleted the object while the stage was asleep. Its copy is gone too.
    const { state, backup, calls, reconciler, run } = setUp({ 'stage-power': { phase: 'asleep' } });
    state.set(undefined);
    backup.set(undefined);
    const reconcilers = [reconciler('example'), reconciler('stage-power')];
    const lost = await run({ reconcilers }).catch((error: unknown) => error);
    expect(lost).toBeInstanceOf(CliError);
    expect((lost as CliError).code).toBe('STAGE_STATE_LOST');
    expect(JSON.stringify((lost as CliError).hints)).toContain('STP_STAGE_STATE_RESET=shop-staging');
    expect(calls).toEqual([]);
    expect(state.get()).toBeUndefined();

    // The same for a record that is not a record, with no copy.
    state.set('{ "this is": "not a state record" }');
    expect(((await run({ reconcilers }).catch((error: unknown) => error)) as CliError).code).toBe('STAGE_STATE_LOST');
    expect(calls).toEqual([]);
  });

  test('a lost state record is restored from its copy, at a generation that was never used', async () => {
    const asleep = { phase: 'asleep', before: { desiredCount: 2 } };
    const { state, backup, calls, messages, reconciler, run } = setUp({ 'stage-power': asleep });
    state.set(undefined);
    let seen: unknown;
    await run({
      reconcilers: [
        reconciler('example'),
        reconciler('stage-power', async (context) => {
          seen = context.state;
        })
      ]
    });
    // The reconciler gets what the stage needs to be woken.
    expect(seen).toEqual(asleep);
    expect(calls.map(({ feature }) => feature)).toEqual(['example', 'stage-power']);
    expect(messages.join(' ')).toContain('Restored it from its copy');
    // The copy was at generation 4. A run of the lost record may remember any number near that, so the restored
    // record starts to count somewhere else entirely.
    const restored = state.json<StageStateRecord>();
    expect(restored.generation).toBeGreaterThan(1_000_000);
    // The restored record counts as newer than the copy it came from, so the copy has followed it.
    expect(backup.get()).toBe(state.get());
  });

  test('after the user checked the stage by hand, the reconcile starts from an empty record and says so', async () => {
    const { state, backup, reconciler, run } = setUp({ 'stage-power': { phase: 'asleep' } });
    state.set('not json');
    backup.set(undefined);
    let context: StageReconcilerContext | undefined;
    await run({
      resetLostState: true,
      reconcilers: [
        reconciler('example'),
        reconciler('stage-power', async (received) => {
          context = received;
        })
      ]
    });
    expect(context).toMatchObject({ state: undefined, stateWasReset: true });
    expect(state.json<StageStateRecord>().generation).toBeGreaterThan(1_000_000);
  });

  test('a delete that removed the records and then stopped can be run again', async () => {
    // The delete reconciled the stage, left its marker, removed the record and its copy, and was killed before
    // CloudFormation got the delete. The stack and its bucket are still there.
    const { state, backup, calls, messages, reconciler, run } = setUp({ 'stage-power': { phase: 'awake' } });
    state.set(undefined);
    backup.set(undefined);
    const reconcilers = [reconciler('example'), reconciler('stage-power')];
    let forgotten = 0;
    const interrupted = {
      reconcilers,
      reconciledForDelete: async () => true,
      forgetDeleteMarker: async () => {
        forgotten++;
      }
    };
    expect(await run({ ...interrupted, operation: 'delete' })).toBe(true);
    expect(messages.join(' ')).toContain('An earlier delete of this stack already brought back');
    // Nothing is brought back twice, and the marker stays for the next attempt, until the bucket is gone.
    expect(calls).toEqual([]);
    expect(forgotten).toBe(0);
    expect(state.get()).toBeUndefined();

    // The same stack, kept after all: a deploy starts the features from an empty record and drops the marker.
    expect(await run(interrupted)).toBe(true);
    expect(state.json<StageStateRecord>()).toMatchObject({ features: {} });
    expect(forgotten).toBe(1);
    // Without the marker, the same missing records are a loss, as before.
    state.set(undefined);
    backup.set(undefined);
    expect(((await run({ reconcilers }).catch((error: unknown) => error)) as CliError).code).toBe('STAGE_STATE_LOST');
  });

  test('a delete of a stack whose bucket is already gone goes on', async () => {
    const { state, backup, calls, reconciler, run } = setUp();
    state.set(undefined);
    backup.set(undefined);
    const reconcilers = [reconciler('example'), reconciler('stage-power')];
    expect(await run({ operation: 'delete', bucketExists: async () => false, reconcilers })).toBe(true);
    expect(calls).toEqual([]);
    // A deploy is different: it would go on with a stage it cannot bring back.
    expect(
      ((await run({ bucketExists: async () => false, reconcilers }).catch((error: unknown) => error)) as CliError).code
    ).toBe('STAGE_STATE_LOST');
  });

  test('settings that cannot be read stop the command', async () => {
    const { state, calls, reconciler, run } = setUp();
    const before = state.get();
    const refused = await run({
      readSettings: async () => undefined,
      reconcilers: [reconciler('example'), reconciler('stage-power')]
    }).catch((error: unknown) => error);
    expect((refused as CliError).code).toBe('STAGE_SETTINGS_UNREADABLE');
    expect(calls).toEqual([]);
    expect(state.get()).toBe(before);
  });

  test('a reconciler that does not return in its time stops the command, and writes nothing after that', async () => {
    const { state, reconciler, run } = setUp({ 'stage-power': { phase: 'asleep' } });
    let lateWrite: Promise<unknown> | undefined;
    const stuck: StageReconciler = {
      ...reconciler(
        'stage-power',
        ({ signal, updateState }) =>
          // A waiter that never settles.
          new Promise<void>(() => {
            signal.addEventListener('abort', () => {
              lateWrite = updateState(() => ({ phase: 'awake' })).catch((error: unknown) => error);
            });
          })
      ),
      timeoutMs: 20
    };
    const timedOut = await run({ reconcilers: [reconciler('example'), stuck] }).catch((error: unknown) => error);
    expect(timedOut).toBeInstanceOf(CliError);
    expect((timedOut as CliError).code).toBe('STAGE_RECONCILE_TIMED_OUT');
    expect((timedOut as CliError).message).toContain('stage-power');
    expect(await lateWrite).toBeInstanceOf(Error);
    expect(state.json<StageStateRecord>().features['stage-power']).toEqual({ phase: 'asleep' });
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
    expect(
      settingsRevisionOfTemplate({
        Resources: {
          StpStageCheckFunction: {
            Type: 'AWS::Lambda::Function',
            Properties: { Environment: { Variables: { STP_STAGE_SETTINGS_REVISION: 'abc123' } } }
          }
        }
      })
    ).toBe('abc123');
    expect(settingsRevisionOfTemplate({ Resources: {} })).toBeUndefined();
    // The stage check alone: no feature with a workflow is in that release.
    expect(featuresOfTemplate({ Resources: { StpStageCheckFunction: { Type: 'AWS::Lambda::Function' } } })).toEqual([]);
  });
});
