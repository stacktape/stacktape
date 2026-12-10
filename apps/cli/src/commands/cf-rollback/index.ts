import { initializeCloudFormationRollbackOperation } from '../_utils/initialization';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { findDeployedInternalWorkflows } from '@domain-services/stacktape-features/reconcile';
import { isStacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import { reconcileStageBeforeOperation, settleStageAfterCloudFormationRollback } from '../_utils/stage-features';
import { refuseOverUnfinishedResize } from '../database-resize/deploy-hook';

type RollbackSpinner = {
  error: (text: string) => void;
  success: ({ text }: { text: string }) => void;
};

type CloudFormationRollbackExecutionOperation = {
  deploymentArtifacts: { deleteArtifactsRollbackedDeploy: () => Promise<unknown> };
  stack: { rollbackStack: () => Promise<unknown> };
  stackName: string;
  /**
   * For a stack with a feature that acts inside it (sleep, database resizing, spend protection). `reconcile` takes the
   * stack's lease and brings back what the feature changed, before CloudFormation rolls the stack back. `settle` names
   * the release the rollback left deployed as the one in effect.
   */
  stage?: { reconcile: () => Promise<void>; settle: () => Promise<void> };
  tui: {
    createSpinner: ({ text }: { text: string }) => RollbackSpinner;
    prettyStackName: (stackName: string) => string;
  };
};

export const commandCfRollback = async () => {
  const { deploymentArtifacts, stack, stackContext, tui } = await initializeCloudFormationRollbackOperation();
  await configManager.loadGlobalConfig();
  configManager.validateGuardrails({ hasConfig: !!configManager.config });

  return executeCloudFormationRollbackOperation({
    deploymentArtifacts,
    stack,
    stackName: stackContext.stackName,
    stage: {
      // The stack goes back to its last good release, which is the one the stack's outputs describe.
      reconcile: async () => {
        // CloudFormation must not change a database while a resize swaps its instances.
        await refuseOverUnfinishedResize({
          bucketName: deploymentArtifactManager.deploymentBucketName,
          operation: 'rollback'
        });
        await reconcileStageBeforeOperation({
          operation: 'rollback',
          featuresAfterOperation: findDeployedInternalWorkflows(deployedStackOverviewManager.stackInfoMap)
            .map(({ feature }) => feature)
            .filter(isStacktapeFeature)
        });
      },
      settle: settleStageAfterCloudFormationRollback
    },
    tui
  });
};

export const executeCloudFormationRollbackOperation = async ({
  deploymentArtifacts,
  stack,
  stackName,
  stage,
  tui
}: CloudFormationRollbackExecutionOperation) => {
  // Before the rollback touches anything. A failure here stops the command with the stack as it was.
  await stage?.reconcile();
  const spinner = tui.createSpinner({ text: `Rolling back stack ${tui.prettyStackName(stackName)}` });

  try {
    await stack.rollbackStack();
    await stage?.settle();
    spinner.success({ text: `Stack ${tui.prettyStackName(stackName)} rolled back` });
  } catch (error) {
    spinner.error(`Rollback failed for ${stackName}`);
    throw error;
  }

  const cleanupSpinner = tui.createSpinner({ text: 'Cleaning up rolled-back deployment artifacts' });
  try {
    await deploymentArtifacts.deleteArtifactsRollbackedDeploy();
    cleanupSpinner.success({ text: 'Cleaned up rolled-back deployment artifacts' });
  } catch (error) {
    cleanupSpinner.error('Failed to clean up deployment artifacts');
    throw error;
  }

  return null;
};
