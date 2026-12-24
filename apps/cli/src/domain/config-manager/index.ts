import type { DeveloperTrustStatement } from 'src/aws/iam';
import { type DevPublicEndpointSpec, isPublicEndpointResourceType } from '@domain-services/tunnel/dev-endpoints';
import type { AnyCloudFormationResource } from '@stacktape/cloudformation/resource';
import type { DevNetworkPlacement } from '@domain-services/dev-network/placement';
import type { GlobalConfigResponse } from '@stacktape-api/api-key-protected';
import { getAtt, ref } from '@stacktape/cloudformation/intrinsics';
import type { StpCfInfrastructureModuleType } from '@domain-services/cloudformation-registry-manager/types';
import type { EnrichedBjContainerProps, EnrichedCwContainerProps } from '@domain-services/packaging-manager/types';
import type { StpAlarmEnabledResource } from '@domain-services/config-manager/resolved-types/alarms';
import type { StpApplicationLoadBalancer } from '@domain-services/config-manager/resolved-types/application-load-balancers';
import type { StpAppSyncApi } from '@domain-services/config-manager/resolved-types/appsync-apis';
import type { StpAstroWeb } from '@domain-services/config-manager/resolved-types/astro-web';
import type { StpBatchJob } from '@domain-services/config-manager/resolved-types/batch-jobs';
import type { StpConvex } from '@domain-services/config-manager/resolved-types/convex';
import type { StpCustomResourceDefinition } from '@domain-services/config-manager/resolved-types/custom-resources';
import type { StpDeploymentScript } from '@domain-services/config-manager/resolved-types/deployment-script';
import type {
  StpEdgeLambdaFunction,
  StpHelperEdgeLambdaFunction
} from '@domain-services/config-manager/resolved-types/edge-lambda-functions';
import type {
  StpHelperLambdaFunction,
  StpLambdaFunction
} from '@domain-services/config-manager/resolved-types/functions';
import type { StpDurableWorkflow } from '@domain-services/config-manager/resolved-types/durable-workflows';
import { withBundledDurableSdk } from '@domain-services/config-manager/utils/durable-workflows';
import {
  buildStageSettings,
  getEnabledStacktapeFeatures,
  getInternalWorkflowFunctions,
  getStageCheckFunction
} from '@domain-services/stacktape-features/stack-additions';
import { getStageWakerFunction } from '@domain-services/stacktape-features/stage-waker';
import type { GuardrailDefinition } from '@domain-services/config-manager/resolved-types/guardrails';
import type { StpHostingBucket } from '@domain-services/config-manager/resolved-types/hosting-buckets';
import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import type { StpNextjsWeb } from '@domain-services/config-manager/resolved-types/nextjs-web';
import type { DeploymentNotificationDefinition } from '@domain-services/config-manager/resolved-types/notifications';
import type { StpNuxtWeb } from '@domain-services/config-manager/resolved-types/nuxt-web';
import type { StpPrivateService } from '@domain-services/config-manager/resolved-types/private-services';
import type { StpRemixWeb } from '@domain-services/config-manager/resolved-types/remix-web';
import type {
  StpCdnAttachableResourceType,
  StpCdnCompatibleResource,
  StpResource
} from '@domain-services/config-manager/resolved-types/resources';
import type { StpSolidStartWeb } from '@domain-services/config-manager/resolved-types/solidstart-web';
import type { StpSvelteKitWeb } from '@domain-services/config-manager/resolved-types/sveltekit-web';
import type { StpTanStackWeb } from '@domain-services/config-manager/resolved-types/tanstack-web';
import type { StpWebService } from '@domain-services/config-manager/resolved-types/web-services';
import type { StpWorkerService } from '@domain-services/config-manager/resolved-types/worker-services';
import type { StpWebSocketApiGateway } from '@domain-services/config-manager/resolved-types/websocket-api-gateways';
import type { AlarmDefinition } from '@stacktape/config/alarms';
import type { NotificationChannel } from '@stacktape/config/notification-channels';
import { guardrailDefinitionSchema, isProductionForGuardrails } from '@stacktape/console-api/guardrails';
import type { FinalTransform, ResourceTransform as CfResourceTransform } from '@stacktape/config-authoring/tooling';
import type { DefaultedResource, ResourceDefinitionOf, StacktapeResourceType } from './normalized-resource';
import { isAbsolute, join } from 'node:path';
import { operationProgress } from '@application-services/operation-manager';
import { stacktapeTrpcApiManager } from '@application-services/stacktape-trpc-api-manager';
import {
  getLambdaLogResourceArnsForPermissions,
  getLogGroupPolicyDocumentStatements
} from 'src/aws/logging-permissions';
import { isTransferAccelerationEnabledInRegion } from 'src/aws/buckets';
import { isS3NativeUploadHeader } from 'src/aws/s3-upload-options';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { fsPaths } from 'src/config/runtime-paths';
import { helperLambdaAwsResourceNames } from '@stacktape/naming/helper-lambda-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getJobName, getSimpleServiceDefaultContainerName } from '@stacktape/naming/workload-names';
import { getStpNameForResource } from '@stacktape/naming/stacktape-resource-names';
import { getPrefixForUserAppResourceDefaultDomainName } from '@stacktape/naming/domain-names';
import { isCompositeWebResourceType } from '@utils/composite-web-resources';
import {
  type ChosenStacktapeAppDomains,
  type StacktapeAppAddress,
  type StacktapeAppDomainPart,
  isCompositeCdnType,
  liftChosenStacktapeAppDomains,
  unusedChosenDomainError
} from './utils/stacktape-app-domains';
import { PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { processAllNodesSync, traverseToMaximalExtent } from '@utils/misc';
import { isAuroraEngine } from 'src/aws/rds-engines';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import { getDirectiveNames, getIsDirective, getNestedDirectiveReferences } from '@utils/directives';
import { DIRECTIVES_WITHOUT_PROJECT_FILES } from './built-in-directives';
import { getNestedSecretReferences } from './secret-references';
import { requireApexDomain } from '@utils/domains';
import { recordConfigResources } from '@utils/telemetry-context';
import { startTiming } from '@utils/timings';
import { ConfigResolver, type ConfigResolverContext } from './config-resolver';
import { getAuthoredOverrides } from './normalized-resource';
import { getAlarmsToBeAppliedToResource, isGlobalAlarmEligibleForStack } from './utils/alarms';
import { DEFAULT_TEST_LISTENER_PORT } from './utils/application-load-balancers';
import { normalizeCustomDomains } from './utils/custom-domains';
import { resolveDatabaseDeletionProtection } from './utils/database-deletion-protection';
import { cdnNeedsOriginRequestLambda } from './utils/cdn';
import { buildConvexNestedResources, getConvexSecretName } from './utils/convex';
import { getStacktapeOriginRequestLambdaIamStatement } from './utils/iam';
import { resolveReleaseCommand } from './utils/release-commands';
import { applyPreviewDefaults, type PreviewDefaults } from './utils/preview-defaults';
import { type SleepOffForProduction, turnOffSleepOnProduction } from './utils/production-sleep';
import { RELEASE_IMAGE_CONTAINER_NAME } from '@stacktape/naming/workload-names';

/** The last part of the name of the task that runs the release command of a function or a server-rendered site. */
const RELEASE_TASK_IDENTIFIER = 'releaseTask';
/** A migration tool that compiles TypeScript first needs more than the smallest task. */
const RELEASE_TASK_RESOURCES = { cpu: 1, memory: 2048 } as const;
import {
  getBatchJobTriggerLambdaAccessControl,
  getBatchJobTriggerLambdaEnvironment,
  getLambdaHandler,
  getLambdaRuntime,
  getStacktapeServiceLambdaAlarmNotificationInducedStatements,
  getStacktapeServiceLambdaReleaseCommandStatements,
  getStacktapeServiceLambdaCustomResourceInducedStatements,
  getStacktapeServiceLambdaCustomTaggingInducedStatement,
  getStacktapeServiceLambdaNatFailoverStatements,
  getStacktapeServiceLambdaEcsRedeployInducedStatements,
  getStacktapeServiceLambdaEnvironment,
  getStacktapeServiceLambdaIssueDetectionStatements,
  getStacktapeServiceLambdaPermissionsBoundaryStatements,
  getStacktapeServiceLambdaTracingStatements,
  getStacktapeServiceLambdaUptimeMonitoringStatements
} from './utils/lambdas';
import { mergeStacktapeDefaults } from './utils/misc';
import { getLambdaTracingInstrumentation, resolveEffectiveTracing } from './utils/tracing';
import { validateSyntheticTest } from './utils/synthetic-tests';
import { MAX_UPTIME_CHECKS_PER_STACK, resolveUptimeCheckRegions, validateUptimeCheck } from './utils/uptime-checks';
import { buildNextjsWebNestedResources } from './utils/nextjs-webs';
import { buildSsrWebNestedResources } from './utils/ssr-webs';
import { runInitialValidations, validateConfigStructure, validateGuardrails } from './utils/validation';
import { consoleOnlyFeaturesError, findConsoleOnlyFeatures } from './utils/console-features';
import {
  isResourceTypeExcludedInDevMode,
  selectWorkloadsDeployedInDevMode,
  withBastionsForRemoteResources,
  withSourceMapsInPackage
} from '@domain-services/config-manager/dev-mode';
import type { StacktapeConfig } from '@stacktape/config';
import type { ApplicationLoadBalancerAlarm, HttpApiGatewayAlarm } from '@stacktape/config/alarms';
import type { ApplicationLoadBalancerListener } from '@stacktape/config/application-load-balancers';
import type {
  CdnBucketRoute,
  CdnForwardingOptions,
  CdnHttpApiGatewayRoute,
  CdnLambdaFunctionRoute,
  CdnLoadBalancerRoute
} from '@stacktape/config/cdn';
import type {
  ContainerWorkloadHttpApiIntegration,
  ContainerWorkloadHttpApiIntegrationProps,
  ContainerWorkloadServiceConnectIntegration,
  ContainerWorkloadServiceConnectIntegrationProps,
  S3Integration
} from '@stacktape/config/events';
import type { MongoDbAtlasProvider, UpstashProvider } from '@stacktape/config/providers';
import type { DomainConfiguration, StackConfig, StackOutput } from '@stacktape/config/shared';
import { DEFAULT_NAT_INSTANCE_SIZE } from './utils/nat';
import { resolveConnectToList } from './utils/resource-references';
import type { WebServiceAlbLoadBalancing, WebServiceNlbLoadBalancing } from '@stacktape/config/web-services';
import { configErrors } from './errors';
import type { StackContext } from '@domain-services/stack-context';
import type { ConfigManagerInitContext, SecurityScanningContext } from './context';
import type { HelperLambdaDetails } from '@utils/helper-lambdas';
import { CliError } from '@utils/errors';
import { canonicalizeEmailIdentity } from '@domain-services/email-sender-manager/identity';
import {
  assessSecurityPosture,
  resolveSecurityScanningPolicy,
  type SecurityScanningPolicy
} from './utils/security-posture';

/**
 * A CDN-capable resource whose `cdn` block is present, as proved by reading `cdn.enabled` off it. Only the block
 * itself is promised: everything inside it stays as optional as the user authored it.
 */
type ResourceWithEnabledCdn = StpCdnCompatibleResource & { cdn: NonNullable<StpCdnCompatibleResource['cdn']> };

/**
 * What project-name discovery already loaded. Full initialization reuses it instead of loading the configuration
 * again, because a TypeScript configuration is user code that must execute exactly once per invocation.
 */
type DiscoveredConfig = {
  finalTransform: FinalTransform | null;
  rawConfig: StacktapeConfig | null;
  source: Pick<ConfigResolverContext, 'configPath' | 'presetConfig' | 'workingDir'>;
  transforms: { [logicalName: string]: CfResourceTransform };
};

export class ConfigManager {
  /** Null until `init` has read the configuration, and after `reset`. */
  config: StacktapeConfig | null;
  rawConfig: StacktapeConfig | null;
  name = this.constructor.name;
  configResolver = new ConfigResolver();
  globalConfigGuardrails: GuardrailDefinition[] = [];
  globalConfigDeploymentNotifications: DeploymentNotificationDefinition[] = [];
  globalConfigAlarms: AlarmDefinition[] = [];
  transforms: { [logicalName: string]: CfResourceTransform } = {};
  finalTransform: FinalTransform | null = null;
  #stackContext: StackContext | undefined;
  #helperLambdaDetails: HelperLambdaDetails | undefined;
  #securityScanning: SecurityScanningContext = {};
  #consoleStageType: ConfigManagerInitContext['consoleStageType'];
  /** What the Console knows of the stage, for the guardrails that stop production stages only. */
  #consoleStageTypes: Pick<ConfigManagerInitContext, 'consoleStageType' | 'deployedStageType'> = {};
  #consoleConnected = true;
  #permissionsBoundaryArn: string | undefined;
  /** Names chosen in `customDomains` under stacktape-app.com, lifted out of the configuration's lists. */
  #chosenStacktapeAppDomains: ChosenStacktapeAppDomains = new Map();
  #previewDefaults: PreviewDefaults | undefined;
  #sleepOffForProduction: SleepOffForProduction | undefined;
  #discoveredConfig: DiscoveredConfig | undefined;
  #cliRemoteResourceNames: readonly string[] = [];
  #devAutoRemoteResourceNames: readonly string[] = [];
  #devSkippedFunctionNames: ReadonlySet<string> = new Set();
  /**
   * Secrets and SSM parameters reported as missing, so their references resolve to placeholders: `validate` checks the
   * rest of the template, and `deploy` builds the template it asks for confirmation with before it creates them.
   */
  #secretsReportedMissing = new Set<string>();
  #ssmParamsReportedMissing = new Set<string>();
  #devNetworkPlacement: DevNetworkPlacement | undefined;
  #devTrustStatement: DeveloperTrustStatement | undefined;
  #devPublicEndpoints: ReadonlyMap<string, DevPublicEndpointSpec> = new Map();

  private get stackContext(): StackContext {
    if (!this.#stackContext) {
      throw new Error('Config manager was used before its stack context was initialized.');
    }
    return this.#stackContext;
  }

  setStackContext = (stackContext: StackContext) => {
    // Copies accessors as accessors: `package` reads the account and the stack hash only when something needs them.
    this.#stackContext = Object.freeze(
      Object.defineProperties({} as StackContext, Object.getOwnPropertyDescriptors(stackContext))
    );
  };

  private get helperLambdaDetails(): HelperLambdaDetails {
    if (!this.#helperLambdaDetails) {
      throw new Error('Config manager was used before helper Lambda details were initialized.');
    }
    return this.#helperLambdaDetails;
  }

  /**
   * Loads only the raw config (without directives resolution or validation).
   * Used to extract projectName before full initialization.
   */
  loadRawConfigOnly = async ({ context }: { context: ConfigResolverContext }) => {
    this.#discoveredConfig = undefined;
    // A local path triggers discovery. The resolver still applies its existing input precedence, so a preset or
    // template present in the same context may supply the discovered configuration.
    if (context.configPath) {
      const endTiming = startTiming('config:load-raw');
      await this.configResolver.loadRawConfig({ context });
      endTiming();
      this.#discoveredConfig = {
        finalTransform: this.configResolver.finalTransform,
        rawConfig: this.configResolver.rawConfig,
        source: {
          configPath: context.configPath,
          presetConfig: context.presetConfig,
          workingDir: context.workingDir
        },
        transforms: this.configResolver.transforms
      };
    }
  };

  init = async ({ configRequired = true, context }: { configRequired: boolean; context: ConfigManagerInitContext }) => {
    const { configPath, presetConfig } = context.resolver;
    const loadConfigFileActivity = operationProgress.start({
      kind: 'LOAD_CONFIG_FILE',
      title: 'Loading configuration',
      phase: 'INITIALIZE'
    });
    if (!presetConfig && !configPath && configRequired) {
      throw configErrors.configFileMissing();
    }

    // Preserve the legacy optional-config behavior: a preset config is only consumed when the command requires
    // configuration. For optional commands, a preset takes precedence over (and suppresses) local-path discovery.
    const shouldLoadConfig = configRequired || Boolean(!presetConfig && configPath);

    // Initialization is staged on a plain candidate manager and published only once every validation passed. A
    // configuration that fails validation therefore leaves this manager exactly as project-name discovery left it,
    // and the next attempt starts from a resolver without the failed attempt's directive registrations and results.
    const candidate = new ConfigManager();
    candidate.setStackContext(context.stack);
    candidate.#helperLambdaDetails = context.helperLambdaDetails;
    candidate.#cliRemoteResourceNames = [...(context.resolver.builtInDirectives.cliArgs.remoteResources ?? [])];
    candidate.#securityScanning = context.securityScanning ?? {};
    candidate.#consoleStageType = context.consoleStageType;
    candidate.#consoleStageTypes = {
      consoleStageType: context.consoleStageType,
      deployedStageType: context.deployedStageType
    };
    candidate.#consoleConnected = context.consoleConnected ?? true;
    candidate.#permissionsBoundaryArn = context.permissionsBoundaryArn;
    // Reuse what discovery loaded rather than loading the configuration again, so a TypeScript config and its
    // transform side channel are produced by exactly one execution of the user's module.
    const discoveredConfig = this.#getDiscoveredConfigFor(context.resolver);
    if (discoveredConfig) {
      candidate.configResolver.rawConfig = discoveredConfig.rawConfig;
      candidate.configResolver.transforms = discoveredConfig.transforms;
      candidate.configResolver.finalTransform = discoveredConfig.finalTransform;
    }
    candidate.configResolver.setContext(context.resolver);
    candidate.configResolver.registerBuiltInDirectives();

    if (shouldLoadConfig) {
      if (!candidate.configResolver.rawConfig) {
        await candidate.configResolver.loadRawConfig({ context: context.resolver });
      }
      candidate.transforms = candidate.configResolver.transforms;
      candidate.finalTransform = candidate.configResolver.finalTransform;
      candidate.configResolver.registerUserDirectives(candidate.configResolver.rawConfig?.directives || []);
      const endResolve = startTiming('config:resolve');
      await candidate.configResolver.loadResolvedConfig();
      endResolve();
      candidate.config = candidate.configResolver.resolvedConfig;
      candidate.rawConfig = candidate.configResolver.rawConfig;
      const endValidate = startTiming('config:validate');
      await validateConfigStructure({ config: candidate.config, configPath });
      if (candidate.config) {
        const { resources, chosen } = liftChosenStacktapeAppDomains(candidate.config.resources);
        candidate.config = { ...candidate.config, resources };
        candidate.#chosenStacktapeAppDomains = chosen;
      }
      candidate.#sleepOffForProduction = turnOffSleepOnProduction({
        configManager: candidate,
        rawConfig: candidate.rawConfig,
        stack: context.stack,
        consoleStageType: context.consoleStageType?.()
      });
      if (context.preview) {
        candidate.#previewDefaults = applyPreviewDefaults({
          context: context.preview,
          configManager: candidate,
          rawConfig: candidate.rawConfig,
          stack: context.stack,
          consoleStageType: context.consoleStageType?.()
        });
      }
      runInitialValidations({ configManager: candidate, stackContext: candidate.stackContext });
      if (!candidate.#consoleConnected) {
        const consoleOnlyFeatures = findConsoleOnlyFeatures(candidate);
        if (consoleOnlyFeatures.length) throw consoleOnlyFeaturesError(consoleOnlyFeatures);
      } else {
        candidate.#assertChosenStacktapeAppDomainsUsed();
      }
      endValidate();
    }

    this.#publishInitializedConfig(candidate);
    this.#discoveredConfig = undefined;

    loadConfigFileActivity.succeed();
  };

  #getDiscoveredConfigFor = (context: ConfigResolverContext): DiscoveredConfig | undefined => {
    const discoveredConfig = this.#discoveredConfig;
    const source = discoveredConfig?.source;
    return source &&
      source.configPath === context.configPath &&
      source.presetConfig === context.presetConfig &&
      source.workingDir === context.workingDir
      ? discoveredConfig
      : undefined;
  };

  /**
   * Publishes a validated candidate as this manager's state in one synchronous step. The global configuration arrays
   * are deliberately left alone: they are loaded separately and initialization does not own them.
   */
  #publishInitializedConfig = (candidate: ConfigManager) => {
    this.configResolver = candidate.configResolver;
    this.config = candidate.config;
    recordConfigResources(candidate.config?.resources);
    this.rawConfig = candidate.rawConfig;
    this.transforms = candidate.transforms;
    this.finalTransform = candidate.finalTransform;
    this.#stackContext = candidate.#stackContext;
    this.#helperLambdaDetails = candidate.#helperLambdaDetails;
    this.#securityScanning = candidate.#securityScanning;
    this.#consoleStageTypes = candidate.#consoleStageTypes;
    this.#consoleConnected = candidate.#consoleConnected;
    this.#permissionsBoundaryArn = candidate.#permissionsBoundaryArn;
    this.#chosenStacktapeAppDomains = candidate.#chosenStacktapeAppDomains;
    this.#cliRemoteResourceNames = candidate.#cliRemoteResourceNames;
    this.#previewDefaults = candidate.#previewDefaults;
    this.#sleepOffForProduction = candidate.#sleepOffForProduction;
  };

  /** The configuration, for what needs it read first. */
  get loadedConfig(): StacktapeConfig {
    if (!this.config) throw new Error('The configuration has not been read yet.');
    return this.config;
  }

  /**
   * Whether this command uses the Stacktape Console. Without it the stack gets no `*.stacktape-app.com` default domains
   * (HTTP APIs and CDNs use their AWS URLs) and no Console reporting.
   */
  get consoleConnected() {
    return this.#consoleConnected;
  }

  get permissionsBoundaryArn() {
    return this.#permissionsBoundaryArn;
  }

  /** What a preview deploy added to the configuration; `undefined` when the command is not a preview deploy. */
  get previewDefaults() {
    return this.#previewDefaults;
  }

  /** The config's `sleep`, left out because the stage counts as production; `undefined` when nothing was left out. */
  get sleepOffForProduction() {
    return this.#sleepOffForProduction;
  }

  reset = () => {
    this.configResolver.reset();
    this.config = null;
    this.rawConfig = null;
    this.globalConfigGuardrails = [];
    this.globalConfigDeploymentNotifications = [];
    this.globalConfigAlarms = [];
    // Transforms belong to the configuration that declared them. `init` only reassigns them for a defineConfig-style
    // TypeScript config, so without clearing them here a later YAML configuration would inherit the previous one's.
    this.transforms = {};
    this.finalTransform = null;
    this.#stackContext = undefined;
    this.#helperLambdaDetails = undefined;
    this.#securityScanning = {};
    this.#consoleStageTypes = {};
    this.#consoleConnected = true;
    this.#permissionsBoundaryArn = undefined;
    this.#chosenStacktapeAppDomains = new Map();
    this.#previewDefaults = undefined;
    this.#sleepOffForProduction = undefined;
    this.#cliRemoteResourceNames = [];
    this.#devAutoRemoteResourceNames = [];
    this.#devSkippedFunctionNames = new Set();
    this.#secretsReportedMissing = new Set();
    this.#ssmParamsReportedMissing = new Set();
    this.#devNetworkPlacement = undefined;
    this.#devTrustStatement = undefined;
    this.#devPublicEndpoints = new Map();
    this.#discoveredConfig = undefined;
  };

  /** Set by `stacktape dev` before it synthesizes the dev stack; see `DevNetworkPlacement`. */
  setDevNetworkPlacement = (placement: DevNetworkPlacement | undefined) => {
    this.#devNetworkPlacement = placement;
  };

  /**
   * Set by `stacktape dev` before it synthesizes the dev stack: locally emulatable resources that the dev stack deploys
   * although nothing names them remote, because a deployed resource needs them (a DynamoDB stream trigger reads the
   * deployed table's stream).
   */
  setDevAutoRemoteResources = (names: readonly string[]) => {
    this.#devAutoRemoteResourceNames = [...names];
  };

  /**
   * Set by `stacktape dev` before it synthesizes the dev stack: the functions left out of the session. The dev stack
   * keeps them, so references to them resolve, but without their triggers.
   */
  setDevSkippedFunctions = (names: Iterable<string>) => {
    this.#devSkippedFunctionNames = new Set(names);
  };

  get devSkippedFunctionNames(): ReadonlySet<string> {
    return this.#devSkippedFunctionNames;
  }

  /**
   * Batch jobs and AgentCore runtimes run in AWS and cannot be selected. A session that leaves out functions works on
   * part of the backend and leaves them out too: the dev stack keeps the images they run (`decideSkippedImages`).
   */
  get devSkipsRemoteImages(): boolean {
    return this.#devSkippedFunctionNames.size > 0;
  }

  /**
   * Set by `stacktape dev` before it synthesizes the dev stack: the trust in the developer that the roles of locally
   * running containers get, so that AWS accepts it while the stack deploys.
   */
  setDevTrustStatement = (statement: DeveloperTrustStatement | undefined) => {
    this.#devTrustStatement = statement;
  };

  /**
   * Set by `stacktape dev` before it synthesizes the dev stack: the local resources that have a public endpoint in the
   * dev stack, those the deployed stack has and those this session makes public. References from the dev stack to their
   * public address resolve to the endpoint (see `getDevPublicEndpointParamIntrinsic`), whose transport decides the
   * address.
   */
  setDevPublicEndpoints = (endpoints: ReadonlyMap<string, DevPublicEndpointSpec>) => {
    this.#devPublicEndpoints = new Map(endpoints);
  };

  get devPublicEndpoints(): ReadonlyMap<string, DevPublicEndpointSpec> {
    return this.#stackContext?.command === 'dev' ? this.#devPublicEndpoints : new Map();
  }

  /** The transport of the public endpoint of `name`; only for a name `isDevPublicEndpoint` accepts. */
  getDevPublicEndpointTransport = (name: string) => this.devPublicEndpoints.get(name)?.transport ?? 'serverless';

  /**
   * Whether references from the dev stack to `name` mean its public endpoint: it has one, and it is still a resource
   * that can have one. An endpoint stays until the stage is deleted, so a resource whose name another type took since
   * (a bucket `files` that replaced a web service `files`) keeps its own references.
   */
  isDevPublicEndpoint = (name: string) => {
    if (!this.devPublicEndpoints.has(name)) return false;
    const resourceType = (this.findResourceInConfig({ nameChain: name }).resource as { type?: string } | undefined)
      ?.type;
    return Boolean(resourceType && isPublicEndpointResourceType(resourceType));
  };

  validateGuardrails = ({ hasConfig }: { hasConfig: boolean }) =>
    validateGuardrails({
      configManager: this,
      guardrails: this.guardrails,
      hasConfig,
      stackContext: this.stackContext,
      isProduction: isProductionForGuardrails({
        stageName: this.stackContext.stage,
        configStageType: this.config?.stackConfig?.stageType,
        deployedStageType: this.#consoleStageTypes.deployedStageType?.(),
        consoleStageType: this.#consoleStageTypes.consoleStageType?.()
      })
    });

  /** The organization's alarms, notifications and guardrails; there are none without the Console. */
  loadGlobalConfig = async () => {
    if (!this.#consoleConnected) return;
    this.applyGlobalConfig(await stacktapeTrpcApiManager.apiClient.globalConfig());
  };

  /** Applies the organization's alarms, deployment notifications and guardrails. Needs the stack context from `init`. */
  applyGlobalConfig = (globalConfig: GlobalConfigResponse) => {
    // The Console wire format still calls channels `notificationTargets` and attaches full console
    // channels. Config-language alarms use `notificationChannels`; console-attached channels become
    // `console-channel` references resolved by the Console at delivery time, so channel credentials
    // never enter the customer-side alarm payload.
    this.globalConfigAlarms = (globalConfig.alarms || [])
      .filter((alarm) =>
        isGlobalAlarmEligibleForStack({
          alarm,
          projectName: this.stackContext.projectName,
          stage: this.stackContext.stage
        })
      )
      .map((wireAlarm) => {
        const { notificationTargets, ...alarm } = wireAlarm;
        return {
          ...alarm,
          notificationChannels: (notificationTargets || []).map(({ name }) => ({
            type: 'console-channel',
            properties: { channelName: name }
          }))
        } as unknown as AlarmDefinition;
      });
    this.globalConfigDeploymentNotifications = (globalConfig.deploymentNotifications ||
      []) as DeploymentNotificationDefinition[];
    const parsedGuardrails = guardrailDefinitionSchema.array().safeParse(globalConfig.guardrails || []);
    if (!parsedGuardrails.success) {
      throw new CliError({
        category: 'GUARDRAIL',
        code: 'GUARDRAIL_DEFINITION_INVALID',
        message: 'Your organization has an invalid guardrail definition.',
        hints: 'Ask an organization administrator to review and save the guardrail again in Stacktape Console.'
      });
    }
    this.globalConfigGuardrails = parsedGuardrails.data;
    // this.alarms = this.alarms.concat(getGlobalConfigDefinedAlarms({ globalConfigAlarms: this.globalConfigAlarms }));
  };

  resolveDirectives = async <T>(params: {
    itemToResolve: unknown;
    resolveRuntime: boolean;
    useLocalResolve?: boolean;
  }): Promise<T> => {
    return this.configResolver.resolveDirectives(params);
  };

  invalidatePotentiallyChangedDirectiveResults = () => {
    // currently we consider runtime directives the ones that potentially changed
    this.configResolver.invalidateRuntimeDirectiveResults();
  };

  findResourceInConfig = ({ nameChain }: { nameChain: string | string[] }) => {
    const chain = typeof nameChain === 'string' ? nameChain.split('.') : nameChain;
    const configParent = this.allConfigResources.find(({ name }) => name === chain[0]);

    const { resultValue, restPath, validPath } = traverseToMaximalExtent(
      { [chain[0]]: configParent },
      chain.join('._nestedResources.')
    );

    return {
      resource: resultValue as StpResource,
      validPath,
      restPath,
      fullyResolved: !restPath
    };
  };

  findImmediateParent = ({ nameChain }: { nameChain: string | string[] }) => {
    const chain = typeof nameChain === 'string' ? nameChain.split('.') : nameChain;
    return this.findResourceInConfig({ nameChain: chain.slice(0, -1) }).resource;
  };

  /**
   * Flattens every authored resource of one type into the shape the CLI works with: the authored properties raised to
   * the top level, plus the resource's identity, plus the defaults for that type.
   *
   * Selecting on the discriminator narrows the authored definition, so the properties spread here are the ones that
   * resource type really declares. Families needing more than authored properties and identity — a Lambda's `handler`,
   * a service's `_nestedResources` — add it in their own getter.
   *
   * The result is a `DefaultedResource` rather than a `NormalizedResource`: everything returned here has been through
   * `mergeStacktapeDefaults`, so the properties that resource type declares a default for are present. For the
   * majority of types the table is empty and the two shapes are identical.
   */
  private getResourcesFromConfig = <TResourceType extends StacktapeResourceType>(
    resourceType: TResourceType
  ): DefaultedResource<TResourceType>[] => {
    return Object.entries(this.loadedConfig.resources)
      .filter((entry): entry is [string, ResourceDefinitionOf<TResourceType>] => entry[1].type === resourceType)
      .map(([name, definition]) => ({
        name: getStpNameForResource({ nameChain: [name] }),
        // The filter above proved these equal `definition.type`, and naming the parameter keeps the narrowing.
        type: resourceType,
        overrides: getAuthoredOverrides(definition),
        configParentResourceType: resourceType,
        nameChain: [name],
        ...definition.properties
      }))
      .map(mergeStacktapeDefaults);
  };

  private get globallyUniqueStackHash() {
    return this.stackContext.globallyUniqueStackHash;
  }

  get mongoDbAtlasProvider() {
    return this.loadedConfig.providerConfig?.mongoDbAtlas as MongoDbAtlasProvider;
  }

  get requireAtlasCredentialsParameter() {
    return this.atlasMongoClusters?.length && !this.mongoDbAtlasProvider?.privateKey;
  }

  get upstashProvider() {
    return this.loadedConfig.providerConfig?.upstash as UpstashProvider;
  }

  get requireUpstashCredentialsParameter() {
    return this.upstashRedisDatabases?.length && !this.upstashProvider?.apiKey;
  }

  get deploymentConfig() {
    return {
      disableS3TransferAcceleration: !this.isS3TransferAccelerationAvailableInDeploymentRegion,
      ...this.config?.deploymentConfig
    };
  }

  get agentCoreRuntimes() {
    return this.getResourcesFromConfig('agentcore-runtime').map((runtime) => ({
      ...runtime,
      jobName: getJobName({ workloadName: runtime.name, workloadType: runtime.type }),
      configParentResourceType: 'agentcore-runtime' as const
    }));
  }

  get agentCoreMemories() {
    return this.getResourcesFromConfig('agentcore-memory');
  }

  get agentCoreGateways() {
    return this.getResourcesFromConfig('agentcore-gateway');
  }

  get agentCoreBrowsers() {
    return this.getResourcesFromConfig('agentcore-browser');
  }

  get agentCoreCodeInterpreters() {
    return this.getResourcesFromConfig('agentcore-code-interpreter');
  }

  get functions() {
    const isDevStack = this.#stackContext?.command === 'dev';
    return this.getResourcesFromConfig('function').map(({ name, packaging: configuredPackaging, ...definition }) => {
      const withoutTriggers = isDevStack && this.#devSkippedFunctionNames.has(name);
      const packaging = isDevStack ? withSourceMapsInPackage(configuredPackaging) : configuredPackaging;
      return {
        ...definition,
        name,
        type: 'function',
        packaging,
        artifactName: name,
        handler: getLambdaHandler({
          name,
          packaging,
          workingDir: this.stackContext.workingDir,
          runtime: definition.runtime
        }),
        resourceName: awsResourceNames.lambda(name, this.stackContext.stackName),
        cfLogicalName: cfLogicalNames.lambda(name),
        aliasLogicalName:
          (definition.deployment || definition.provisionedConcurrency) && cfLogicalNames.lambdaStpAlias(name),
        events: withoutTriggers ? [] : definition.events || [],
        configParentResourceType: 'function'
      } as StpLambdaFunction;
    });
  }

  /**
   * Durable workflows: Lambda functions with `DurableConfig`. Each one always has the version publisher and the
   * `stp-live` alias, because AWS refuses unqualified invocations of a durable function and pins each run to the
   * version that started it.
   */
  get durableWorkflows(): StpDurableWorkflow[] {
    const isDevStack = this.#stackContext?.command === 'dev';
    return this.getResourcesFromConfig('durable-workflow').map(
      ({ name, packaging: authoredPackaging, runTimeout, historyRetentionDays, ...definition }) => {
        const configuredPackaging = withBundledDurableSdk(authoredPackaging);
        const packaging = isDevStack ? withSourceMapsInPackage(configuredPackaging) : configuredPackaging;
        return {
          ...definition,
          name,
          type: 'durable-workflow',
          packaging,
          artifactName: name,
          handler: getLambdaHandler({
            name,
            packaging,
            workingDir: this.stackContext.workingDir,
            runtime: definition.runtime
          }),
          resourceName: awsResourceNames.lambda(name, this.stackContext.stackName),
          cfLogicalName: cfLogicalNames.lambda(name),
          aliasLogicalName: cfLogicalNames.lambdaStpAlias(name),
          runTimeout,
          historyRetentionDays,
          events: definition.events || [],
          configParentResourceType: 'durable-workflow'
        };
      }
    );
  }

  /**
   * Each durable workflow as the Lambda function it compiles to, for everything that treats it like a function:
   * packaging, events, fast deployment and the function resolver. `durableConfig` marks it as a workflow there.
   */
  get durableWorkflowFunctions(): StpLambdaFunction[] {
    return this.durableWorkflows.map(
      ({ type: _type, runTimeout, historyRetentionDays, ...workflow }): StpLambdaFunction => ({
        ...workflow,
        type: 'function',
        durableConfig: { runTimeout, historyRetentionDays }
      })
    );
  }

  get containerWorkloads(): StpContainerWorkload[] {
    const fromConvex = this.convexes.flatMap((c) => {
      const out: StpContainerWorkload[] = [c._nestedResources.backendContainerWorkload];
      if (c._nestedResources.dashboardContainerWorkload) {
        out.push(c._nestedResources.dashboardContainerWorkload);
      }
      return out;
    });
    return [...this.getResourcesFromConfig('multi-container-workload'), ...fromConvex];
  }

  get batchJobs() {
    return this.getResourcesFromConfig('batch-job').map((batchJob) => {
      const artifactName = 'batchJobTriggerLambda';
      const helperLambdaData = this.helperLambdaDetails.batchJobTriggerLambda;
      const triggerLambdaIdentifier: keyof StpBatchJob['_nestedResources'] = 'triggerFunction';
      const triggerLambdaStpName = getStpNameForResource({
        nameChain: [...batchJob.nameChain, triggerLambdaIdentifier],
        parentResourceType: batchJob.type
      });
      return {
        ...batchJob,
        _nestedResources: {
          [triggerLambdaIdentifier]: {
            nameChain: [...batchJob.nameChain, triggerLambdaIdentifier],
            name: triggerLambdaStpName,
            packaging: { type: 'helper-lambda', properties: helperLambdaData },
            type: 'function',
            resourceName: awsResourceNames.lambda(triggerLambdaStpName, this.stackContext.stackName),
            cfLogicalName: cfLogicalNames.lambda(triggerLambdaStpName),
            artifactName,
            artifactPath: helperLambdaData.artifactPath,
            handler: helperLambdaData.handler,
            configParentResourceType: batchJob.configParentResourceType,
            timeout: 10,
            runtime: 'nodejs22.x' as const,
            events: batchJob.events || [],
            environment: getBatchJobTriggerLambdaEnvironment({
              stackName: this.stackContext.stackName,
              batchJobName: batchJob.name
            }),
            iamRoleStatements: getBatchJobTriggerLambdaAccessControl({ batchJobName: batchJob.name })
          } as StpHelperLambdaFunction
        }
      } as StpBatchJob;
    });
  }

  get buckets() {
    const fromConvex = this.convexes.flatMap((c) => [
      c._nestedResources.modulesBucket,
      c._nestedResources.filesBucket,
      c._nestedResources.searchBucket,
      c._nestedResources.exportsBucket,
      c._nestedResources.snapshotImportsBucket
    ]);
    return [...this.getResourcesFromConfig('bucket'), ...fromConvex];
  }

  get hostingBuckets() {
    return this.getResourcesFromConfig('hosting-bucket').map(
      (hostingBucket: Omit<StpHostingBucket, '_nestedResources'>) => {
        const nestedBucketIdentifier: keyof StpHostingBucket['_nestedResources'] = 'bucket';

        const {
          name: _n,
          type,
          uploadDirectoryPath,
          customDomains,
          disableUrlNormalization,
          edgeFunctions,
          errorDocument,
          hostingContentType,
          indexDocument,
          injectEnvironment: _injectEnvironment,
          writeDotenvFilesTo: _writeDotenvFilesTo,
          useFirewall,
          fileOptions,
          configParentResourceType,
          nameChain,
          routeRewrites,
          excludeFilesPatterns,
          build: _build,
          dev: _dev,
          ..._restProps
        } = hostingBucket;
        // props check constant ensures full destructuring of web service props
        const _propsCheck: Record<string, never> = _restProps;
        return {
          ...hostingBucket,
          _nestedResources: {
            [nestedBucketIdentifier]: {
              nameChain: [...nameChain, nestedBucketIdentifier],
              name: getStpNameForResource({
                nameChain: [...nameChain, nestedBucketIdentifier],
                parentResourceType: type
              }),
              type: 'bucket',
              configParentResourceType,
              directoryUpload: {
                directoryPath: uploadDirectoryPath,
                headersPreset: hostingContentType || 'static-website',
                fileOptions,
                excludeFilesPatterns
              },
              cdn: {
                enabled: true,
                customDomains,
                disableUrlNormalization,
                edgeFunctions,
                errorDocument,
                indexDocument,
                rewriteRoutesForSinglePageApp: hostingContentType === 'single-page-app',
                useFirewall,
                routeRewrites
              }
            }
          }
        } as StpHostingBucket;
      }
    );
  }

  get databases() {
    const topLevel = this.getResourcesFromConfig('relational-database').map((database) => ({
      ...database,
      // As written in the config, for `mayRemoveDatabaseProtection`.
      deletionProtectionSetting: database.deletionProtection,
      deletionProtection: resolveDatabaseDeletionProtection({
        deletionProtection: database.deletionProtection,
        stageName: this.stackContext.stage,
        explicitStageType: this.stackConfig.stageType,
        consoleStageType: this.consoleStageType
      })
    }));
    const fromConvex = this.convexes.map((c) => c._nestedResources.database).filter(Boolean);
    return [...topLevel, ...fromConvex];
  }

  get convexes() {
    return this.getResourcesFromConfig('convex').map((convex): StpConvex => ({
      ...convex,
      _nestedResources: buildConvexNestedResources({ convex, stackContext: this.stackContext })
    }));
  }

  get efsFilesystems() {
    return this.getResourcesFromConfig('efs-filesystem');
  }

  get dynamoDbTables() {
    return this.getResourcesFromConfig('dynamo-db-table');
  }

  get applicationLoadBalancers(): StpApplicationLoadBalancer[] {
    const topLevel = this.getResourcesFromConfig('application-load-balancer').map((resource) => ({
      ...resource,
      customDomains: normalizeCustomDomains({ customDomains: resource.customDomains })
    }));
    const fromConvex = this.convexes.map((c) => ({
      ...c._nestedResources.loadBalancer,
      customDomains: normalizeCustomDomains({
        customDomains: c._nestedResources.loadBalancer.customDomains as
          | (string | DomainConfiguration)[]
          | null
          | undefined
      })
    }));
    return [...topLevel, ...fromConvex];
  }

  get httpApiGateways() {
    return this.getResourcesFromConfig('http-api-gateway');
  }

  get websocketApiGateways() {
    return this.getResourcesFromConfig('websocket-api-gateway');
  }

  get appsyncApis(): StpAppSyncApi[] {
    return this.getResourcesFromConfig('appsync-api');
  }

  get eventBuses() {
    return this.getResourcesFromConfig('event-bus');
  }

  get bastions() {
    return this.getResourcesFromConfig('bastion');
  }

  get stateMachines() {
    return this.getResourcesFromConfig('state-machine');
  }

  get customResourceDefinitions() {
    return this.getResourcesFromConfig('custom-resource-definition').map((customResourceDefinition) => {
      const customResourceFunctionIdentifier: keyof StpCustomResourceDefinition['_nestedResources'] = 'backingFunction';
      const stpName = getStpNameForResource({
        nameChain: [...customResourceDefinition.nameChain, customResourceFunctionIdentifier],
        parentResourceType: customResourceDefinition.type
      });
      return {
        ...customResourceDefinition,
        _nestedResources: {
          backingFunction: {
            ...customResourceDefinition,
            nameChain: [...customResourceDefinition.nameChain, customResourceFunctionIdentifier],
            type: 'function',
            name: stpName,
            handler: getLambdaHandler({
              name: stpName,
              packaging: customResourceDefinition.packaging,
              workingDir: this.stackContext.workingDir,
              runtime: customResourceDefinition.runtime
            }),
            resourceName: awsResourceNames.lambda(stpName, this.stackContext.stackName),
            cfLogicalName: cfLogicalNames.lambda(stpName),
            artifactName: stpName,
            events: []
          }
        }
      } as StpCustomResourceDefinition;
    });
  }

  get customResourceInstances() {
    return this.getResourcesFromConfig('custom-resource-instance');
  }

  get userPools() {
    return this.getResourcesFromConfig('user-auth-pool');
  }

  get atlasMongoClusters() {
    return this.getResourcesFromConfig('mongo-db-atlas-cluster');
  }

  get redisCaches() {
    return this.getResourcesFromConfig('redis');
  }

  get deploymentScripts() {
    return this.getResourcesFromConfig('deployment-script').map((deploymentScript) => {
      const deploymentScriptFunctionIdentifier: keyof StpDeploymentScript['_nestedResources'] = 'scriptFunction';
      const stpName = getStpNameForResource({
        nameChain: [...deploymentScript.nameChain, deploymentScriptFunctionIdentifier],
        parentResourceType: deploymentScript.type
      });
      return {
        ...deploymentScript,
        _nestedResources: {
          scriptFunction: {
            ...deploymentScript,
            nameChain: [...deploymentScript.nameChain, deploymentScriptFunctionIdentifier],
            name: getStpNameForResource({
              nameChain: [...deploymentScript.nameChain, deploymentScriptFunctionIdentifier],
              parentResourceType: deploymentScript.type
            }),
            handler: getLambdaHandler({
              name: stpName,
              packaging: deploymentScript.packaging,
              workingDir: this.stackContext.workingDir,
              runtime: deploymentScript.runtime
            }),
            resourceName: awsResourceNames.lambda(stpName, this.stackContext.stackName),
            cfLogicalName: cfLogicalNames.lambda(stpName),
            artifactName: stpName,
            type: 'function',
            events: []
          }
        }
      } as StpDeploymentScript;
    });
  }

  get upstashRedisDatabases() {
    return this.getResourcesFromConfig('upstash-redis');
  }

  get stackTracingDefault() {
    return this.loadedConfig.stackConfig?.tracing;
  }

  /** Lambda functions whose effective tracing (stack default + per-resource override) is enabled. */
  get tracedLambdaFunctions() {
    return this.functions.flatMap((lambdaFunction) => {
      const effectiveTracing = resolveEffectiveTracing({
        stackDefault: this.stackTracingDefault,
        resourceOverride: lambdaFunction.tracing,
        resourceName: lambdaFunction.name
      });
      return effectiveTracing.enabled ? [{ ...lambdaFunction, effectiveTracing }] : [];
    });
  }

  /**
   * Traced functions with their instrumentation resolved: the layer + environment when it can be
   * applied, or the reason it cannot (unsupported runtime, region without the layer, wrapper
   * collision). Account-level tracing infrastructure keys off functions that actually get
   * instrumented, not off intent alone.
   */
  get lambdaTracingInstrumentations() {
    return this.tracedLambdaFunctions.map((lambdaFunction) => ({
      ...lambdaFunction,
      ...getLambdaTracingInstrumentation({
        resourceName: lambdaFunction.name,
        runtime: getLambdaRuntime({
          name: lambdaFunction.name,
          packaging: lambdaFunction.packaging,
          runtime: lambdaFunction.runtime
        }),
        region: this.stackContext.region,
        samplingRate: lambdaFunction.effectiveTracing.samplingRate,
        userEnvironment: Object.fromEntries(
          (lambdaFunction.environment || []).map(({ name: varName, value }) => [varName, value])
        ),
        userLayers: lambdaFunction.layers,
        projectName: this.stackContext.projectName,
        stage: this.stackContext.stage
      })
    }));
  }

  get instrumentedLambdaFunctions() {
    return this.lambdaTracingInstrumentations.filter(({ instrumentation }) => instrumentation);
  }

  /** Container workloads (incl. the ones nested in web/private/worker services) with tracing enabled. */
  get tracedContainerWorkloads() {
    return this.allContainerWorkloads.flatMap((workload) => {
      const effectiveTracing = resolveEffectiveTracing({
        stackDefault: this.stackTracingDefault,
        resourceOverride: workload.tracing,
        resourceName: workload.name
      });
      return effectiveTracing.enabled ? [{ ...workload, effectiveTracing }] : [];
    });
  }

  /**
   * Traced workloads that actually receive the collector sidecar. EC2 launch-type tasks run in
   * bridge network mode, where containers do not share localhost, so the sidecar cannot be reached
   * and those workloads are skipped (with a warning at resolve time).
   */
  get instrumentedContainerWorkloads() {
    return this.tracedContainerWorkloads.filter(({ resources }) => !resources.instanceTypes);
  }

  get syntheticTests() {
    return this.getResourcesFromConfig('synthetic-test').map((test) => {
      validateSyntheticTest({ test });
      return test;
    });
  }

  get uptimeChecks() {
    const configuredChecks = this.getResourcesFromConfig('uptime-check');
    if (configuredChecks.length > MAX_UPTIME_CHECKS_PER_STACK) {
      throw configErrors.uptimeChecksLimitExceeded({
        count: configuredChecks.length,
        limit: MAX_UPTIME_CHECKS_PER_STACK
      });
    }
    return configuredChecks.map((check) => {
      const resolved = {
        ...check,
        regions: resolveUptimeCheckRegions({
          configuredRegions: check.regions,
          stackRegion: this.stackContext.region
        })
      };
      validateUptimeCheck({ check: resolved });
      return resolved;
    });
  }

  get edgeLambdaFunctions() {
    return this.getResourcesFromConfig('edge-lambda-function').map((edgeLambda) => {
      const lambdaResourceName = awsResourceNames.edgeLambda(
        edgeLambda.name,
        this.stackContext.stackName,
        this.stackContext.region
      );
      return {
        ...edgeLambda,
        handler: getLambdaHandler({
          name: edgeLambda.name,
          packaging: edgeLambda.packaging,
          workingDir: this.stackContext.workingDir,
          runtime: edgeLambda.runtime
        }),
        resourceName: lambdaResourceName,
        artifactName: edgeLambda.name,
        events: [],
        iamRoleStatements: [
          ...(edgeLambda.iamRoleStatements || []),
          ...getLogGroupPolicyDocumentStatements(
            getLambdaLogResourceArnsForPermissions({
              lambdaResourceName,
              edgeLambda: true
            }),
            false
          )
        ],
        logging: {
          disabled: edgeLambda.logging?.disabled,
          retentionDays: edgeLambda.logging?.retentionDays || 180,
          logClass: edgeLambda.logging?.logClass
        }
      } as StpEdgeLambdaFunction;
    });
  }

  get awsCdkConstructs() {
    return this.getResourcesFromConfig('aws-cdk-construct');
  }

  get sqsQueues() {
    return this.getResourcesFromConfig('sqs-queue');
  }

  get snsTopics() {
    return this.getResourcesFromConfig('sns-topic');
  }

  get kinesisStreams() {
    return this.getResourcesFromConfig('kinesis-stream');
  }

  get kafkaClusters() {
    return this.getResourcesFromConfig('kafka-cluster');
  }

  get deploymentContext(): {
    command: StackContext['command'];
    remoteResourceNames: Set<string>;
    devNetwork?: DevNetworkPlacement;
    devTrustStatement?: DeveloperTrustStatement;
  } {
    const remoteResourceNames = new Set([
      ...this.#cliRemoteResourceNames,
      ...(this.stackContext.command === 'dev' ? this.#devAutoRemoteResourceNames : [])
    ]);
    for (const resource of [
      ...this.databases,
      ...this.redisCaches,
      ...this.dynamoDbTables,
      ...this.openSearchDomains,
      ...this.kafkaClusters
    ]) {
      if ('dev' in resource && resource.dev?.remote) remoteResourceNames.add(resource.name);
    }
    return {
      command: this.stackContext.command,
      remoteResourceNames: withBastionsForRemoteResources({
        remoteResourceNames,
        vpcResourceNames: [...this.databases, ...this.redisCaches, ...this.openSearchDomains].map(({ name }) => name),
        bastionNames: this.bastions.map(({ name }) => name)
      }),
      devNetwork: this.stackContext.command === 'dev' ? this.#devNetworkPlacement : undefined,
      devTrustStatement: this.stackContext.command === 'dev' ? this.#devTrustStatement : undefined
    };
  }

  get kafkaClustersWithLambdaEvents() {
    const remoteNames =
      this.deploymentContext.command === 'dev'
        ? this.deploymentContext.remoteResourceNames
        : new Set(this.kafkaClusters.map(({ name }) => name));
    const used = new Set<string>();
    [
      ...this.functions,
      ...this.durableWorkflowFunctions,
      ...this.deploymentScripts.map(({ _nestedResources }) => _nestedResources.scriptFunction),
      ...this.customResourceDefinitions.map(({ _nestedResources }) => _nestedResources.backingFunction)
    ].forEach((lambda) =>
      lambda.events?.forEach((event) => {
        if (
          event.type === 'kafka-topic' &&
          'kafkaClusterName' in event.properties &&
          event.properties.kafkaClusterName &&
          remoteNames.has(event.properties.kafkaClusterName)
        ) {
          used.add(event.properties.kafkaClusterName);
        }
      })
    );
    return this.kafkaClusters.filter(({ name }) => used.has(name));
  }

  get dsqlDatabases() {
    return this.getResourcesFromConfig('dsql-database');
  }

  get emailSenders() {
    return this.getResourcesFromConfig('email-sender').map((resource) => {
      try {
        return { ...resource, identity: canonicalizeEmailIdentity(resource.identity) };
      } catch (cause) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_EMAIL_SENDER_IDENTITY_INVALID',
          message: `Email sender \`${resource.name}\` has invalid identity \`${resource.identity}\`.`,
          hints: 'Use a domain such as `example.com` or an exact address such as `billing@example.com`.',
          cause
        });
      }
    });
  }

  get webAppFirewalls() {
    return this.getResourcesFromConfig('web-app-firewall');
  }

  get nextjsWebs() {
    return this.getResourcesFromConfig('nextjs-web').map(
      (nextjsWeb) =>
        ({
          ...nextjsWeb,
          _nestedResources: buildNextjsWebNestedResources({ nextjsWeb, stackContext: this.stackContext })
        }) as StpNextjsWeb
    );
  }

  get astroWebs() {
    return this.getResourcesFromConfig('astro-web').map(
      (astroWeb) =>
        ({
          ...astroWeb,
          _nestedResources: buildSsrWebNestedResources({ ssrWeb: astroWeb, stackContext: this.stackContext })
        }) as StpAstroWeb
    );
  }

  get nuxtWebs() {
    return this.getResourcesFromConfig('nuxt-web').map(
      (nuxtWeb) =>
        ({
          ...nuxtWeb,
          _nestedResources: buildSsrWebNestedResources({ ssrWeb: nuxtWeb, stackContext: this.stackContext })
        }) as StpNuxtWeb
    );
  }

  get sveltekitWebs() {
    return this.getResourcesFromConfig('sveltekit-web').map(
      (sveltekitWeb) =>
        ({
          ...sveltekitWeb,
          _nestedResources: buildSsrWebNestedResources({ ssrWeb: sveltekitWeb, stackContext: this.stackContext })
        }) as StpSvelteKitWeb
    );
  }

  get solidstartWebs() {
    return this.getResourcesFromConfig('solidstart-web').map(
      (solidstartWeb) =>
        ({
          ...solidstartWeb,
          _nestedResources: buildSsrWebNestedResources({ ssrWeb: solidstartWeb, stackContext: this.stackContext })
        }) as StpSolidStartWeb
    );
  }

  get tanstackWebs() {
    return this.getResourcesFromConfig('tanstack-web').map(
      (tanstackWeb) =>
        ({
          ...tanstackWeb,
          _nestedResources: buildSsrWebNestedResources({ ssrWeb: tanstackWeb, stackContext: this.stackContext })
        }) as StpTanStackWeb
    );
  }

  get remixWebs() {
    return this.getResourcesFromConfig('remix-web').map(
      (remixWeb) =>
        ({
          ...remixWeb,
          _nestedResources: buildSsrWebNestedResources({ ssrWeb: remixWeb, stackContext: this.stackContext })
        }) as StpRemixWeb
    );
  }

  get openSearchDomains() {
    return this.getResourcesFromConfig('open-search-domain');
  }

  get webServices() {
    const containerWorkloadIdentifier: keyof StpWebService['_nestedResources'] = 'containerWorkload';
    const httpApiGatewayIdentifier: keyof StpWebService['_nestedResources'] = 'httpApiGateway';
    const loadBalancerIdentifier: keyof StpWebService['_nestedResources'] = 'loadBalancer';
    const networkLoadBalancerIdentifier: keyof StpWebService['_nestedResources'] = 'networkLoadBalancer';

    return this.getResourcesFromConfig('web-service').map((serviceDefinition) => {
      const {
        name: _,
        packaging,
        codeSwap,
        releaseCommand,
        resources,
        type,
        connectTo,
        iamRoleStatements,
        environment,
        secrets,
        internalHealthCheck,
        logging,
        scaling,
        cdn,
        cors,
        customDomains,
        alarms,
        disabledGlobalAlarms,
        loadBalancing,
        deployment,
        useFirewall,
        port,
        configParentResourceType: _configParentResourceType,
        nameChain,
        stopTimeout,
        enableRemoteSessions,
        volumeMounts,
        sideContainers,
        usePrivateSubnetsWithNAT,
        tracing,
        overrides: _overrides,
        ...restProps
      } = serviceDefinition;
      // props check constant ensures full destructuring of web service props
      // eslint-disable-next-line no-unused-vars -- a type check that every property was handled.
      const propsCheck: Record<string, never> = restProps;
      const needTestListener = deployment?.beforeAllowTrafficFunction;

      return {
        ...serviceDefinition,
        _nestedResources: {
          [containerWorkloadIdentifier]: {
            nameChain: [...nameChain, containerWorkloadIdentifier],
            codeSwap,
            releaseCommand,
            enableRemoteSessions,
            usePrivateSubnetsWithNAT,
            tracing,
            containers: [
              {
                name: getSimpleServiceDefaultContainerName(),
                dependsOn: sideContainers?.length
                  ? sideContainers
                      .filter(
                        (helperContainer) =>
                          !helperContainer.dependsOn?.some(
                            ({ containerName }) => containerName === getSimpleServiceDefaultContainerName()
                          )
                      )
                      .map((helperContainer) => ({
                        containerName: helperContainer.name,
                        condition: helperContainer.containerType === 'run-on-init' ? 'SUCCESS' : 'START'
                      }))
                  : undefined,
                packaging,
                environment: (environment || [])
                  .concat([
                    ...(loadBalancing?.type === 'network-load-balancer' ? [] : [{ name: 'PORT', value: port ?? 3000 }]),
                    { name: 'HOST', value: '0.0.0.0' }
                  ])
                  .concat(deployment ? [{ name: 'DEPLOYMENT_TEST_PORT', value: DEFAULT_TEST_LISTENER_PORT }] : []),
                secrets,
                logging,
                internalHealthCheck,
                loadBalancerHealthCheck: {
                  healthcheckPath: (loadBalancing as WebServiceAlbLoadBalancing)?.properties?.healthcheckPath,
                  healthcheckInterval: (loadBalancing as WebServiceAlbLoadBalancing)?.properties?.healthcheckInterval,
                  healthcheckTimeout: (loadBalancing as WebServiceAlbLoadBalancing)?.properties?.healthcheckTimeout,
                  healthCheckProtocol: (loadBalancing as WebServiceNlbLoadBalancing)?.properties?.healthCheckProtocol,
                  healthCheckPort: (loadBalancing as WebServiceNlbLoadBalancing)?.properties?.healthCheckPort
                },
                essential: true,
                stopTimeout,
                volumeMounts,
                events: [
                  loadBalancing?.type === 'application-load-balancer'
                    ? {
                        type: 'application-load-balancer',
                        properties: {
                          priority: 3,
                          containerPort: port ?? 3000,
                          loadBalancerName: `${[...nameChain, loadBalancerIdentifier].join('.')}`,
                          listenerPort: 443,
                          paths: ['*']
                        }
                      }
                    : loadBalancing?.type === 'network-load-balancer'
                      ? loadBalancing.properties.ports.map(({ port: listenerPort, containerPort }) => ({
                          type: 'network-load-balancer',
                          properties: {
                            containerPort: containerPort || listenerPort,
                            loadBalancerName: `${[...nameChain, networkLoadBalancerIdentifier].join('.')}`,
                            listenerPort
                          }
                        }))
                      : {
                          type: 'http-api-gateway',
                          properties: {
                            containerPort: port ?? 3000,
                            httpApiGatewayName: `${[...nameChain, httpApiGatewayIdentifier].join('.')}`,
                            method: '*',
                            path: '/{proxy+}'
                          }
                        }
                ].flat()
              },
              ...(sideContainers || []).map((sideContainer) => ({
                essential: sideContainer.containerType !== 'run-on-init',
                ...sideContainer
              }))
            ],
            name: getStpNameForResource({
              nameChain: [...nameChain, containerWorkloadIdentifier],
              parentResourceType: type
            }),
            resources,
            type: 'multi-container-workload',
            configParentResourceType: type,
            connectTo,
            iamRoleStatements,
            scaling,
            deployment: deployment && { testListenerPort: DEFAULT_TEST_LISTENER_PORT, ...deployment }
          },
          [httpApiGatewayIdentifier]:
            loadBalancing?.type === 'application-load-balancer' || loadBalancing?.type === 'network-load-balancer'
              ? undefined
              : {
                  nameChain: [...nameChain, httpApiGatewayIdentifier],
                  name: getStpNameForResource({
                    nameChain: [...nameChain, httpApiGatewayIdentifier],
                    parentResourceType: type
                  }),
                  type: 'http-api-gateway',
                  configParentResourceType: type,
                  customDomains,
                  cors,
                  cdn,
                  alarms: alarms as HttpApiGatewayAlarm[],
                  disabledGlobalAlarms,
                  logging
                },
          [loadBalancerIdentifier]:
            loadBalancing?.type === 'application-load-balancer'
              ? {
                  nameChain: [...nameChain, loadBalancerIdentifier],
                  name: getStpNameForResource({
                    nameChain: [...nameChain, loadBalancerIdentifier],
                    parentResourceType: type
                  }),
                  type: 'application-load-balancer',
                  configParentResourceType: type,
                  customDomains: customDomains?.length ? customDomains : null,
                  cdn: cdn && { listenerPort: 443, originDomainName: customDomains?.[0]?.domainName, ...cdn },
                  alarms: alarms as ApplicationLoadBalancerAlarm[],
                  disabledGlobalAlarms,
                  useFirewall,
                  listeners: [
                    {
                      port: 80,
                      protocol: 'HTTP',
                      defaultAction: {
                        type: 'redirect',
                        properties: { statusCode: 'HTTP_301', protocol: 'HTTPS' }
                      }
                    },
                    {
                      port: 443,
                      protocol: 'HTTPS',
                      customCertificateArns: null
                    }
                  ].concat(
                    needTestListener
                      ? [
                          {
                            port: DEFAULT_TEST_LISTENER_PORT,
                            protocol: 'HTTPS',
                            customCertificateArns: null
                          }
                        ]
                      : []
                  ) as ApplicationLoadBalancerListener[]
                }
              : undefined,
          [networkLoadBalancerIdentifier]:
            loadBalancing?.type === 'network-load-balancer'
              ? {
                  nameChain: [...nameChain, networkLoadBalancerIdentifier],
                  name: getStpNameForResource({
                    nameChain: [...nameChain, networkLoadBalancerIdentifier],
                    parentResourceType: type
                  }),
                  type: 'network-load-balancer',
                  configParentResourceType: type,
                  customDomains: customDomains?.length ? customDomains : null,
                  disabledGlobalAlarms,
                  listeners: loadBalancing.properties?.ports.map((listener) => ({
                    port: listener.port,
                    protocol: listener.protocol || 'TLS',
                    customCertificateArns: null
                  }))
                }
              : undefined
        }
      } as StpWebService;
    });
  }

  get privateServices() {
    return this.getResourcesFromConfig('private-service').map((serviceDefinition) => {
      const containerWorkloadIdentifier: keyof StpPrivateService['_nestedResources'] = 'containerWorkload';
      const loadBalancerIdentifier: keyof StpPrivateService['_nestedResources'] = 'loadBalancer';

      const {
        name,
        packaging,
        releaseCommand,
        resources,
        type,
        connectTo,
        iamRoleStatements,
        environment,
        secrets,
        internalHealthCheck,
        logging,
        scaling,
        stopTimeout,
        loadBalancing,
        port,
        protocol,
        configParentResourceType: _configParentResourceType,
        nameChain,
        enableRemoteSessions,
        volumeMounts,
        sideContainers,
        usePrivateSubnetsWithNAT,
        tracing,
        overrides: _overrides,
        ...restProps
      } = serviceDefinition;
      // props check constant ensures full destructuring of web service props
      // eslint-disable-next-line no-unused-vars -- a type check that every property was handled.
      const propsCheck: Record<string, never> = restProps;

      return {
        ...serviceDefinition,
        _nestedResources: {
          containerWorkload: {
            nameChain: [...nameChain, containerWorkloadIdentifier],
            releaseCommand,
            enableRemoteSessions,
            usePrivateSubnetsWithNAT,
            tracing,
            containers: [
              {
                name: getSimpleServiceDefaultContainerName(),
                dependsOn: sideContainers?.length
                  ? sideContainers
                      .filter(
                        (helperContainer) =>
                          !helperContainer.dependsOn?.some(
                            ({ containerName }) => containerName === getSimpleServiceDefaultContainerName()
                          )
                      )
                      .map((helperContainer) => ({
                        containerName: helperContainer.name,
                        condition: helperContainer.containerType === 'run-on-init' ? 'SUCCESS' : 'START'
                      }))
                  : undefined,
                packaging,
                environment: (environment || []).concat(
                  { name: 'PORT', value: port || 3000 },
                  { name: 'HOST', value: '0.0.0.0' }
                ),
                secrets,
                logging,
                internalHealthCheck,
                essential: true,
                volumeMounts,
                stopTimeout,
                events: [
                  loadBalancing?.type === 'application-load-balancer'
                    ? {
                        type: 'application-load-balancer',
                        properties: {
                          priority: 3,
                          containerPort: port || 3000,
                          loadBalancerName: `${[...nameChain, loadBalancerIdentifier].join('.')}`,
                          listenerPort: port || 3000,
                          paths: ['*']
                        }
                      }
                    : {
                        type: 'service-connect',
                        properties: {
                          containerPort: port || 3000,
                          alias: name.toLowerCase(),
                          protocol // : protocol || 'http'
                        }
                      }
                ]
              },
              ...(sideContainers || []).map((sideContainer) => ({
                essential: sideContainer.containerType !== 'run-on-init',
                ...sideContainer
              }))
            ],
            name: getStpNameForResource({
              nameChain: [...nameChain, containerWorkloadIdentifier],
              parentResourceType: type
            }),
            resources,
            type: 'multi-container-workload',
            configParentResourceType: type,
            connectTo,
            iamRoleStatements,
            scaling
          },
          loadBalancer:
            loadBalancing?.type === 'application-load-balancer'
              ? {
                  nameChain: [...nameChain, loadBalancerIdentifier],
                  name: getStpNameForResource({
                    nameChain: [...nameChain, loadBalancerIdentifier],
                    parentResourceType: type
                  }),
                  interface: 'internal',
                  type: 'application-load-balancer',
                  configParentResourceType: type,
                  listeners: [
                    {
                      port: port || 3000,
                      protocol: 'HTTP'
                    }
                  ]
                }
              : undefined
        }
      } as StpPrivateService;
    });
  }

  get workerServices() {
    return this.getResourcesFromConfig('worker-service').map((serviceDefinition) => {
      const containerWorkloadIdentifier: keyof StpWorkerService['_nestedResources'] = 'containerWorkload';

      const {
        name: _n,
        nameChain,
        packaging,
        releaseCommand,
        resources,
        type,
        connectTo,
        iamRoleStatements,
        environment,
        secrets,
        internalHealthCheck,
        logging,
        scaling,
        configParentResourceType: _configParentResourceType,
        stopTimeout,
        enableRemoteSessions,
        volumeMounts,
        sideContainers,
        usePrivateSubnetsWithNAT,
        tracing,
        overrides: _overrides,
        ...restProps
      } = serviceDefinition;
      // props check constant ensures full destructuring of web service props
      // eslint-disable-next-line no-unused-vars -- a type check that every property was handled.
      const propsCheck: Record<string, never> = restProps;
      return {
        ...serviceDefinition,
        _nestedResources: {
          containerWorkload: {
            nameChain: [...nameChain, containerWorkloadIdentifier],
            releaseCommand,
            enableRemoteSessions,
            usePrivateSubnetsWithNAT,
            tracing,
            containers: [
              {
                name: getSimpleServiceDefaultContainerName(),
                dependsOn: sideContainers?.length
                  ? sideContainers
                      .filter(
                        (helperContainer) =>
                          !helperContainer.dependsOn?.some(
                            ({ containerName }) => containerName === getSimpleServiceDefaultContainerName()
                          )
                      )
                      .map((helperContainer) => ({
                        containerName: helperContainer.name,
                        condition: helperContainer.containerType === 'run-on-init' ? 'SUCCESS' : 'START'
                      }))
                  : undefined,
                packaging,
                environment,
                secrets,
                logging,
                internalHealthCheck,
                essential: true,
                stopTimeout,
                volumeMounts
              },
              ...(sideContainers || []).map((sideContainer) => ({
                essential: sideContainer.containerType !== 'run-on-init',
                ...sideContainer
              }))
            ],
            name: getStpNameForResource({
              nameChain: [...nameChain, containerWorkloadIdentifier],
              parentResourceType: type
            }),
            resources,
            type: 'multi-container-workload',
            configParentResourceType: type,
            connectTo,
            iamRoleStatements,
            scaling
          }
        }
      } as StpWorkerService;
    });
  }

  get cloudformationResources(): (AnyCloudFormationResource & { name: string })[] {
    return Object.entries(this.config?.cloudformationResources || {}).map(([name, definition]) => {
      return { name, ...definition };
    });
  }

  /**
   * Whether this command needs the project's Node dependencies installed on this machine: something bundles or runs
   * project code here rather than inside a container build. A Rails or Django project with a `package.json` for its
   * assets, deployed as `buildpack` or `dockerfile`, builds those assets in the image and must not fail on a host
   * package manager it never needed.
   */
  get hostNodeDependenciesRequired(): boolean {
    if (Object.keys(this.hooks).length > 0 || Object.keys(this.scripts).length > 0) return true;
    const bundlesHere = ({ packaging }: { packaging?: { type: string } | undefined }) =>
      packaging?.type === 'js-bundle';
    return (
      this.allUserCodeLambdas.some(bundlesHere) ||
      this.allContainers.some(bundlesHere) ||
      this.agentCoreRuntimes.some(bundlesHere) ||
      this.hostingBuckets.some(({ build }) => build !== undefined) ||
      this.nextjsWebs.length > 0 ||
      this.astroWebs.length > 0 ||
      this.nuxtWebs.length > 0 ||
      this.sveltekitWebs.length > 0 ||
      this.solidstartWebs.length > 0 ||
      this.tanstackWebs.length > 0 ||
      this.remixWebs.length > 0 ||
      this.convexes.length > 0 ||
      this.syntheticTests.length > 0 ||
      this.awsCdkConstructs.length > 0
    );
  }

  /**
   * Whether building the template alone may read the project's installed packages. It installs as for a deployment unless
   * everything left to do is known to use the configuration only. A synthetic test's script and an AppSync schema go into
   * the template, a `buildpack` function's handler is named after its source files (`getLambdaHandler`), and a TanStack
   * app's asset directory depends on its config file. AWS CDK constructs, transforms and custom directives are project
   * code that can read anything.
   */
  get synthesisNodeDependenciesRequired(): boolean {
    const usesOnlyTheConfiguration =
      this.syntheticTests.length === 0 &&
      this.awsCdkConstructs.length === 0 &&
      this.appsyncApis.length === 0 &&
      this.tanstackWebs.length === 0 &&
      !this.allUserCodeLambdas.some(({ packaging }) => packaging.type === 'buildpack') &&
      Object.keys(this.transforms).length === 0 &&
      this.finalTransform === null &&
      !this.rawConfig?.directives?.length &&
      getDirectiveNames(this.loadedConfig).every((name) => DIRECTIVES_WITHOUT_PROJECT_FILES.has(name));
    return !usesOnlyTheConfiguration && this.hostNodeDependenciesRequired;
  }

  get hooks() {
    return this.loadedConfig.hooks || {};
  }

  getRollbackSafetyInfo = () => {
    const UNSAFE_DIRECTIVES = ['File', 'FileRaw', 'CliArgs', 'GitInfo', 'StackOutput', 'Secret', 'SsmParam'];
    // Detect unsafe directives by scanning resolved directive results
    const unsafeDirectives: string[] = [];
    for (const rawDefinition of this.configResolver.resolvedDirectiveDefinitions) {
      for (const unsafeName of UNSAFE_DIRECTIVES) {
        if (rawDefinition.startsWith(`$${unsafeName}(`)) {
          if (!unsafeDirectives.includes(`$${unsafeName}`)) {
            unsafeDirectives.push(`$${unsafeName}`);
          }
        }
      }
    }

    // Detect custom (user-defined) directives
    const hasCustomDirectives = (this.rawConfig?.directives?.length ?? 0) > 0;

    // Detect TypeScript transforms
    const hasTypeScriptTransforms = Object.keys(this.transforms || {}).length > 0 || this.finalTransform !== null;

    // Detect after:deploy hooks
    const hasAfterDeployHooks = (this.config?.hooks?.afterDeploy?.length ?? 0) > 0;

    // Detect bucket-synced content
    const hasBucketSync = this.allBucketsToSync.length > 0;

    return { unsafeDirectives, hasCustomDirectives, hasTypeScriptTransforms, hasAfterDeployHooks, hasBucketSync };
  };

  get scripts() {
    return this.loadedConfig.scripts || {};
  }

  get stackConfig(): StackConfig {
    return this.loadedConfig.stackConfig || ({} as StackConfig);
  }

  get reuseVpcConfig() {
    return this.stackConfig?.vpc?.reuseVpc;
  }

  get isIssueDetectionEnabled() {
    return this.issueDetectionPolicy.enabled;
  }

  /**
   * Whether this stack's logs feed Issues, decided from `deploymentConfig.errorTracking` alone: on for every stage unless the
   * configuration turns it off or lists other stages. The Console's organization-wide switch is enforced when events
   * arrive, not here, so a deploy never has to reach the Console to decide.
   */
  get issueDetectionPolicy(): { enabled: boolean; reason: string } {
    const errorTracking = this.config?.deploymentConfig?.errorTracking;
    const stage = this.stackContext.stage;
    if (!this.#consoleConnected) {
      return { enabled: false, reason: 'error tracking needs the Stacktape Console' };
    }
    if (errorTracking?.enabled === false) {
      return { enabled: false, reason: 'turned off by deploymentConfig.errorTracking.enabled' };
    }
    const stages = errorTracking?.stages ?? [];
    if (stages.length > 0 && !stages.includes(stage)) {
      return { enabled: false, reason: `stage "${stage}" is not listed in deploymentConfig.errorTracking.stages` };
    }
    return {
      enabled: true,
      reason:
        stages.length > 0 ? `stage "${stage}" is listed in deploymentConfig.errorTracking.stages` : 'on by default'
    };
  }

  /** For the deployment record: whether this operation wires Issues for its stack; undefined until a configuration is loaded. */
  get errorTrackingEnabledForRecording(): boolean | undefined {
    if (!this.#stackContext || !this.config) return undefined;
    return this.issueDetectionPolicy.enabled;
  }

  get guardrails() {
    return this.globalConfigGuardrails || [];
  }

  /**
   * Whether this stack's configuration is evaluated for security findings, and whether its dependencies are recorded
   * for the Console to check. The target AWS account's level in the Console wins; then `deploymentConfig.securityScanning`
   * decides per stack and stage. Both are on by default.
   */
  get securityScanningPolicy(): SecurityScanningPolicy {
    return resolveSecurityScanningPolicy({
      account: this.#securityScanning.awsAccount?.(),
      setting: this.deploymentConfig.securityScanning,
      stage: this.stackContext.stage
    });
  }

  /** The type chosen when the stage was created in the Stacktape Console, when the command knows it. */
  get consoleStageType() {
    return this.#consoleStageType?.();
  }

  assessSecurityPosture = () =>
    assessSecurityPosture({
      configManager: this,
      rawConfig: this.rawConfig,
      stackContext: this.stackContext,
      consoleStageType: this.#consoleStageType?.()
    });

  get deploymentNotifications(): DeploymentNotificationDefinition[] {
    return this.globalConfigDeploymentNotifications || [];
  }

  get outputs(): StackOutput[] {
    return this.stackConfig.outputs || [];
  }

  get isS3TransferAccelerationAvailableInDeploymentRegion(): boolean {
    return isTransferAccelerationEnabledInRegion({
      region: this.stackContext.region
    }); // 'ap-southeast-3']
  }

  get stackInfoDirPath() {
    return this.stackConfig.disableStackInfoSaving
      ? null
      : fsPaths.stackInfoDirectory({
          workingDir: this.stackContext.workingDir,
          directoryName: this.stackConfig.stackInfoDirectory
        });
  }

  get prebuiltImageRepositoryCredentialsSecretArns(): string[] {
    const credentialSecretArns = new Set();
    this.allContainerWorkloads.forEach(({ containers }) => {
      containers.forEach((container) => {
        if (
          container.packaging.type === 'prebuilt-image' &&
          container.packaging.properties.repositoryCredentialsSecretArn
        ) {
          credentialSecretArns.add(container.packaging.properties.repositoryCredentialsSecretArn);
        }
      });
    });
    return Array.from(credentialSecretArns) as string[];
  }

  /** In the order they run: the order of the resources in the config. */
  /**
   * The tasks that run the release commands of functions and server-rendered sites. Their packages hold only bundled
   * code, so the command runs in an image of the whole project, with the resource's environment and connections. It
   * runs in the stack's VPC whether or not the function does, which is where a database without a public address is.
   */
  get releaseTaskWorkloads(): StpContainerWorkload[] {
    if (this.deploymentContext.command === 'dev') return [];
    return [
      ...this.functions,
      ...this.nextjsWebs,
      ...this.astroWebs,
      ...this.nuxtWebs,
      ...this.sveltekitWebs,
      ...this.solidstartWebs,
      ...this.tanstackWebs,
      ...this.remixWebs
    ]
      .filter(({ releaseCommand }) => releaseCommand !== undefined)
      .map(({ name, nameChain, releaseCommand, connectTo, iamRoleStatements, environment }) => ({
        name: getStpNameForResource({ nameChain: [name, RELEASE_TASK_IDENTIFIER] }),
        // Its resources belong to the function or site.
        nameChain,
        type: 'multi-container-workload',
        configParentResourceType: 'multi-container-workload',
        releaseTaskOf: name,
        releaseCommand,
        connectTo,
        iamRoleStatements,
        resources: RELEASE_TASK_RESOURCES,
        // It has no service. The type asks every container workload for a range.
        scaling: { minInstances: 1, maxInstances: 1 },
        containers: [
          {
            name: RELEASE_IMAGE_CONTAINER_NAME,
            // The command replaces the start command. The buildpack still needs one to accept the project.
            packaging: { type: 'buildpack', properties: { sourceDirectoryPath: '.', startCommand: 'true' } },
            environment,
            essential: true
          }
        ]
      }));
  }

  get releaseCommands() {
    const resourceOrder = Object.keys(this.loadedConfig.resources ?? {});
    return [...this.allContainerWorkloads, ...this.releaseTaskWorkloads]
      .map(resolveReleaseCommand)
      .filter((release) => release !== undefined)
      .sort(
        (a, b) => resourceOrder.indexOf(a.workload.nameChain[0]!) - resourceOrder.indexOf(b.workload.nameChain[0]!)
      );
  }

  get allContainerWorkloads() {
    return [
      ...this.containerWorkloads,
      ...this.webServices.map(({ _nestedResources: { containerWorkload } }) => containerWorkload),
      ...this.privateServices.map(({ _nestedResources: { containerWorkload } }) => containerWorkload),
      ...this.workerServices.map(({ _nestedResources: { containerWorkload } }) => containerWorkload)
    ];
  }

  get allApplicationLoadBalancers() {
    return [
      ...this.applicationLoadBalancers,
      ...this.webServices
        .map(({ _nestedResources: { loadBalancer } }) => loadBalancer)
        .filter((loadBalancer): loadBalancer is StpApplicationLoadBalancer => Boolean(loadBalancer)),
      ...this.privateServices
        .map(({ _nestedResources: { loadBalancer } }) => loadBalancer)
        .filter((loadBalancer): loadBalancer is StpApplicationLoadBalancer => Boolean(loadBalancer))
    ];
  }

  get allNetworkLoadBalancers() {
    return [
      ...this.networkLoadBalancers,
      ...this.webServices
        .map(({ _nestedResources: { networkLoadBalancer } }) => networkLoadBalancer)
        .filter((resource) => resource !== undefined)
    ];
  }

  get allHttpApiGateways() {
    return [
      ...this.httpApiGateways,
      ...this.webServices
        .map(({ _nestedResources: { httpApiGateway } }) => httpApiGateway)
        .filter((resource) => resource !== undefined)
    ];
  }

  get allWebsocketApiGateways(): StpWebSocketApiGateway[] {
    return this.websocketApiGateways;
  }

  get allAppsyncApis(): StpAppSyncApi[] {
    return this.appsyncApis;
  }

  get allBuckets() {
    // In dev mode, filter out buckets from hosting-bucket and nextjs-web since they are excluded
    const filteredHostingBuckets =
      this.deploymentContext.command === 'dev'
        ? this.hostingBuckets.filter((hb) => !isResourceTypeExcludedInDevMode(hb.type))
        : this.hostingBuckets;
    const filteredNextjsWebs =
      this.deploymentContext.command === 'dev'
        ? this.nextjsWebs.filter((nw) => !isResourceTypeExcludedInDevMode(nw.type))
        : this.nextjsWebs;
    const allSsrWebs = [
      ...this.astroWebs,
      ...this.nuxtWebs,
      ...this.sveltekitWebs,
      ...this.solidstartWebs,
      ...this.tanstackWebs,
      ...this.remixWebs
    ];
    const filteredSsrWebs =
      this.deploymentContext.command === 'dev'
        ? allSsrWebs.filter((sw) => !isResourceTypeExcludedInDevMode(sw.type))
        : allSsrWebs;
    return [
      ...this.buckets,
      ...filteredHostingBuckets.map(({ _nestedResources: { bucket } }) => bucket),
      ...filteredNextjsWebs.map(({ _nestedResources: { bucket } }) => bucket),
      ...filteredSsrWebs.map(({ _nestedResources: { bucket } }) => bucket)
    ];
  }

  get allContainerWorkloadContainers(): EnrichedCwContainerProps[] {
    return [...this.allContainerWorkloads, ...this.releaseTaskWorkloads]
      .map((workload) => {
        const { name, configParentResourceType, containers, resources } = workload;
        return [...containers, ...this.#releaseImageContainersOf(workload)].map((container) => {
          return {
            ...container,
            workloadType: configParentResourceType,
            workloadName: name,
            resources,
            jobName: getJobName({
              workloadName: name,
              workloadType: configParentResourceType,
              containerName: container.name
            })
          };
        });
      })
      .flat();
  }

  /** The whole project, built only for the release command of a `js-bundle` service. See `RELEASE_IMAGE_CONTAINER_NAME`. */
  #releaseImageContainersOf = (workload: StpContainerWorkload): StpContainerWorkload['containers'] => {
    if (this.deploymentContext.command === 'dev') return [];
    const release = resolveReleaseCommand(workload);
    const target = workload.containers.find(({ name }) => name === release?.containerName);
    if (target?.packaging.type !== 'js-bundle') return [];
    return [
      {
        name: RELEASE_IMAGE_CONTAINER_NAME,
        // The command replaces the start command. The buildpack still needs one to accept the project.
        packaging: { type: 'buildpack', properties: { sourceDirectoryPath: '.', startCommand: 'node --version' } }
      }
    ];
  };

  get allBatchJobContainers(): EnrichedBjContainerProps[] {
    return this.batchJobs.map(({ name, container, type, resources }) => {
      return {
        ...container,
        workloadType: type,
        workloadName: name,
        resources,
        jobName: getJobName({ workloadName: name, workloadType: 'batch-job' })
      };
    });
  }

  get allContainers() {
    return [...this.allContainerWorkloadContainers, ...this.allBatchJobContainers];
  }

  get allContainersRequiringPackaging() {
    return this.allContainers.filter((job) => job.packaging.type !== 'prebuilt-image');
  }

  get agentCoreRuntimesRequiringPackaging() {
    return this.agentCoreRuntimes.filter((runtime) => runtime.packaging.type !== 'prebuilt-image');
  }

  /**
   * The images the current command builds. `dev` runs services on this machine and builds their images there itself,
   * but AWS pulls the images of what the dev stack deploys: batch jobs, AgentCore runtimes and Convex's workloads.
   */
  get containersToPackage() {
    if (this.deploymentContext.command !== 'dev') return this.allContainersRequiringPackaging;
    return this.allContainersRequiringPackaging.filter(
      ({ workloadType }) => !isResourceTypeExcludedInDevMode(workloadType)
    );
  }

  /** The job names of the images in `containersToPackage` and of the AgentCore runtimes. */
  get imageJobNamesToPackage() {
    return [
      ...this.containersToPackage.map(({ jobName }) => jobName),
      ...this.agentCoreRuntimesRequiringPackaging.map(({ jobName }) => jobName)
    ];
  }

  /**
   * The features that act inside this stack (sleep and spend protection) with their settings.
   * Empty for a stack that uses none: such a stack gets nothing from the getters below.
   */
  get stacktapeFeatures() {
    return getEnabledStacktapeFeatures(this.#featureContext);
  }

  get #featureContext() {
    return { config: this as ConfigManager, stack: this.stackContext };
  }

  /** The stage's settings record for those features, or `undefined` without any. Written to the deployment bucket. */
  get stageSettings() {
    return buildStageSettings(this.#featureContext, this.stacktapeFeatures);
  }

  /**
   * The durable workflows Stacktape adds for those features. Kept apart from `durableWorkflows`, which is the user's:
   * these are prebuilt, so they go to function synthesis and artifact upload, and stay out of builds and hot swap.
   */
  get internalWorkflowFunctions(): StpHelperLambdaFunction[] {
    const features = this.stacktapeFeatures;
    return getInternalWorkflowFunctions(
      this.#featureContext,
      features,
      buildStageSettings(this.#featureContext, features)?.revision,
      this.helperLambdaDetails
    );
  }

  get stageCheckFunction(): StpHelperLambdaFunction | undefined {
    const features = this.stacktapeFeatures;
    return getStageCheckFunction(
      this.#featureContext,
      features,
      buildStageSettings(this.#featureContext, features)?.revision,
      this.helperLambdaDetails
    );
  }

  /** `sleep.whenIdle`: the function a sleeping stage's routes lead to. Absent without `whenIdle`. */
  get stageWakerFunction(): StpHelperLambdaFunction | undefined {
    const features = this.stacktapeFeatures;
    return getStageWakerFunction(
      this.#featureContext,
      features,
      buildStageSettings(this.#featureContext, features)?.revision,
      this.helperLambdaDetails,
      this.internalWorkflowFunctions
    );
  }

  get helperLambdas(): (StpHelperLambdaFunction | StpHelperEdgeLambdaFunction)[] {
    const res: (StpHelperLambdaFunction | StpHelperEdgeLambdaFunction)[] = [];
    res.push(this.stacktapeServiceLambdaProps);
    res.push(...this.internalWorkflowFunctions);
    const stageCheck = this.stageCheckFunction;
    if (stageCheck) {
      res.push(stageCheck);
    }
    const stageWaker = this.stageWakerFunction;
    if (stageWaker) {
      res.push(stageWaker);
    }
    if (this.batchJobs.length) {
      res.push(this.batchJobs[0]._nestedResources.triggerFunction);
    }
    if (this.configNeedsStacktapeOriginRequestLambda) {
      res.push(this.stacktapeOriginRequestLambdaProps);
    }
    if (this.configNeedsStacktapeOriginResponseLambda) {
      res.push(this.stacktapeOriginResponseLambdaProps);
    }
    return res;
  }

  get allAlarms() {
    return this.allResourcesIncludingNested
      .map((resource: StpAlarmEnabledResource) =>
        getAlarmsToBeAppliedToResource({ resource, globalAlarms: this.globalConfigAlarms })
      )
      .flat();
  }

  get allUsedDomainsInConfig(): string[] {
    const resultDomains: Set<string> = new Set<string>();
    const domainAssociations: {
      [fullDomainName: string]: string[];
    } = {};
    const recordManagedDomain = ({ domain, resourceName }: { domain: DomainConfiguration; resourceName: string }) => {
      domainAssociations[domain.domainName] = (domainAssociations[domain.domainName] || []).concat(resourceName);
      if (domain.disableDnsRecordCreation && domain.customCertificateArn) {
        return;
      }

      resultDomains.add(requireApexDomain(domain.domainName));
    };

    // check load balancers and their domains
    this.allApplicationLoadBalancers.forEach(({ name, customDomains }) => {
      customDomains?.forEach((domain) => recordManagedDomain({ domain, resourceName: name }));
    });
    // check load balancers and their domains
    this.allNetworkLoadBalancers.forEach(({ name, customDomains }) => {
      customDomains?.forEach((domain) => recordManagedDomain({ domain, resourceName: name }));
    });
    // check http api gateways
    this.allHttpApiGateways.forEach(({ name, customDomains }) => {
      customDomains?.forEach((domain) => recordManagedDomain({ domain, resourceName: name }));
    });
    this.allWebsocketApiGateways.forEach(({ name, customDomains }) => {
      customDomains?.forEach((domain) => recordManagedDomain({ domain, resourceName: name }));
    });
    this.allAppsyncApis.forEach(({ name, customDomain }) => {
      if (customDomain) {
        recordManagedDomain({ domain: customDomain, resourceName: name });
      }
    });

    // check cdns
    [
      ...this.allBuckets,
      ...this.allApplicationLoadBalancers,
      ...this.allHttpApiGateways,
      ...this.functions,
      ...this.allNextjsLambdaFunctions,
      ...this.allSsrWebLambdaFunctions
    ].forEach(({ name: stpResourceName, cdn }) => {
      cdn?.customDomains?.forEach((domain) => recordManagedDomain({ domain, resourceName: stpResourceName }));
    });

    this.userPools.forEach(({ name, customDomain }) => {
      if (customDomain) {
        recordManagedDomain({ domain: customDomain, resourceName: name });
      }
    });

    Object.entries(domainAssociations).forEach(([fullDomainName, associations]) => {
      if (associations.length > 1) {
        throw configErrors.domainAssociatedWithMultipleResources({ fullDomainName, associations });
      }
    });
    return Array.from(resultDomains);
  }

  /**
   * The notification channels of resource alarms and synthetic tests. The stack's service Lambda delivers their inline
   * channels itself, so it needs the secrets, parameters and email senders they name.
   */
  get allAlarmNotificationChannels(): NotificationChannel[] {
    return [...this.allAlarms, ...this.syntheticTests].flatMap(
      ({ notificationChannels }) => notificationChannels || []
    );
  }

  /**
   * The stack sleeps and has alarms: its service Lambda reads the state record before it sends an alarm, and sends
   * nothing while the stage sleeps (`alarm-notifications/stage-sleep.ts`).
   */
  get alarmsQuietWhileAsleep() {
    return Boolean(this.stackConfig.sleep) && this.deploymentContext.command !== 'dev' && this.allAlarms.length > 0;
  }

  get hasInlineAlarmNotificationChannels() {
    return this.allAlarmNotificationChannels.some(({ type }) => type !== 'console-channel' && type !== 'slack-app');
  }

  get categorizedEmailsUsedInAlertNotifications() {
    const senders = new Set<string>();
    const recipients = new Set<string>();
    this.allAlarmNotificationChannels.forEach(({ type, properties }) => {
      if (type === 'email') {
        senders.add(properties.sender);
        recipients.add(properties.recipient);
      }
    });
    return { senders, recipients };
  }

  get allEmailsUsedInAlertNotifications() {
    const { senders, recipients } = this.categorizedEmailsUsedInAlertNotifications;
    return Array.from(new Set([...senders, ...recipients]));
  }

  get allCdnAssociations(): {
    [_resourceType in StpCdnAttachableResourceType]: {
      [stpResourceNameOfTargetedResource: string]: {
        cdnAttachedResource: StpCdnCompatibleResource;
        customForwardingOptions?: CdnForwardingOptions;
      }[];
    };
  } {
    const cdnAssociations: {
      [_resourceType in StpCdnAttachableResourceType]: {
        [stpResourceNameOfTargetedResource: string]: {
          cdnAttachedResource: StpCdnCompatibleResource;
          customForwardingOptions?: CdnForwardingOptions;
        }[];
      };
    } = {
      bucket: {},
      'application-load-balancer': {},
      'http-api-gateway': {},
      function: {}
    };
    // going through buckets and checking for associated cdns
    this.cdnCompatibleResources.forEach((resource) => {
      if (resource.cdn?.enabled) {
        cdnAssociations[resource.type][resource.name] = (cdnAssociations[resource.type][resource.name] || []).concat({
          cdnAttachedResource: resource,
          customForwardingOptions: resource.cdn?.forwardingOptions
        });
        resource.cdn.routeRewrites?.forEach((routeRewrite) => {
          const { routeTo } = routeRewrite;
          if (!routeTo || routeTo.type === 'custom-origin') return;
          const stpResourceName = this.findResourceInConfig({
            nameChain:
              (routeTo as CdnBucketRoute).properties.bucketName ||
              (routeTo as CdnHttpApiGatewayRoute).properties.httpApiGatewayName ||
              (routeTo as CdnLambdaFunctionRoute).properties.functionName ||
              (routeTo as CdnLoadBalancerRoute).properties.loadBalancerName
          }).resource?.name;
          // A route to a resource the config does not have was filed under "undefined", which nothing reads.
          if (!stpResourceName) return;
          cdnAssociations[routeTo.type][stpResourceName] = (
            cdnAssociations[routeTo.type][stpResourceName] || []
          ).concat({ cdnAttachedResource: resource, customForwardingOptions: routeRewrite.forwardingOptions });
        });
      }
    });

    return cdnAssociations;
  }

  get simplifiedCdnAssociations(): {
    [_resourceType in StpCdnAttachableResourceType]: {
      [stpResourceNameOfTargetedResource: string]: string[];
    };
  } {
    const result: {
      [_resourceType in StpCdnAttachableResourceType]: {
        [stpResourceNameOfTargetedResource: string]: string[];
      };
    } = {
      bucket: {},
      'application-load-balancer': {},
      'http-api-gateway': {},
      function: {}
    };

    Object.keys(this.allCdnAssociations).forEach((resourceGroup) => {
      Object.keys(this.allCdnAssociations[resourceGroup]).forEach((resourceName) => {
        result[resourceGroup][resourceName] = Array.from(
          new Set(
            this.allCdnAssociations[resourceGroup][resourceName].map(
              ({
                cdnAttachedResource: { name }
              }: {
                cdnAttachedResource: StpCdnCompatibleResource;
                customForwardingOptions?: CdnForwardingOptions;
              }) => name
            )
          )
        );
      });
    });

    return result;
  }

  get allResourcesWithCdnsToInvalidate() {
    return [
      ...this.allBuckets,
      ...this.allApplicationLoadBalancers,
      ...this.allHttpApiGateways,
      ...this.functions,
      ...this.allNextjsLambdaFunctions,
      ...this.allSsrWebLambdaFunctions
    ].filter((resource): resource is ResourceWithEnabledCdn => {
      const { cdn } = resource;
      return Boolean(cdn?.enabled && !cdn?.disableInvalidationAfterDeploy);
    });
  }

  // returns array of stacktapeLogicalNames of buckets
  get allBucketsUsingCustomMetadataHeaders() {
    return this.allBuckets
      .filter(({ directoryUpload }) =>
        directoryUpload?.fileOptions?.some(({ headers }) => headers?.some(({ key }) => !isS3NativeUploadHeader(key)))
      )
      .map(({ name }) => name);
  }

  get allImagesCount(): number {
    return this.allContainersRequiringPackaging.length + this.agentCoreRuntimesRequiringPackaging.length;
  }

  get allLambdaResourcesCount(): number {
    return this.allLambdasTriggerableUsingEvents.length;
  }

  get allSecretNamesUsedInAlarmNotifications() {
    const secretNames: string[] = [];
    processAllNodesSync(this.allAlarmNotificationChannels, (node) => {
      if (typeof node === 'string') {
        // if secret is referenced using $Secret directive, on its own or inside another directive
        if (getIsDirective(node)) {
          secretNames.push(...getNestedSecretReferences(node).map(({ secretName }) => secretName));
          return;
        }
        // secret referenced using dynamic reference
        if (node.startsWith('{{resolve:secretsmanager')) {
          const [, , secretName] = node.split(':');
          secretNames.push(secretName);
        }
      }
    });
    return Array.from(new Set(secretNames));
  }

  reportSecretsMissing = (secretNames: Iterable<string>) => {
    for (const secretName of secretNames) this.#secretsReportedMissing.add(secretName);
  };

  isSecretReportedMissing = (secretName: string) => this.#secretsReportedMissing.has(secretName);

  reportSsmParamsMissing = (paramNames: Iterable<string>) => {
    for (const paramName of paramNames) this.#ssmParamsReportedMissing.add(paramName);
  };

  isSsmParamReportedMissing = (paramName: string) => this.#ssmParamsReportedMissing.has(paramName);

  /** Ends placeholder resolution. Runtime directive results stay cached until `invalidatePotentiallyChangedDirectiveResults`. */
  clearReportedMissingReferences = () => {
    this.#secretsReportedMissing = new Set();
    this.#ssmParamsReportedMissing = new Set();
  };

  get allSecretReferencesUsedInConfig() {
    const secretRefs = new Map<string, Set<string>>();
    const keysOf = (secretName: string) => {
      const keys = secretRefs.get(secretName) ?? new Set<string>();
      secretRefs.set(secretName, keys);
      return keys;
    };
    const visit = (node: unknown) => {
      for (const { secretName, jsonKey } of getNestedSecretReferences(node)) {
        const keys = keysOf(secretName);
        if (jsonKey) {
          keys.add(jsonKey);
        }
      }
    };
    processAllNodesSync(this.config, visit);
    // Also scan synthesized nested resources (e.g., the env vars + DB credentials a
    // `convex` resource expands into during preprocessing) so secret-preflight can
    // auto-create those secrets.
    processAllNodesSync(this.convexes, visit);
    for (const convex of this.convexes) {
      const secretName = getConvexSecretName({
        nameChain: convex.nameChain,
        region: this.stackContext.region,
        stackName: this.stackContext.stackName
      });
      const keys = keysOf(secretName);
      keys.add('instanceSecret');
      keys.add('dbPassword');
    }
    return secretRefs;
  }

  get autoGenerableSecretNames(): Set<string> {
    const names = new Set<string>();
    const extractSecretName = (value: unknown): string | null => {
      if (typeof value === 'string' && getIsDirective(value) && value.startsWith('$Secret')) {
        return getNestedSecretReferences(value)[0]?.secretName ?? null;
      }
      return null;
    };
    for (const db of this.databases) {
      const name = extractSecretName(db.credentials?.masterUserPassword);
      if (name) names.add(name);
    }
    for (const redis of this.redisCaches) {
      const name = extractSecretName(redis.defaultUserPassword);
      if (name) names.add(name);
    }
    for (const mongo of this.atlasMongoClusters) {
      const name = extractSecretName(mongo.adminUserCredentials?.password);
      if (name) names.add(name);
    }
    // Convex auto-generates secrets for its synthesized backing Postgres (`dbPassword`)
    // and for its `INSTANCE_SECRET` boot token.
    for (const convex of this.convexes) {
      const dbName = extractSecretName(convex._nestedResources.database?.credentials?.masterUserPassword);
      if (dbName) names.add(dbName);
      // INSTANCE_SECRET is referenced from the backend container env, which is keyed
      // by the same secret name. Adding it explicitly is harmless (Set dedups).
      names.add(
        getConvexSecretName({
          nameChain: convex.nameChain,
          region: this.stackContext.region,
          stackName: this.stackContext.stackName
        })
      );
    }
    return names;
  }

  get allSsmParamReferencesUsedInConfig() {
    const paramNames = new Set<string>();
    processAllNodesSync(this.config, (node) => {
      for (const paramName of getNestedDirectiveReferences(node, 'SsmParam')) paramNames.add(paramName);
    });
    return paramNames;
  }

  get allParameterNamesUsedInAlarmNotifications() {
    const paramNames: string[] = [];
    processAllNodesSync(this.allAlarmNotificationChannels, (node) => {
      if (typeof node === 'string') {
        // $SsmParam directive, on its own or inside another directive
        if (getIsDirective(node)) {
          paramNames.push(...getNestedDirectiveReferences(node, 'SsmParam'));
          return;
        }
        // SSM dynamic reference
        if (node.startsWith('{{resolve:ssm-secure') || node.startsWith('{{resolve:ssm')) {
          const [, , paramName] = node.split(':');
          paramNames.push(paramName);
        }
      }
    });
    return paramNames;
  }

  get cfLogicalNamesToBeProtected() {
    return [
      ...this.databases
        .filter(({ deletionProtection }) => deletionProtection)
        .map(({ name, engine }) => {
          if (isAuroraEngine(engine.type)) {
            return cfLogicalNames.auroraDbCluster(name);
          }
          return cfLogicalNames.dbInstance(name);
        }),
      ...this.dsqlDatabases
        .filter(({ deletionProtection }) => deletionProtection)
        .map(({ name }) => cfLogicalNames.dsqlCluster(name))
    ];
  }

  get allConfigResources(): StpResource[] {
    return [
      ...this.functions,
      ...this.durableWorkflows,
      ...this.containerWorkloads,
      ...this.batchJobs,
      ...this.buckets,
      ...this.databases,
      ...this.applicationLoadBalancers,
      ...this.networkLoadBalancers,
      ...this.httpApiGateways,
      ...this.websocketApiGateways,
      ...this.appsyncApis,
      ...this.eventBuses,
      ...this.bastions,
      ...this.stateMachines,
      ...this.customResourceDefinitions,
      ...this.customResourceInstances,
      ...this.atlasMongoClusters,
      ...this.dynamoDbTables,
      ...this.redisCaches,
      ...this.userPools,
      ...this.deploymentScripts,
      ...this.upstashRedisDatabases,
      ...this.edgeLambdaFunctions,
      ...this.webServices,
      ...this.privateServices,
      ...this.workerServices,
      ...this.awsCdkConstructs,
      ...this.sqsQueues,
      ...this.snsTopics,
      ...this.kinesisStreams,
      ...this.kafkaClusters,
      ...this.dsqlDatabases,
      ...this.emailSenders,
      ...this.hostingBuckets,
      ...this.webAppFirewalls,
      ...this.nextjsWebs,
      ...this.astroWebs,
      ...this.nuxtWebs,
      ...this.sveltekitWebs,
      ...this.solidstartWebs,
      ...this.tanstackWebs,
      ...this.remixWebs,
      ...this.openSearchDomains,
      ...this.efsFilesystems,
      ...this.convexes,
      ...this.agentCoreRuntimes,
      ...this.agentCoreMemories,
      ...this.agentCoreGateways,
      ...this.agentCoreBrowsers,
      ...this.agentCoreCodeInterpreters,
      ...this.uptimeChecks,
      ...this.syntheticTests
    ];
  }

  get allResourcesIncludingNested(): StpResource[] {
    const unwrapResource = (resource: StpResource): StpResource[] => {
      const nestedResources = Object.values(resource._nestedResources || {}).filter(Boolean);
      return nestedResources.length ? [resource, ...nestedResources.map(unwrapResource).flat()] : [resource];
    };
    const seenNameChains = new Set<string>();
    return this.allConfigResources.flatMap(unwrapResource).filter(({ nameChain }) => {
      const serializedNameChain = JSON.stringify(nameChain);
      if (seenNameChains.has(serializedNameChain)) {
        return false;
      }
      seenNameChains.add(serializedNameChain);
      return true;
    });
  }

  get allResourcesRequiringVpc() {
    return [
      ...this.allContainerWorkloads,
      ...this.releaseTaskWorkloads,
      ...(this.batchJobsInDevNetwork ? [] : this.batchJobs),
      ...this.allApplicationLoadBalancers,
      ...this.atlasMongoClusters,
      ...this.databases,
      ...this.redisCaches,
      ...this.openSearchDomains,
      ...this.bastions,
      ...this.efsFilesystems,
      ...this.kafkaClusters,
      ...[...this.allUserCodeLambdas, ...this.allNextjsLambdaFunctions].filter(
        (lambda: StpLambdaFunction) => lambda.joinDefaultVpc && !this.isInDevNetwork(lambda)
      )
    ];
  }

  /** A dev stack's function or durable workflow that runs in the shared dev network instead of a VPC of the stack. */
  isInDevNetwork = (lambda: Pick<StpLambdaFunction, 'name' | 'configParentResourceType'>) =>
    this.#stackContext?.command === 'dev' &&
    (lambda.configParentResourceType === 'function' || lambda.configParentResourceType === 'durable-workflow') &&
    Boolean(this.#devNetworkPlacement?.functions[lambda.name]);

  /** Whether a dev stack runs its batch jobs' compute environments in the shared dev network (see `getDevNetworkDemand`). */
  get batchJobsInDevNetwork() {
    return this.#stackContext?.command === 'dev' && Boolean(this.#devNetworkPlacement?.batchJobs);
  }

  /**
   * `stackConfig.nat` with defaults applied. `ec2` is one instance in one zone, `ha-ec2` one instance per zone with
   * failover, `gateway` managed NAT Gateways. `configured` tells whether the user set it at all: that alone moves VPC
   * functions into the private subnets (see `natConsumers`).
   */
  get natSettings(): {
    configured: boolean;
    type: 'ec2' | 'ha-ec2' | 'gateway';
    kind: 'instance' | 'gateway';
    availabilityZones: 1 | 2 | 3;
    instanceSize: string;
  } {
    const nat = this.stackConfig?.nat;
    const settings = typeof nat === 'string' ? { type: nat } : nat;
    const type = settings?.type ?? 'gateway';
    return {
      configured: Boolean(nat),
      type,
      kind: type === 'gateway' ? 'gateway' : 'instance',
      availabilityZones: type === 'ec2' ? 1 : (settings?.availabilityZones ?? 2),
      instanceSize: settings?.instanceSize ?? DEFAULT_NAT_INSTANCE_SIZE
    };
  }

  /**
   * VPC functions that get outbound internet through NAT. A function in the VPC has no internet in the public
   * subnets, so once the user asks for NAT, every VPC function is placed in the private subnets.
   */
  get vpcLambdasUsingNat() {
    if (!this.natSettings.configured) return [];
    return this.vpcLambdas;
  }

  /** Functions that join the VPC; without `stackConfig.nat` they have no outbound internet access. */
  get vpcLambdas() {
    return [...this.allUserCodeLambdas, ...this.allNextjsLambdaFunctions, ...this.allSsrWebLambdaFunctions].filter(
      (lambda: StpLambdaFunction) => lambda.joinDefaultVpc && !this.isInDevNetwork(lambda)
    );
  }

  /**
   * AgentCore runtimes that connect to a VPC-only resource run in VPC mode, which AWS only offers in private subnets
   * with NAT. They need `stackConfig.nat` like a container with `usePrivateSubnetsWithNAT`.
   */
  get agentCoreRuntimesInVpc() {
    return this.agentCoreRuntimes.filter((runtime) => {
      const { accessToResourcesPotentiallyRequiringSecurityGroupCreation } = resolveConnectToList({
        activeConfig: this,
        stpResourceNameOfReferencer: runtime.name,
        stpResourceTypeOfReferencer: runtime.type,
        connectTo: runtime.connectTo
      });
      return accessToResourcesPotentiallyRequiringSecurityGroupCreation.length > 0;
    });
  }

  /** Resources that cannot run without NAT: they are what makes `stackConfig.nat` mandatory. */
  get resourcesRequiringNat() {
    return [
      ...this.allContainerWorkloads.filter(({ usePrivateSubnetsWithNAT }) => usePrivateSubnetsWithNAT),
      ...this.agentCoreRuntimesInVpc
    ];
  }

  /** Resources placed in the private subnets; their presence is what creates the private subnets and the NAT. */
  get allResourcesRequiringPrivateSubnets() {
    return [...this.resourcesRequiringNat, ...this.vpcLambdasUsingNat];
  }

  /**
   * The container workloads the current command puts in the template. `dev` runs the user's services locally, so
   * only the workloads of a resource it still deploys (Convex) remain. Shared resources that exist for deployed
   * workloads (the HTTP API VPC link, the service discovery namespace) must be derived from this list: they reference
   * the VPC, which a dev stack creates only when a deployed resource needs it.
   */
  get deployedContainerWorkloads() {
    return this.deploymentContext.command === 'dev'
      ? selectWorkloadsDeployedInDevMode(this.allContainerWorkloads)
      : this.allContainerWorkloads;
  }

  get httpApiGatewayContainerWorkloadsAssociations() {
    const result: { [stpHttpApiGatewayName: string]: ContainerWorkloadHttpApiIntegrationProps[] } = {};
    this.deployedContainerWorkloads
      .map(({ containers }) =>
        containers.map(({ events }) => (events || []).filter(({ type }) => type === 'http-api-gateway'))
      )
      .flat(2)
      .forEach((httpApiIntegration: ContainerWorkloadHttpApiIntegration) => {
        const stpHttpApiGatewayName = this.findResourceInConfig({
          nameChain: httpApiIntegration.properties.httpApiGatewayName
        })?.resource?.name;
        result[stpHttpApiGatewayName] = (result[stpHttpApiGatewayName] || []).concat(httpApiIntegration.properties);
      });

    return result;
  }

  get serviceConnectContainerWorkloadsAssociations() {
    const result: { [workloadName: string]: ContainerWorkloadServiceConnectIntegrationProps[] } = {};

    this.allContainerWorkloads
      .map(({ containers, name }) =>
        containers.map(({ events }) =>
          (events || [])
            .filter(({ type }) => type === 'service-connect')
            .map((event) => ({ ...event, workloadName: name }))
        )
      )
      .flat(2)
      .forEach((serviceConnectIntegration: ContainerWorkloadServiceConnectIntegration & { workloadName: string }) => {
        result[serviceConnectIntegration.workloadName] = (result[serviceConnectIntegration.workloadName] || []).concat(
          serviceConnectIntegration.properties
        );
      });

    return result;
  }

  get stacktapeServiceLambdaProps(): StpHelperLambdaFunction {
    const artifactName = 'stacktapeServiceLambda';
    const environment = () => this.#stacktapeServiceLambdaEnvironment;
    const iamRoleStatements = () => this.#stacktapeServiceLambdaStatements;
    const helperLambdaData = this.helperLambdaDetails[artifactName];
    return {
      name: artifactName,
      packaging: { type: 'helper-lambda', properties: helperLambdaData },
      type: 'function',
      artifactName,
      resourceName: awsResourceNames.stpServiceLambda(this.stackContext.stackName),
      cfLogicalName: cfLogicalNames.lambda(artifactName, true),
      timeout: 900,
      memory: 2048,
      runtime: 'nodejs22.x' as const,
      events: [],
      handler: helperLambdaData.handler,
      artifactPath: helperLambdaData.artifactPath,
      configParentResourceType: 'custom-resource-definition',
      nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL, artifactName],
      // Environment and permissions are built when read. Validation lists this function only for its name and events,
      // and `package` may not have looked up the AWS account they name.
      get environment() {
        return environment();
      },
      get iamRoleStatements() {
        return iamRoleStatements();
      }
    };
  }

  get #stacktapeServiceLambdaEnvironment() {
    return getStacktapeServiceLambdaEnvironment({
      projectName: this.stackContext.projectName,
      globallyUniqueStackHash: this.globallyUniqueStackHash,
      stackName: this.stackContext.stackName,
      stage: this.stackContext.stage,
      consoleConnected: this.#consoleConnected,
      alarmsQuietWhileAsleep: this.alarmsQuietWhileAsleep,
      permissionsBoundaryArn: this.#permissionsBoundaryArn
    });
  }

  get #stacktapeServiceLambdaStatements() {
    return [
      ...getStacktapeServiceLambdaCustomResourceInducedStatements({
        activeConfig: this,
        stackContext: this.stackContext
      }),
      ...getStacktapeServiceLambdaReleaseCommandStatements({ activeConfig: this, stackContext: this.stackContext }),
      ...getStacktapeServiceLambdaAlarmNotificationInducedStatements({
        activeConfig: this,
        deploymentBucketName: awsResourceNames.deploymentBucket(this.globallyUniqueStackHash)
      }),
      ...getStacktapeServiceLambdaEcsRedeployInducedStatements({
        activeConfig: this,
        stackName: this.stackContext.stackName
      }),
      ...getStacktapeServiceLambdaCustomTaggingInducedStatement(),
      ...getStacktapeServiceLambdaNatFailoverStatements({ activeConfig: this, stackContext: this.stackContext }),
      ...getStacktapeServiceLambdaIssueDetectionStatements({
        issueDetectionEnabled: this.isIssueDetectionEnabled
      }),
      ...getStacktapeServiceLambdaUptimeMonitoringStatements({
        uptimeMonitoringEnabled: this.uptimeChecks.length > 0,
        accountId: this.stackContext.accountId,
        deploymentBucketName: awsResourceNames.deploymentBucket(this.globallyUniqueStackHash),
        region: this.stackContext.region
      }),
      ...getStacktapeServiceLambdaPermissionsBoundaryStatements({
        permissionsBoundaryArn: this.#permissionsBoundaryArn,
        stackContext: this.stackContext
      }),
      ...getStacktapeServiceLambdaTracingStatements({
        // Dev stacks skip both the instrumentation and the Transaction Search custom resource, so
        // the service lambda must not carry the unused account-level permissions there either.
        tracingEnabled:
          (this.instrumentedLambdaFunctions.length > 0 || this.instrumentedContainerWorkloads.length > 0) &&
          this.deploymentContext.command !== 'dev',
        region: this.stackContext.region
      })
    ];
  }

  get stacktapeOriginRequestLambdaProps(): StpHelperEdgeLambdaFunction {
    const artifactName = 'cdnOriginRequestLambda';
    const helperLambdaData = this.helperLambdaDetails[artifactName];
    const lambdaResourceName = helperLambdaAwsResourceNames.originRequestEdgeLambda(
      this.stackContext.stackName,
      this.stackContext.region
    );
    return {
      name: artifactName,
      packaging: { type: 'helper-lambda', properties: helperLambdaData },
      artifactName,
      resourceName: lambdaResourceName,
      handler: helperLambdaData.handler,
      artifactPath: helperLambdaData.artifactPath,
      type: 'edge-lambda-function',
      timeout: 10,
      runtime: 'nodejs22.x' as const,
      memory: 256,
      configParentResourceType: 'edge-lambda-function',
      nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL, artifactName],
      iamRoleStatements: [
        ...getLogGroupPolicyDocumentStatements(
          getLambdaLogResourceArnsForPermissions({
            lambdaResourceName,
            edgeLambda: true
          }),
          false
        ),
        ...(Object.keys(this.simplifiedCdnAssociations.bucket).length
          ? [
              getStacktapeOriginRequestLambdaIamStatement({
                ...this.simplifiedCdnAssociations.bucket
              })
            ]
          : [])
      ],
      logging: {
        retentionDays: 3
      }
    };
  }

  get stacktapeOriginResponseLambdaProps(): StpHelperEdgeLambdaFunction {
    const artifactName = 'cdnOriginResponseLambda';
    const helperLambdaData = this.helperLambdaDetails[artifactName];
    const lambdaResourceName = helperLambdaAwsResourceNames.originResponseEdgeLambda(
      this.stackContext.stackName,
      this.stackContext.region
    );
    return {
      name: artifactName,
      packaging: { type: 'helper-lambda', properties: helperLambdaData },
      resourceName: lambdaResourceName,
      handler: helperLambdaData.handler,
      artifactPath: helperLambdaData.artifactPath,
      artifactName,
      type: 'edge-lambda-function',
      configParentResourceType: 'edge-lambda-function',
      nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL, artifactName],
      timeout: 10,
      runtime: 'nodejs22.x' as const,
      memory: 256,
      iamRoleStatements: getLogGroupPolicyDocumentStatements(
        getLambdaLogResourceArnsForPermissions({
          lambdaResourceName,
          edgeLambda: true
        }),
        false
      ),
      logging: {
        retentionDays: 3
      }
    };
  }

  get sharedGlobalNestedResources() {
    return {
      stacktapeServiceLambda: this.stacktapeServiceLambdaProps,
      stageCheck: this.stageCheckFunction,
      stageWaker: this.stageWakerFunction,
      cdnOriginRequestLambda: this.configNeedsStacktapeOriginRequestLambda
        ? this.stacktapeOriginRequestLambdaProps
        : undefined,
      cdnOriginResponseLambda: this.configNeedsStacktapeOriginResponseLambda
        ? this.stacktapeOriginResponseLambdaProps
        : undefined
    };
  }

  get allAuroraDatabases() {
    return this.databases.filter(({ engine }) => isAuroraEngine(engine.type));
  }

  get requiredCloudformationPrivateTypes(): StpCfInfrastructureModuleType[] {
    const res: StpCfInfrastructureModuleType[] = [];
    if (this.atlasMongoClusters.length) {
      res.push('atlasMongo');
    }
    if (this.upstashRedisDatabases.length) {
      res.push('upstashRedis');
    }
    if (this.allContainerWorkloads.some((cw) => cw.deployment)) {
      res.push('ecsBlueGreen');
    }
    return res;
  }

  get cdnCompatibleResources(): StpCdnCompatibleResource[] {
    return [
      ...this.allBuckets,
      ...this.allApplicationLoadBalancers,
      ...this.allHttpApiGateways,
      ...this.functions,
      ...this.allNextjsLambdaFunctions,
      ...this.allSsrWebLambdaFunctions
    ];
  }

  get configContainsCdnDistribution(): boolean {
    return this.cdnCompatibleResources.some((resource) => resource.cdn?.enabled);
  }

  get configNeedsStacktapeOriginRequestLambda(): boolean {
    return this.cdnCompatibleResources.some(cdnNeedsOriginRequestLambda);
  }

  /**
   * The origin-response edge Lambda only adds the custom metadata headers of bucket files, so a CDN gets it only when
   * some bucket uses such headers. It has no CloudFront replicas without an association, so an existing stack that
   * drops it deletes it at once.
   */
  get configNeedsStacktapeOriginResponseLambda(): boolean {
    return this.configContainsCdnDistribution && this.allBucketsUsingCustomMetadataHeaders.length > 0;
  }

  get allVpcPeeringConnections() {
    return this.atlasMongoClusters.length
      ? [
          {
            vpcPeeringConnectionId: getAtt(cfLogicalNames.atlasMongoProjectVpcNetworkPeering(), 'ConnectionId')
          }
        ]
      : [];
  }

  get allS3Events() {
    return [
      ...this.functions,
      ...this.durableWorkflowFunctions,
      ...this.batchJobs.map(({ _nestedResources: { triggerFunction } }) => triggerFunction)
    ]
      .map((lambdaResource) =>
        (lambdaResource.events || [])
          .filter((event: S3Integration) => event.type === 's3')
          .map((event: S3Integration) => {
            return {
              lambdaArn: lambdaResource.aliasLogicalName
                ? ref(lambdaResource.aliasLogicalName)
                : getAtt(lambdaResource.cfLogicalName, 'Arn'),
              workloadName: lambdaResource.name,
              eventConf: event.properties
            };
          })
      )
      .flat();
  }

  /** The `*.stacktape-app.com` names chosen in `customDomains`, by top-level resource name. */
  get chosenStacktapeAppDomains(): ChosenStacktapeAppDomains {
    return this.#chosenStacktapeAppDomains;
  }

  /**
   * The prefix a composite web resource's CDN default domain uses instead of the CDN's own name: the parent's name and
   * the stack name.
   */
  cdnDefaultDomainCustomPrefix = ({
    configParentResourceType,
    nameChain
  }: {
    configParentResourceType?: string;
    nameChain: string[];
  }): string | undefined =>
    isCompositeWebResourceType(configParentResourceType)
      ? `${this.findImmediateParent({ nameChain }).name.toLowerCase()}-${this.stackContext.stackName}`
      : undefined;

  /**
   * Every `*.stacktape-app.com` address the configuration serves, automatic or chosen, keyed by the CLI's default
   * prefix (the key `domainManager.getDefaultDomainForResource` computes). The resource resolvers use exactly these
   * addresses; `defaultDomainsAreRequired` and the names asked from the Console are both derived from this list.
   */
  get stacktapeAppAddresses(): StacktapeAppAddress[] {
    const { stackName } = this.stackContext;
    const resourceTypes = new Map(
      Object.entries(this.config?.resources ?? {}).map(([name, { type }]) => [name, type as string])
    );
    const addresses: StacktapeAppAddress[] = [];
    const add = ({
      stpResourceName,
      nameChain,
      part,
      customPrefix,
      needsCertificate,
      served = true
    }: {
      stpResourceName: string;
      nameChain: string[];
      part: StacktapeAppDomainPart;
      customPrefix?: string;
      needsCertificate: boolean;
      served?: boolean;
    }) => {
      const resourceName = nameChain[0]!;
      // A composite web resource and a hosting bucket write their CDN's names in their own `customDomains`.
      const chosenPart: StacktapeAppDomainPart =
        part === 'cdn' && isCompositeCdnType(resourceTypes.get(resourceName)) ? 'cdn' : part;
      addresses.push({
        prefix:
          customPrefix ||
          getPrefixForUserAppResourceDefaultDomainName({ stpResourceName, cdn: part === 'cdn', stackName }),
        chosen: this.#chosenStacktapeAppDomains.get(resourceName)?.[chosenPart],
        needsCertificate,
        served,
        resourceName,
        part
      });
    };
    this.allApplicationLoadBalancers.forEach(({ name, nameChain, listeners, customDomains, cdn }) => {
      // A load balancer without listeners gets an HTTPS one without a certificate of its own.
      const usesCustomCerts = listeners?.some(({ customCertificateArns }) => customCertificateArns?.length);
      const hasHttpsListenersWithoutCustomCerts =
        !listeners ||
        listeners.some(({ protocol, customCertificateArns }) => protocol === 'HTTPS' && !customCertificateArns?.length);
      if (!customDomains?.length && (!usesCustomCerts || hasHttpsListenersWithoutCustomCerts)) {
        add({
          stpResourceName: name,
          nameChain,
          part: 'main',
          needsCertificate: hasHttpsListenersWithoutCustomCerts,
          served: !usesCustomCerts
        });
      }
      if (cdn?.enabled && !cdn.customDomains?.length) {
        add({ stpResourceName: name, nameChain, part: 'cdn', needsCertificate: true });
      }
    });
    this.allNetworkLoadBalancers.forEach(({ name, nameChain, customDomains, listeners }) => {
      const usesCustomCerts = listeners.some(({ customCertificateArns }) => customCertificateArns?.length);
      const hasTlsListenersWithoutCustomCerts = listeners.some(
        ({ protocol, customCertificateArns }) => protocol === 'TLS' && !customCertificateArns?.length
      );
      if (!customDomains?.length && (!usesCustomCerts || hasTlsListenersWithoutCustomCerts)) {
        add({
          stpResourceName: name,
          nameChain,
          part: 'main',
          needsCertificate: hasTlsListenersWithoutCustomCerts,
          served: !usesCustomCerts
        });
      }
    });
    this.allHttpApiGateways.forEach(({ name, nameChain, customDomains, cdn }) => {
      if (!customDomains?.length) add({ stpResourceName: name, nameChain, part: 'main', needsCertificate: true });
      if (cdn?.enabled && !cdn.customDomains?.length) {
        add({ stpResourceName: name, nameChain, part: 'cdn', needsCertificate: true });
      }
    });
    [...this.allBuckets, ...this.functions, ...this.allNextjsLambdaFunctions, ...this.allSsrWebLambdaFunctions].forEach(
      ({ name, nameChain, cdn, configParentResourceType }) => {
        if (cdn?.enabled && !cdn.customDomains?.length) {
          add({
            stpResourceName: name,
            nameChain,
            part: 'cdn',
            customPrefix: this.cdnDefaultDomainCustomPrefix({ configParentResourceType, nameChain }),
            needsCertificate: true
          });
        }
      }
    );
    return addresses;
  }

  /** A chosen name that no address uses would be ignored silently. */
  #assertChosenStacktapeAppDomainsUsed = () => {
    const used = new Set(
      this.stacktapeAppAddresses.filter(({ served }) => served).map(({ chosen }) => chosen?.configPath)
    );
    for (const parts of this.#chosenStacktapeAppDomains.values()) {
      for (const [part, domain] of Object.entries(parts) as [StacktapeAppDomainPart, StacktapeAppAddress['chosen']][]) {
        if (domain && !used.has(domain.configPath)) throw unusedChosenDomainError({ domain, part });
      }
    }
  };

  get defaultDomainsAreRequired() {
    // Without the Console nothing gets a default domain: validation rejects what cannot fall back to an AWS URL.
    if (!this.#consoleConnected) return false;
    return this.stacktapeAppAddresses.some(({ needsCertificate }) => needsCertificate);
  }

  get allNextjsLambdaFunctions() {
    return this.nextjsWebs
      .map(({ _nestedResources }) =>
        Object.values(_nestedResources)
          .filter(Boolean)
          .filter(({ type }) => type === 'function' || type === 'edge-lambda-function')
      )
      .flat() as StpLambdaFunction[];
  }

  get allSsrWebLambdaFunctions() {
    return [
      ...this.astroWebs,
      ...this.nuxtWebs,
      ...this.sveltekitWebs,
      ...this.solidstartWebs,
      ...this.tanstackWebs,
      ...this.remixWebs
    ]
      .map(({ _nestedResources }) =>
        Object.values(_nestedResources)
          .filter(Boolean)
          .filter(({ type }) => type === 'function')
      )
      .flat() as StpLambdaFunction[];
  }

  // @note lambdas with a handler function written by user
  get allUserCodeLambdas() {
    return [
      ...this.functions,
      ...this.durableWorkflowFunctions,
      ...this.deploymentScripts.map(({ _nestedResources: { scriptFunction } }) => scriptFunction),
      ...this.customResourceDefinitions.map(({ _nestedResources: { backingFunction } }) => backingFunction),
      ...this.edgeLambdaFunctions
    ];
  }

  get allLambdasToUpload() {
    return [
      ...this.allUserCodeLambdas,
      ...this.allNextjsLambdaFunctions,
      ...this.allSsrWebLambdaFunctions,
      ...this.helperLambdas
    ];
  }

  /**
   * The prober is not a stack function — the uptimeMonitoring custom resource creates it imperatively
   * in each probe region — but its artifact still ships through the deployment bucket like any helper
   * lambda, so the custom resource can copy it into the regional staging buckets.
   */
  get uptimeProberUploadArtifacts() {
    if (!this.uptimeChecks.length) {
      return [];
    }
    const artifactName = 'uptimeProber';
    return [
      {
        artifactName,
        packaging: { type: 'helper-lambda' as const, properties: this.helperLambdaDetails[artifactName] }
      }
    ];
  }

  get allLambdasEligibleForHotswap() {
    return [
      ...this.functions,
      ...this.durableWorkflowFunctions,
      ...this.deploymentScripts.map(({ _nestedResources: { scriptFunction } }) => scriptFunction),
      ...this.customResourceDefinitions.map(({ _nestedResources: { backingFunction } }) => backingFunction),
      ...this.allNextjsLambdaFunctions.filter(({ type }) => type === 'function'),
      ...this.allSsrWebLambdaFunctions
    ];
  }

  get allBucketsToSync() {
    return this.allBuckets.flatMap(({ name, nameChain, directoryUpload }) =>
      directoryUpload
        ? [
            {
              bucketName: awsResourceNames.bucket(name, this.stackContext.stackName, this.globallyUniqueStackHash),
              uploadConfiguration: {
                ...directoryUpload,
                directoryPath: isAbsolute(directoryUpload.directoryPath)
                  ? directoryUpload.directoryPath
                  : join(this.stackContext.workingDir, directoryUpload.directoryPath)
              },
              deleteRemoved: true,
              stpConfigBucketName: name,
              nameChain
            }
          ]
        : []
    );
  }

  // @note all lambdas that need it's own cloudformation resource
  // these lambdas are created as a part of cloudformation template
  get allLambdasTriggerableUsingEvents() {
    return [
      ...this.functions,
      ...this.durableWorkflowFunctions,
      ...this.batchJobs.map(({ _nestedResources: { triggerFunction } }) => triggerFunction),
      this.stacktapeServiceLambdaProps
    ];
  }

  // @note all lambdas that are used as a hook within {workloadConfig}.deployment section
  get allLambdasUsedInDeploymentHooks() {
    const functionNames = new Set<string>();
    [...this.functions, ...this.allContainerWorkloads].forEach(({ deployment }) => {
      if (deployment?.beforeAllowTrafficFunction) {
        functionNames.add(deployment.beforeAllowTrafficFunction);
      }
      if (deployment?.afterTrafficShiftFunction) {
        functionNames.add(deployment.afterTrafficShiftFunction);
      }
    });
    return this.functions.filter(({ name }) => functionNames.has(name));
  }

  get allWorkloadsUsingCustomDeployment() {
    return [...this.functions, ...this.allContainerWorkloads].filter(({ deployment }) => deployment);
  }

  get allUsedEc2InstanceTypes() {
    return this.allContainerWorkloads.map(({ resources }) => resources.instanceTypes || []).flat();
  }

  get allUsedOpenSearchVersionsAndInstanceTypes() {
    const result: { version: string; instanceType: string }[] = [];
    this.openSearchDomains.forEach((resource) => {
      if (!resource.clusterConfig) {
        result.push({ version: resource.version || '2.17', instanceType: 'm4.large.search' });
        return;
      }
      if (resource.clusterConfig?.instanceType) {
        result.push({
          version: resource.version || '2.17',
          instanceType: resource.clusterConfig.instanceType
        });
      }
      if (resource.clusterConfig?.dedicatedMasterType) {
        result.push({
          version: resource.version || '2.17',
          instanceType: resource.clusterConfig.dedicatedMasterType
        });
      }
      if (resource.clusterConfig?.warmType) {
        result.push({
          version: resource.version || '2.17',
          instanceType: resource.clusterConfig.warmType
        });
      }
    });
    return result;
  }

  get isServiceDiscoveryPrivateNamespaceRequired() {
    return (
      Object.keys(this.httpApiGatewayContainerWorkloadsAssociations).length ||
      this.deployedContainerWorkloads.some(({ name }) => this.serviceConnectContainerWorkloadsAssociations[name])
    );
  }

  get isVpcGatewayEndpointRequired() {
    const s3EndpointRequired = this.allLambdasToUpload.some(({ joinDefaultVpc, connectTo }: StpLambdaFunction) => {
      if (!joinDefaultVpc || !connectTo?.length) {
        return false;
      }
      return connectTo.some(
        (referencedResource) =>
          this.findResourceInConfig({ nameChain: referencedResource })?.resource?.type === 'bucket'
      );
    });
    const dynamoDbEndpointRequired = this.allLambdasToUpload.some(
      ({ joinDefaultVpc, connectTo }: StpLambdaFunction) => {
        if (!joinDefaultVpc || !connectTo?.length) {
          return false;
        }
        return connectTo.some(
          (referencedResource) =>
            this.findResourceInConfig({ nameChain: referencedResource })?.resource?.type === 'dynamo-db-table'
        );
      }
    );
    return {
      s3EndpointRequired,
      dynamoDbEndpointRequired
    };
  }

  get networkLoadBalancers() {
    return this.getResourcesFromConfig('network-load-balancer').map((resource) => ({
      ...resource,
      customDomains: normalizeCustomDomains({
        customDomains: resource.customDomains as (string | DomainConfiguration)[] | null | undefined
      })
    }));
  }
}

export const configManager = compose(skipInitIfInitialized, cancelablePublicMethods)(new ConfigManager());
