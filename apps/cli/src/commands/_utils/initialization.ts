import { consoleStageTypeOf, deployedStageTypeOf } from '@domain-services/config-manager/utils/console-stage-type';
import { PREVIEW_ENV, readPreviewContext } from '@domain-services/config-manager/utils/preview-defaults';
import {
  recordStackOperationStart as reportStackOperationStart,
  recordStackOperationEnd,
  recordStackOperationProgress
} from '@application-services/stacktape-trpc-api-manager/operation-recording';
import type { StacktapeRecordedCommand } from '@config';
import { applicationManager } from '@application-services/application-manager';
import { commandLifecycle } from '@application-services/command-lifecycle';
import { globalStateManager } from '@application-services/global-state-manager';
import { operationProgress } from '@application-services/operation-manager';
import { stacktapeTrpcApiManager } from '@application-services/stacktape-trpc-api-manager';
import { tuiManager } from '@application-services/tui-manager';
import { takeStackLockAtStart, type StackLockOperation } from '@domain-services/stack-operation-lock';
import { isRecordedCommand, RECORDED_STACKTAPE_COMMANDS } from '@config';
import { budgetManager } from '@domain-services/budget-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { cloudformationRegistryManager } from '@domain-services/cloudformation-registry-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { cloudfrontManager } from '@domain-services/cloudfront-manager';
import { configManager } from '@domain-services/config-manager';
import { commandLoadsConfig } from '@domain-services/config-manager/project-settings';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { domainManager } from '@domain-services/domain-manager';
import { ec2Manager } from '@domain-services/ec2-manager';
import { notificationManager } from '@domain-services/notification-manager';
import { packagingManager } from '@domain-services/packaging-manager';
import { sesManager } from '@domain-services/ses-manager';
import { templateManager } from '@domain-services/template-manager';
import { thirdPartyProviderManager } from '@domain-services/third-party-provider-credentials-manager';
import { vpcManager } from '@domain-services/vpc-manager';
import { stpErrors } from '@errors';
import { CliError } from '@utils/errors';
import { hasEnvironmentCredentialSource } from '@application-services/global-state-manager/credential-source';
import { redirectPlugin, retryPlugin } from 'src/aws/client-middleware';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { dependencyInstaller } from '@domain-services/packaging-manager/dependency-installer';
import { settleAllBeforeThrowing } from '@utils/misc';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { createAwsErrorHandler, createAwsLoggingPlugin } from 'src/aws/client-instrumentation';
import { logCollectorStream } from '@utils/log-collector';
import { ensureAwsAccountConnected } from './aws-connection-preflight';
import { rememberFreePlanNotice } from './free-plan-notice';
import { consoleSignInRequiredError } from '@application-services/global-state-manager/account-mode';
import { publicCommandName } from 'src/config/cli/public-names';
import { assertCommandPermissions, assertScopedProjectAccess } from './permission-guards';
import type { StackContext } from '@domain-services/stack-context';
import type { ConfigAuthoringParams, ConfigResolverContext } from '@domain-services/config-manager/config-resolver';
import type { ConfigManagerInitContext } from '@domain-services/config-manager/context';
import type { StacktapeCliArgs } from '../../config/cli/types';
import type { GlobalConfigResponse } from '@stacktape-api/api-key-protected';
import { getConfigPath } from '@utils/file-loaders';
import { startTiming, timeAsync } from '@utils/timings';
import { finalizeTemplate, prepareTemplateForDeploy } from '@domain-services/template-manager/finalize';

// The account and the hash derived from it are read when used: `package` looks up the account of local credentials
// only when something needs it (`globalStateManager.resolveLocalAwsAccount`).
export const getStackContext = (): StackContext =>
  Object.freeze({
    get accountId() {
      return globalStateManager.targetAwsAccountId;
    },
    command: globalStateManager.runningCommand,
    get globallyUniqueStackHash() {
      return globalStateManager.targetStack.globallyUniqueStackHash;
    },
    invocationId: globalStateManager.invocationId,
    projectName: globalStateManager.targetStack.projectName,
    region: globalStateManager.region,
    stackName: globalStateManager.targetStack.stackName,
    stage: globalStateManager.targetStack.stage,
    workingDir: globalStateManager.workingDir
  });

export const getConfigResolverContext = (stackContext?: StackContext): ConfigResolverContext => {
  const args = globalStateManager.args;
  const user = globalStateManager.userData;
  const target = globalStateManager.invocationTarget;
  const authoringParams: ConfigAuthoringParams = {
    projectName: stackContext?.projectName || globalStateManager.targetStack?.projectName || args.projectName,
    stage: stackContext?.stage || globalStateManager.targetStack?.stage || args.stage,
    region: stackContext?.region || globalStateManager.region,
    command: stackContext?.command || globalStateManager.runningCommand,
    awsProfile: globalStateManager.awsProfileName,
    user: user ? { id: user.id, name: user.name, email: user.email } : undefined,
    cliArgs: { ...args }
  };

  return {
    authoringParams,
    builtInDirectives: {
      runtime: {
        calculatedStackOverviewManager,
        configManager,
        deployedStackOverviewManager,
        stackManager,
        templateManager
      },
      get accountId() {
        return stackContext?.accountId || globalStateManager.targetAwsAccountId;
      },
      ...(globalStateManager.localCredentialsProvider && {
        ensureAwsAccount: globalStateManager.resolveLocalAwsAccount
      }),
      additionalArgs: { ...(globalStateManager.additionalArgs || {}) },
      awsProfile: globalStateManager.awsProfileName,
      cliArgs: { ...args },
      command: stackContext?.command || globalStateManager.runningCommand,
      disableEmulation: Boolean(args.disableEmulation),
      region: stackContext?.region || globalStateManager.region,
      stage: stackContext?.stage || globalStateManager.targetStack?.stage || args.stage,
      workingDir: stackContext?.workingDir || globalStateManager.workingDir
    },
    configPath: globalStateManager.configPath ?? undefined,
    presetConfig: globalStateManager.presetConfig,
    // Evaluation checks that the config declares the settings this invocation's target was resolved from.
    projectSettings:
      target?.configPath !== undefined && target.configPath === globalStateManager.configPath
        ? target.settings
        : undefined,
    workingDir: stackContext?.workingDir || globalStateManager.workingDir
  };
};

/** Of the connections to one AWS account, the one that checks the least, so no connection's choice is exceeded. */
const SCANNING_RESTRICTIVENESS = { OFF: 2, CONFIGURATION: 1, CONFIGURATION_AND_DEPENDENCIES: 0 } as const;

const securityScanningAccount = (accountId: string) =>
  (globalStateManager.connectedAwsAccounts ?? [])
    .filter((account) => account.awsAccountId === accountId)
    .toSorted(
      (a, b) =>
        SCANNING_RESTRICTIVENESS[b.securityScanning ?? 'CONFIGURATION_AND_DEPENDENCIES'] -
        SCANNING_RESTRICTIVENESS[a.securityScanning ?? 'CONFIGURATION_AND_DEPENDENCIES']
    )[0];

export const getConfigManagerContext = async (stackContext: StackContext): Promise<ConfigManagerInitContext> => {
  return {
    helperLambdaDetails: await globalStateManager.loadHelperLambdas(),
    // Organization data is loaded by commands that use the Console (deploy); a plain validate decides by the config
    // and the stage name.
    consoleStageType: () =>
      consoleStageTypeOf({
        projects: globalStateManager.projects,
        projectName: stackContext.projectName,
        stage: stackContext.stage
      }),
    deployedStageType: () =>
      deployedStageTypeOf({
        projects: globalStateManager.projects,
        projectName: stackContext.projectName,
        stage: stackContext.stage
      }),
    securityScanning: {
      awsAccount: () => {
        // Without a control plane there are no levels; with local credentials not yet matched to a connection (validate),
        // the target account is unknown and scanning follows the config file alone.
        if (!globalStateManager.connectedAwsAccounts?.length) return undefined;
        if (globalStateManager.localCredentialsProvider && !globalStateManager.localTargetAwsAccount) return undefined;
        const account = securityScanningAccount(stackContext.accountId);
        return account && { name: account.name, securityScanning: account.securityScanning };
      }
    },
    resolver: getConfigResolverContext(stackContext),
    stack: stackContext,
    consoleConnected: !globalStateManager.isAccountFree,
    permissionsBoundaryArn: globalStateManager.permissionsBoundaryArn,
    preview: readPreviewContext({
      command: globalStateManager.command,
      flag: globalStateManager.args.preview,
      env: process.env[PREVIEW_ENV]
    })
  };
};

const detectConfigPath = () => {
  globalStateManager.setConfigPath(getConfigPath());
};

export const loadTargetStackContext = async ({
  skipRawConfig = false,
  ignoreConfig = false,
  projectMustExist = false
}: {
  skipRawConfig?: boolean;
  /** Neither look for a config file nor load it: the command does not use it and the project is known. */
  ignoreConfig?: boolean;
  /** The command acts on an existing stage, so a missing Console project is an error, not something to create. */
  projectMustExist?: boolean;
} = {}) => {
  // Without the Console there is no project to create or choose: the stack is resolved from the arguments and config.
  if (globalStateManager.isAccountFree) return loadLocalTargetStackContext({ ignoreConfig });
  if (!ignoreConfig) detectConfigPath();
  if (!skipRawConfig) {
    await configManager.loadRawConfigOnly({ context: getConfigResolverContext() });
  }
  await timeAsync('context:target-stack', () =>
    globalStateManager.loadTargetStackInfo({
      configProjectName: skipRawConfig ? undefined : configManager.configResolver.rawConfig?.projectName,
      allowProjectCreation: !projectMustExist
    })
  );
};

const loadLocalTargetStackContext = async ({ ignoreConfig = false }: { ignoreConfig?: boolean } = {}) => {
  if (!ignoreConfig) detectConfigPath();
  await configManager.loadRawConfigOnly({ context: getConfigResolverContext() });
  await timeAsync('context:target-stack', () =>
    globalStateManager.loadLocalTargetStackInfo({
      configProjectName: configManager.configResolver.rawConfig?.projectName
    })
  );
};

/**
 * Local AWS credentials without the Console. `package` passes `lookUpAccount: false`: it looks the account up only when
 * something needs it. Commands that read the stack, such as `synth` and `validate`, look it up now.
 */
const loadLocalAwsContext = async ({
  lookUpAccount,
  callerIdentity = false,
  fallback
}: {
  lookUpAccount: boolean;
  callerIdentity?: boolean;
  fallback?: (error: unknown) => string | undefined;
}) => {
  await loadLocalAwsCredentials({ lookUpAccount, callerIdentity, fallback });
  await loadLocalTargetStackContext();
};

/**
 * `callerIdentity` also looks up who the credentials belong to when the profile already named the account: commands
 * that change or use the stack assume roles and write the developer into trust policies.
 */
const loadLocalAwsCredentials = async ({
  lookUpAccount,
  callerIdentity = false,
  fallback
}: {
  lookUpAccount: boolean;
  callerIdentity?: boolean;
  fallback?: (error: unknown) => string | undefined;
}) => {
  const credentialsProvider = await globalStateManager.prepareLocalAwsCredentials();
  if (callerIdentity) {
    await globalStateManager.resolveLocalCallerIdentity({ fallback });
  } else if (lookUpAccount) {
    await globalStateManager.resolveLocalAwsAccount({ fallback });
  }
  const endSdkInit = startTiming('context:aws-sdk-init');
  awsSdkManager.init({
    credentials: credentialsProvider,
    region: globalStateManager.region,
    getErrorHandlerFn: getErrorHandler,
    plugins: [loggingPlugin, retryPlugin, redirectPlugin],
    printer: tuiManager,
    getPermissionsBoundary: () => globalStateManager.permissionsBoundaryArn
  });
  endSdkInit();
};

/**
 * A signed-in command found no local AWS credentials, and the user selected none: no `--profile`, `AWS_PROFILE` or
 * access key, web identity token or container credentials, and no default profile other than `default`. A selection that fails is reported under its own name and
 * is never replaced by another account.
 */
const canUseConnectedAwsAccountInstead = (error: unknown) => {
  if (globalStateManager.isAccountFree) return false;
  if (!(error instanceof CliError) || error.code !== 'LOCAL_AWS_CREDENTIALS_UNAVAILABLE') return false;
  const { profile, environmentKeys } = globalStateManager.localAwsSelectors;
  const usedProfile = globalStateManager.localCredentialProfile;
  // A web identity token or a container endpoint in the environment is a selection too, like keys.
  if (profile || environmentKeys || hasEnvironmentCredentialSource(process.env)) return false;
  return !usedProfile || usedProfile === 'default';
};

/** `--aws-account` names an AWS account connected in the Console, which supplies its credentials. */
const assertNoConsoleAwsAccount = () => {
  if (globalStateManager.isAccountFree && globalStateManager.args.awsAccount) {
    throw consoleSignInRequiredError({
      invocation: `${publicCommandName(globalStateManager.runningCommand)} --aws-account`,
      reason: 'it names an AWS account connected in the Stacktape Console'
    });
  }
};

export const captureCommandArgs = (): Readonly<StacktapeCliArgs> => Object.freeze({ ...globalStateManager.args });

/** An argument the command lists in `requiredArgs`: argument validation has rejected a run without it. */
export const requiredArg = <K extends keyof StacktapeCliArgs>(
  args: Readonly<StacktapeCliArgs>,
  name: K
): NonNullable<StacktapeCliArgs[K]> => {
  const value = args[name];
  if (value === undefined || value === null) {
    throw new Error(`The required argument \`${name}\` is missing.`);
  }
  return value;
};

/**
 * For a command that only reads the user's AWS account, such as `stacktape cost`: local AWS credentials (the profile
 * or the environment), never a Console connection. It does not reach the onboarding that connects an AWS account,
 * which creates a stack, whether or not the user is signed in. Such a command does not accept `--aws-account`.
 */
export const initializeLocalReadOnlyAwsCommand = async () => {
  await loadLocalAwsCredentials({ lookUpAccount: true, callerIdentity: true });
  return Object.freeze({ args: captureCommandArgs(), region: globalStateManager.region });
};

export const initializeControlPlaneOperation = async ({
  args = captureCommandArgs()
}: {
  args?: Readonly<StacktapeCliArgs>;
} = {}) => {
  const capturedArgs = Object.freeze({ ...args });
  const workingDir = globalStateManager.workingDir;
  await stacktapeTrpcApiManager.init({ apiKey: globalStateManager.apiKey });
  return Object.freeze({ args: capturedArgs, apiClient: stacktapeTrpcApiManager.apiClient, workingDir });
};

export const initializePackageOperation = async () => {
  await loadLocalAwsContext({ lookUpAccount: false });
  const stackContext = getStackContext();
  await configManager.init({ configRequired: true, context: await getConfigManagerContext(stackContext) });
  await packagingManager.init();
  // What a deployment installs before it packages, `package` has to install too: a framework build such as
  // `astro build` runs the project's own installed tooling, and without this step a fresh checkout built whatever
  // `npx` fetched instead of the pinned dependencies.
  if (!isRemoteRunnerDeployInvocation() && configManager.hostNodeDependenciesRequired) {
    await dependencyInstaller.install({
      rootProjectDirPath: globalStateManager.workingDir,
      phase: 'INITIALIZE'
    });
  }

  return {
    args: captureCommandArgs(),
    stackContext,
    services: {
      packaging: packagingManager,
      tui: tuiManager
    }
  } as const;
};

export const initializeStackOperationLifecycle = async ({
  commandModifiesStack = false,
  commandRequiresDeployedStack = false,
  loadGlobalConfig,
  requiresControlPlane = true,
  requiresSubscription,
  beforeConfigInit,
  skipRawConfigForTarget = false,
  stackLockOperation,
  deferStartHooks = false,
  packagesWorkloads = true
}: {
  commandModifiesStack?: boolean;
  commandRequiresDeployedStack?: boolean;
  loadGlobalConfig?: boolean;
  requiresControlPlane?: boolean;
  requiresSubscription?: boolean;
  /**
   * Read-only assertion after the final account/region/stack context exists, but before authored
   * config, dependency installation, hooks, metadata initialization, or AWS mutations can run.
   */
  beforeConfigInit?: (stackContext: StackContext) => Promise<void>;
  /** The caller already supplied an authoritative project name, so target resolution need not execute config first. */
  skipRawConfigForTarget?: boolean;
  /** The command holds the stack's lock from its start. */
  stackLockOperation?: StackLockOperation;
  /** The command runs its `before` hooks itself, after it has asked for every confirmation it needs. */
  deferStartHooks?: boolean;
  /** The command builds the workloads, so it needs the project's dependencies; otherwise it only builds the template. */
  packagesWorkloads?: boolean;
}) => {
  const getHeaderAction = () => {
    const command = globalStateManager.command;
    if (command === 'delete') return 'DELETING';
    if (command === 'synth') return 'COMPILING TEMPLATE';
    if (command === 'diff') return 'PREVIEWING CHANGES';
    if (command === 'validate') return 'VALIDATING';
    return 'DEPLOYING';
  };
  tuiManager.showCommandHeader({
    action: getHeaderAction(),
    projectName: globalStateManager.args.projectName || globalStateManager.targetStack?.projectName || 'project',
    stageName: globalStateManager.stage || 'stage',
    region: globalStateManager.region || 'region'
  });
  operationProgress.setPhase('INITIALIZE');

  let globalConfig: GlobalConfigResponse | undefined;
  // Without an API key, every stack command runs account-free: local AWS credentials and nothing sent to Stacktape.
  const usesConsole = requiresControlPlane && !globalStateManager.isAccountFree;
  if (usesConsole) {
    await loadUserCredentials();
    const subscriptionCheck = requiresSubscription ? stacktapeTrpcApiManager.apiClient.canDeploy() : undefined;
    const [, subscription, fetchedGlobalConfig] = await settleAllBeforeThrowing([
      recordStackOperationStart(),
      subscriptionCheck,
      loadGlobalConfig ? stacktapeTrpcApiManager.apiClient.globalConfig() : undefined
    ]).catch(async (error) => {
      // The API also refuses to record a deploy it does not allow; the refusal's own explanation is the one to show.
      const refusal = await subscriptionCheck?.catch(() => undefined);
      if (refusal && !refusal.canDeploy) throw stpErrors.e502(refusal);
      throw error;
    });
    globalConfig = fetchedGlobalConfig;

    const userProvidedProjectName = globalStateManager.args.projectName;
    if (userProvidedProjectName) {
      assertScopedProjectAccess({
        role: globalStateManager.organizationData?.role,
        projects: globalStateManager.projects,
        projectName: userProvidedProjectName
      });
    }

    if (subscription && !subscription.canDeploy) {
      throw stpErrors.e502(subscription);
    }
    rememberFreePlanNotice(subscription?.notice);
    await loadTargetStackContext({ skipRawConfig: skipRawConfigForTarget });
    assertCommandPermissions({
      command: globalStateManager.runningCommand,
      stage: globalStateManager.stage,
      projectName: globalStateManager.targetStack?.projectName,
      role: globalStateManager.organizationData?.role,
      permissions: globalStateManager.permissions,
      projects: globalStateManager.projects
    });
  } else if (globalStateManager.args.awsAccount) {
    // `--aws-account` names an account connected in the Console, which supplies its credentials. The stack is still
    // resolved locally: a command without the Console must not create a Console project.
    assertNoConsoleAwsAccount();
    await loadUserCredentials();
    await loadLocalTargetStackContext();
  } else {
    // `synth` and `validate` need only the account; a command that uses the stack needs the caller too.
    await loadLocalAwsContext({
      lookUpAccount: true,
      callerIdentity: requiresControlPlane,
      fallback: (error) =>
        canUseConnectedAwsAccountInstead(error)
          ? 'No local AWS credentials found. Using the AWS account connected in the Stacktape Console.'
          : undefined
    }).catch(async (error) => {
      if (!canUseConnectedAwsAccountInstead(error)) throw error;
      // Signed in, on a machine without AWS credentials (a sandbox, a container): `deploy` works there with the
      // account connected in the Console, so `synth` and `validate` do too. More than one connected account still
      // needs `--aws-account`, and the Console error says so.
      globalStateManager.discardLocalAwsCredentials();
      await loadUserCredentials();
      await loadLocalTargetStackContext();
    });
  }
  const stackContext = getStackContext();
  await beforeConfigInit?.(stackContext);
  await configManager.init({ configRequired: true, context: await getConfigManagerContext(stackContext) });
  if (globalConfig) {
    configManager.applyGlobalConfig(globalConfig);
  }

  const loadMetadataFromAwsActivity = operationProgress.start({
    kind: 'LOAD_METADATA_FROM_AWS',
    title: 'Loading metadata from AWS',
    phase: 'INITIALIZE'
  });

  // we are using allSettled instead of all because we want all operations to finish before throwing (especially startStackOperationRecording)
  // at the same time we want to make execution as fast and parallel as possible
  try {
    await settleAllBeforeThrowing([
      stackManager.init({
        stackName: globalStateManager.targetStack.stackName,
        commandModifiesStack,
        commandRequiresDeployedStack,
        parent: loadMetadataFromAwsActivity,
        takeStackLock: stackLockOperation && takeStackLockAtStart(stackLockOperation),
        whileLoadingResourceDetails: () =>
          Promise.all([
            templateManager
              .init({ stackDetails: stackManager.existingStackDetails, stackName: stackContext.stackName })
              .then(() =>
                domainManager.loadDefaultDomainsInfo({
                  stackName: stackContext.stackName,
                  deployedTemplate: stackManager.existingStackDetails ? templateManager.oldTemplate : undefined,
                  fromControlPlane: usesConsole,
                  // The configuration is loaded above, so the names the stack needs are known.
                  addresses: configManager.stacktapeAppAddresses
                })
              ),
            deploymentArtifactManager.init({
              packagingSource: packagingManager,
              accountId: globalStateManager.targetAwsAccountId,
              globallyUniqueStackHash: globalStateManager.targetStack.globallyUniqueStackHash,
              stackActionType: stackManager.stackActionType,
              parent: loadMetadataFromAwsActivity
            })
          ])
      }),
      ec2Manager.init({
        instanceTypes: configManager.allUsedEc2InstanceTypes,
        openSearchInstanceTypes: configManager.allUsedOpenSearchVersionsAndInstanceTypes
      }),
      vpcManager.init({
        reuseVpc: configManager.reuseVpcConfig,
        resourcesRequiringPrivateSubnet: configManager.allResourcesRequiringPrivateSubnets
      }),
      // Only the summary of a deployment shows what the stack spends.
      commandModifiesStack ? budgetManager.init({ parent: loadMetadataFromAwsActivity }) : undefined,
      domainManager.init({
        domains: configManager.allUsedDomainsInConfig,
        fromParameterStore: true,
        parent: loadMetadataFromAwsActivity
      }),
      ...(usesConsole
        ? [
            startStackOperationRecording({
              stackName: globalStateManager.targetStack.stackName,
              projectName: globalStateManager.targetStack.projectName
            })
          ]
        : []),
      sesManager.init({ identities: configManager.allEmailsUsedInAlertNotifications }),
      thirdPartyProviderManager.init({
        requireAtlasCredentialsParameter: Boolean(configManager.requireAtlasCredentialsParameter),
        requireUpstashCredentialsParameter: Boolean(configManager.requireUpstashCredentialsParameter)
      }),
      notificationManager.init({ consoleApiAccess: usesConsole })
    ]);
    await Promise.all([
      deployedStackOverviewManager.init({
        stackDetails: stackManager.existingStackDetails,
        stackResources: stackManager.existingStackResources,
        budgetInfo: budgetManager.getBudgetInfoForSpecifiedStack({
          stackName: globalStateManager.targetStack.stackName
        })
      }),
      calculatedStackOverviewManager.init({ context: stackContext }),
      cloudfrontManager.init(),
      packagingManager.init(),
      cloudformationRegistryManager.init()
    ]);
  } catch (error) {
    loadMetadataFromAwsActivity.fail(error);
    throw error;
  }
  loadMetadataFromAwsActivity.succeed({ message: 'AWS metadata loaded' });
  // A deploy without the Console builds no default domains, so it would remove the ones the stack serves its URLs on.
  if (commandModifiesStack && globalStateManager.isAccountFree && domainManager.deployedStackHasDefaultDomains) {
    throw new CliError({
      category: 'API_KEY',
      code: 'CONSOLE_DEFAULT_DOMAINS_IN_USE',
      message: `${stackContext.stackName} serves its URLs on *.stacktape-app.com default domains, which need the Stacktape Console. Deploying it without the Console would remove them and change those URLs.`,
      hints: [
        'Sign in with `stacktape login`, or run `stacktape connect` to add your stacks to the Console. Nothing is redeployed.',
        'Or add customDomains with your own domain to the resources that use the default domains.'
      ]
    });
  }

  await commandLifecycle.registerHooks(configManager.hooks);
  const nodeDependenciesRequired = packagesWorkloads
    ? configManager.hostNodeDependenciesRequired
    : configManager.synthesisNodeDependenciesRequired;
  if (!isRemoteRunnerDeployInvocation() && nodeDependenciesRequired) {
    await dependencyInstaller.install({
      rootProjectDirPath: globalStateManager.workingDir,
      phase: 'INITIALIZE'
    });
  }
  if (!deferStartHooks) await commandLifecycle.processHooks({ captureType: 'START' });

  return { args: captureCommandArgs(), stackContext } as const;
};

export const initializeSynthOperation = async () => ({
  ...(await initializeStackOperationLifecycle({
    commandModifiesStack: false,
    commandRequiresDeployedStack: false,
    loadGlobalConfig: false,
    requiresControlPlane: false,
    requiresSubscription: false,
    packagesWorkloads: false
  })),
  calculatedStackOverview: calculatedStackOverviewManager,
  finalizeTemplate,
  template: templateManager,
  tui: tuiManager
});

export const initializeValidateOperation = async ({ packagesWorkloads }: { packagesWorkloads: boolean }) => ({
  ...(await initializeStackOperationLifecycle({
    commandModifiesStack: false,
    commandRequiresDeployedStack: false,
    loadGlobalConfig: false,
    requiresControlPlane: false,
    requiresSubscription: false,
    packagesWorkloads
  })),
  calculatedStackOverview: calculatedStackOverviewManager,
  config: configManager,
  deploymentArtifacts: deploymentArtifactManager,
  finalizeTemplate,
  packaging: packagingManager,
  stack: stackManager,
  template: templateManager,
  tui: tuiManager
});

export const initializeDiffOperation = async () => ({
  ...(await initializeStackOperationLifecycle({
    commandModifiesStack: false,
    commandRequiresDeployedStack: true,
    loadGlobalConfig: true
  })),
  calculatedStackOverview: calculatedStackOverviewManager,
  config: configManager,
  deployedStackOverview: deployedStackOverviewManager,
  deploymentArtifacts: deploymentArtifactManager,
  packaging: packagingManager,
  prepareTemplateForDeploy,
  stack: stackManager,
  template: templateManager,
  tui: tuiManager
});

export const initializeDeployOperation = async ({
  beforeConfigInit,
  skipRawConfigForTarget
}: {
  beforeConfigInit?: (stackContext: StackContext) => Promise<void>;
  skipRawConfigForTarget?: boolean;
} = {}) => ({
  ...(await initializeStackOperationLifecycle({
    commandRequiresDeployedStack: false,
    commandModifiesStack: true,
    loadGlobalConfig: true,
    requiresSubscription: true,
    beforeConfigInit,
    skipRawConfigForTarget,
    stackLockOperation: 'deploy',
    // Deploy asks for its confirmations before the beforeDeploy hooks run (`confirmDeployBeforeChanges`).
    deferStartHooks: true
  })),
  application: applicationManager,
  budget: budgetManager,
  calculatedStackOverview: calculatedStackOverviewManager,
  cloudformationRegistry: cloudformationRegistryManager,
  cloudfront: cloudfrontManager,
  config: configManager,
  deployedStackOverview: deployedStackOverviewManager,
  deploymentArtifacts: deploymentArtifactManager,
  lifecycle: commandLifecycle,
  progress: operationProgress,
  notification: notificationManager,
  packaging: packagingManager,
  prepareTemplateForDeploy,
  stack: stackManager,
  stacktapeApi: stacktapeTrpcApiManager,
  template: templateManager,
  tui: tuiManager
});

export const initializeRemoteDeployOperation = async () => {
  const operation = await initializeStackOperationLifecycle({
    commandRequiresDeployedStack: false,
    commandModifiesStack: true,
    loadGlobalConfig: true,
    requiresSubscription: true
  });

  return {
    ...operation,
    runner: Object.freeze({
      accountConnectionId: globalStateManager.targetAwsAccount.id,
      configPath: globalStateManager.configPath,
      systemId: globalStateManager.systemId,
      userId: globalStateManager.loadedUserData.id
    })
  } as const;
};

export const initializeStackServicesForLocalResolve = async () => {
  const args = captureCommandArgs();
  const scriptName = args.scriptName;
  tuiManager.showCommandHeader({
    action: scriptName ? `RUNNING SCRIPT: ${scriptName}` : 'RUNNING SCRIPT',
    projectName: args.projectName || 'project',
    stageName: globalStateManager.stage || 'stage',
    region: globalStateManager.region || 'region'
  });
  operationProgress.setPhase('INITIALIZE');

  await loadUserCredentials();
  await recordStackOperationStart();

  await loadTargetStackContext();
  const stackContext = getStackContext();
  await configManager.init({ configRequired: true, context: await getConfigManagerContext(stackContext) });
  await configManager.loadGlobalConfig();
  configManager.validateGuardrails({ hasConfig: true });

  await settleAllBeforeThrowing([
    startStackOperationRecording({
      stackName: stackContext.stackName,
      projectName: stackContext.projectName
    }),
    stackManager.init({
      stackName: stackContext.stackName,
      commandModifiesStack: false,
      commandRequiresDeployedStack: false,
      whileLoadingResourceDetails: () =>
        templateManager.init({ stackDetails: stackManager.existingStackDetails, stackName: stackContext.stackName })
    }),
    vpcManager.init({
      reuseVpc: configManager.reuseVpcConfig,
      resourcesRequiringPrivateSubnet: configManager.allResourcesRequiringPrivateSubnets
    })
  ]);
  await notificationManager.init({ consoleApiAccess: !globalStateManager.isAccountFree });
  await Promise.all([
    deployedStackOverviewManager.init({
      stackDetails: stackManager.existingStackDetails,
      stackResources: stackManager.existingStackResources
    }),
    calculatedStackOverviewManager.init({ context: stackContext }),
    packagingManager.init()
  ]);
  await commandLifecycle.registerHooks(configManager.hooks);
  await commandLifecycle.processHooks({ captureType: 'START' });

  return { args, stackContext } as const;
};

export const initializeStackServicesForHotSwapDeploy = async () => {
  const args = captureCommandArgs();
  await loadUserCredentials();
  await recordStackOperationStart();

  await loadTargetStackContext();
  const stackContext = getStackContext();
  await configManager.init({ configRequired: true, context: await getConfigManagerContext(stackContext) });
  await configManager.loadGlobalConfig();
  configManager.validateGuardrails({ hasConfig: true });

  await settleAllBeforeThrowing([
    startStackOperationRecording({
      stackName: stackContext.stackName,
      projectName: stackContext.projectName
    }),
    stackManager.init({
      stackName: stackContext.stackName,
      commandModifiesStack: false,
      commandRequiresDeployedStack: false
    }),
    ec2Manager.init({
      instanceTypes: configManager.allUsedEc2InstanceTypes,
      openSearchInstanceTypes: configManager.allUsedOpenSearchVersionsAndInstanceTypes
    }),
    vpcManager.init({
      reuseVpc: configManager.reuseVpcConfig,
      resourcesRequiringPrivateSubnet: configManager.allResourcesRequiringPrivateSubnets
    })
  ]);
  await notificationManager.init({ consoleApiAccess: !globalStateManager.isAccountFree });
  await Promise.all([
    deployedStackOverviewManager.init({
      stackDetails: stackManager.existingStackDetails,
      stackResources: stackManager.existingStackResources
    }),
    calculatedStackOverviewManager.init({ context: stackContext }),
    packagingManager.init(),
    deploymentArtifactManager.init({
      packagingSource: packagingManager,
      globallyUniqueStackHash: stackContext.globallyUniqueStackHash,
      accountId: stackContext.accountId,
      stackActionType: 'deployment-script:run'
    })
  ]);
  await commandLifecycle.registerHooks(configManager.hooks);
  await commandLifecycle.processHooks({ captureType: 'START' });

  return { args, stackContext } as const;
};

const DEFAULT_LOCAL_STAGE = 'dev';
const DEFAULT_LOCAL_REGION = 'us-east-1';

/**
 * Phase 1: Initialize credentials, config, and packagingManager.
 * This is enough to start building. Call phase 2 after (or in parallel) to fetch AWS stack data.
 */
export const initializeStackServicesForDevPhase1 = async () => {
  // Suppress operation progress - dev mode has its own long-running dashboard.
  operationProgress.setSilentMode(true);

  const isLocalOnlyMode = globalStateManager.args.disableEmulation;

  if (isLocalOnlyMode) {
    // Local-only mode: set defaults for stage/region to avoid prompts and API calls
    if (!globalStateManager.stage) {
      globalStateManager.args.stage = DEFAULT_LOCAL_STAGE;
    }
    // Both fallbacks come after the config, the environment and the saved defaults.
    if (!globalStateManager.region) {
      globalStateManager.args.region = DEFAULT_LOCAL_REGION;
    }
  }

  if (globalStateManager.isAccountFree) {
    assertNoConsoleAwsAccount();
    await loadLocalAwsCredentials({ lookUpAccount: true, callerIdentity: true });
  } else {
    await globalStateManager.loadUserCredentials();
    // Dev mode deploys and updates a dev stack, so it follows the deploy rules: a Free organization over its monthly
    // limit cannot start it. This runs before anything is prompted, created or deployed; `dev:stop` stays available.
    const subscription = await stacktapeTrpcApiManager.apiClient.canDeploy();
    if (!subscription.canDeploy) throw stpErrors.e502(subscription);
    awsSdkManager.init({
      credentials: () => globalStateManager.credentials,
      region: globalStateManager.region,
      getErrorHandlerFn: getErrorHandler,
      plugins: [loggingPlugin, retryPlugin, redirectPlugin],
      printer: tuiManager,
      getPermissionsBoundary: () => globalStateManager.permissionsBoundaryArn
    });
  }

  await loadTargetStackContext();
  const stackContext = getStackContext();
  await configManager.init({ configRequired: true, context: await getConfigManagerContext(stackContext) });
  await configManager.loadGlobalConfig();
  configManager.validateGuardrails({ hasConfig: true });
  await Promise.all([
    templateManager.init({ stackDetails: undefined, stackName: stackContext.stackName }),
    calculatedStackOverviewManager.init({ context: stackContext })
  ]);
  await packagingManager.init();

  // Register hooks (but don't process yet - local resources need to start first)
  await commandLifecycle.registerHooks(configManager.hooks);

  return Object.freeze({ args: captureCommandArgs(), stackContext });
};

/**
 * Phase 2: Fetch AWS stack data (stackManager, deployedStackOverviewManager, deploymentArtifactManager).
 * Can run in parallel with build since it only needs credentials from phase 1.
 */
export const initializeStackServicesForDevPhase2 = async (stackContext: StackContext = getStackContext()) => {
  await settleAllBeforeThrowing([
    stackManager.init({
      stackName: stackContext.stackName,
      commandModifiesStack: true,
      commandRequiresDeployedStack: false
    }),
    vpcManager.init({
      reuseVpc: configManager.reuseVpcConfig,
      resourcesRequiringPrivateSubnet: configManager.allResourcesRequiringPrivateSubnets
    }),
    domainManager.init({
      domains: configManager.allUsedDomainsInConfig,
      fromParameterStore: true
    })
  ]);
  const deployedStack = stackManager.existingStackDetails;
  // The deployed template is what a dev stack update is compared with; without it, every resource counted as added.
  await templateManager.loadOldTemplate({ stackDetails: deployedStack });
  await domainManager.loadDefaultDomainsInfo({
    stackName: stackContext.stackName,
    deployedTemplate:
      deployedStack && deployedStack.StackStatus !== 'DELETE_COMPLETE' ? templateManager.oldTemplate : undefined,
    fromControlPlane: !globalStateManager.isAccountFree,
    // Phase 1 loaded the configuration.
    addresses: configManager.stacktapeAppAddresses
  });

  await Promise.all([
    deployedStackOverviewManager.init({
      stackDetails: stackManager.existingStackDetails,
      stackResources: stackManager.existingStackResources
    }),
    deploymentArtifactManager.init({
      packagingSource: packagingManager,
      accountId: stackContext.accountId,
      globallyUniqueStackHash: stackContext.globallyUniqueStackHash,
      stackActionType: stackManager.stackActionType
    })
  ]);
};

export const initializeStackServicesForWorkingWithDeployedStack = async ({
  commandModifiesStack,
  commandRequiresConfig,
  stackLockOperation,
  projectMustExist = false
}: {
  commandModifiesStack: boolean;
  commandRequiresConfig: boolean;
  /** The command holds the stack's lock from its start. */
  stackLockOperation?: StackLockOperation;
  /** Fail instead of creating a Console project that does not exist (commands that only act on a deployed stage). */
  projectMustExist?: boolean;
}) => {
  await loadUserCredentials();
  await recordStackOperationStart();

  // A command that does not use the config runs beside one that is broken. It still loads the config when nothing else
  // names the project.
  const ignoresConfig = !commandRequiresConfig && !commandLoadsConfig(globalStateManager.runningCommand);
  await loadTargetStackContext({
    projectMustExist,
    ignoreConfig:
      ignoresConfig &&
      Boolean(globalStateManager.args.projectName || globalStateManager.persistedState?.cliArgsDefaults.projectName)
  });
  if (!globalStateManager.isAccountFree) {
    assertCommandPermissions({
      command: globalStateManager.runningCommand,
      stage: globalStateManager.stage,
      projectName: globalStateManager.targetStack?.projectName,
      role: globalStateManager.organizationData?.role,
      permissions: globalStateManager.permissions,
      projects: globalStateManager.projects
    });
  }
  await startStackOperationRecording({
    stackName: globalStateManager.targetStack.stackName,
    projectName: globalStateManager.targetStack.projectName
  });

  const stackContext = getStackContext();
  const configContext = await getConfigManagerContext(stackContext);
  await configManager.init({
    configRequired: commandRequiresConfig,
    context: ignoresConfig
      ? { ...configContext, resolver: { ...configContext.resolver, configPath: undefined } }
      : configContext
  });

  const stackName = globalStateManager.targetStack.stackName;
  deploymentArtifactManager.setStage({
    accountId: globalStateManager.targetAwsAccountId,
    globallyUniqueStackHash: globalStateManager.targetStack.globallyUniqueStackHash
  });

  await stackManager.init({
    stackName,
    commandModifiesStack,
    // A delete without a stack is answered below: its deployment bucket may still exist.
    commandRequiresDeployedStack: stackLockOperation !== 'delete',
    takeStackLock: stackLockOperation && takeStackLockAtStart(stackLockOperation),
    // The earlier delete may have been interrupted before it deleted them.
    beforeWaitingForDelete:
      stackLockOperation === 'delete'
        ? () => deploymentArtifactManager.deleteArtifactStore({ ofEarlierDelete: true })
        : undefined,
    whileLoadingResourceDetails: () =>
      templateManager.init({ stackDetails: stackManager.existingStackDetails, stackName: stackContext.stackName })
  });

  await deployedStackOverviewManager.init({
    stackDetails: stackManager.existingStackDetails,
    stackResources: stackManager.existingStackResources
  });

  const { existingStackDetails } = stackManager;
  const { stackInfoMap } = deployedStackOverviewManager;

  if (!existingStackDetails && stackLockOperation === 'delete') {
    // A delete that waited for an earlier delete of the same stack has nothing left to do.
    if (stackManager.stackDeletedWhileWaiting) {
      return { args: captureCommandArgs(), stackContext, deletedByEarlierDelete: true } as const;
    }
    throw stpErrors.e32({
      stackName,
      stage: globalStateManager.targetStack.stage,
      organizationName: globalStateManager.organizationData?.name,
      awsAccountName: globalStateManager.targetAwsAccount.name,
      left: await deploymentArtifactManager.describeArtifactStoreLeft()
    });
  }
  if (!existingStackDetails) {
    throw stpErrors.e30({
      stackName,
      organizationName: globalStateManager.organizationData?.name,
      awsAccountName: globalStateManager.targetAwsAccount.name,
      command: globalStateManager.runningCommand
    });
  }
  if (!stackInfoMap && stackManager.stackActionType !== 'delete') {
    throw stpErrors.e31({ stackName });
  }

  await deploymentArtifactManager.init({
    packagingSource: packagingManager,
    accountId: globalStateManager.targetAwsAccountId,
    globallyUniqueStackHash: globalStateManager.targetStack.globallyUniqueStackHash,
    stackActionType: stackManager.stackActionType
  });

  return { args: captureCommandArgs(), stackContext, deletedByEarlierDelete: false } as const;
};

export const initializeDeleteOperation = async () => {
  tuiManager.setPhasePreset('delete');
  tuiManager.showCommandHeader({
    action: 'DELETING',
    projectName: globalStateManager.args.projectName || 'project',
    stageName: globalStateManager.stage || 'stage',
    region: globalStateManager.region || 'region'
  });
  operationProgress.setPhase('INITIALIZE');

  const operation = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: true,
    commandRequiresConfig: false,
    stackLockOperation: 'delete'
  });

  tuiManager.showCommandHeader({
    action: 'DELETING',
    projectName: operation.stackContext.projectName,
    stageName: operation.stackContext.stage,
    region: operation.stackContext.region
  });

  return {
    ...operation,
    application: applicationManager,
    config: configManager,
    deploymentArtifacts: deploymentArtifactManager,
    deployedStackOverview: deployedStackOverviewManager,
    lifecycle: commandLifecycle,
    progress: operationProgress,
    notification: notificationManager,
    stack: stackManager,
    template: templateManager,
    tui: tuiManager
  } as const;
};

export const initializeRollbackOperation = async () => ({
  ...(await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: true,
    commandRequiresConfig: false,
    // Listing the versions changes nothing, so it neither waits for nor blocks another operation.
    stackLockOperation: globalStateManager.args.listVersions ? undefined : 'rollback'
  })),
  deployedStackOverview: deployedStackOverviewManager,
  deploymentArtifacts: deploymentArtifactManager,
  progress: operationProgress,
  stack: stackManager,
  tui: tuiManager
});

export const initializeCloudFormationRollbackOperation = async () => ({
  ...(await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: true,
    commandRequiresConfig: false
  })),
  deploymentArtifacts: deploymentArtifactManager,
  stack: stackManager,
  tui: tuiManager
});

/**
 * The AWS credentials of a command. With an API key they come from the Console's connected account; without one they are
 * the local AWS credentials, and the command runs account-free.
 */
export const loadUserCredentials = async () => {
  if (globalStateManager.isAccountFree) {
    assertNoConsoleAwsAccount();
    await loadLocalAwsCredentials({ lookUpAccount: true, callerIdentity: true });
    return Object.freeze({
      args: captureCommandArgs(),
      region: globalStateManager.region,
      workingDir: globalStateManager.workingDir
    });
  }
  const loadUserDataActivity = operationProgress.start({ kind: 'LOAD_USER_DATA', title: 'Loading user data' });

  // First, ensure AWS account is connected (may prompt user to connect if no accounts)
  // This must happen before loadUserCredentials because that accesses targetAwsAccount
  await ensureAwsAccountConnected();

  // Now load credentials (this will access targetAwsAccount which is now guaranteed to exist)
  await globalStateManager.loadUserCredentials();
  awsSdkManager.init({
    credentials: () => globalStateManager.credentials,
    region: globalStateManager.region,
    getErrorHandlerFn: getErrorHandler,
    plugins: [loggingPlugin, retryPlugin, redirectPlugin],
    printer: tuiManager,
    getPermissionsBoundary: () => globalStateManager.permissionsBoundaryArn
  });
  loadUserDataActivity.succeed({
    message: `Signed in as ${globalStateManager.loadedUserData.name} (${globalStateManager.loadedOrganization.organizationData.name})`
  });

  return Object.freeze({
    args: captureCommandArgs(),
    region: globalStateManager.region,
    workingDir: globalStateManager.workingDir
  });
};

const recordStackOperationStart = async () => {
  if (globalStateManager.isAccountFree) return;
  if (isRecordedCommand(globalStateManager.runningCommand)) {
    await reportStackOperationStart();
    if (!isRemoteRunnerDeployInvocation()) {
      // stack operation end
      applicationManager.registerCleanUpHook(async ({ success, interrupted, err, hookFailure }) => {
        await recordStackOperationEnd({
          stackName: globalStateManager.targetStack?.stackName,
          success,
          interrupted,
          error: err,
          hookFailure,
          // Tells the Console whether this deployment wired Issues for the stack, so it can show coverage.
          issuesEnabled:
            globalStateManager.command === 'deploy' ? configManager.errorTrackingEnabledForRecording : undefined
        });
      });
    }
  }
};

const startStackOperationRecording = async ({ stackName, projectName }: { stackName: string; projectName: string }) => {
  // The operation record and its log stream belong to the Console's deploy history.
  if (globalStateManager.isAccountFree) return;
  // for recorded stacktape commands we are sending logs into cloudwatch
  // we are also recording the start and end of operation through Stacktape API
  const command = globalStateManager.runningCommand;
  const isCommandToBeRecorded = isRecordedCommand(command);

  // Remote runner launchers collect logs inside the remote execution. Commands recorded without logs keep their output
  // (which can hold run payloads) on this machine.
  const shouldCollectLogs =
    RECORDED_STACKTAPE_COMMANDS.includes(command as StacktapeRecordedCommand) && !isRemoteRunnerDeployInvocation();

  // The remote runner records the terminal operation itself, so its local launcher must not collect or finalize it.
  const logStreamName = globalStateManager.getStackOperationLogStreamName({ stackName });

  if (isCommandToBeRecorded) {
    await recordStackOperationProgress({ stackName, projectName, logStreamName });
  }

  // The log stream has a name exactly when the command collects logs.
  if (shouldCollectLogs && logStreamName) {
    logCollectorStream.init({
      awsSdkManager,
      logGroupName: awsResourceNames.stackOperationsLogGroup(),
      logStreamName
    });
    applicationManager.registerCleanUpHook(logCollectorStream.makeFinalSend);
  }
};

const isEc2RunnerDeployInvocation = () =>
  globalStateManager.command === 'deploy' && globalStateManager.args.runner === 'ec2';

const isRemoteRunnerDeployInvocation = isEc2RunnerDeployInvocation;

const getErrorHandler = createAwsErrorHandler({
  credentials: () => globalStateManager.credentials,
  profile: () => globalStateManager.awsProfileName
});
const loggingPlugin = createAwsLoggingPlugin({
  printer: tuiManager,
  isDebug: () => globalStateManager.logLevel === 'debug'
});
