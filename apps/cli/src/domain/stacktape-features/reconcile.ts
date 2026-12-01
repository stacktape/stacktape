import type { StackInfoMap } from '@domain-services/stack-info/types';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { type StacktapeFeature, isStacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import type { RecordStore } from '@helper-lambdas/stage-runtime/record-store';
import type { StageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import {
  type FeatureState,
  readStageState,
  updateFeatureState,
  updateStageState
} from '@helper-lambdas/stage-runtime/stage-state';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { CliError } from '@utils/errors';
import { STACKTAPE_FEATURE_DEFINITIONS } from './definitions';
import { exampleReconciler } from './example-reconciler';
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
  /** The settings the deployed functions use. `undefined` when the record is missing or from a newer version. */
  settings: StageSettingsRecord | undefined;
  /** The feature's state. `undefined` when it never wrote one. */
  state: FeatureState | undefined;
  /** Writes the feature's state. Return `undefined` to leave it as it is. */
  updateState: (update: (state: FeatureState | undefined) => FeatureState | undefined) => Promise<void>;
  /** One line for the user. Say what is changed back and why, in plain words, before a step that takes long. */
  info: (message: string) => void;
};

export type StageReconciler = {
  feature: StacktapeFeature;
  /**
   * Brings what the feature changed at run time to a state the operation can start from, and waits until AWS reports
   * it. Throw to stop the operation before it changes anything. It runs under the stack's lease.
   */
  reconcile: (context: StageReconcilerContext) => Promise<void>;
};

/**
 * The reconcilers, in the order they run. Order matters when one feature's resources depend on another's: a feature
 * that must see the stage awake goes after the one that wakes it. To add one, write it and list it here.
 */
export const STAGE_RECONCILERS: StageReconciler[] = [exampleReconciler];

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

/**
 * Runs the reconcilers of every feature the stack has. Returns false when the stack has none, without any AWS call.
 * The caller holds the stack's lease.
 */
export const reconcileStage = async ({
  operation,
  featuresAfterOperation,
  deployedStackInfoMap,
  stack,
  stateStore,
  readSettings,
  info,
  reconcilers = STAGE_RECONCILERS
}: {
  operation: StackOperationKind;
  /** The features the stack has once the operation is done. */
  featuresAfterOperation: StacktapeFeature[];
  deployedStackInfoMap: StackInfoMap | undefined;
  stack: StageReconcilerContext['stack'];
  stateStore: RecordStore;
  readSettings: (revision: string) => Promise<StageSettingsRecord | undefined>;
  info: (message: string) => void;
  reconcilers?: StageReconciler[];
}): Promise<boolean> => {
  const settingsRevision = getDeployedSettingsRevision(deployedStackInfoMap);
  if (!settingsRevision && !findDeployedInternalWorkflows(deployedStackInfoMap).length) return false;

  const stored = await readStageState(stateStore);
  // No record: nothing ever acted in this stack, or its bucket is already gone.
  if (!stored) return true;
  // From here on, a run that started before this operation stops at its next confirm.
  const { generation, features: states } = await updateStageState({
    store: stateStore,
    update: (record) => ({ ...record, generation: record.generation + 1 })
  });
  const settings = settingsRevision ? await readSettings(settingsRevision) : undefined;
  const present = new Set<string>([...Object.keys(settings?.features ?? {}), ...Object.keys(states)]);

  for (const { feature, reconcile } of reconcilers) {
    if (!present.has(feature)) continue;
    const removingFeature = operation === 'delete' || !featuresAfterOperation.includes(feature);
    try {
      await reconcile({
        operation,
        removingFeature,
        stack,
        settings,
        state: states[feature],
        updateState: async (update) => {
          await updateFeatureState({ store: stateStore, feature, update, expectedGeneration: generation });
        },
        info
      });
    } catch (error) {
      throw new CliError({
        category: 'STACK',
        code: 'STAGE_RECONCILE_FAILED',
        message: `Stacktape could not bring back what the ${feature} feature changed in this stage, so the ${operation} stopped before it changed anything.`,
        hints: [
          'Run the command again. The stage check also retries every five minutes.',
          (error as Error)?.message ?? String(error)
        ],
        cause: error
      });
    }
  }

  // A removed feature leaves no state behind: turned on again later, it starts from scratch.
  const removed = [...present].filter(
    (feature): feature is StacktapeFeature =>
      isStacktapeFeature(feature) && (operation === 'delete' || !featuresAfterOperation.includes(feature))
  );
  if (removed.length) {
    const kept = <Value>(entries: Record<string, Value> | undefined) =>
      Object.fromEntries(
        Object.entries(entries ?? {}).filter(([feature]) => !removed.includes(feature as StacktapeFeature))
      );
    await updateStageState({
      store: stateStore,
      expectedGeneration: generation,
      update: (record) => ({ ...record, features: kept(record.features), alerts: kept(record.alerts) })
    });
  }
  return true;
};
