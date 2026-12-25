import { stageConsoleUrl } from 'src/config/params';
import { isStackCreatedByDev } from '../dev/dev-stack-safety';
import { codeSwapBeginMutation, codeSwapOperation } from '@domain-services/code-swap/lifecycle-hooks';
import { codeSwapComplete, codeSwapUseImage } from '@domain-services/code-swap/runtime';
import {
  applyReleaseCommandPlan,
  decideReleaseImages,
  dueReleaseCommands,
  findReleaseCommandReasonForFullDeployment,
  planReleaseCommands,
  recordCompletedReleaseCommands,
  runReleaseCommandsDirectly,
  startReleaseCommandLogs,
  waitForEarlierReleaseCommands
} from '@domain-services/release-command';
import { holdStackLock, type StackLockGuard } from '@domain-services/stack-operation-lock';
import { operationProgress } from '@application-services/operation-manager';
import type { PackagingManager } from '@domain-services/packaging-manager';
import { declareDeployWork } from './work-plan';
import {
  endInternalWorkflowRuns,
  featuresOfConfig,
  nameStageReleaseBeforeUpdate,
  reconcileStageBeforeOperation,
  settleStageAfterUpdate
} from '../_utils/stage-features';
import {
  readDeployedTaskDefinitions,
  registerReleaseTaskDefinition,
  releaseCommandClusterOf
} from '../_utils/cw-deployment';
import { confirmLosingFiles, warnAboutLostFileSystems } from '../_utils/lost-file-systems';
import {
  recordSecurityReport,
  deleteUndeployedStage
} from '@application-services/stacktape-trpc-api-manager/operation-recording';
import { resolveAllResources } from '@domain-services/calculated-stack-overview-manager/synthesize';
import { createHash } from 'node:crypto';
import { CliError, type ExpectedError } from '@utils/errors';
import type { PackageWorkloadOutput } from '@domain-services/packaging-manager/types';
import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { globalStateManager } from '@application-services/global-state-manager';
import { stpErrors } from '@errors';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { fsPaths } from 'src/config/runtime-paths';
import { obfuscatedNamesStateHolder } from '@stacktape/naming/resource-names';
import {
  getCriticalResourcesPotentiallyEndangeredByOperation,
  getDetailedStackInfoMap
} from '@utils/stack-info-map-diff';
import {
  buildDeploymentChangePlan,
  findReplacedBatchComputeEnvironments,
  formatBatchComputeEnvironmentReplacementWarning,
  formatDeploymentChangePlanSummary,
  getChangePlanProducerVersion,
  type DeploymentChangePlanV1
} from '@domain-services/deployment-change-plan';
import {
  injectEnvironmentToHostedHtmlFiles,
  potentiallyPromptBeforeOperation,
  saveDetailedStackInfoMap,
  writeEnvironmentDotenvFile
} from '../_utils/common';
import { initializeDeployOperation } from '../_utils/initialization';
import { hintCodingAgentSetupAfterFirstDeploy } from '../_utils/coding-agent-hint';
import { promptCiCdSetupAfterDeploy } from '../_utils/cicd-setup';
import { showConsoleHintsAfterDeploy } from '../_utils/console-hints';
import { showFreePlanNoticeAfterDeploy } from '../_utils/free-plan-notice';
import { deployConvexFunctions } from '../_utils/convex-post-deploy';
import { resolveSlackAppChannels } from '@domain-services/config-manager/utils/slack-app-channels';
import { buildUptimeChecksSyncPayload, withSyncRetries } from '@domain-services/config-manager/utils/uptime-checks';
import { startSecurityInventory, uploadSecurityInventory } from '../_utils/security-inventory-step';
import { assessAndPrintSecurityPosture, describeSecurityReportRejection } from '../_utils/security-posture-output';
import { confirmDeployBeforeChanges } from './confirm-before-changes';
import { deployWithEc2Runner } from './ec2-runner';
import { createSharedLayerPublication, type FastDeployPlan, performFastDeploy, planFastDeploy } from './fast-deploy';
import { buildPreviewResourceChanges } from '../diff/utils';
import { ensureApiGatewayCloudWatchRole } from '@domain-services/api-gateway-account';
import { ensureManagedEmailSenders } from '@domain-services/email-sender-manager';
import {
  assertDeployTargetExpectation,
  classifyDeployTarget,
  INIT_TARGET_CHECK_ENV,
  INIT_TARGET_EXPECTATION_ENV,
  parseDeployTargetExpectation,
  readDeployConfigSha256
} from '../../init/deploy/stack-expectation';
import { INIT_PIPELINE_ACCESS_ENV } from '../../init/cicd/pipeline-access';
import { setUpPipelineAccessWithDeployCredentials } from './init-pipeline-access';
import { inspectDeployTargetWithDeployCredentials } from './init-target-check';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import {
  deployedTemplateUsesSharedNetwork,
  prepareStageNetwork,
  stopMarkingSharedNetworkUsed
} from '@domain-services/shared-network';
import { SHARED_NAT_INSTANCE_TYPE } from '@domain-services/shared-network/template';
import { getSharedNatStackName } from '@stacktape/naming/shared-stacks';
import { newDistributionInputs } from '@domain-services/cloudfront-manager/new-distribution-inputs';
import { recordSourceMapActivation, recordSourceMapsBeforeSwitch } from '../_utils/source-map-manifest';
import { readWorkflowVersionsBeforeSwitch, recordPublishedWorkflowVersions } from '../_utils/workflow-versions';
import { deleteSupersededSharedLayerVersions, getSharedLayerHotswapInformation } from '../_utils/fn-deployment';
import {
  deregisterTaskDefinitionsOfStack,
  describeTaskDefinitionsLeft,
  taskDefinitionsOfStack
} from '../_utils/task-definitions';
import {
  type DatabaseResizeReport,
  describeDatabaseSizesAfterFailedDeploy,
  planDatabaseResizes,
  refuseOverUnfinishedResize
} from '../database-resize/deploy-hook';
import { printStackPrice, startStackPriceEstimate } from '@domain-services/price-estimate/stack-price';
import { deploySuggestsSleep } from '@domain-services/stacktape-features/stage-power-feature';
import {
  describePreviewDefaults,
  PREVIEW_ENV,
  readPreviewContext
} from '@domain-services/config-manager/utils/preview-defaults';
import { describeSleepOffForProduction } from '@domain-services/config-manager/utils/production-sleep';
import { addBoundaryToDeployedRoles } from '../_utils/deploy-limits';

type DeployOperation = Awaited<ReturnType<typeof initializeDeployOperation>>;

type FullDeployOperation = {
  /** The stack's lock. */
  lock: StackLockGuard;
  deploymentArtifacts: {
    cloudformationTemplateUrl: string;
    deleteAllObsoleteArtifacts: (input: { deployedTemplate: CloudFormationTemplate }) => Promise<unknown>;
    deleteArtifactsFixedDeploy: (input: { deployedTemplate: CloudFormationTemplate }) => Promise<unknown>;
    deleteArtifactsRollbackedDeploy: (input: { lock: StackLockGuard }) => Promise<unknown>;
    uploadPreviewTemplate: (input: {
      body: string;
    }) => Promise<{ templateUrl: string; deleteTemplate: () => Promise<unknown> }>;
  };
  stack: {
    createStack: (
      templateUrl: string
    ) => Promise<{ warningMessages?: string[]; resourcesDeletedInBackground?: number }>;
    deployStack: (
      templateUrl: string,
      options: { finishWhenCleanupStarts: boolean; allowExpressMode?: boolean; disableRollback?: boolean }
    ) => Promise<{ warningMessages?: string[]; resourcesDeletedInBackground?: number }>;
    /** CloudFormation rolls this deploy back when it fails. */
    rollsBackOnFailure: boolean;
    getTemplateBeforeReplacing: () => { template: object; removedResources: string[] } | undefined;
    getTemplateBeforeBoundary: () => { template: object; roles: string[] } | undefined;
    stackActionType: string | undefined;
  };
  tui: Pick<DeployOperation['tui'], 'info' | 'warn'>;
};

export const commandDeploy = async () => {
  // The init wizard probes in a fresh child so the check uses the exact account/profile resolver a
  // deploy will use without sharing this command's global singletons. It returns before config,
  // packaging, secrets, artifact buckets, or any CloudFormation mutation.
  if (process.env[INIT_TARGET_CHECK_ENV] === '1') {
    return inspectDeployTargetWithDeployCredentials();
  }
  // The same for the access of the pipeline the wizard wrote, in an account only the Console has credentials for.
  const pipelineAccessRequest = process.env[INIT_PIPELINE_ACCESS_ENV];
  if (pipelineAccessRequest) return setUpPipelineAccessWithDeployCredentials(pipelineAccessRequest);
  // Snapshot before authored TypeScript configuration executes. Config is allowed to run code, so
  // process.env is transport only and must not remain the authority for the approved target.
  const initTargetExpectation = parseDeployTargetExpectation(process.env[INIT_TARGET_EXPECTATION_ENV]);
  const runner = globalStateManager.args.runner ?? 'local';
  if (initTargetExpectation !== undefined && runner !== 'local') {
    throw new CliError({
      category: 'STACK',
      code: 'INIT_DEPLOY_RUNNER_UNSUPPORTED',
      message: 'The init wizard can deploy only with the local runner.',
      hints: 'Run the remote-runner deploy manually after reviewing its target and implications.'
    });
  }
  if (
    runner === 'ec2' &&
    readPreviewContext({ command: 'deploy', flag: globalStateManager.args.preview, env: process.env[PREVIEW_ENV] })
  ) {
    // The runner runs its own deploy, which this CLI cannot mark as a preview.
    throw new CliError({
      category: 'CLI',
      code: 'CLI_PREVIEW_WITH_EC2_RUNNER',
      message: `A preview deploy (\`--preview\` or \`${PREVIEW_ENV}\`) cannot run on the EC2 runner (\`--runner ec2\`).`,
      hints: [
        'Deploy the preview without `--runner ec2`.',
        'Or let the Stacktape Console deploy your pull requests: its preview deploys get the preview defaults.'
      ]
    });
  }
  if (runner === 'ec2') return deployWithEc2Runner();
  return deployLocally(initTargetExpectation);
};

/** The config file of the deploy. Deploy requires one, so it is known before the target is checked. */
const deployConfigPath = () => {
  const { configPath } = globalStateManager;
  if (!configPath) throw new Error('The deploy has no config file.');
  return configPath;
};

const deployLocally = async (initTargetExpectation: ReturnType<typeof parseDeployTargetExpectation>) => {
  const {
    args,
    application,
    budget,
    calculatedStackOverview,
    cloudformationRegistry,
    cloudfront,
    config,
    deployedStackOverview,
    deploymentArtifacts,
    lifecycle,
    notification,
    packaging,
    progress,
    prepareTemplateForDeploy,
    stack,
    stackContext,
    stacktapeApi,
    template,
    tui
  } = await initializeDeployOperation({
    ...(initTargetExpectation === undefined ? {} : { skipRawConfigForTarget: true }),
    ...(initTargetExpectation === undefined
      ? {}
      : {
          // This is the first gate. It runs after the deploy command has selected credentials and
          // its immutable stack context, but before loading/executing authored config or hooks.
          beforeConfigInit: async (target) => {
            const [existingStack, configSha256] = await Promise.all([
              awsSdkManager.cloudFormation.getDetails(target.stackName),
              readDeployConfigSha256(deployConfigPath())
            ]);
            assertDeployTargetExpectation({
              expectation: initTargetExpectation,
              observation: classifyDeployTarget({
                accountId: target.accountId,
                projectName: target.projectName,
                stage: target.stage,
                region: target.region,
                configSha256,
                stack: existingStack
              })
            });
          }
        })
  });

  // Recheck after initialization as well. The first assertion prevents config/hooks/install from
  // running against an unapproved target; this one protects the first generated-secret mutation
  // from a target transition during read-only initialization.
  if (initTargetExpectation !== undefined) {
    assertDeployTargetExpectation({
      expectation: initTargetExpectation,
      observation: classifyDeployTarget({
        accountId: stackContext.accountId,
        projectName: stackContext.projectName,
        stage: stackContext.stage,
        region: stackContext.region,
        configSha256: await readDeployConfigSha256(deployConfigPath()),
        stack: stack.existingStackDetails
      })
    });
  }
  if (initTargetExpectation?.expected === 'update') {
    // CloudFormation accepts the physical StackId anywhere it accepts StackName. Keep the friendly
    // name for deterministic resource naming/tags, but send the approved ARN for stack mutations so
    // a same-name replacement after this check fails instead of receiving the update.
    stack.bindExistingStackMutationsToId(initTargetExpectation.stackId);
  } else if (initTargetExpectation && stack.existingStackDetails?.StackId) {
    // An approved first deploy over the artifact-only stack an earlier attempt left updates exactly the stack just
    // checked.
    stack.bindExistingStackMutationsToId(stack.existingStackDetails.StackId);
  }

  // Check if trying to deploy to an existing dev stack. A dev stack rolled back to its bootstrap template has only its
  // stack tag left.
  if (
    isStackCreatedByDev({
      isDevStack: deployedStackOverview.getStackMetadata(stackMetadataNames.isDevStack()),
      tags: stack.existingStackDetails?.Tags
    })
  ) {
    throw stpErrors.e141({
      stackName: stackContext.stackName,
      stage: stackContext.stage
    });
  }

  // Every question comes before the hooks and before anything changes, so declining leaves everything as it was.
  const confirmation = await confirmDeployBeforeChanges(
    initTargetExpectation === undefined ? {} : { generatedSecretDescription: 'Generated by stacktape init' }
  );
  if (confirmation.abort) {
    await application.handleExitSignal('SIGINT');
    return;
  }
  // Before the hooks and anything else that changes or uses the stage: what a feature changed at run time (a sleeping
  // stage, a stop by spend protection) is brought back first. Does nothing for a stack without such a feature.
  // A resize of a database the config no longer has cannot be continued by this deploy, and CloudFormation must not
  // change or delete a database while a resize swaps its instances.
  if (stack.stackActionType === 'update') {
    await refuseOverUnfinishedResize({
      bucketName: deploymentArtifacts.deploymentBucketName,
      operation: 'deploy',
      continuable: config.databases.map(({ name }) => name)
    });
  }
  await reconcileStageBeforeOperation({
    operation: 'deploy',
    featuresAfterOperation: featuresOfConfig(),
    releaseAfterOperation: 'config'
  });
  await lifecycle.processHooks({ captureType: 'START' });

  await codeSwapOperation('deploy');
  config.validateGuardrails({ hasConfig: true });
  // A new distribution's certificate is looked up and its Stacktape edge functions are created while the deploy
  // prepares and builds, so CloudFront does not wait for the service Lambda's custom resources. Best effort; see
  // `new-distribution-inputs.ts`.
  newDistributionInputs.start({ stackContext });
  // Evaluated before the build so the findings sit next to the other pre-deploy notes; reported only after the
  // deployment succeeds, because they describe the configuration that is then actually running.
  const securityAssessment = assessAndPrintSecurityPosture({ config, tui, command: 'deploy' });

  const issueDetectionPolicy = config.issueDetectionPolicy;
  tui.info(`Error tracking: ${issueDetectionPolicy.enabled ? 'on' : 'off'} (${issueDetectionPolicy.reason}).`);
  if (config.previewDefaults) tui.info(describePreviewDefaults(config.previewDefaults));
  if (config.sleepOffForProduction) tui.info(describeSleepOffForProduction(config.sleepOffForProduction));

  // Where the stage's networked resources run. In the shared network, its stacks are created or upgraded while the
  // workloads build; the template is built only once they are ready.
  const stageNetwork = await prepareStageNetwork({
    stage: stackContext.stage,
    mode: 'deploy',
    answeredStageType: confirmation.answeredStageType
  });
  application.registerCleanUpHook(stopMarkingSharedNetworkUsed);
  const inSharedNetwork = stageNetwork.decision.kind === 'shared';
  // Priced locally while the workloads build: the new config against the deployed one, with the same prices.
  const stackPrice = startStackPriceEstimate({
    config: config.loadedConfig,
    region: stackContext.region,
    sharedNetwork: inSharedNetwork,
    deployedSharedNetwork: deployedTemplateUsesSharedNetwork(),
    deployedTemplate: template.oldTemplate,
    globalAlarms: config.globalConfigAlarms,
    suggestSleepFor: deploySuggestsSleep({
      sleep: config.loadedConfig.stackConfig?.sleep,
      preview: Boolean(
        readPreviewContext({ command: 'deploy', flag: globalStateManager.args.preview, env: process.env[PREVIEW_ENV] })
      ),
      region: stackContext.region,
      stageName: stackContext.stage,
      explicitStageType: config.stackConfig.stageType,
      consoleStageType: config.consoleStageType
    })
      ? stackContext.stage
      : undefined,
    bucketName: deploymentArtifacts.deploymentBucketName,
    deployedVersion: stack.stackActionType === 'create' ? undefined : stack.lastVersion,
    skipComparisonReason: stack.continuesFailedStack
      ? `The last deploy failed and left the stack in ${stack.existingStackDetails?.StackStatus}, so its resources may not match the deployed configuration.`
      : undefined
  });

  // A function in the VPC has no outbound internet until the stack has NAT; the failure otherwise only shows at
  // runtime, as a timeout on the first external call.
  const nat = config.natSettings;
  if (nat.configured && config.allResourcesRequiringPrivateSubnets.length && inSharedNetwork) {
    tui.info(
      `NAT: the shared NAT \`${getSharedNatStackName()}\` (one ${SHARED_NAT_INSTANCE_TYPE} instance for every non-production stage here, no failover).`
    );
  } else if (nat.configured && config.allResourcesRequiringPrivateSubnets.length && !config.reuseVpcConfig) {
    const description =
      nat.type === 'gateway'
        ? `${nat.availabilityZones} NAT Gateway${nat.availabilityZones === 1 ? '' : 's'} (~$32/month each plus $0.045/GB)`
        : nat.type === 'ec2'
          ? `1 NAT instance (${nat.instanceSize}, ~$7/month, no failover)`
          : `${nat.availabilityZones} NAT instances (${nat.instanceSize}, ~$7/month each, automatic failover)`;
    tui.info(`NAT: ${description}.`);
  } else if (!nat.configured && config.vpcLambdas.length) {
    const names = config.vpcLambdas.map(({ name }) => name);
    tui.warn(
      `${names.length === 1 ? 'Function' : 'Functions'} ${names.join(', ')} ${
        names.length === 1 ? 'joins' : 'join'
      } the VPC and ${names.length === 1 ? 'has' : 'have'} no outbound internet access (S3 and DynamoDB stay reachable). Calls to external APIs will fail. To give ${
        names.length === 1 ? 'it' : 'them'
      } internet access, set stackConfig.nat to ec2, ha-ec2 or gateway.`
    );
  }

  const uptimeChecks = config.uptimeChecks;
  if (uptimeChecks.length) {
    const probeRegions = [...new Set(uptimeChecks.flatMap(({ regions }) => regions))].join(', ');
    tui.info(`Uptime checks: ${uptimeChecks.length} configured (probing from ${probeRegions}).`);
  }

  const syntheticTests = config.syntheticTests;
  if (syntheticTests.length) {
    tui.info(
      `Synthetic tests: ${syntheticTests.length} configured (CloudWatch Synthetics charges per run — see the resource docs for cost guidance).`
    );
  }

  const tracingInstrumentations = config.lambdaTracingInstrumentations;
  const instrumentedCount = tracingInstrumentations.filter(({ instrumentation }) => instrumentation).length;
  const skippedTracingCount = tracingInstrumentations.length - instrumentedCount;
  const instrumentedWorkloadCount = config.instrumentedContainerWorkloads.length;
  if (instrumentedCount || instrumentedWorkloadCount) {
    const tracedParts = [
      ...(instrumentedCount ? [`${instrumentedCount} function${instrumentedCount === 1 ? '' : 's'}`] : []),
      ...(instrumentedWorkloadCount
        ? [`${instrumentedWorkloadCount} container service${instrumentedWorkloadCount === 1 ? '' : 's'}`]
        : [])
    ];
    tui.info(
      `Tracing: enabled for ${tracedParts.join(' and ')}${
        skippedTracingCount ? ` (${skippedTracingCount} skipped, see warnings)` : ''
      } (spans stored in this account via X-Ray Transaction Search).`
    );
  }

  // `slack-app` notification channels name a Slack channel; the deploy turns the names into the stable IDs the
  // Console delivers to, before the template is built. Fails with every unresolvable name at once.
  // Without the Console, validation already rejected `slack-app` channels.
  if (!globalStateManager.isAccountFree) {
    await resolveSlackAppChannels({ rawConfig: config.config, apiClient: stacktapeApi.apiClient });
  }

  // Both are derived from the current stack details, which the post-deploy refetch replaces. A stack an earlier first
  // deploy left with only its artifact resources is updated, but this is still the stage's first deploy.
  const createsStack = stack.stackActionType === 'create';
  const isFirstDeployment = stack.isFirstDeploy;

  // Everything the deploy will do, known before anything is built.
  const work = declareDeployWork({ packaging, deploymentArtifacts });

  progress.setPhase('BUILD_AND_PACKAGE');
  // A new stack's deployment bucket and image repository are created directly, while the workloads build; the upload
  // waits for them. The stack is then created in one CloudFormation operation. When the deploy fails and leaves no
  // stack, they are deleted again.
  await application.stopIfInterrupted();
  const artifactStore = createsStack ? deploymentArtifacts.createArtifactStore() : undefined;
  if (artifactStore) {
    // A build failure is the error to report; this one is reported where the deploy waits for it.
    artifactStore.usable.catch(() => {});
    application.registerCleanUpHook(async ({ success, interrupted, err }) => {
      if (success) return;
      // Not after Ctrl+C, which leaves the creation running, or when monitoring failed and the outcome is unknown.
      const endCreation =
        !interrupted &&
        stack.rollsBackOnFailure &&
        !(typeof err === 'object' && err !== null && 'type' in err && err.type === 'STACK_MONITORING');
      // Under the stack's lock, which is released only after every cleanup hook.
      await deploymentArtifacts.deleteArtifactStoreOfFailedFirstDeploy(stackContext.stackName, {
        endCreation,
        interrupted
      });
    });
  }
  // The registry login does not depend on the build, so it runs while the images are built. The upload waits for it
  // and reports its failure.
  if (config.allContainersRequiringPackaging.length || config.agentCoreRuntimesRequiringPackaging.length) {
    deploymentArtifacts.loginToEcr().catch(() => {});
  }
  const { jobsToSkip: releaseImagesToSkip } = await decideReleaseImages({
    stackExists: !createsStack,
    bucketName: deploymentArtifacts.deploymentBucketName
  });
  const [{ packagedWorkloads, cfTemplateDiff }] = await Promise.all([
    prepareArtifactsForStackDeployment({
      excludeImageJobs: releaseImagesToSkip,
      packagingPlan: work.packaging,
      calculatedStackOverview,
      packaging,
      prepareTemplateForDeploy,
      template,
      tui,
      networkReady: stageNetwork.ready,
      applyDeployDecisions: async (finalTemplate) => {
        await planReleaseCommands({
          skip: !!(args as { skipReleaseCommand?: boolean }).skipReleaseCommand,
          stackExists: !createsStack,
          bucketName: deploymentArtifacts.deploymentBucketName
        });
        applyReleaseCommandPlan(finalTemplate);
        if (!dueReleaseCommands().length) {
          work.releaseCommand?.skip({ message: 'No release command to run', outcome: { kind: 'unchanged' } });
        }
      }
    }),
    // @note this can take a long time, so we do it in parallel with other stack activities
    cloudformationRegistry.registerLatestCfPrivateTypes(config.requiredCloudformationPrivateTypes)
  ]);

  // When only code changed, the changed functions and container services are updated directly instead of through
  // CloudFormation, which takes seconds instead of minutes.
  const definitions = await readDeployedTaskDefinitions();
  let fastDeployPlan: FastDeployPlan | undefined;
  let fullDeployReason: string | undefined;
  if (stack.stackActionType !== 'create') {
    // A failed stack's last successful release tells which of its resources the failed deploys created.
    const lastReleaseTemplate =
      stack.continuesFailedStack && !stack.isFirstDeploy && stack.lastVersion
        ? await deploymentArtifacts.getTemplate({ version: stack.lastVersion }).catch((err) => {
            tui.debug(`Could not read the template of release ${stack.lastVersion}: ${err}`);
            return undefined;
          })
        : undefined;
    stack.planUpdate(cfTemplateDiff, { lastReleaseTemplate });
    const reason =
      stack.reasonToContinueFailedStack ??
      stack.findChangedStackSetting() ??
      findReleaseCommandReasonForFullDeployment() ??
      deployedStackOverview.findReasonForFullDeployment({
        cfTemplateDiff,
        builtImageRepositoryUrl: deploymentArtifacts.repositoryUrl
      });
    if (args.fullDeploy) {
      // Even a forced full deployment changes nothing when nothing changed.
      if (!reason && !deployedStackOverview.hasTemplateChanges(cfTemplateDiff)) {
        fastDeployPlan = { functions: [], services: [], releaseTasks: new Map(), layers: [] };
      }
    } else {
      const planning = reason ? { reason } : await planFastDeploy({ config, definitions });
      if ('plan' in planning) {
        fastDeployPlan = planning.plan;
      } else {
        fullDeployReason = planning.reason;
      }
    }
  }
  if (!fastDeployPlan) await codeSwapUseImage();
  // A fast deployment that changes nothing creates no release. Synced bucket content may have changed, and its restore
  // manifest belongs to a release of its own.
  const createsRelease =
    !fastDeployPlan ||
    fastDeployPlan.functions.length + fastDeployPlan.services.length > 0 ||
    config.allBucketsToSync.length > 0;
  const releaseVersion = createsRelease ? stack.nextVersion : stack.lastVersion;
  // Without a new release the stack is already deployed, and every deployed stack has a version.
  if (!releaseVersion) throw new Error('The deployed stack has no deployment version.');
  // A fast deployment changes only code, so the configuration and the estimate are the ones already deployed: it prints
  // no estimate. The command result carries the price either way.
  const price = await stackPrice.result();
  if (!fastDeployPlan) printStackPrice(tui, price, stackPrice);

  // The order of what a deploy shows and asks from here on is fixed, so the features that add to it do not have to
  // agree on it again:
  //   1. the price of the stack and what changed in it (above, full deployments only);
  //   2. services that lost their file system, with a confirmation unless this deployment leaves their containers alone;
  //   3. the change plan (below, full deployments only);
  //   4. the offer to resize a database with a short pause: inside the branch below, before the final confirmation,
  //      because it needs the template diff and must finish before CloudFormation starts;
  //   5. the final confirmation, after which the runs of removed internal workflows are ended.
  // What a feature changed at run time was already brought back before the hooks (`reconcileStageBeforeOperation`).
  const withFilesInside = (await warnAboutLostFileSystems(definitions)).filter(
    // Only a fast deployment says which containers it leaves alone.
    ({ ecsServiceArn }) =>
      !fastDeployPlan || fastDeployPlan.services.some((service) => service.ecsServiceArn === ecsServiceArn)
  );
  if (!(await confirmLosingFiles(withFilesInside))) {
    await application.handleExitSignal('SIGINT');
    return;
  }
  let changePlan: DeploymentChangePlanV1 | undefined;
  let databaseResizes: DatabaseResizeReport[] = [];
  if (!fastDeployPlan) {
    const dangerousResources = getCriticalResourcesPotentiallyEndangeredByOperation({
      calculatedStackInfoMap: calculatedStackOverview.stackInfoMap,
      deployedStackInfoMap: deployedStackOverview.stackInfoMap,
      cfTemplateDiff
    });
    const resourceChanges = buildPreviewResourceChanges({
      calculatedStackInfoMap: calculatedStackOverview.stackInfoMap,
      deployedStackInfoMap: deployedStackOverview.stackInfoMap,
      cfTemplateDiff,
      changes: []
    });
    changePlan = buildDeploymentChangePlan({
      cliVersion: getChangePlanProducerVersion(),
      target: {
        awsAccountId: stackContext.accountId,
        region: stackContext.region,
        projectName: stackContext.projectName,
        stage: stackContext.stage,
        stackName: stackContext.stackName
      },
      action: stack.stackActionType === 'create' ? 'create' : 'update',
      changeEvidence: 'local-template-diff',
      deploymentVersion: releaseVersion,
      stackId: stack.existingStackDetails?.StackId,
      previousDeploymentVersion: stack.lastVersion ?? undefined,
      previousTemplate: stack.stackActionType === 'update' ? template.oldTemplate : undefined,
      template: template.getTemplate(),
      artifacts: packagedWorkloads,
      resourceChanges,
      dangerousResources
    });
    tui.info(formatDeploymentChangePlanSummary(changePlan));
    if (stack.reasonForRollbackOfUpdate) tui.info(stack.reasonForRollbackOfUpdate);
    const replacedComputeEnvironments =
      stack.stackActionType === 'update'
        ? findReplacedBatchComputeEnvironments({
            previousTemplate: template.oldTemplate,
            template: template.getTemplate()
          })
        : [];
    if (replacedComputeEnvironments.length) {
      tui.warn(formatBatchComputeEnvironmentReplacementWarning(replacedComputeEnvironments));
    }

    // A database whose size changes can take the change with a pause of seconds. The offer comes before the final
    // confirmation; the resize runs after it, before anything is uploaded and before CloudFormation records the size.
    const databaseResizePlan = await planDatabaseResizes({
      oldTemplate: template.oldTemplate,
      newTemplate: template.getTemplate(),
      bucketName: deploymentArtifacts.deploymentBucketName,
      rollsBackOnFailure: stack.rollsBackOnFailure
    });
    const { abort, internalWorkflowsEnded } = await potentiallyPromptBeforeOperation({
      cfTemplateDiff,
      confirmed: confirmation.confirmed
    });
    if (abort) {
      await application.handleExitSignal('SIGINT');
      return;
    }
    await endInternalWorkflowRuns(internalWorkflowsEnded);
    databaseResizes = await databaseResizePlan.run();
  }

  // A newly added or changed EmailSender or API stage changes the template, so it never takes the fast path. Existing
  // ones were ensured by their full deployment, which keeps routine code updates free of these preflights.
  if (!fastDeployPlan) {
    await ensureManagedEmailSenders();
    await ensureApiGatewayCloudWatchRole(template.getTemplate());
  }
  await artifactStore?.usable;

  progress.setPhase('UPLOAD');
  // A deploy of an existing stack took the lock when it started, before it read the stack, and this shares it. A new
  // stack's bucket exists only now, so its lock is taken here, before the upload: a stack delete empties the bucket
  // under this lock, and nothing may appear in it meanwhile.
  const lock = await holdStackLock({
    bucketName: deploymentArtifacts.deploymentBucketName,
    operation: 'deploy',
    bucketIsNew: createsStack
  });
  // Another first deploy may have created the stack meanwhile. For an existing stack, this is a safety net.
  await deploymentArtifacts.ensureNoReleaseSinceStart({ operation: 'deploy', createsStack });
  const artifactStoreCompleted = artifactStore?.complete();
  artifactStoreCompleted?.catch(() => {});
  const sharedLayerPublication = fastDeployPlan ? createSharedLayerPublication(fastDeployPlan) : undefined;
  try {
    await deploymentArtifacts.uploadAllArtifacts({
      ...work.uploads,
      includeTemplates: !fastDeployPlan,
      onSharedLayerUploaded: sharedLayerPublication?.onLayerUploaded
    });
  } catch (error) {
    // Publication may already be in flight. Settle it before reporting an upload failure; no workload was switched.
    await sharedLayerPublication?.settle();
    throw error;
  }
  await artifactStoreCompleted;
  // The new template names a settings revision; its record is in place before CloudFormation applies the template.
  if (!fastDeployPlan) await deploymentArtifacts.startWrite(() => nameStageReleaseBeforeUpdate({ price }));
  const sourceMapManifest = await recordSourceMapsBeforeSwitch(template.getTemplate());

  // The dependency inventory (lockfiles plus the packages inside every image this deployment rebuilt) is read while
  // CloudFormation works; it is uploaded and reported only after the deployment succeeds. The AWS account's Console
  // setting can limit scanning to the configuration checks. Only the Console checks it.
  const securityInventoryPromise =
    securityAssessment && config.securityScanningPolicy.dependencies && !globalStateManager.isAccountFree
      ? startSecurityInventory({ deploymentArtifacts, stackContext, version: releaseVersion, tui })
      : null;

  // Release identity: stamped onto every event this operation reports, so the Console can associate
  // incidents and error-group resolutions with the release that produced them.
  notification.setReleaseContext({
    deploymentVersion: releaseVersion,
    configRevision: createHash('sha256').update(JSON.stringify(template.getTemplate())).digest('hex').slice(0, 24),
    // 'unset' tells the Console the config declares no classification, so a previously stored
    // explicit stageType is removed and name inference takes over again.
    stageType: config.stackConfig.stageType ?? 'unset'
  });

  // Sent while the deployment runs. Later events, the outcome included, are sent after it.
  notification.queueDeploymentNotification({
    message: {
      text: 'Deployment started',
      type: 'progress',
      details: { deploymentMode: fastDeployPlan ? 'Fast deployment' : 'Full deployment' }
    }
  });

  // Pre-announce the new uptime-check revisions to the Console. The custom resource writes them to
  // the prober manifests DURING the CloudFormation update, so on long deploys probers report the
  // new revision minutes before the post-deploy sync — without this, those reports are dropped.
  // Best-effort and update-only: on a first deploy nothing probes yet, and runtime directives can
  // only resolve against an existing stack. Fast deployments never run the custom resource, so announcing
  // a new revision under one would split the Console's definition from the manifests probers use.
  if (config.uptimeChecks.length && stack.existingStackDetails && !fastDeployPlan) {
    try {
      await stacktapeApi.apiClient.syncUptimeChecks(
        (await config.resolveDirectives({
          itemToResolve: buildUptimeChecksSyncPayload({
            checks: config.uptimeChecks,
            projectName: stackContext.projectName,
            stage: stackContext.stage
          }),
          resolveRuntime: true
        })) as ReturnType<typeof buildUptimeChecksSyncPayload>
      );
    } catch {
      // The authoritative sync after a successful deploy retries with warnings.
    }
  }

  // Printed here rather than when it was decided: the estimate and the change plan in between fill a terminal and would
  // push it out of view before the deployment starts.
  if (fullDeployReason) tui.info(`Deploying through CloudFormation: ${fullDeployReason}.`);
  progress.setPhase('DEPLOY');
  if (await waitForEarlierReleaseCommands({ fastDeployment: !!fastDeployPlan, clusterOf: releaseCommandClusterOf })) {
    await lock.confirm();
  }
  // Before anything changes: a failed command leaves every workload on its current code.
  if (fastDeployPlan) {
    const { releaseTasks } = fastDeployPlan;
    await runReleaseCommandsDirectly({
      registerTaskDefinition: (release) => registerReleaseTaskDefinition(release, releaseTasks),
      activity: work.releaseCommand
    });
  }
  // CloudFormation runs the commands while it updates the stack. Their activity runs as long as the stack operation.
  const releaseCommand =
    !fastDeployPlan && work.releaseCommand && dueReleaseCommands().length
      ? operationProgress.begin(work.releaseCommand, {
          kind: 'RUN_RELEASE_COMMAND',
          title: `Running release command${dueReleaseCommands().length === 1 ? '' : 's'}`
        })
      : undefined;
  const releaseCommandLogs = fastDeployPlan
    ? undefined
    : await startReleaseCommandLogs({
        output: (lines) => (releaseCommand ?? stack.stackOperationActivity)?.output(lines, 'stdout') ?? false
      });
  let stackOperationFailed = false;
  // A long command, or a paused machine, can outlast the lock. An operation that lost it must not overwrite the newer one.
  await lock.confirm();
  const workflowVersionsBefore = await readWorkflowVersionsBeforeSwitch(template.getTemplate());
  codeSwapBeginMutation();
  try {
    if (fastDeployPlan) {
      await performFastDeploy({
        plan: fastDeployPlan,
        recordRelease: createsRelease,
        deploymentArtifacts,
        progress,
        layerVersions: sharedLayerPublication?.wait(),
        confirmLock: lock.confirm
      });
    } else {
      await performFullDeploy({ deploymentArtifacts, lock, stack, tui });
    }
  } catch (error) {
    stackOperationFailed = true;
    // Functions a partial deployment switched still need their maps, and workflows it moved their versions. Neither throws.
    await Promise.all([
      recordSourceMapActivation(sourceMapManifest),
      recordPublishedWorkflowVersions(workflowVersionsBefore)
    ]);
    await describeDatabaseSizesAfterFailedDeploy(databaseResizes);
    throw error;
  } finally {
    // The stage stack now imports the shared stacks it uses, which keeps them.
    stopMarkingSharedNetworkUsed();
    await releaseCommandLogs?.stop();
    // CloudFormation does not say how the command ended when the operation fails: the deploy's error tells.
    if (stackOperationFailed) releaseCommand?.warn({ message: 'Release command ended with the failed deployment' });
    else releaseCommand?.succeed({ message: 'Release command finished' });
  }
  // Recorded while the post-deploy steps run; nothing below depends on it. It never throws. A failing post-deploy step
  // still lets it finish before the command exits.
  const sourceMapActivation = recordSourceMapActivation(sourceMapManifest);
  application.registerCleanUpHook(() => sourceMapActivation);
  const workflowVersionRecord = recordPublishedWorkflowVersions(workflowVersionsBefore);
  application.registerCleanUpHook(() => workflowVersionRecord);

  progress.setPhase('POST_DEPLOY');

  // Removing the artifacts of releases that are no longer kept runs alongside the bucket sync and the CDN invalidation.
  // Its failure still fails the deployment, before it is reported as successful.
  let obsoleteArtifactDeletion: Promise<unknown> | undefined;
  // A fast deployment leaves the stack unchanged.
  if (!fastDeployPlan) {
    // Read before the refetch replaces the details of the stack as it was before this deployment.
    const fixedFailedUpdate = stack.continuesFailedStack;
    await Promise.all([
      stack.refetchStackDetails(stackContext.stackName),
      budget.loadBudgets(),
      globalStateManager.isAccountFree ? undefined : deleteUndeployedStage()
    ]);
    obsoleteArtifactDeletion = deleteObsoleteArtifacts({
      deploymentArtifacts,
      fixedFailedUpdate,
      deployedTemplate: template.getTemplate()
    });
    obsoleteArtifactDeletion.catch(() => {});
    await deployedStackOverview.refreshStackInfoMap({
      stackDetails: stack.deployedStackDetails,
      stackResources: stack.existingStackResources,
      budgetInfo: budget.getBudgetInfoForSpecifiedStack({ stackName: stackContext.stackName })
    });
    // CloudFormation now owns every function's code and layers, whatever fast deployments changed before, so their
    // tags say so and the layer versions fast deployments published are no longer run.
    await deploymentArtifacts.repairFunctionTags(template.getTemplate());
    const sharedLayers = getSharedLayerHotswapInformation();
    if (sharedLayers.length) await deleteSupersededSharedLayerVersions({ layers: sharedLayers });
    // A container service or release command this deploy removed leaves no task definition in the stack, so a later
    // stack delete would not find the revisions fast deployments registered for it. CloudFormation deregistered its own.
    const keptFamilies = new Set(taskDefinitionsOfStack({ template: template.getTemplate(), resources: [] }).families);
    const removedFamilies = taskDefinitionsOfStack({ template: template.oldTemplate, resources: [] }).families.filter(
      (family) => !keptFamilies.has(family)
    );
    if (removedFamilies.length) {
      const { left } = await deregisterTaskDefinitionsOfStack({
        stackName: stackContext.stackName,
        families: removedFamilies,
        ecs: awsSdkManager.ecs
      });
      const warning = describeTaskDefinitionsLeft({
        left,
        stackName: stackContext.stackName,
        region: stackContext.region
      });
      if (warning) tui.warn(warning);
    }
  } else if (args.fullDeploy) {
    // A forced no-op must also remove identity tags older rollbacks wrote outside the template.
    await deploymentArtifacts.repairFunctionTags(template.getTemplate());
  }

  await deployConvexFunctions();

  if (config.allBucketsToSync.length) {
    await injectEnvironmentToHostedHtmlFiles();
    await deploymentArtifacts.syncBuckets(work.bucketSync);
    await deploymentArtifacts.saveBucketSyncManifest(releaseVersion);
    await writeEnvironmentDotenvFile();
  }

  if (config.allResourcesWithCdnsToInvalidate.length) {
    await cloudfront.invalidateCaches({ activity: work.cacheInvalidation });
  }

  // The stack-info file and the command result (`--agent` output, MCP) hold secret values only with --show-secrets.
  const detailedStackInfo = getDetailedStackInfoMap({
    deployedStackInfoMap: deployedStackOverview.stackInfoMap,
    showSensitiveValues: Boolean(args.showSensitiveValues)
  });
  if (config.stackInfoDirPath) {
    await saveDetailedStackInfoMap({
      detailedStackInfo,
      outFormat: 'json',
      filePath: fsPaths.stackInfoPath({
        dirPath: config.stackInfoDirPath,
        stackName: stackContext.stackName
      })
    });
  }
  lifecycle.addFinalAction(() => deployedStackOverview.printShortStackInfo());

  await obsoleteArtifactDeletion;
  // The Console accepts it only while the operation is open, so it is in before the command reports its end.
  await workflowVersionRecord;
  await recordCompletedReleaseCommands({ bucketName: deploymentArtifacts.deploymentBucketName });

  // Sent while the remaining reporting runs; the command waits for it before it returns.
  notification.queueDeploymentNotification({
    message: {
      text: 'Deployment succeeded',
      type: 'success',
      details: { deploymentMode: fastDeployPlan ? 'Fast deployment' : 'Full deployment' }
    }
  });

  // Config is the source of truth for uptime checks; the Console keeps a read-only projection so it
  // can evaluate probe results and render history. A sync failure must not fail a finished deploy.
  // Fast deployments skip the sync: changed uptime definitions always change the template and therefore
  // force a full deploy, so a fast deployment could only re-announce unchanged definitions —
  // and must never announce anything the manifests (untouched by it) do not carry.
  const syncUptimeChecks = async () => {
    if (fastDeployPlan || globalStateManager.isAccountFree) return;
    try {
      // The revision hashes the authored (unresolved) definition, so it is computed BEFORE resolving
      // directives — it must stay byte-identical to the revision the prober manifests carry. The
      // payload the Console stores must carry real values, not `$ResourceParam`/`$Secret` source text.
      const uptimeChecksSyncPayload = (await config.resolveDirectives({
        itemToResolve: buildUptimeChecksSyncPayload({
          checks: config.uptimeChecks,
          projectName: stackContext.projectName,
          stage: stackContext.stage
        }),
        resolveRuntime: true
      })) as ReturnType<typeof buildUptimeChecksSyncPayload>;
      const { missingChannelNames } = await withSyncRetries(() =>
        stacktapeApi.apiClient.syncUptimeChecks(uptimeChecksSyncPayload)
      );
      missingChannelNames.forEach((channelName) => {
        tui.warn(
          `Notification channel \`${channelName}\` referenced by an uptime check does not exist in your organization's Console channels. Its notifications will not be delivered until it is created.`
        );
      });
    } catch (err) {
      tui.warn(`Could not sync uptime check definitions to the Stacktape Console: ${err}`);
    }
  };

  const consoleUrl = globalStateManager.isAccountFree
    ? undefined
    : stageConsoleUrl({ projectName: stackContext.projectName, stage: stackContext.stage });
  const resourceLinks = deployedStackOverview.getResourceLinks();

  // Store completion info - setComplete will be called after afterDeploy hooks finish
  tui.setPendingCompletion({
    success: true,
    message: 'DEPLOYMENT SUCCESSFUL',
    links: resourceLinks,
    consoleUrl
  });

  // Prompt for CI/CD setup after successful deploy (only for new stacks in TTY mode). Git deployments are a Console
  // feature.
  if (isFirstDeployment) {
    if (!globalStateManager.isAccountFree) lifecycle.addFinalAction(() => promptCiCdSetupAfterDeploy());
    lifecycle.addFinalAction(() => hintCodingAgentSetupAfterFirstDeploy());
  }
  if (globalStateManager.isAccountFree) {
    lifecycle.addFinalAction(() => showConsoleHintsAfterDeploy({ projectName: stackContext.projectName }));
  } else {
    lifecycle.addFinalAction(() => showFreePlanNoticeAfterDeploy());
  }

  const reportSecurityFindings = async () => {
    // The findings were printed before the build; only the Console stores them and the dependency inventory.
    if (!securityAssessment || globalStateManager.isAccountFree) return;
    const securityInventory = await uploadSecurityInventory({
      inventory: securityInventoryPromise !== null ? await securityInventoryPromise : null,
      deploymentArtifacts,
      version: releaseVersion,
      tui
    });
    try {
      const receipt = await recordSecurityReport({
        findings: securityAssessment.findings,
        exposure: securityAssessment.exposure,
        resourceSizes: securityAssessment.resourceSizes,
        ...(securityInventory ? { inventory: securityInventory } : {})
      });
      if (!receipt.accepted) {
        tui.warn(
          `The Stacktape Console did not store the security findings: ${describeSecurityReportRejection(receipt.reason)}.`
        );
      }
    } catch (err) {
      tui.warn(`Could not report the security findings to the Stacktape Console: ${err}`);
    }
  };

  // The Console syncs are independent of each other and of the remaining AWS work.
  await Promise.all([syncUptimeChecks(), reportSecurityFindings(), sourceMapActivation]);
  await notification.waitForQueuedEvents();
  await codeSwapComplete(createsRelease);
  // Held through the steps after the rollout, which still write to the bucket and the stack's websites. A failure
  // releases it when the command ends.
  await lock.release();

  return {
    stackInfo: detailedStackInfo,
    packagedWorkloads,
    ...(changePlan ? { changePlan } : {}),
    ...(databaseResizes.length ? { databaseResizes } : {}),
    ...(securityAssessment ? { security: securityAssessment } : {}),
    price
  };
};

export const prepareArtifactsForStackDeployment = async ({
  calculatedStackOverview,
  packaging,
  prepareTemplateForDeploy,
  template,
  tui,
  networkReady,
  applyDeployDecisions,
  excludeImageJobs,
  packagingPlan
}: Pick<DeployOperation, 'calculatedStackOverview' | 'packaging' | 'prepareTemplateForDeploy' | 'template' | 'tui'> & {
  /** The packaging the deploy declared before anything was built (`declareDeployWork`). */
  packagingPlan?: ReturnType<PackagingManager['planAllWorkloads']>;
  /** The shared network the stage runs in, created or upgraded while the workloads build. */
  networkReady?: Promise<void>;
  applyDeployDecisions?: NonNullable<
    Parameters<DeployOperation['prepareTemplateForDeploy']>[0]
  >['applyDeployDecisions'];
  excludeImageJobs?: string[];
}): Promise<{
  packagedWorkloads: PackageWorkloadOutput[];
  cfTemplateDiff: TemplateDiff;
}> => {
  const packagedWorkloads = packagingPlan
    ? await packagingPlan.run({ excludeImageJobs })
    : await packaging.packageAllWorkloads({ commandCanUseCache: true, excludeImageJobs });
  await networkReady;
  await resolveAllResources();
  if (obfuscatedNamesStateHolder.usingObfuscateNames) {
    tui.warn(
      'Project + stage name exceeds the AWS length limit, so some AWS resource names will be shortened with hashes. Everything works the same; only the names in the AWS console look less readable.'
    );
  }

  await calculatedStackOverview.populateStackMetadata();
  await prepareTemplateForDeploy({ applyDeployDecisions });

  const cfTemplateDiff = template.getOldTemplateDiff();
  return { packagedWorkloads, cfTemplateDiff };
};

export const performFullDeploy = async ({ deploymentArtifacts, lock, stack, tui }: FullDeployOperation) => {
  try {
    await addBoundaryToDeployedRoles({ deploymentArtifacts, stack, tui });
    // Continuing a failed first deploy cannot replace resources, so the ones to replace are deleted first and the full
    // template then creates them again.
    const beforeReplacing = stack.getTemplateBeforeReplacing();
    if (beforeReplacing) {
      tui.info(
        `Continuing the failed deploy replaces resources, which CloudFormation cannot do in this state. Removing ${beforeReplacing.removedResources.join(', ')} first; the deploy then creates them again.`
      );
      const { templateUrl, deleteTemplate } = await deploymentArtifacts.uploadPreviewTemplate({
        body: JSON.stringify(beforeReplacing.template)
      });
      try {
        await stack.deployStack(templateUrl, { finishWhenCleanupStarts: false });
      } finally {
        await deleteTemplate();
      }
    }
    // The deploy is done once CloudFormation starts deleting the resources it removed or replaced. The next command
    // that modifies the stack waits for that cleanup and reports deletions that failed.
    const { warningMessages, resourcesDeletedInBackground } =
      stack.stackActionType === 'create'
        ? await stack.createStack(deploymentArtifacts.cloudformationTemplateUrl)
        : await stack.deployStack(deploymentArtifacts.cloudformationTemplateUrl, {
            finishWhenCleanupStarts: true,
            // The resources removed above make the deployed template unknown here.
            allowExpressMode: !beforeReplacing
          });
    warningMessages?.forEach((msg) => {
      tui.warn(msg);
    });
    if (resourcesDeletedInBackground) {
      tui.info(
        `AWS is still deleting ${resourcesDeletedInBackground === 1 ? '1 old resource' : `${resourcesDeletedInBackground} old resources`} in the background. The next deploy or delete waits for it to finish.`
      );
    }
    await settleStageAfterUpdate({ rolledBack: false });
  } catch (err) {
    // Cleanup in case the deploy was rolled back. When only monitoring failed, the outcome is unknown, and when the CLI
    // reported a failure while CloudFormation still runs (a container that cannot start), the stack still uses the new
    // artifacts. Deleting them then could break it.
    if (
      stack.rollsBackOnFailure &&
      (err as ExpectedError).type !== 'STACK_MONITORING' &&
      !(err as ExpectedError).metadata?.stackOperationStillRunning
    ) {
      await deploymentArtifacts.deleteArtifactsRollbackedDeploy({ lock });
      // The release from before this deploy is deployed again: its functions are the ones in effect.
      await settleStageAfterUpdate({ rolledBack: true });
    }
    throw err;
  }
};

/** Removes the artifacts a successful full deployment no longer needs. */
export const deleteObsoleteArtifacts = async ({
  deploymentArtifacts,
  fixedFailedUpdate,
  deployedTemplate
}: {
  deploymentArtifacts: FullDeployOperation['deploymentArtifacts'];
  /** The deployment continued a stack an earlier failed deploy left in CREATE_FAILED or UPDATE_FAILED. */
  fixedFailedUpdate: boolean;
  /** The template this deployment deployed. Cleanup keeps every artifact it names. */
  deployedTemplate: CloudFormationTemplate;
}) => {
  // A deploy that continued a failed stack can leave artifacts of the earlier attempts with the same version. They are
  // cleaned up before old versions are deleted with deleteAllObsoleteArtifacts.
  if (fixedFailedUpdate) {
    await deploymentArtifacts.deleteArtifactsFixedDeploy({ deployedTemplate });
  }
  await deploymentArtifacts.deleteAllObsoleteArtifacts({ deployedTemplate });
};
