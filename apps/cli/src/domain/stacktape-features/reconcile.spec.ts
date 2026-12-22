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
  STAGE_RECONCILERS,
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
  const reconciler = (
    feature: StageReconciler['feature'],
    runReconcile?: StageReconciler['reconcile'],
    onFailure: StageReconciler['onFailure'] = { action: 'stop', leftBehind: `What ${feature} changed stays as it is.` }
  ): StageReconciler => ({
    feature,
    title: feature,
    onFailure,
    reconcile: async (context) => {
      calls.push({ feature, operation: context.operation, removingFeature: context.removingFeature });
      await runReconcile?.(context);
    }
  });
  /** A reconciler whose failure does not stop the command while the feature stays. */
  const warning = (feature: StageReconciler['feature'], runReconcile?: StageReconciler['reconcile']) =>
    reconciler(feature, runReconcile, {
      action: 'warn',
      leftBehind: 'A stop may stay in effect.',
      finishedBy: 'The stage check ends it after the command.'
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
      warn: (message) => warnings.push(message),
      force: false,
      ...overrides
    });
  const messages: string[] = [];
  const warnings: string[] = [];
  return { state, backup, calls, messages, warnings, reconciler, warning, run };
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
    expect((failure as CliError).message).toBe(
      'Stacktape could not bring back what stage-power changed in this stage: The database did not start within 10 minutes. The delete stopped before it changed the stack.'
    );
    // The on-call way out, with what it risks.
    expect((failure as CliError).hints).toContain(
      'To go on anyway (an urgent fix), run the command again with STP_STAGE_FORCE=shop-staging. What stage-power changed stays as it is.'
    );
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
    expect((refused as CliError).hints?.at(-1)).toContain('STP_STAGE_FORCE=shop-staging');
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

  test('a feature only a development build had says it was removed and how to go on', async () => {
    // A build from main turned on autoResize, which no release has. Its entry stays in the record.
    const { state, calls, reconciler, run } = setUp({
      example: { phase: 'idle' },
      ...({ 'database-resize': { phase: 'idle' } } as StageStateRecord['features'])
    });
    const before = state.get();
    const refused = (await run({ reconcilers: [reconciler('example'), reconciler('stage-power')] }).catch(
      (error: unknown) => error
    )) as CliError;
    expect(refused.code).toBe('STAGE_FEATURE_NEEDS_NEWER_STACKTAPE');
    expect(refused.message).toStartWith(
      'This stage uses automatic database resizing (`autoResize`), which a development build of Stacktape turned on and no release has.'
    );
    expect(refused.message).not.toContain('newer version');
    expect(refused.hints).toHaveLength(2);
    expect(refused.hints?.[0]).toContain('Delete the stage with STP_STAGE_FORCE=shop-staging set');
    expect(refused.hints?.at(-1)).toContain('STP_STAGE_FORCE=shop-staging');
    expect(calls).toEqual([]);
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
    expect(JSON.stringify((lost as CliError).hints)).toContain('STP_STAGE_FORCE=shop-staging');
    expect(JSON.stringify((lost as CliError).hints)).toContain('assumes nothing is left to bring back');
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
    const { state, backup, warnings, reconciler, run } = setUp({ 'stage-power': { phase: 'asleep' } });
    state.set('not json');
    backup.set(undefined);
    let context: StageReconcilerContext | undefined;
    await run({
      force: true,
      reconcilers: [
        reconciler('example'),
        reconciler('stage-power', async (received) => {
          context = received;
        })
      ]
    });
    expect(context).toMatchObject({ state: undefined, stateWasReset: true });
    expect(state.json<StageStateRecord>().generation).toBeGreaterThan(1_000_000);
    expect(warnings).toEqual([
      'The record of what Stacktape changed in this stage (stacktape-feature-state.json) is unreadable, and so is its copy. Stacktape starts from an empty record and brings back only what it can see on the resources themselves. STP_STAGE_FORCE is set, so the deploy goes on.'
    ]);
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
    expect((refused as CliError).hints?.at(-1)).toContain('STP_STAGE_FORCE=shop-staging');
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
    expect((timedOut as CliError).message).toContain('what stage-power changed in this stage took longer than');
    expect(await lateWrite).toBeInstanceOf(Error);
    expect(state.json<StageStateRecord>().features['stage-power']).toEqual({ phase: 'asleep' });
  });
});

describe('what a failure of a reconciler does to the command', () => {
  test('sleep stops the command; spend protection warns', () => {
    expect(Object.fromEntries(STAGE_RECONCILERS.map(({ feature, onFailure }) => [feature, onFailure.action]))).toEqual({
      example: 'stop',
      'stage-power': 'stop',
      'spend-stop': 'warn'
    });
  });

  test('a feature that finishes by itself afterwards warns, keeps its state, and the command goes on', async () => {
    const { state, calls, warnings, reconciler, warning, run } = setUp({
      example: { phase: 'stopped' },
      'stage-power': { phase: 'awake' }
    });
    await run({
      reconcilers: [
        warning('example', async ({ updateState, canFinishLater }) => {
          await updateState(() => ({ phase: 'stopped', data: { endsNow: true } }));
          canFinishLater();
          throw new Error('Rate exceeded');
        }),
        reconciler('stage-power')
      ]
    });
    expect(warnings).toEqual([
      'Stacktape could not bring back what example changed in this stage: Rate exceeded. The deploy goes on. A stop may stay in effect. The stage check ends it after the command.'
    ]);
    // The reconcilers after it still run.
    expect(calls.map(({ feature }) => feature)).toEqual(['example', 'stage-power']);
    expect(state.json<StageStateRecord>().features.example).toEqual({ phase: 'stopped', data: { endsNow: true } });
  });

  test('a failure before the feature recorded what is left stops the command', async () => {
    const { calls, warnings, reconciler, warning, run } = setUp({ example: { phase: 'stopped' } });
    const failure = await run({
      reconcilers: [
        warning('example', async () => {
          throw new Error('S3 is unavailable');
        }),
        reconciler('stage-power')
      ]
    }).catch((error: unknown) => error);
    expect((failure as CliError).code).toBe('STAGE_RECONCILE_FAILED');
    expect((failure as CliError).hints?.at(-1)).toBe(
      'To go on anyway (an urgent fix), run the command again with STP_STAGE_FORCE=shop-staging. A stop may stay in effect.'
    );
    expect(warnings).toEqual([]);
    expect(calls.map(({ feature }) => feature)).toEqual(['example']);
  });

  test('a feature that the release after the operation cannot finish stops the command, and says why', async () => {
    const { warnings, reconciler, warning, run } = setUp({ example: { phase: 'stopped' } });
    const failure = await run({
      reconcilers: [
        warning('example', async ({ cannotFinishLater }) => {
          cannotFinishLater('the example may not change resources after this deploy');
          throw new Error('Rate exceeded');
        }),
        reconciler('stage-power')
      ]
    }).catch((error: unknown) => error);
    expect((failure as CliError).code).toBe('STAGE_RECONCILE_FAILED');
    expect((failure as CliError).message).toBe(
      'Stacktape could not bring back what example changed in this stage: Rate exceeded. The deploy stopped before it changed the stack: nothing would finish this afterwards, because the example may not change resources after this deploy.'
    );
    expect((failure as CliError).hints?.at(-1)).toBe(
      'To go on anyway (an urgent fix), run the command again with STP_STAGE_FORCE=shop-staging. A stop may stay in effect. Nothing finishes it afterwards: the example may not change resources after this deploy.'
    );
    expect(warnings).toEqual([]);
  });

  test('a reconciler sees the settings of the release after the operation; not known, they are undefined', async () => {
    const { reconciler, run } = setUp();
    const seen: unknown[] = [];
    const watching = [
      reconciler('example', async ({ settingsAfterOperation }) => {
        seen.push(settingsAfterOperation);
      }),
      reconciler('stage-power')
    ];
    await run({ readSettingsAfterOperation: async () => settings, reconcilers: watching });
    await run({
      readSettingsAfterOperation: async () => {
        throw new Error('Access denied');
      },
      reconcilers: watching
    });
    await run({ reconcilers: watching });
    let read = false;
    await run({
      operation: 'delete',
      readSettingsAfterOperation: async () => {
        read = true;
        return settings;
      },
      reconcilers: watching
    });
    expect(seen).toEqual([settings, undefined, undefined, undefined]);
    // A delete leaves no release behind.
    expect(read).toBe(false);
  });

  test.each([
    ['a delete', { operation: 'delete' as const }],
    ['a deploy that turns the feature off', { featuresAfterOperation: ['stage-power' as const] }]
  ])('%s stops on a feature that would finish by itself: nothing is left to finish it', async (_, operation) => {
    const { warnings, reconciler, warning, run } = setUp({ example: { phase: 'stopped' } });
    const failure = await run({
      ...operation,
      reconcilers: [
        warning('example', async ({ canFinishLater }) => {
          canFinishLater();
          throw new Error('Rate exceeded');
        }),
        reconciler('stage-power')
      ]
    }).catch((error: unknown) => error);
    expect((failure as CliError).code).toBe('STAGE_RECONCILE_FAILED');
    expect((failure as CliError).hints?.at(-1)).toContain(
      'A stop may stay in effect. Nothing finishes it afterwards: example goes away with this'
    );
    expect(warnings).toEqual([]);
  });

  test('with STP_STAGE_FORCE, a failure that would stop the command is a warning that says what it risks', async () => {
    const { calls, warnings, reconciler, run } = setUp({
      example: { phase: 'idle' },
      'stage-power': { phase: 'asleep' }
    });
    await run({
      force: true,
      reconcilers: [
        reconciler('example'),
        reconciler('stage-power', async () => {
          throw new Error('The database did not start within 10 minutes.');
        })
      ]
    });
    expect(calls.map(({ feature }) => feature)).toEqual(['example', 'stage-power']);
    expect(warnings).toEqual([
      'Stacktape could not bring back what stage-power changed in this stage: The database did not start within 10 minutes. What stage-power changed stays as it is. STP_STAGE_FORCE is set, so the deploy goes on.'
    ]);
  });

  test('with STP_STAGE_FORCE, a feature this version does not know and unreadable settings are warnings', async () => {
    const { calls, warnings, reconciler, run } = setUp({
      example: { phase: 'idle' },
      'stage-power': { phase: 'asleep' }
    });
    let settingsSeen: unknown = 'not called';
    await run({
      force: true,
      readSettings: async () => undefined,
      reconcilers: [
        reconciler('example', async (context) => {
          settingsSeen = context.settings;
        })
      ]
    });
    expect(calls.map(({ feature }) => feature)).toEqual(['example']);
    expect(settingsSeen).toBeUndefined();
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toStartWith("The settings of this stage's deployed release");
    expect(warnings[1]).toStartWith('This stage uses stage-power, which a newer version of Stacktape turned on.');
    for (const warned of warnings) expect(warned).toEndWith('STP_STAGE_FORCE is set, so the deploy goes on.');
  });

  test('the override names one stack: STP_STAGE_FORCE set to another stack changes nothing', async () => {
    const previous = process.env.STP_STAGE_FORCE;
    const attempt = (): Promise<{ warnings: string[]; error?: unknown }> => {
      const { warnings, reconciler, run } = setUp({ example: { phase: 'idle' }, 'stage-power': { phase: 'asleep' } });
      const failing = reconciler('stage-power', async () => {
        throw new Error('The database did not start within 10 minutes.');
      });
      // Without `force`, the reconcile reads the variable.
      return run({ force: undefined, reconcilers: [reconciler('example'), failing] }).then(
        () => ({ warnings }),
        (error: unknown) => ({ warnings, error })
      );
    };
    try {
      process.env.STP_STAGE_FORCE = 'shop-production';
      expect(((await attempt()).error as CliError).code).toBe('STAGE_RECONCILE_FAILED');
      process.env.STP_STAGE_FORCE = 'shop-staging';
      const forced = await attempt();
      expect(forced.error).toBeUndefined();
      expect(forced.warnings).toHaveLength(1);
    } finally {
      if (previous === undefined) delete process.env.STP_STAGE_FORCE;
      else process.env.STP_STAGE_FORCE = previous;
    }
  });

  test('another operation that took the stack over always stops the command, also with STP_STAGE_FORCE', async () => {
    for (const onFailure of ['stop', 'warn'] as const) {
      const { warnings, reconciler, warning, run } = setUp({ example: { phase: 'stopped' } });
      const make = onFailure === 'warn' ? warning : reconciler;
      const failure = await run({
        force: true,
        reconcilers: [
          make('example', async ({ canFinishLater }) => {
            canFinishLater();
            throw new Error('The write failed.', { cause: new StaleGenerationError(5, 6) });
          }),
          reconciler('stage-power')
        ]
      }).catch((error: unknown) => error);
      expect((failure as CliError).code).toBe('STAGE_RECONCILE_FAILED');
      // Nothing to override: the command can only be run again.
      expect((failure as CliError).hints).toEqual([
        'Run the command again. It continues from what is already brought back.'
      ]);
      expect(warnings).toEqual([]);
    }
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
