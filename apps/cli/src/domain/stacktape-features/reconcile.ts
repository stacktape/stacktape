import type { StackInfoMap } from '@domain-services/stack-info/types';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { type StacktapeFeature, STAGE_RUNTIME_ENV, STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import type { RecordStore } from '@helper-lambdas/stage-runtime/record-store';
import type { StageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import {
  type FeatureState,
  type StageStateRecord,
  emptyStageState,
  newGeneration,
  parseStageState,
  updateFeatureState,
  updateStageState,
  withStageTypeInEffect
} from '@helper-lambdas/stage-runtime/stage-state';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { CliError } from '@utils/errors';
import { STACKTAPE_FEATURE_DEFINITIONS } from './definitions';
import { autoResizeReconciler } from './database-resize/reconciler';
import { exampleReconciler } from './example-reconciler';
import { stagePowerReconciler } from './stage-power-reconciler';
import { spendProtectionReconciler } from './spend-protection/reconciler';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from './names';

/**
 * The CLI side of the rules for changing a customer's resources at run time.
 *
 * Sleep, resize and spend stops change resources that CloudFormation also manages. Before a deploy, a rollback, a
 * `dev` update or a delete touches the stack, the CLI brings those resources to a state the operation can start from:
 * sleep wakes the stage, a resize finishes or reports, a spend stop is shown and kept or released. CloudFormation never
 * sees a stopped database, a swapped route or a half-done resize.
 *
 * The CLI holds the stack's lease for the whole operation, so nothing in the stack starts a change meanwhile. The
 * reconcile adds one to the state record's generation first, so a run that started earlier stops at its next
 * `confirm()` instead of undoing what the reconcile did.
 */

export type StackOperationKind = 'deploy' | 'rollback' | 'dev' | 'delete';

export type StageReconcilerContext = {
  operation: StackOperationKind;
  /**
   * The feature is gone after this operation: the stack is deleted, or the new config, or the release a rollback
   * restores, does not use it. Undo everything the feature changed, because nothing will be left to undo it later.
   */
  removingFeature: boolean;
  stack: { stackName: string; region: string; accountId: string };
  /**
   * The settings the deployed functions use, with the stage type in effect: not positively non-production once the
   * state record says the stage is production. `undefined` when the record is missing or from a newer version.
   */
  settings: StageSettingsRecord | undefined;
  /** The feature's state. `undefined` when it never wrote one. */
  state: FeatureState | undefined;
  /** Writes the feature's state. Return `undefined` to leave it as it is. */
  updateState: (update: (state: FeatureState | undefined) => FeatureState | undefined) => Promise<void>;
  /**
   * Reads and writes another feature's state as it is now, for a hand-over both features define: spend protection's
   * undo puts a service's task count into what sleep brings back. Return `undefined` to only read. Returns the state.
   */
  updateOtherState: (
    feature: StacktapeFeature,
    update: (state: FeatureState | undefined) => FeatureState | undefined
  ) => Promise<FeatureState | undefined>;
  /** One line for the user. Say what is changed back and why, in plain words, before a step that takes long. */
  info: (message: string) => void;
  /**
   * Aborts when the reconciler's time is up (`StageReconciler.timeoutMs`). Pass it to every AWS call and waiter. The
   * command stops then, and gives the stack's lease back: a reconciler that never returns cannot block the stack.
   */
  signal: AbortSignal;
  /** The epoch milliseconds at which `signal` aborts. */
  deadline: number;
  /**
   * The state record was lost and the user asked to start from an empty one. `state` is `undefined` although the
   * feature may have changed resources: bring back what can be seen on the resources themselves.
   */
  stateWasReset: boolean;
  /**
   * A delete only: whether CloudFormation keeps this resource of the deployed template when it deletes the stack
   * (`DeletionPolicy: Retain`). What a feature changed on such a resource outlives the stage and its records, so the
   * feature changes it back. Without it, every resource is deleted with the stack.
   */
  keptByStackDelete?: (logicalId: string) => boolean;
};

/**
 * Whether CloudFormation keeps a resource of the deployed template when it deletes the stack. Without the template
 * nothing is known to be deleted, so every resource counts as kept.
 */
export const keptByStackDelete =
  (template: { Resources?: Record<string, { Type?: string; DeletionPolicy?: unknown }> } | undefined) =>
  (logicalId: string): boolean => {
    if (!template) return true;
    const policy = template.Resources?.[logicalId]?.DeletionPolicy;
    return policy !== undefined && policy !== 'Delete';
  };

export type StageReconciler = {
  feature: StacktapeFeature;
  /**
   * Brings what the feature changed at run time to a state the operation can start from, and waits until AWS reports
   * it. Throw to stop the operation before it changes anything. It runs under the stack's lease.
   *
   * Write each finished step to the state (`updateState`) as you go. A reconcile that is stopped by an error or by its
   * time limit is run again by the next command, and continues from what the state says is done.
   */
  reconcile: (context: StageReconcilerContext) => Promise<void>;
  /** How long `reconcile` may take. Default: 20 minutes. */
  timeoutMs?: number;
};

const DEFAULT_RECONCILE_TIMEOUT_MS = 20 * 60_000;

/**
 * Set to the stack's name to start from an empty state record when the record and its copy are both lost. Only after
 * checking the stage's resources by hand: Stacktape then no longer knows what it changed.
 */
export const STAGE_STATE_RESET_ENV = 'STP_STAGE_STATE_RESET';

/**
 * The reconcilers, in the order they run. Order matters when one feature's resources depend on another's: a feature
 * that must see the stage awake goes after the one that wakes it. To add one, write it and list it here.
 */
export const STAGE_RECONCILERS: StageReconciler[] = [
  exampleReconciler,
  stagePowerReconciler,
  spendProtectionReconciler,
  autoResizeReconciler
];

export type DeployedInternalWorkflow = {
  stpResourceName: string;
  feature: string;
  functionName: string;
  /** The `stp-live` alias. Runs start only on it. */
  aliasArn: string;
};

/** The workflows Stacktape added for features, as the deployed stack info names them. */
export const findDeployedInternalWorkflows = (stackInfoMap: StackInfoMap | undefined): DeployedInternalWorkflow[] =>
  Object.entries(stackInfoMap?.resources ?? {}).flatMap(([stpResourceName, resource]) => {
    const { stacktapeFeature, functionName, aliasArn } = (resource.outputs ?? {}) as Record<string, unknown>;
    return resource.resourceType === 'durable-workflow' &&
      typeof stacktapeFeature === 'string' &&
      typeof functionName === 'string' &&
      typeof aliasArn === 'string'
      ? [{ stpResourceName, feature: stacktapeFeature, functionName, aliasArn }]
      : [];
  });

/** The settings revision the deployed template uses, when the stack has a feature. */
export const getDeployedSettingsRevision = (stackInfoMap: StackInfoMap | undefined): string | undefined => {
  const revision = stackInfoMap?.metadata?.[stackMetadataNames.stageSettingsRevision()]?.value;
  return typeof revision === 'string' ? revision : undefined;
};

/** The settings revision a template names, for a rollback: the release it restores becomes the one in effect. */
export const settingsRevisionOfTemplate = (template: Pick<CloudFormationTemplate, 'Resources'>): string | undefined => {
  const revision = (
    template.Resources?.[cfLogicalNames.lambda(STAGE_CHECK_RESOURCE_NAME)]?.Properties as
      | { Environment?: { Variables?: Record<string, unknown> } }
      | undefined
  )?.Environment?.Variables?.[STAGE_RUNTIME_ENV.settingsRevision];
  return typeof revision === 'string' ? revision : undefined;
};

/**
 * The features a template has, for a rollback: the release it restores may be from before a feature was turned on.
 * A feature with a workflow is there when its function is. One without is there when the stage check is.
 */
export const featuresOfTemplate = (template: Pick<CloudFormationTemplate, 'Resources'>): StacktapeFeature[] => {
  if (!template.Resources?.[cfLogicalNames.lambda(STAGE_CHECK_RESOURCE_NAME)]) return [];
  return STACKTAPE_FEATURE_DEFINITIONS.filter(
    ({ feature, workflow }) =>
      !workflow || template.Resources[cfLogicalNames.lambda(internalWorkflowResourceName(feature))]
  ).map(({ feature }) => feature);
};

const readRecord = async (store: RecordStore | undefined) => {
  const stored = await store?.read();
  if (!stored) return { stored };
  try {
    return { stored, record: parseStageState(stored.body) };
  } catch {
    return { stored };
  }
};

/**
 * Runs the reconcilers of every feature the stack has. Returns false when the stack has none, without any AWS call.
 * The caller holds the stack's lease.
 *
 * It stops the command, before anything is changed, when it cannot be sure to bring everything back:
 *
 * - The stack has a feature this version has no reconciler for. A newer Stacktape deployed it.
 * - The settings of the deployed release cannot be read.
 * - The state record and its copy are both lost. The user can then check the resources by hand and start from an empty
 *   record (`STAGE_STATE_RESET_ENV`).
 *
 * One case of lost records is expected: a delete that removed them and stopped before the stack was gone. That delete
 * left a marker behind (`reconciledForDelete`), and the next command goes on from it.
 */
export const reconcileStage = async ({
  operation,
  featuresAfterOperation,
  deployedStackInfoMap,
  stack,
  stateStore,
  backupStore,
  readSettings,
  info,
  reconcilers = STAGE_RECONCILERS,
  bucketExists = async () => true,
  bucketName = 'the deployment bucket',
  resetLostState = process.env[STAGE_STATE_RESET_ENV] === stack.stackName,
  reconciledForDelete = async () => false,
  forgetDeleteMarker = async () => {},
  keptByStackDelete
}: {
  operation: StackOperationKind;
  /** The features the stack has once the operation is done. */
  featuresAfterOperation: StacktapeFeature[];
  deployedStackInfoMap: StackInfoMap | undefined;
  stack: StageReconcilerContext['stack'];
  stateStore: RecordStore;
  /** The copy of the state record. A lost record is restored from it. */
  backupStore?: RecordStore;
  readSettings: (revision: string) => Promise<StageSettingsRecord | undefined>;
  info: (message: string) => void;
  reconcilers?: StageReconciler[];
  /** Whether the deployment bucket is still there. A delete that failed half-way may have removed it. */
  bucketExists?: () => Promise<boolean>;
  /** Named in messages. */
  bucketName?: string;
  resetLostState?: boolean;
  /**
   * Whether an earlier delete of this stack reconciled it and removed its records. Such a delete has brought back
   * everything the features changed, and nothing could act after it: without a state record no run changes anything.
   */
  reconciledForDelete?: () => Promise<boolean>;
  /** Removes that marker, once a command other than a delete has made a new record. */
  forgetDeleteMarker?: () => Promise<void>;
  /** A delete: see `StageReconcilerContext.keptByStackDelete`. */
  keptByStackDelete?: (logicalId: string) => boolean;
}): Promise<boolean> => {
  const settingsRevision = getDeployedSettingsRevision(deployedStackInfoMap);
  const deployedWorkflows = findDeployedInternalWorkflows(deployedStackInfoMap);
  if (!settingsRevision && !deployedWorkflows.length) return false;

  const stop = ({ code, message, hints }: { code: string; message: string; hints: string[] }): never => {
    throw new CliError({ category: 'STACK', code, message, hints });
  };
  const assertKnown = (features: string[]) => {
    const unknown = features.filter((feature) => !reconcilers.some((reconciler) => reconciler.feature === feature));
    if (!unknown.length) return;
    stop({
      code: 'STAGE_FEATURE_NEEDS_NEWER_STACKTAPE',
      message: `This stage uses ${unknown.join(' and ')}, which a newer version of Stacktape turned on. This version does not know how to bring back what ${unknown.length === 1 ? 'it' : 'they'} changed in the stage, so the ${operation} stopped before it changed anything.`,
      hints: ['Run the command with the Stacktape version that last deployed this stage, or a newer one.']
    });
  };
  // Before anything is read or written: what the deployed stack itself says it has.
  assertKnown(deployedWorkflows.map(({ feature }) => feature));

  let { stored, record } = await readRecord(stateStore);
  let stateWasReset = false;
  if (!record) {
    // The bucket is gone with everything in it. An earlier delete got that far, and nothing can be read back.
    if (operation === 'delete' && !(await bucketExists())) {
      info("The stack's deployment bucket is already gone, so there is no record of what to bring back first.");
      return true;
    }
    const interruptedDelete = await reconciledForDelete();
    if (interruptedDelete && operation === 'delete') {
      info('An earlier delete of this stack already brought back what its features had changed. Going on with it.');
      return true;
    }
    const backup = interruptedDelete ? { stored: undefined, record: undefined } : await readRecord(backupStore);
    let recovered: StageStateRecord;
    if (interruptedDelete) {
      // The stack is kept after all. Its features start from scratch: the delete brought everything back.
      recovered = emptyStageState();
      info('An earlier delete of this stack was not finished. Its features start again from an empty record.');
    } else if (backup.record) {
      // A generation no run of the lost record can still hold, and a count above the copy's, so the copy is replaced.
      const { writer: _writer, ...rest } = backup.record;
      recovered = { ...rest, generation: newGeneration(), version: (backup.record.version ?? 0) + 1 };
      info(
        `The record of what Stacktape changed in this stage (${STAGE_STATE_S3_KEY}) was ${stored ? 'unreadable' : 'missing'}. Restored it from its copy.`
      );
    } else if (resetLostState) {
      recovered = emptyStageState();
      stateWasReset = true;
      info(
        `Starting from an empty record of what Stacktape changed in this stage, because ${STAGE_STATE_RESET_ENV} is set.`
      );
    } else {
      return stop({
        code: 'STAGE_STATE_LOST',
        message: `The record of what Stacktape changed in this stage is ${stored ? 'unreadable' : 'missing'}, and so is its copy. Without it Stacktape cannot bring those changes back, so the ${operation} stopped before it changed anything.`,
        hints: [
          `The record is the object ${STAGE_STATE_S3_KEY} in ${bucketName}. If the bucket keeps object versions, restore its last version and run the command again.`,
          'Otherwise look at the stage yourself: start a database or a service that Stacktape stopped, and undo a resize or a stop that is half done.',
          `Then run the command again with ${STAGE_STATE_RESET_ENV}=${stack.stackName}. Stacktape starts from an empty record and assumes nothing is left to bring back.`
        ]
      });
    }
    const body = JSON.stringify(recovered);
    const written = stored ? await stateStore.replace(body, stored.etag) : await stateStore.create(body);
    if (written === 'conflict') {
      return stop({
        code: 'STAGE_STATE_LOST',
        message: `The record of what Stacktape changed in this stage changed while it was being restored, so the ${operation} stopped before it changed anything.`,
        hints: ['Run the command again.']
      });
    }
    if (interruptedDelete) await forgetDeleteMarker();
    record = recovered;
  }

  const settings = settingsRevision ? await readSettings(settingsRevision) : undefined;
  if (settingsRevision && !settings && !resetLostState) {
    stop({
      code: 'STAGE_SETTINGS_UNREADABLE',
      message: `The settings of this stage's deployed release (stage-settings-${settingsRevision}.json in ${bucketName}) are missing, were changed after the deploy wrote them, or were written by a newer version of Stacktape. Without them Stacktape does not know which resources to bring back, so the ${operation} stopped before it changed anything.`,
      hints: [
        'If a newer version of Stacktape deployed this stage, run the command with that version.',
        `Otherwise look at the stage yourself, bring back what is stopped or half done, and run the command again with ${STAGE_STATE_RESET_ENV}=${stack.stackName}.`
      ]
    });
  }
  const present = new Set<string>([
    ...deployedWorkflows.map(({ feature }) => feature),
    ...Object.keys(settings?.features ?? {}),
    ...Object.keys(record.features)
  ]);
  assertKnown([...present]);

  // From here on, a run that started before this operation stops at its next confirm, and the functions of the
  // deployed release are the ones in effect until the operation names another release.
  const reconciled = await updateStageState({
    store: stateStore,
    backupStore,
    update: ({ writer: _writer, settingsRevision: _revision, ...current }) => ({
      ...current,
      generation: current.generation + 1,
      ...(settingsRevision ? { settingsRevision } : {})
    })
  });
  const { generation, features: states } = reconciled;
  // A rollback may have restored settings that say non-production on a stage the record knows is production.
  const settingsInEffect = settings && withStageTypeInEffect(settings, reconciled);

  for (const { feature, reconcile, timeoutMs = DEFAULT_RECONCILE_TIMEOUT_MS } of reconcilers) {
    if (!present.has(feature)) continue;
    const removingFeature = operation === 'delete' || !featuresAfterOperation.includes(feature);
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      await Promise.race([
        reconcile({
          operation,
          removingFeature,
          stack,
          settings: settingsInEffect,
          state: stateWasReset ? undefined : states[feature],
          updateState: async (update) => {
            signal.throwIfAborted();
            await updateFeatureState({
              store: stateStore,
              backupStore,
              feature,
              update,
              expectedGeneration: generation,
              signal
            });
          },
          updateOtherState: (other, update) => {
            signal.throwIfAborted();
            return updateFeatureState({
              store: stateStore,
              backupStore,
              feature: other,
              update,
              expectedGeneration: generation,
              signal
            });
          },
          info,
          signal,
          deadline: Date.now() + timeoutMs,
          stateWasReset,
          ...(operation === 'delete' && keptByStackDelete && { keptByStackDelete })
        }),
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
      ]);
    } catch (error) {
      const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
      throw new CliError({
        category: 'STACK',
        code: signal.aborted ? 'STAGE_RECONCILE_TIMED_OUT' : 'STAGE_RECONCILE_FAILED',
        message: signal.aborted
          ? `Bringing back what the ${feature} feature changed in this stage took longer than ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}, so the ${operation} stopped before it changed the stack.`
          : `Stacktape could not bring back what the ${feature} feature changed in this stage, so the ${operation} stopped before it changed the stack.`,
        hints: [
          'Run the command again. It continues from what is already brought back.',
          ...(signal.aborted ? [] : [(error as Error)?.message ?? String(error)])
        ],
        cause: error
      });
    }
  }

  // A removed feature leaves no state behind: turned on again later, it starts from scratch. Its state goes once the
  // operation succeeded (`keepStateOfReleaseInEffect` when the command settles), not here: a deploy that fails and
  // rolls back brings the feature's settings back, and with them must find what the feature knew (an `autoResize` watch
  // after a move, an approval). A delete keeps it too: the record goes with the stack, right after CloudFormation
  // accepted the delete (`removeStageRecordsBeforeStackDelete`).
  return true;
};
