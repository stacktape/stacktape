import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { tuiManager } from '@application-services/tui-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { holdStackLock } from '@domain-services/stack-operation-lock';
import {
  type StackOperationKind,
  featuresOfTemplate,
  reconcileStage
} from '@domain-services/stacktape-features/reconcile';
import {
  ensureStageStateRecord,
  readStageSettingsRecord,
  stageStateStore,
  writeStageSettings
} from '@domain-services/stacktape-features/stage-records';
import type { StacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { globalStateManager } from '@application-services/global-state-manager';
import { MAX_COUNTED_RUNS } from './durable-workflow-guard';

/**
 * What deploy, rollback, `dev` and delete do for the features that act inside a stack (sleep, database auto-resize,
 * spend protection). All of it does nothing, and calls nothing, for a stack without such a feature.
 *
 * The order inside an operation:
 *
 * 1. `reconcileStageBeforeOperation`: before anything changes. Each feature brings back what it changed at run time.
 * 2. `writeStageRecordsBeforeUpdate` (deploy only): before CloudFormation gets the template that names the settings.
 * 3. `endInternalWorkflowRuns`: just before the stack changes, for the workflows the operation deletes or replaces.
 */

/** Whether the reconcile of this command succeeded. Only then may the command remove an internal workflow. */
let stageReconciled = false;

/**
 * Runs the feature reconcilers under the stack's lease. Deploy, rollback and delete hold the lease from their start;
 * `dev` takes it here, and only when the stack has a feature.
 */
export const reconcileStageBeforeOperation = async ({
  operation,
  featuresAfterOperation
}: {
  operation: StackOperationKind;
  /** The features the stack has once the operation is done: none for a delete. */
  featuresAfterOperation: StacktapeFeature[];
}) => {
  const { stackName } = globalStateManager.targetStack;
  const { region } = globalStateManager;
  const bucketName = deploymentArtifactManager.deploymentBucketName;
  await reconcileStage({
    operation,
    featuresAfterOperation,
    deployedStackInfoMap: deployedStackOverviewManager.stackInfoMap,
    stack: { stackName, region, accountId: globalStateManager.targetAwsAccount.awsAccountId },
    // The lease is taken the first time something reads the state, which only happens for a stack with a feature.
    stateStore: leasedStateStore({ bucketName, operation }),
    readSettings: (revision) => readStageSettingsRecord({ bucketName, revision }),
    info: (message) => tuiManager.info(message)
  });
  stageReconciled = true;
};

const leasedStateStore = ({ bucketName, operation }: { bucketName: string; operation: StackOperationKind }) => {
  const store = stageStateStore(bucketName);
  let leased: Promise<boolean> | undefined;
  /** False when the bucket is gone: a delete that failed half-way removed it, and with it every record. */
  const lease = () =>
    (leased ??= (async () => {
      if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return false;
      const lock = await holdStackLock({ bucketName, operation: operation === 'dev' ? 'deploy' : operation });
      await lock.confirm();
      return true;
    })());
  return {
    create: async (body: string) => ((await lease()) ? store.create(body) : ('conflict' as const)),
    read: async () => ((await lease()) ? store.read() : undefined),
    replace: async (body: string, etag: string) => ((await lease()) ? store.replace(body, etag) : ('conflict' as const))
  };
};

/** The features of the config being deployed. */
export const featuresOfConfig = (): StacktapeFeature[] =>
  configManager.stacktapeFeatures.map(({ definition }) => definition.feature);

/** The features of the release a rollback restores. */
export const featuresOfRelease = (template: Pick<CloudFormationTemplate, 'Resources'>) => featuresOfTemplate(template);

/**
 * Writes the settings record the new template names, and creates the state record of a stack that gets its first
 * feature. Before the CloudFormation update: the functions read the record of their revision from their first tick on.
 * A failed update rolls back to the template that names the previous revision, whose record is still there.
 */
export const writeStageRecordsBeforeUpdate = async () => {
  const settings = configManager.stageSettings;
  if (!settings) return;
  const bucketName = deploymentArtifactManager.deploymentBucketName;
  await Promise.all([writeStageSettings({ bucketName, settings }), ensureStageStateRecord(bucketName)]);
};

export type InternalWorkflowEnded = { stpResourceName: string; functionName: string };

/**
 * Stops the runs in progress of the internal workflows an operation deletes or replaces. A user is asked before runs
 * of their own workflow are ended; these runs are Stacktape's, so nobody is asked. That is safe only after the
 * reconcile: it has brought back what the runs were changing, and it moved the generation, so a run does nothing more.
 */
export const endInternalWorkflowRuns = async (workflows: InternalWorkflowEnded[]) => {
  if (!workflows.length) return;
  if (!stageReconciled) {
    throw new CliError({
      category: 'CLI',
      code: 'STAGE_NOT_RECONCILED',
      message: `This command would remove ${workflows.map(({ stpResourceName }) => stpResourceName).join(', ')} without first bringing back what it changed in the stage.`,
      hints: 'This is a bug in Stacktape. Please report it.'
    });
  }
  await Promise.all(
    workflows.map(async ({ functionName }) => {
      const runs = await awsSdkManager.lambda.listOpenDurableExecutions({ functionName, maxItems: MAX_COUNTED_RUNS });
      await Promise.all(
        runs.map(({ DurableExecutionArn }) =>
          // A run that ended meanwhile cannot be stopped, which is fine.
          awsSdkManager.durableExecutions
            .stop({ runArn: DurableExecutionArn!, reason: 'Stacktape is removing this workflow.' })
            .catch(() => {})
        )
      );
    })
  );
};
