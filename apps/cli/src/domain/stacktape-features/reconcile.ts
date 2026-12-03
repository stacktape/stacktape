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
  StaleGenerationError,
  updateFeatureState,
  updateStageState,
  withStageTypeInEffect
} from '@helper-lambdas/stage-runtime/stage-state';
import { StackLockLostError } from '@domain-services/stack-operation-lock/lock';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { CliError } from '@utils/errors';
import { STACKTAPE_FEATURE_DEFINITIONS } from './definitions';
import { exampleReconciler } from './example-reconciler';
import { stagePowerReconciler } from './stage-power-reconciler';
import { spendProtectionReconciler } from './spend-protection/reconciler';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from './names';

/**
 * The CLI side of the rules for changing a customer's resources at run time.
 *
 * Sleep and spend stops change resources that CloudFormation also manages. Before a deploy, a rollback, a `dev`
 * update or a delete touches the stack, the CLI brings those resources to a state the operation can start from: sleep
 * wakes the stage, a spend stop is shown and kept or released. CloudFormation never sees a stopped database or a
 * swapped route.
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
  /**
   * The settings of the release in effect after the operation: the config a deploy or `dev` update puts in place, the
   * release a rollback restores. `undefined` for a release without a feature, and when this command does not know them
   * (`cf:rollback`, or a settings record it could not read).
   */
  settingsAfterOperation: StageSettingsRecord | undefined;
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
   * For a reconciler whose failures warn (`onFailure.action: 'warn'`): call it once the state says what is left to do,
   * and the release after the operation can do it (`settingsAfterOperation`). A failure before that stops the command,
   * as `stop` does.
   */
  canFinishLater: () => void;
  /**
   * The opposite of `canFinishLater`: the release after the operation could not finish what a failure leaves, for the
   * reason given in words that follow "Nothing finishes it afterwards:". A failure then stops the command and says so.
   */
  cannotFinishLater: (reason: string) => void;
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
  /** The feature's name in messages, as its documentation calls it: "sleep", "spend protection". */
  title: string;
  /**
   * Brings what the feature changed at run time to a state the operation can start from, and waits until AWS reports
   * it. Throw when it cannot (`onFailure` says what the command does then). It runs under the stack's lease.
   *
   * Write each finished step to the state (`updateState`) as you go. A reconcile that is stopped by an error or by its
   * time limit is run again by the next command, and continues from what the state says is done.
   */
  reconcile: (context: StageReconcilerContext) => Promise<void>;
  /** How long `reconcile` may take. Default: 20 minutes. */
  timeoutMs?: number;
  /**
   * What the command does when `reconcile` throws or runs out of time.
   *
   * - `stop`: it stops before it changes anything. For a feature whose leftovers break the operation: CloudFormation
   *   fails on a stopped database.
   * - `warn`: it prints a warning and goes on. Only for a feature that keeps what is left in its state, whose leftovers
   *   the operation does not break on, and that finishes them by itself afterwards (`finishedBy`). It warns only after
   *   the reconciler called `canFinishLater`: its state says what is left, and the release after the operation can do
   *   it. It still stops when the feature goes away with the operation (a delete, or a release without the feature):
   *   nothing would be left to finish them.
   *
   * `leftBehind` says in plain words what a failure can leave as it is. The warning quotes it, and so does the error,
   * as what the user risks by going on with `STAGE_FORCE_ENV`.
   */
  onFailure: { action: 'stop'; leftBehind: string } | { action: 'warn'; leftBehind: string; finishedBy: string };
};

const DEFAULT_RECONCILE_TIMEOUT_MS = 20 * 60_000;

/**
 * Set to the stack's name to go on with a deploy, rollback or delete that a feature of the stage would stop: a lost
 * state record (the command starts from an empty one), settings it cannot read, a feature only a newer Stacktape
 * knows, a reconciler that failed or ran out of time, and runs that could not be stopped. For the on-call case: a fix
 * must go out now, and the stage is checked by hand afterwards. Each error names it and says what it risks.
 *
 * Never past another operation: a lost lease or a generation that moved under the command still stops it.
 */
export const STAGE_FORCE_ENV = 'STP_STAGE_FORCE';

/** Whether the user set `STAGE_FORCE_ENV` for this stack. */
export const isStageForced = (stackName: string) => process.env[STAGE_FORCE_ENV] === stackName;

/** The hint every stop of a stage feature ends with: how to go on anyway, and what that risks. */
export const stageForceHint = ({ stackName, risk }: { stackName: string; risk: string }) =>
  `To go on anyway (an urgent fix), run the command again with ${STAGE_FORCE_ENV}=${stackName}. ${risk}`;

/**
 * Features that development builds could turn on and no release has, by the name the config used. A stage such a build
 * deployed still names them in its record, and this version cannot bring back what they changed.
 */
const REMOVED_FEATURES: Record<string, string> = {
  'database-resize': 'automatic database resizing (`autoResize`)'
};

/** An error that says another operation took the stack over. Neither a warning nor the override goes past it. */
const isAnotherOperation = (error: unknown): boolean => {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    if (current instanceof StaleGenerationError || current instanceof StackLockLostError) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
};

/**
 * The reconcilers, in the order they run. Order matters when one feature's resources depend on another's: a feature
 * that must see the stage awake goes after the one that wakes it. To add one, write it and list it here.
 */
export const STAGE_RECONCILERS: StageReconciler[] = [
  exampleReconciler,
  stagePowerReconciler,
  spendProtectionReconciler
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
 *   record.
 * - A reconciler that says so (`onFailure`) failed or ran out of time.
 *
 * `STAGE_FORCE_ENV` turns each of these into a warning, for the user who must deploy now and checks the stage by hand.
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
  readSettingsAfterOperation = async () => undefined,
  info,
  warn,
  reconcilers = STAGE_RECONCILERS,
  bucketExists = async () => true,
  bucketName = 'the deployment bucket',
  force = isStageForced(stack.stackName),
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
  /** See `StageReconcilerContext.settingsAfterOperation`. Without it, they are not known. */
  readSettingsAfterOperation?: () => Promise<StageSettingsRecord | undefined>;
  info: (message: string) => void;
  /** For what the command goes on despite: a reconciler that may fail without stopping it, or `force`. */
  warn: (message: string) => void;
  reconcilers?: StageReconciler[];
  /** Whether the deployment bucket is still there. A delete that failed half-way may have removed it. */
  bucketExists?: () => Promise<boolean>;
  /** Named in messages. */
  bucketName?: string;
  /** The user set `STAGE_FORCE_ENV` for this stack. */
  force?: boolean;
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
  const forceHint = (risk: string) => stageForceHint({ stackName: stack.stackName, risk });
  const forced = (message: string) => warn(`${message} ${STAGE_FORCE_ENV} is set, so the ${operation} goes on.`);
  const warnedUnknown = new Set<string>();
  const assertKnown = (features: string[]) => {
    const unknown = features.filter(
      (feature) => !reconcilers.some((reconciler) => reconciler.feature === feature) && !warnedUnknown.has(feature)
    );
    if (!unknown.length) return;
    const removed = unknown.filter((feature) => REMOVED_FEATURES[feature]);
    const newer = unknown.filter((feature) => !REMOVED_FEATURES[feature]);
    const message = [
      ...(removed.length
        ? [
            `This stage uses ${removed.map((feature) => REMOVED_FEATURES[feature]).join(' and ')}, which a development build of Stacktape turned on and no release has.`
          ]
        : []),
      ...(newer.length
        ? [`This stage uses ${newer.join(' and ')}, which a newer version of Stacktape turned on.`]
        : []),
      `This version does not know how to bring back what ${unknown.length === 1 ? 'it' : 'they'} changed in the stage.`
    ].join(' ');
    const risk = `What ${unknown.length === 1 ? 'it' : 'they'} changed stays as it is: a stopped resource stays stopped, and a deploy of a config without ${unknown.length === 1 ? 'it' : 'them'} removes what would bring it back.`;
    if (force) {
      forced(`${message} ${risk}`);
      for (const feature of unknown) warnedUnknown.add(feature);
      return;
    }
    stop({
      code: 'STAGE_FEATURE_NEEDS_NEWER_STACKTAPE',
      message: `${message} The ${operation} stopped before it changed anything.`,
      hints: [
        ...(newer.length
          ? ['Run the command with the Stacktape version that last deployed this stage, or a newer one.']
          : []),
        ...(removed.length
          ? [
              `The stage's record keeps naming ${removed.length === 1 ? 'it' : 'them'}, so every command on this stage stops here. Delete the stage with ${STAGE_FORCE_ENV}=${stack.stackName} set, or set it for each command.`
            ]
          : []),
        forceHint(risk)
      ]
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
    } else if (force) {
      recovered = emptyStageState();
      stateWasReset = true;
      forced(
        `The record of what Stacktape changed in this stage (${STAGE_STATE_S3_KEY}) is ${stored ? 'unreadable' : 'missing'}, and so is its copy. Stacktape starts from an empty record and brings back only what it can see on the resources themselves.`
      );
    } else {
      return stop({
        code: 'STAGE_STATE_LOST',
        message: `The record of what Stacktape changed in this stage is ${stored ? 'unreadable' : 'missing'}, and so is its copy. Without it Stacktape cannot bring those changes back, so the ${operation} stopped before it changed anything.`,
        hints: [
          `The record is the object ${STAGE_STATE_S3_KEY} in ${bucketName}. If the bucket keeps object versions, restore its last version and run the command again.`,
          'Otherwise look at the stage yourself: start a database or a service that Stacktape stopped, and undo a stop that is half done.',
          forceHint(
            'Stacktape then starts from an empty record and assumes nothing is left to bring back: what you did not bring back yourself stays as it is.'
          )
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
  if (settingsRevision && !settings) {
    const message = `The settings of this stage's deployed release (stage-settings-${settingsRevision}.json in ${bucketName}) are missing, were changed after the deploy wrote them, or were written by a newer version of Stacktape. Without them Stacktape does not know which resources to bring back.`;
    const risk = 'Stacktape then brings back only what it can see on the resources themselves.';
    if (force) forced(`${message} ${risk}`);
    else {
      stop({
        code: 'STAGE_SETTINGS_UNREADABLE',
        message: `${message} The ${operation} stopped before it changed anything.`,
        hints: [
          'If a newer version of Stacktape deployed this stage, run the command with that version.',
          'Otherwise look at the stage yourself and bring back what is stopped or half done.',
          forceHint(risk)
        ]
      });
    }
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
  // Not knowing them only means that no failure counts as one the next release finishes.
  const settingsAfterOperation =
    operation === 'delete' ? undefined : await readSettingsAfterOperation().catch(() => undefined);

  for (const { feature, title, reconcile, timeoutMs = DEFAULT_RECONCILE_TIMEOUT_MS, onFailure } of reconcilers) {
    if (!present.has(feature)) continue;
    const removingFeature = operation === 'delete' || !featuresAfterOperation.includes(feature);
    const signal = AbortSignal.timeout(timeoutMs);
    let finishableLater = false;
    let notFinishableLater: string | undefined;
    try {
      await Promise.race([
        reconcile({
          operation,
          removingFeature,
          stack,
          settings: settingsInEffect,
          settingsAfterOperation,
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
          canFinishLater: () => {
            finishableLater = true;
            notFinishableLater = undefined;
          },
          cannotFinishLater: (reason) => {
            finishableLater = false;
            notFinishableLater = reason;
          },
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
      // A reconciler's own error is written for people already.
      const failure = signal.aborted
        ? `Bringing back what ${title} changed in this stage took longer than ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
        : error instanceof CliError
          ? error.message
          : `Stacktape could not bring back what ${title} changed in this stage: ${String((error as Error)?.message ?? error).replace(/\.?$/u, '.')}`;
      const anotherOperation = isAnotherOperation(error);
      // The feature finishes it by itself after the operation, which needs the feature to be there afterwards.
      if (!anotherOperation && onFailure.action === 'warn' && finishableLater && !removingFeature) {
        warn(`${failure} The ${operation} goes on. ${onFailure.leftBehind} ${onFailure.finishedBy}`);
        continue;
      }
      const nothingFinishesIt =
        onFailure.action !== 'warn'
          ? undefined
          : removingFeature
            ? `${title} goes away with this ${operation}`
            : notFinishableLater;
      const risk = nothingFinishesIt
        ? `${onFailure.leftBehind} Nothing finishes it afterwards: ${nothingFinishesIt.replace(/\.$/u, '')}.`
        : onFailure.leftBehind;
      if (!anotherOperation && force) {
        forced(`${failure} ${risk}`);
        continue;
      }
      throw new CliError({
        category: 'STACK',
        code: signal.aborted ? 'STAGE_RECONCILE_TIMED_OUT' : 'STAGE_RECONCILE_FAILED',
        // Why it does not go on, when the feature would otherwise finish this by itself.
        message: `${failure} The ${operation} stopped before it changed the stack${notFinishableLater && !removingFeature ? `: nothing would finish this afterwards, because ${notFinishableLater.replace(/\.$/u, '')}` : ''}.`,
        hints: [
          'Run the command again. It continues from what is already brought back.',
          ...(anotherOperation ? [] : [stageForceHint({ stackName: stack.stackName, risk })])
        ],
        cause: error
      });
    }
  }

  // A removed feature leaves no state behind: turned on again later, it starts from scratch. Its state goes once the
  // operation succeeded (`keepStateOfReleaseInEffect` when the command settles), not here: a deploy that fails and
  // rolls back brings the feature's settings back, and with them must find what the feature knew (a spend stop, an
  // approval). A delete keeps it too: the record goes with the stack, right after CloudFormation
  // accepted the delete (`removeStageRecordsBeforeStackDelete`).
  return true;
};
