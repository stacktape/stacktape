import { describePreviewDefaults } from '@domain-services/config-manager/utils/preview-defaults';
import { requireAwsField } from 'src/aws/response';
import { describeSleepOffForProduction } from '@domain-services/config-manager/utils/production-sleep';
import { deployedTemplateUsesSharedNetwork, prepareStageNetwork } from '@domain-services/shared-network';
import { resolveAllResources } from '@domain-services/calculated-stack-overview-manager/synthesize';
import { changesCodeOnlyCloudFormationDeploys } from '../deploy/fast-deploy';
import { readDeployedTaskDefinitions } from '../_utils/cw-deployment';
import { warnAboutLostFileSystems } from '../_utils/lost-file-systems';
import { initializeDiffOperation } from '../_utils/initialization';
import { isAgentMode } from '../_utils/agent-mode';
import { ensureMissingSecretsCreated } from '../_utils/secret-preflight';
import { ensureMissingSsmParamsCreated } from '../_utils/ssm-param-preflight';
import { buildPreviewResourceChanges, getNormalizedPreviewTemplateDiff } from './utils';
import { getCriticalResourcesPotentiallyEndangeredByOperation } from '@utils/stack-info-map-diff';
import {
  buildDeploymentChangePlan,
  formatDeploymentChangePlanSummary,
  getChangePlanProducerVersion
} from '@domain-services/deployment-change-plan';
import { printStackPrice, startStackPriceEstimate } from '@domain-services/price-estimate/stack-price';
import { isFailedStackStatus } from '@domain-services/cloudformation-stack-manager/auto-rollback';

const actionToLabel = (action: 'create' | 'delete' | 'replace' | 'update') => {
  if (action === 'create') return 'new';
  if (action === 'delete') return 'removed';
  if (action === 'replace') return 'replaced';
  return 'updated';
};

const actionToSymbol = (action: 'create' | 'delete' | 'replace' | 'update') => {
  if (action === 'create') return '+';
  if (action === 'delete') return '-';
  if (action === 'replace') return '!';
  return '~';
};

const actionToColor = (action: 'create' | 'delete' | 'replace' | 'update') => {
  if (action === 'create') return 'green';
  if (action === 'delete') return 'red';
  if (action === 'replace') return 'red';
  return 'yellow';
};

const buildAgentPreviewOutput = ({
  resourceChanges,
  rawChanges
}: {
  resourceChanges: ReturnType<typeof buildPreviewResourceChanges>;
  rawChanges: number;
}) => {
  const lines: string[] = [];

  resourceChanges.forEach((resourceChange) => {
    lines.push(
      `${actionToSymbol(resourceChange.action)} ${resourceChange.resourceName} (${resourceChange.resourceType}) - ${actionToLabel(resourceChange.action)}`
    );
    if (resourceChange.highlights.length) {
      lines.push(`  Highlights: ${resourceChange.highlights.slice(0, 3).join('; ')}`);
    }
    if (resourceChange.willReplace.length) {
      lines.push(`  Will replace: ${resourceChange.willReplace.join(', ')}`);
    }
    if (resourceChange.mayReplace.length) {
      lines.push(`  May replace: ${resourceChange.mayReplace.join(', ')}`);
    }
  });

  if (resourceChanges.length === 0 && rawChanges > 0) {
    lines.push('NO MEANINGFUL STACKTAPE RESOURCE CHANGES');
    lines.push(
      'CloudFormation reported internal/dependency-only changes, but the normalized preview filtered them out.'
    );
  }

  return lines;
};

const buildHumanPreviewOutput = ({
  resourceChanges,
  rawChanges,
  tui
}: {
  resourceChanges: ReturnType<typeof buildPreviewResourceChanges>;
  rawChanges: number;
  tui: Awaited<ReturnType<typeof initializeDiffOperation>>['tui'];
}) => {
  const lines: string[] = [];

  if (resourceChanges.length === 0 && rawChanges > 0) {
    lines.push('');
    lines.push(tui.colorize('gray', '· No meaningful Stacktape resource changes detected'));
    lines.push(
      tui.colorize('gray', '  CloudFormation only reported internal runtime churn or dependency re-evaluation.')
    );
    return lines;
  }

  resourceChanges.forEach((resourceChange) => {
    const color = actionToColor(resourceChange.action);
    lines.push('');
    lines.push(
      `${tui.colorize(color, actionToSymbol(resourceChange.action))} ${resourceChange.resourceName} ${tui.colorize('gray', `(${resourceChange.resourceType})`)} ${tui.colorize('gray', `- ${actionToLabel(resourceChange.action)}`)}`
    );
    if (resourceChange.highlights.length) {
      lines.push(`    Changes: ${resourceChange.highlights.slice(0, 3).join('; ')}`);
    }
    if (resourceChange.changedChildCount > 3) {
      lines.push(`    + ${resourceChange.changedChildCount - 3} more changed child resources`);
    }
    if (resourceChange.willReplace.length) {
      lines.push(`    ${tui.colorize('red', 'Will replace')}: ${resourceChange.willReplace.join(', ')}`);
    }
    if (resourceChange.mayReplace.length) {
      lines.push(`    ${tui.colorize('yellow', 'May replace')}: ${resourceChange.mayReplace.join(', ')}`);
    }
  });

  return lines;
};

export const commandDiff = async () => {
  const {
    calculatedStackOverview,
    config,
    deployedStackOverview,
    deploymentArtifacts,
    packaging,
    prepareTemplateForDeploy,
    stack,
    stackContext,
    template,
    tui
  } = await initializeDiffOperation();

  config.validateGuardrails({ hasConfig: true });

  const issueDetectionPolicy = config.issueDetectionPolicy;
  tui.info(`Error tracking: ${issueDetectionPolicy.enabled ? 'on' : 'off'} (${issueDetectionPolicy.reason}).`);
  if (config.previewDefaults) tui.info(describePreviewDefaults(config.previewDefaults));
  if (config.sleepOffForProduction) tui.info(describeSleepOffForProduction(config.sleepOffForProduction));

  await ensureMissingSecretsCreated({ projectName: stackContext.projectName });
  await ensureMissingSsmParamsCreated();

  const stageNetwork = await prepareStageNetwork({ stage: stackContext.stage, mode: 'preview' });
  const stackPrice = startStackPriceEstimate({
    config: config.loadedConfig,
    region: stackContext.region,
    sharedNetwork: stageNetwork.decision.kind === 'shared',
    deployedSharedNetwork: deployedTemplateUsesSharedNetwork(),
    deployedTemplate: template.oldTemplate,
    globalAlarms: config.globalConfigAlarms,
    bucketName: deploymentArtifacts.deploymentBucketName,
    deployedVersion: stack.existingStackDetails ? stack.lastVersion : undefined,
    skipComparisonReason: isFailedStackStatus(stack.existingStackDetails?.StackStatus)
      ? `The last deploy failed and left the stack in ${stack.existingStackDetails?.StackStatus}, so its resources may not match the deployed configuration.`
      : undefined
  });
  const packagedWorkloads = await packaging.packageAllWorkloads({ commandCanUseCache: true });
  await resolveAllResources();
  await calculatedStackOverview.populateStackMetadata();
  await prepareTemplateForDeploy();

  const cfTemplateDiff = getNormalizedPreviewTemplateDiff({
    oldTemplate: template.oldTemplate,
    newTemplate: template.getTemplate()
  });
  const dangerousResources = getCriticalResourcesPotentiallyEndangeredByOperation({
    calculatedStackInfoMap: calculatedStackOverview.stackInfoMap,
    deployedStackInfoMap: deployedStackOverview.stackInfoMap,
    cfTemplateDiff
  });

  // When nothing or only code changed, `deploy` does not go through CloudFormation, and the local comparison already
  // shows everything. A change set would take 7 to 20 seconds. A stack that a failed deploy left behind may differ from
  // its template, so AWS is asked about that one.
  const deployTemplateDiff = template.getOldTemplateDiff();
  const needsChangeSet =
    Boolean(
      stack.reasonToContinueFailedStack ??
      stack.findChangedStackSetting() ??
      deployedStackOverview.findReasonForFullDeployment({
        cfTemplateDiff: deployTemplateDiff,
        builtImageRepositoryUrl: deploymentArtifacts.repositoryUrl
      })
    ) ||
    changesCodeOnlyCloudFormationDeploys({
      config,
      changedLogicalNames: Object.keys(deployTemplateDiff.resources.changes)
    });
  let changes: NonNullable<Awaited<ReturnType<typeof stack.getChangeSet>>['changes']> = [];
  if (needsChangeSet) {
    const { templateUrl, deleteTemplate } = await deploymentArtifacts.uploadPreviewTemplate();
    try {
      await stack.validateTemplate({ templateUrl });
      const changeSet = await stack.getChangeSet({ templateUrl, includePropertyValues: true });
      changes = requireAwsField(changeSet.changes, 'Changes');
    } finally {
      await deleteTemplate();
    }
  }
  const resourceChanges = buildPreviewResourceChanges({
    calculatedStackInfoMap: calculatedStackOverview.stackInfoMap,
    deployedStackInfoMap: deployedStackOverview.stackInfoMap,
    cfTemplateDiff,
    changes
  });
  const changePlan = buildDeploymentChangePlan({
    cliVersion: getChangePlanProducerVersion(),
    target: {
      awsAccountId: stackContext.accountId,
      region: stackContext.region,
      projectName: stackContext.projectName,
      stage: stackContext.stage,
      stackName: stackContext.stackName
    },
    action: 'update',
    changeEvidence: needsChangeSet ? 'aws-change-set' : 'local-template-diff',
    deploymentVersion: stack.nextVersion,
    stackId: stack.existingStackDetails?.StackId,
    previousDeploymentVersion: stack.lastVersion ?? undefined,
    previousTemplate: template.oldTemplate,
    template: template.getTemplate(),
    artifacts: packagedWorkloads,
    resourceChanges,
    dangerousResources
  });
  tui.info(formatDeploymentChangePlanSummary(changePlan));
  const price = await stackPrice.result();
  printStackPrice(tui, price, stackPrice);
  await warnAboutLostFileSystems(await readDeployedTaskDefinitions());

  const newCount = resourceChanges.filter(({ action }) => action === 'create').length;
  const removedCount = resourceChanges.filter(({ action }) => action === 'delete').length;
  const replacedCount = resourceChanges.filter(({ action }) => action === 'replace').length;
  const updatedCount = resourceChanges.filter(({ action }) => action === 'update').length;

  // The preview prints its own result below. Without closing the phase, the exit summary reports it as failed.
  tui.finishPhase();
  await tui.stop();

  if (isAgentMode()) {
    if (resourceChanges.length === 0 && changes.length === 0) {
      tui.info('NO CHANGES DETECTED');
    } else {
      tui.info(`SUMMARY: ${newCount} new, ${removedCount} removed, ${replacedCount} replaced, ${updatedCount} updated`);
      tui.printLines(
        buildAgentPreviewOutput({
          resourceChanges,
          rawChanges: changes.length
        })
      );
    }
  } else {
    const summary =
      resourceChanges.length === 0 && changes.length === 0
        ? 'NO CHANGES DETECTED'
        : resourceChanges.length === 0
          ? 'NO MEANINGFUL STACKTAPE RESOURCE CHANGES'
          : `PREVIEW COMPLETE: ${[
              newCount > 0 && `${newCount} new`,
              removedCount > 0 && `${removedCount} removed`,
              replacedCount > 0 && `${replacedCount} replaced`,
              updatedCount > 0 && `${updatedCount} updated`
            ]
              .filter(Boolean)
              .join(', ')}`;

    if (resourceChanges.length > 0 || changes.length > 0) {
      tui.printLines([
        '',
        tui.colorize('gray', 'Meaningful Stacktape resource changes'),
        ...buildHumanPreviewOutput({ resourceChanges, rawChanges: changes.length, tui }),
        ''
      ]);
    }

    tui.printLines([tui.colorize('green', `✓ ${summary}`), tui.colorize('gray', '─'.repeat(54))]);
  }

  return { changes, resourceChanges, changePlan, price };
};
