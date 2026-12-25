import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { codeSwapRollbackComplete } from '@domain-services/code-swap/runtime';
import { codeSwapBeginMutation, codeSwapOperation } from '@domain-services/code-swap/lifecycle-hooks';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { holdStackLock } from '@domain-services/stack-operation-lock';
import { refuseOverUnfinishedResize } from '../database-resize/deploy-hook';
import { stpErrors } from '@errors';
import { configManager } from '@domain-services/config-manager';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { getNumericVersion } from '@utils/versioning';

import { initializeRollbackOperation } from '../_utils/initialization';
import { addBoundaryToDeployedRoles } from '../_utils/deploy-limits';
import { globalStateManager } from '@application-services/global-state-manager';
import { recordSourceMapActivation, recordSourceMapsBeforeSwitch } from '../_utils/source-map-manifest';
import { readWorkflowVersionsBeforeSwitch, recordPublishedWorkflowVersions } from '../_utils/workflow-versions';
import { deleteSupersededSharedLayerVersions } from '../_utils/fn-deployment';
import { potentiallyPromptBeforeEndingWorkflowRuns } from '../_utils/common';
import { readDeployedTaskDefinitions } from '../_utils/cw-deployment';
import { confirmLosingFiles, warnAboutLostFileSystems } from '../_utils/lost-file-systems';
import {
  endInternalWorkflowRuns,
  featuresOfRelease,
  nameStageReleaseBeforeUpdate,
  reconcileStageBeforeOperation,
  settleStageAfterUpdate
} from '../_utils/stage-features';
import { getSharedLayersOfTemplate } from '@domain-services/deployment-artifact-manager/shared-layers';
import {
  findAllSpotServices,
  keepFargateCapacityProvidersForRollback,
  validateFargateCapacityTransitions
} from '@domain-services/template-manager/fargate-capacity';
import { stageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { getStpTemplateS3Key } from '@domain-services/deployment-artifact-manager/artifact-names';
import { readStoredConfig } from '@domain-services/price-estimate/deploy-price';
import { featuresOfTemplate } from '@domain-services/stacktape-features/reconcile';
import { assertRollbackMaySleep } from '@domain-services/stacktape-features/stage-power-feature';
import { stageStateStore } from '@domain-services/stacktape-features/stage-records';
import { readStageState } from '@helper-lambdas/stage-runtime/stage-state';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';

type RollbackOperation = Awaited<ReturnType<typeof initializeRollbackOperation>>;

type RollbackSpinner = {
  error: (text: string) => void;
  success: ({ text }: { text: string }) => void;
};

type RollbackExecutionOperation = {
  /** Asks before the target release deletes or replaces durable workflows with runs in progress. */
  confirm?: (targetVersion: string) => Promise<{ abort: boolean }>;
  /** Refuses a target release that breaks the capacity rules (`checkRollbackCapacity`). Must not change anything. */
  checkSpotCapacity?: (targetVersion: string) => Promise<void>;
  /** Shares the stack lock the rollback took when it started. */
  holdLock?: typeof holdStackLock;
  /**
   * Where Stacktape's access to the account is limited, gives the deployed roles that lack the boundary their own update
   * first (`addBoundaryToDeployedRoles`), so a failed rollback returns to a template that has it.
   */
  addBoundaryToDeployedRoles?: () => Promise<void>;
  args: Pick<RollbackOperation['args'], 'listVersions' | 'rollbackSteps' | 'targetVersion'>;
  deployedStackOverview: Pick<RollbackOperation['deployedStackOverview'], 'getStackMetadata'>;
  deploymentArtifacts: Pick<
    RollbackOperation['deploymentArtifacts'],
    | 'availablePreviousVersions'
    | 'ensureNoReleaseSinceStart'
    | 'prepareRollbackTemplate'
    | 'restoreBucketSyncFromManifest'
    | 'tagRestoredFunctions'
    | 'verifyArtifactsForVersion'
  >;
  progress: Pick<RollbackOperation['progress'], 'setPhase'>;
  stack: {
    deployStackForRollback: (templateUrl: string, template: CloudFormationTemplate) => Promise<unknown>;
    /** Unknown for a stack deployed without a version. */
    lastVersion: string | null;
    nextVersion: string;
  };
  stackName: string;
  tui: {
    createSpinner: ({ text }: { text: string }) => RollbackSpinner;
    info: (message: string) => void;
    prettyStackName: (stackName: string) => string;
    warn: (message: string) => void;
  };
};

const listAvailableVersions = async ({
  deploymentArtifacts,
  stack,
  tui
}: Pick<RollbackExecutionOperation, 'deploymentArtifacts' | 'stack' | 'tui'>) => {
  const versions = deploymentArtifacts.availablePreviousVersions.sort();
  const currentVersion = stack.lastVersion;
  if (!versions.length) {
    tui.info('No previous deployment versions found.');
    return null;
  }
  tui.info(`Current version: ${currentVersion || 'unknown'}`);
  tui.info(`Available versions to rollback to:`);
  for (const version of versions) {
    const isCurrent = version === currentVersion;
    tui.info(`  ${version}${isCurrent ? ' (current)' : ''}`);
  }
  return null;
};

const resolveTargetVersion = ({
  args,
  deploymentArtifacts,
  stack
}: Pick<RollbackExecutionOperation, 'args' | 'deploymentArtifacts' | 'stack'>): string => {
  const { targetVersion: versionArg, rollbackSteps } = args;

  if (versionArg) {
    return versionArg as string;
  }

  const currentVersion = stack.lastVersion;

  if (!currentVersion) {
    throw stpErrors.e999({
      message: 'Cannot determine current deployment version. The stack may not have been deployed with Stacktape.',
      hint: 'Use --target-version to specify the target version explicitly.'
    });
  }

  // Releases removed by retention are skipped, so one step always reaches the newest older release still stored.
  const steps = rollbackSteps ? Number(rollbackSteps) : 1;
  const olderVersions = deploymentArtifacts.availablePreviousVersions
    .filter((version) => getNumericVersion(version) < getNumericVersion(currentVersion))
    .toSorted((a, b) => getNumericVersion(b) - getNumericVersion(a));
  const targetVersion = olderVersions[steps - 1];

  if (!targetVersion) {
    throw stpErrors.e999({
      message: `Cannot roll back ${steps} step(s) from ${currentVersion}: only ${olderVersions.length} older release(s) are stored.`,
      hint: 'Use --list-versions to see the stored releases and --target-version to pick one.'
    });
  }

  return targetVersion;
};

const verifyArtifactsExist = async ({
  deploymentArtifacts,
  targetVersion,
  tui
}: Pick<RollbackExecutionOperation, 'deploymentArtifacts' | 'tui'> & { targetVersion: string }) => {
  const availableVersions = deploymentArtifacts.availablePreviousVersions;
  if (!availableVersions.includes(targetVersion)) {
    throw stpErrors.e999({
      message: `Version ${targetVersion} not found in deployment bucket. Available versions: ${availableVersions.sort().join(', ') || 'none'}.`,
      hint: `Use --list-versions to see available versions. Old versions may have been cleaned up based on the previousVersionsToKeep setting.`
    });
  }

  const verifySpinner = tui.createSpinner({ text: `Verifying artifacts for ${targetVersion}` });
  try {
    await deploymentArtifacts.verifyArtifactsForVersion(targetVersion);
    verifySpinner.success({ text: `All artifacts for ${targetVersion} verified` });
  } catch (error) {
    verifySpinner.error(`Artifact verification failed for ${targetVersion}`);
    throw error;
  }
};

const checkRollbackSafety = ({
  deployedStackOverview
}: Pick<RollbackExecutionOperation, 'deployedStackOverview'>): { isSafe: boolean; warnings: string[] } => {
  const warnings: string[] = [];
  const rollbackSafety = deployedStackOverview.getStackMetadata(stackMetadataNames.rollbackSafety());

  if (!rollbackSafety) {
    warnings.push(
      'Rollback safety metadata not found. This deployment was made before rollback support was added. Proceeding with fast rollback, but results may be unpredictable if the config used $File, TypeScript transforms, custom directives, or after:deploy hooks.'
    );
    return { isSafe: true, warnings };
  }

  const safety = typeof rollbackSafety === 'string' ? JSON.parse(rollbackSafety) : rollbackSafety;

  if (safety.unsafeDirectives?.length) {
    warnings.push(
      `Config uses directives that embed local/external state: ${safety.unsafeDirectives.join(', ')}. The rolled-back template will contain values from the original deploy time.`
    );
  }
  if (safety.hasTypeScriptTransforms) {
    warnings.push('Config uses TypeScript transforms that are not captured in the CF template.');
  }
  if (safety.hasAfterDeployHooks) {
    warnings.push('Config has after:deploy hooks that will NOT be re-executed during rollback.');
  }
  if (safety.hasCustomDirectives) {
    warnings.push('Config uses custom directives whose results were baked in at deploy time.');
  }

  return {
    isSafe: !safety.unsafeDirectives?.length && !safety.hasTypeScriptTransforms && !safety.hasCustomDirectives,
    warnings
  };
};

export const commandRollback = async () => {
  const operation = await initializeRollbackOperation();
  if (!operation.args.listVersions) await codeSwapOperation('rollback');
  await configManager.loadGlobalConfig();
  configManager.validateGuardrails({ hasConfig: !!configManager.config });
  const { args, deployedStackOverview, deploymentArtifacts, progress, stack, stackContext, tui } = operation;

  return executeRollbackOperation({
    checkSpotCapacity: checkRollbackCapacity({ stageName: stackContext.stage, deployedVersion: stack.lastVersion }),
    addBoundaryToDeployedRoles: () =>
      addBoundaryToDeployedRoles({
        deploymentArtifacts,
        stack: {
          getTemplateBeforeBoundary: () => stack.getTemplateBeforeBoundary(globalStateManager.permissionsBoundaryArn),
          deployStack: stack.deployStack
        },
        tui
      }),
    args,
    deployedStackOverview,
    deploymentArtifacts,
    progress,
    stack,
    stackName: stackContext.stackName,
    tui
  });
};

/**
 * The capacity rules every template change follows, applied to the release a rollback restores. It reads the target
 * and deployed templates and changes nothing, so it runs before the rollback verifies or copies any artifact.
 *
 * - The release gets the same rewrite `prepareRollbackTemplate` applies: a service that used Spot stays on a capacity
 *   provider strategy, then the transition rules of a deploy (`validateFargateCapacityTransitions`) apply.
 * - A release can run every instance of a service on Spot, which a deploy allows only on a positively non-production
 *   stage. The stage may have become production since, so the rollback decides with the current classification.
 * - The same for a release with `sleep`: its settings say the stage is non-production, and the stage check would
 *   trust them (`assertRollbackMaySleep`). Without a config the stage type comes from the config stored with the
 *   deployed release, which is the stage's current word. A production mark in the state record (a failed deploy made
 *   the stage production) refuses it unless the config on disk says `non-production`.
 */
export const checkRollbackCapacity =
  ({
    stageName,
    deployedVersion,
    readDeployedStageType = readStageTypeOfRelease,
    readProductionMark = readProductionMarkOfStage
  }: {
    stageName: string;
    deployedVersion: string | null | undefined;
    readDeployedStageType?: (version: string) => Promise<string | undefined>;
    readProductionMark?: () => Promise<{ since: string; why: string } | undefined>;
  }) =>
  async (targetVersion: string) => {
    if (!deploymentArtifactManager.availablePreviousVersions.includes(targetVersion)) return;
    const target = await deploymentArtifactManager.getTemplate({ version: targetVersion });
    const deployed =
      deployedVersion && deployedVersion !== targetVersion
        ? await deploymentArtifactManager.getTemplate({ version: deployedVersion })
        : undefined;
    keepFargateCapacityProvidersForRollback({ rollbackTemplate: target, deployedTemplate: deployed });
    validateFargateCapacityTransitions({ previousTemplate: deployed, candidateTemplate: target });
    if (featuresOfTemplate(target).includes('stage-power')) {
      assertRollbackMaySleep({
        targetVersion,
        productionMark: await readProductionMark(),
        configStageType: configManager.config?.stackConfig?.stageType,
        stageName,
        explicitStageType:
          configManager.config?.stackConfig?.stageType ??
          (deployedVersion && deployedVersion !== targetVersion
            ? await readDeployedStageType(deployedVersion)
            : undefined),
        consoleStageType: configManager.consoleStageType
      });
    }
    const allSpot = findAllSpotServices(target);
    if (!allSpot.length) return;
    const { type } = stageTypeForAutomaticActions({
      stageName,
      explicitStageType: configManager.config?.stackConfig?.stageType,
      consoleStageType: configManager.consoleStageType
    });
    if (type === 'non-production') return;
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'ROLLBACK_SPOT_ON_PRODUCTION_STAGE',
      message: `Release ${targetVersion} can run every instance of ${allSpot.map((id) => `\`${id}\``).join(', ')} on Spot capacity, which AWS can take back at any time. Stage \`${stageName}\` is not known to be non-production, so the rollback stops before it changes anything.`,
      hints: [
        'If this stage is not production, set `stackConfig.stageType: non-production` in the config and run the rollback from the project directory.',
        'Otherwise deploy the old code with `resources.useSpotInstances: { onDemandInstances: 1 }` instead of rolling back.'
      ]
    });
  };

/** The stage's production mark (`StageStateRecord.production`): a deploy or a rollback recorded it as production. */
const readProductionMarkOfStage = async () => {
  try {
    const stored = await readStageState(stageStateStore(deploymentArtifactManager.deploymentBucketName));
    return stored?.record.production;
  } catch {
    // An unreadable record is the reconcile's to restore; the stage's classification still decides.
    return undefined;
  }
};

/** `stackConfig.stageType` of the config a release was deployed with, when it is stored and readable. */
const readStageTypeOfRelease = async (version: string): Promise<string | undefined> => {
  const stored = await awsSdkManager.s3
    .getObjectIfExists({
      bucketName: deploymentArtifactManager.deploymentBucketName,
      s3Key: getStpTemplateS3Key(version)
    })
    .catch(() => undefined);
  const config = stored?.body ? readStoredConfig(stored.body) : undefined;
  const stageType = typeof config === 'object' ? config.stackConfig?.stageType : undefined;
  return typeof stageType === 'string' ? stageType : undefined;
};

/** What the rollback may destroy, asked before it copies or changes anything. */
const confirmBeforeRollback = async (targetVersion: string) => {
  const withFilesInside = await warnAboutLostFileSystems(await readDeployedTaskDefinitions());
  if (!(await confirmLosingFiles(withFilesInside))) return { abort: true };
  const newTemplate = await deploymentArtifactManager.getTemplate({ version: targetVersion });
  const confirmation = await potentiallyPromptBeforeEndingWorkflowRuns({ newTemplate });
  if (confirmation.abort) return confirmation;
  // CloudFormation must not change a database while a resize swaps its instances.
  await refuseOverUnfinishedResize({
    bucketName: deploymentArtifactManager.deploymentBucketName,
    operation: 'rollback'
  });
  // What a feature changed at run time (a sleeping stage, a stop by spend protection) is brought back before the
  // rollback changes anything. The release it restores may be from before a feature was turned on.
  await reconcileStageBeforeOperation({
    operation: 'rollback',
    featuresAfterOperation: featuresOfRelease(newTemplate),
    releaseAfterOperation: newTemplate
  });
  await endInternalWorkflowRuns(confirmation.internalWorkflowsEnded);
  return confirmation;
};

export const executeRollbackOperation = async ({
  confirm = confirmBeforeRollback,
  checkSpotCapacity,
  addBoundaryToDeployedRoles: addBoundary,
  holdLock = holdStackLock,
  args,
  deployedStackOverview,
  deploymentArtifacts,
  progress,
  stack,
  stackName,
  tui
}: RollbackExecutionOperation) => {
  // Handle --listVersions
  if (args.listVersions) {
    return listAvailableVersions({ deploymentArtifacts, stack, tui });
  }

  // The rollback took the lock when it started, before it read the stack. This shares it.
  const lock = await holdLock({
    bucketName: deploymentArtifactManager.deploymentBucketName,
    operation: 'rollback'
  });
  // A safety net: the lock was taken before the versions below were read, so nothing should have changed.
  await deploymentArtifacts.ensureNoReleaseSinceStart({ operation: 'rollback' });

  const currentVersion = stack.lastVersion;
  const targetVersion = resolveTargetVersion({ args, deploymentArtifacts, stack });

  if (targetVersion === currentVersion) {
    // Restoring the current release repairs workloads a failed fast deployment left on other code.
    tui.info(`Restoring the current release ${targetVersion}.`);
  }

  tui.info(`Rolling back from ${currentVersion || 'unknown'} to ${targetVersion}`);

  // Before anything is verified or copied: verifying a release can copy a missing image into the repository.
  await checkSpotCapacity?.(targetVersion);

  // Verify target version artifacts exist
  await verifyArtifactsExist({ deploymentArtifacts, targetVersion, tui });

  // The target release may predate a durable workflow, or replace its function: its runs in progress would fail.
  const { abort } = await confirm(targetVersion);
  if (abort) return null;

  // Check rollback safety and warn
  const { warnings } = checkRollbackSafety({ deployedStackOverview });
  for (const warning of warnings) {
    tui.warn(warning);
  }
  if (configManager.config && configManager.releaseCommands.length) {
    tui.warn(
      'A rollback does not run or reverse release commands. The database schema stays as it is, so the old code must work with it.'
    );
  }

  // Prepare rollback template: download old template, patch version output, re-upload
  progress.setPhase('DEPLOY');
  const newVersion = stack.nextVersion;
  const { templateUrl, template } = await deploymentArtifacts.prepareRollbackTemplate(targetVersion, newVersion);
  // The restored code keeps its digests, so the maps stored with the release still describe it.
  const sourceMapManifest = await recordSourceMapsBeforeSwitch(template);

  const spinner = tui.createSpinner({
    text: `Deploying CF template from ${targetVersion} as ${newVersion} to stack ${tui.prettyStackName(stackName)}`
  });

  // Preparing copies artifacts and can take long. A paused rollback that lost the lock must not overwrite the newer one.
  await lock.confirm();
  await addBoundary?.();
  const workflowVersionsBefore = await readWorkflowVersionsBeforeSwitch(template);
  try {
    codeSwapBeginMutation();
    // The release the rollback restores is the one in effect from here on: its functions read its own settings.
    await nameStageReleaseBeforeUpdate({ rollbackTo: template });
    await stack.deployStackForRollback(templateUrl, template);
    await settleStageAfterUpdate({ rolledBack: false });
    await deploymentArtifacts.tagRestoredFunctions();
    spinner.success({ text: `Stack rolled back to ${targetVersion} (deployed as ${newVersion})` });
    // The restored template's layers are CloudFormation's; versions fast deployments published may now be unused.
    await deleteSupersededSharedLayerVersions({ layers: getSharedLayersOfTemplate(template) });
  } catch (err) {
    spinner.error(`Rollback deployment failed`);
    // CloudFormation went back to the release that was deployed before this command.
    await settleStageAfterUpdate({ rolledBack: true });
    throw err;
  } finally {
    // Records what the rollback switched, also when it failed partway. Neither throws.
    await Promise.all([
      recordSourceMapActivation(sourceMapManifest),
      recordPublishedWorkflowVersions(workflowVersionsBefore)
    ]);
  }

  await codeSwapRollbackComplete(newVersion, targetVersion, Boolean(template.Resources.StacktapeCodeSwapTable));
  // Restore bucket-synced content if versioning manifests are available
  try {
    await deploymentArtifacts.restoreBucketSyncFromManifest(targetVersion);
  } catch {
    tui.warn(
      'Could not restore bucket-synced content. If your stack has static websites, you may need to redeploy from the original commit.'
    );
  }

  // Held through the bucket restore. A failure releases it when the command ends.
  await lock.release();
  tui.info(`Rollback to ${targetVersion} complete. New deployment version: ${newVersion}`);

  return null;
};
