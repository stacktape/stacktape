import { publicCommandName } from '../../../config/cli/public-names';
import type { SupportedFileExt } from '@utils/file-types';
import type { AllSupportedPackagingConfig } from '@domain-services/packaging-manager/types';
import type { StpApplicationLoadBalancer } from '@domain-services/config-manager/resolved-types/application-load-balancers';
import type { StpAwsCdkConstruct } from '@domain-services/config-manager/resolved-types/aws-cdk-construct';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { GuardrailDefinition } from '@domain-services/config-manager/resolved-types/guardrails';
import type { StpHostingBucket } from '@domain-services/config-manager/resolved-types/hosting-buckets';
import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import type { StpOpenSearchDomain } from '@domain-services/config-manager/resolved-types/open-search';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import type { StpWorkloadType } from '@domain-services/config-manager/resolved-types/resources';
import type { StpSqsQueue } from '@domain-services/config-manager/resolved-types/sqs-queues';
import type { StpWebService } from '@domain-services/config-manager/resolved-types/web-services';
import type { StackContext } from '@domain-services/stack-context';
import { join } from 'node:path';
import {
  isJsEntryFileExtension,
  lambdaRuntimesForFileExtension,
  linksMap,
  supportedAwsCdkConstructExtensions,
  supportedWorkloadExtensions
} from '@config';
import { isDirAccessible, isFileAccessible } from '@utils/fs-utils';
import { capitalizeFirstLetter, getUniqueDuplicates, isAlphanumeric, valueText } from '@utils/misc';
import { GUARDRAIL_TITLES, guardrailScope } from '@stacktape/console-api/guardrails';
import { CliError } from '@utils/errors';
import { isGravitonInstanceSize } from './nat';
import { resolveAutoRollback } from '@domain-services/cloudformation-stack-manager/auto-rollback';
import { parseUserCodeFilepath } from '@utils/file-loaders';
import type { ConfigManager } from '../index';
import { validateApplicationLoadBalancerConfig } from './application-load-balancers';
import { validateAgentCoreRuntimeConfig } from './agentcore';
import { validateAppSyncApiConfig, validateAppSyncIntegrations } from './appsync-apis';
import { validateHostingBucketConfig } from './buckets';
import { findInvalidCdnSelector } from './cdn';
import { AURORA_SERVERLESS_V1_ENGINES, AURORA_SERVERLESS_V1_GUIDE_URL } from './v3-config-names';
import { validateConvexConfig } from './convex';
import { validateHttpApiGatewayConfig } from './http-api-gateways';
import { validateWebsocketApiGatewayConfig } from './websocket-api-gateways';
import { validateLambdaConfig } from './lambdas';
import { validateDurableWorkflowConfig, validateDurableWorkflowsBeforeSchema } from './durable-workflows';
import { validateContainerSecrets, validateMultiContainerWorkloadConfig } from './multi-container-workloads';
import { validateNetworkLoadBalancerConfig } from './network-load-balancers';
import { validateNextjsWebConfig } from './nextjs-webs';
import { validateSsrWebConfig } from './ssr-webs';
import { validateRelationalDatabaseConfig } from './relational-databases';
import { validateSnsTopicConfig } from './sns-topics';
import { validateEmailSenderConfig, validateEmailSenderIdentityUniqueness } from './email-senders';
import { getDeadLetterQueueNames, validateSqsQueueConfig, validateSqsTriggerTimeouts } from './sqs-queues';
import { validateWebServiceConfig } from './web-services';
import type { StacktapeConfig } from '@stacktape/config';
import type {
  BuildpackCwImagePackagingProps,
  BuildpackLambdaPackagingProps
} from '@stacktape/config/deployment-artifacts';
import type { LambdaRuntime } from '@stacktape/config/primitives';
import type { AuroraEngine, RdsEngine } from '@stacktape/config/relational-databases';
import type { BastionScript, LocalScriptWithBastionTunneling } from '@stacktape/config/shared';
import {
  describeKeptAwakeWhileIdle,
  describeQueueRetentionRisks,
  resolveStagePowerSettings
} from '@domain-services/stacktape-features/stage-power-feature';
import { tuiManager } from '@application-services/tui-manager';
import { configErrors } from '../errors';

export const validateKafkaConsumerGroupUniqueness = ({
  configManager
}: {
  configManager: Pick<ConfigManager, 'functions'> & Partial<Pick<ConfigManager, 'durableWorkflowFunctions'>>;
}) => {
  const owners = new Map<string, string>();
  [...configManager.functions, ...(configManager.durableWorkflowFunctions ?? [])].forEach(({ events, name }) => {
    events?.forEach((event) => {
      if (event.type !== 'kafka-topic' || !event.properties.consumerGroupId) return;
      const previousOwner = owners.get(event.properties.consumerGroupId);
      if (previousOwner) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_KAFKA_CONSUMER_GROUP_DUPLICATE',
          message: `Kafka consumer group \`${event.properties.consumerGroupId}\` is used by both \`${previousOwner}\` and \`${name}\`.`,
          hints:
            'AWS requires an explicit consumer group ID to be unique across Kafka event-source mappings. Omit it or choose a distinct ID.'
        });
      }
      owners.set(event.properties.consumerGroupId, name);
    });
  });
};

const validatePackagingProps = ({
  packaging,
  workloadName,
  containerName,
  lambdaRuntime,
  workloadType,
  workingDir
}: {
  packaging: AllSupportedPackagingConfig;
  workloadName: string;
  containerName?: string;
  lambdaRuntime?: LambdaRuntime;
  workloadType: StpWorkloadType;
  workingDir: string;
}) => {
  const workloadDescription = `${capitalizeFirstLetter(workloadType)} \`${workloadName}\`${
    containerName && workloadType === 'multi-container-workload' ? ` (container \`${containerName}\`)` : ''
  }`;
  const cwdHint = 'Paths are resolved relative to `--cwd` or the directory containing the Stacktape config.';
  const entryFileProperties =
    packaging.type === 'js-bundle'
      ? packaging.properties
      : packaging.type === 'buildpack' && 'entryfilePath' in packaging.properties
        ? (packaging.properties as BuildpackLambdaPackagingProps)
        : undefined;
  if (entryFileProperties) {
    const { entryfilePath } = entryFileProperties;
    const { extension, filePath, hasExplicitHandler } = parseUserCodeFilepath({
      codeType: `${workloadDescription} entryfilePath`,
      fullPath: entryfilePath,
      workingDir
    });
    if (!supportedWorkloadExtensions.includes(extension as SupportedFileExt)) {
      const issue: string = {
        java: linksMap.javaWorkloadIssue,
        py: linksMap.pythonWorkloadIssue,
        cs: linksMap.csharpWorkloadIssue,
        rb: linksMap.rubyWorkloadIssue,
        go: linksMap.goWorkloadIssue
      }[extension];
      if (!issue) {
        throw new CliError({
          category: 'PACKAGING_CONFIG',
          code: 'PACKAGING_ENTRYFILE_EXTENSION_UNSUPPORTED',
          message: `${workloadDescription} has unsupported entry-file extension \`.${extension}\`.`
        });
      }
      throw new CliError({
        category: 'NOT_YET_IMPLEMENTED',
        code: 'PACKAGING_LANGUAGE_NOT_SUPPORTED',
        message: `Packaging \`.${extension}\` compute resources is not yet supported.`,
        hints: issue
      });
    }
    const isJsEntryFile = isJsEntryFileExtension(extension);
    if (packaging.type === 'js-bundle' && !isJsEntryFile) {
      throw new CliError({
        category: 'PACKAGING_CONFIG',
        code: 'PACKAGING_JS_BUNDLE_ENTRYFILE_NOT_JS',
        message: `${workloadDescription} uses js-bundle packaging with a \`.${extension}\` entry file.`,
        hints: 'js-bundle packaging bundles JavaScript and TypeScript. Use buildpack packaging for other languages.'
      });
    }
    if (packaging.type === 'buildpack' && isJsEntryFile) {
      throw new CliError({
        category: 'PACKAGING_CONFIG',
        code: 'PACKAGING_BUILDPACK_ENTRYFILE_IS_JS',
        message: `${workloadDescription} uses buildpack packaging with a \`.${extension}\` entry file.`,
        hints: 'Use js-bundle packaging for JavaScript and TypeScript functions.'
      });
    }
    if (hasExplicitHandler) {
      throw new CliError({
        category: 'PACKAGING_CONFIG',
        code: 'PACKAGING_ENTRYFILE_HANDLER_SUFFIX',
        message: `${workloadDescription} entry file \`${entryfilePath}\` carries a \`:handler\` suffix.`,
        hints: 'Name the handler with the handlerFunction property instead.'
      });
    }

    if (filePath && workloadType === 'function') {
      const allowedRuntimes = lambdaRuntimesForFileExtension[extension];
      if (!allowedRuntimes) {
        throw new CliError({
          category: 'PACKAGING_CONFIG',
          code: 'PACKAGING_LAMBDA_ENTRYFILE_EXTENSION_UNSUPPORTED',
          message: `${workloadDescription} cannot use entry file \`${filePath}\` with extension \`.${extension}\`.`
        });
      }
      if (lambdaRuntime && !allowedRuntimes.includes(lambdaRuntime)) {
        throw new CliError({
          category: 'PACKAGING_CONFIG',
          code: 'PACKAGING_LAMBDA_RUNTIME_INCOMPATIBLE',
          message: `${workloadDescription} cannot use runtime \`${lambdaRuntime}\` with a \`.${extension}\` entry file.`,
          hints: `Compatible runtimes: ${allowedRuntimes.map((runtime) => `\`${runtime}\``).join(', ')}.`
        });
      }
    }
    if (!isFileAccessible(filePath)) {
      throw new CliError({
        category: 'PACKAGING_CONFIG',
        code: 'PACKAGING_ENTRYFILE_MISSING',
        message: `${workloadDescription} entry file \`${filePath}\` does not exist or is not accessible.`,
        hints: cwdHint
      });
    }
  } else if (packaging.type === 'dockerfile') {
    const { dockerfilePath, buildContextPath } = packaging.properties;
    const fullLocation = buildContextPath
      ? join(workingDir, buildContextPath, dockerfilePath || 'Dockerfile')
      : join(workingDir, dockerfilePath || 'Dockerfile');
    if (!isFileAccessible(fullLocation)) {
      throw new CliError({
        category: 'PACKAGING_CONFIG',
        code: 'PACKAGING_DOCKERFILE_MISSING',
        message: `${workloadDescription} Dockerfile \`${fullLocation}\` does not exist or is not accessible.`,
        hints: cwdHint
      });
    }
  } else if (packaging.type === 'custom-artifact') {
    const { packagePath } = packaging.properties;
    const fullLocation = join(workingDir, packagePath);
    if (!isFileAccessible(fullLocation) && !isDirAccessible(fullLocation)) {
      throw new CliError({
        category: 'PACKAGING_CONFIG',
        code: 'PACKAGING_ARTIFACT_PATH_MISSING',
        message: `${workloadDescription} artifact path \`${fullLocation}\` does not exist or is not accessible.`,
        hints: cwdHint
      });
    }
  } else if (packaging.type === 'buildpack') {
    const sourceDirectoryPath = (packaging.properties as BuildpackCwImagePackagingProps).sourceDirectoryPath ?? '.';
    const fullLocation = join(workingDir, sourceDirectoryPath);
    if (!isDirAccessible(fullLocation)) {
      throw new CliError({
        category: 'PACKAGING_CONFIG',
        code: 'PACKAGING_SOURCE_DIRECTORY_MISSING',
        message: `${workloadDescription} buildpack source directory \`${sourceDirectoryPath}\` does not exist or is not a directory.`,
        hints: cwdHint
      });
    }
  }
  // @todo validate prebuilt-image?
};

export const validateAwsCdkConstructProps = ({
  construct,
  workingDir
}: {
  construct: StpAwsCdkConstruct;
  workingDir: string;
}) => {
  const constructDescription = `${capitalizeFirstLetter('aws-cdk-construct')} \`${construct.name}\``;
  const cwdHint = 'Paths are resolved relative to `--cwd` or the directory containing the Stacktape config.';

  const { entryfilePath } = construct;
  if (!entryfilePath) {
    throw new CliError({
      category: 'CONFIG',
      code: 'CONFIG_CDK_ENTRYFILE_REQUIRED',
      message: `${constructDescription} is missing \`properties.entryfilePath\`.`,
      hints: `Point it to the file exporting your construct class. ${cwdHint}`
    });
  }
  const { extension, filePath } = parseUserCodeFilepath({
    codeType: `${constructDescription} entryfilePath`,
    fullPath: entryfilePath,
    workingDir
  });
  if (!supportedAwsCdkConstructExtensions.includes(extension as SupportedFileExt)) {
    throw new CliError({
      category: 'NOT_YET_IMPLEMENTED',
      code: 'PACKAGING_CDK_LANGUAGE_NOT_SUPPORTED',
      message: `Packaging \`.${extension}\` AWS CDK constructs is not yet supported.`
    });
  }
  if (!isFileAccessible(filePath)) {
    throw new CliError({
      category: 'CONFIG',
      code: 'CONFIG_CDK_ENTRYFILE_MISSING',
      message: `${constructDescription} entry file \`${filePath}\` does not exist or is not accessible.`,
      hints: cwdHint
    });
  }
};

export const validateConfigStructure = async ({
  config,
  configPath
}: {
  /** Null when no configuration was read. */
  config: StacktapeConfig | null;
  /** Absent for a configuration given in code. */
  configPath: string | undefined;
}) => {
  validateNoLegacyRedisClusters({ config });
  validateNoPipeStdio({ config });
  validateCdnSelectors({ config });
  validateNoAuroraServerlessV1({ config });
  validateAgentCoreGatewayAuthorizers({ config });
  validateDurableWorkflowsBeforeSchema({ config });
  // The generated validator is large to evaluate, so it is loaded here, when a configuration is validated, rather than
  // at startup by every command. Use Zod validator for better error messages (especially for discriminated unions)
  const { validateConfigWithZod } = await import('./zod-validator');
  const zodResult = validateConfigWithZod({ config, configPath });
  if (!zodResult.valid && 'errorMessage' in zodResult) {
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_SCHEMA_INVALID',
      message: zodResult.errorMessage
    });
  }
};

/**
 * A gateway exposes every tool it lists, so its authentication is an explicit choice: `jwt`, or `none` for a gateway
 * that is meant to be open. The schema error for a missing property does not say that.
 */
const validateAgentCoreGatewayAuthorizers = ({ config }: { config: StacktapeConfig | null }) => {
  for (const [name, resource] of Object.entries(config?.resources || {})) {
    if (resource?.type !== 'agentcore-gateway') continue;
    const authorizer = (resource as { properties?: { authorizer?: unknown } }).properties?.authorizer;
    if (authorizer === undefined) {
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'CONFIG_AGENTCORE_GATEWAY_AUTHORIZER_MISSING',
        message:
          `AgentCore gateway \`${name}\` has no \`authorizer\`. The gateway exposes all of its tools, so choose who ` +
          'can call them.',
        hints: [
          'To require a JSON Web Token: `authorizer: { type: jwt, properties: { discoveryUrl: <your OIDC discovery URL> } }`.',
          'To let anyone who can reach the gateway call its tools: `authorizer: { type: none }`.'
        ]
      });
    }
    if (authorizer && typeof authorizer === 'object' && 'discoveryUrl' in authorizer) {
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'CONFIG_SCHEMA_INVALID',
        message: `AgentCore gateway \`${name}\` sets the JWT settings directly under \`authorizer\`.`,
        hints: [
          'Move them under `properties` and add `type: jwt`: `authorizer: { type: jwt, properties: { discoveryUrl, ... } }`.'
        ]
      });
    }
  }
};

/**
 * AWS retired Aurora Serverless v1 on 31 March 2025, so v4 does not synthesize it. v2 has different capacity units and
 * creates a new cluster, so the error points to the migration guide instead of reading the config as v2.
 */
const validateNoAuroraServerlessV1 = ({ config }: { config: StacktapeConfig | null }) => {
  for (const [name, resource] of Object.entries(config?.resources || {})) {
    const engineType = (resource as { type?: string; properties?: { engine?: { type?: unknown } } } | undefined)
      ?.properties?.engine?.type;
    if (resource?.type !== 'relational-database' || typeof engineType !== 'string') continue;
    const replacement = AURORA_SERVERLESS_V1_ENGINES[engineType];
    if (!replacement) continue;
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_AURORA_SERVERLESS_V1_RETIRED',
      message:
        `Database \`${name}\` uses \`${engineType}\` (Aurora Serverless v1). AWS retired Aurora Serverless v1 on ` +
        '31 March 2025, and Stacktape v4 no longer deploys it.',
      hints: [
        `For a new database, use \`${replacement}\` and set \`minCapacity\` and \`maxCapacity\` (0.5–128 ACUs). v2 does not pause when idle.`,
        'For a deployed database, do not only change the type: the new engine creates a new cluster without your data. ' +
          `Follow ${AURORA_SERVERLESS_V1_GUIDE_URL} to migrate it.`
      ]
    });
  }
};

/**
 * CDN cookie, header and query-string selectors set exactly one option, and boolean options must be `true`. v3 accepted
 * `{ all: false }` and used the `all` behaviour anyway, so an explicit error tells the user to write what they mean.
 */
const validateCdnSelectors = ({ config }: { config: StacktapeConfig | null }) => {
  for (const [name, resource] of Object.entries(config?.resources || {})) {
    const error = findInvalidCdnSelector((resource as { properties?: unknown } | undefined)?.properties, [
      'properties'
    ]);
    if (error) {
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'CONFIG_SCHEMA_INVALID',
        message: `Resource \`${name}\`: ${error}`
      });
    }
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The `properties` of a config entry that the schema has not checked yet; `{}` when it has none. */
const propertiesOf = (entry: unknown): Record<string, unknown> =>
  isRecord(entry) && isRecord(entry.properties) ? entry.properties : {};

/**
 * Stacktape v4 renamed `redis-cluster` to `redis` and moved the node settings under `engine`. The schema error alone
 * would not say how to keep an existing cache, so a v3 resource gets the exact replacement for its settings.
 */
const validateNoLegacyRedisClusters = ({ config }: { config: StacktapeConfig | null }) => {
  const legacyResources = Object.entries(config?.resources || {}).filter(
    ([, resource]) => (resource as { type?: string } | undefined)?.type === 'redis-cluster'
  );
  if (!legacyResources.length) {
    return;
  }
  const [name, resource] = legacyResources[0];
  const { engineVersion, defaultUserPassword, accessibility, automatedBackupRetentionDays, dev, ...nodeProperties } =
    propertiesOf(resource);
  const engineProperties = { ...nodeProperties, version: engineVersion || '6.2' };
  const replacement = {
    type: 'redis',
    properties: {
      // A literal password is not repeated in the error output.
      defaultUserPassword:
        typeof defaultUserPassword === 'string' && /^\$[A-Z][A-Za-z]*\(.*\)$/.test(defaultUserPassword)
          ? defaultUserPassword
          : '<your current defaultUserPassword>',
      engine: { type: 'redis', properties: engineProperties },
      ...(accessibility !== undefined ? { accessibility } : {}),
      ...(automatedBackupRetentionDays !== undefined ? { automatedBackupRetentionDays } : {}),
      ...(dev !== undefined ? { dev } : {})
    }
  };
  throw new CliError({
    category: 'CONFIG_VALIDATION',
    code: 'CONFIG_REDIS_CLUSTER_RENAMED',
    message:
      `Resource \`${name}\` uses \`type: redis-cluster\`, which Stacktape v4 renamed to \`type: redis\`. ` +
      'Node settings moved under `engine.properties`. To keep the deployed cache unchanged, use:\n' +
      `${JSON.stringify(replacement, null, 2)}`,
    hints: [
      'This keeps the Redis OSS engine and version the cache runs (`6.2` when `engineVersion` was not set).',
      'To switch the cache to Valkey in place, set `engine.type: valkey` instead. Writes pause for a few seconds (longer without replicas), the endpoint and data stay, and the switch cannot be reversed.'
    ]
  });
};

/**
 * Stacktape v4 removed the deprecated `pipeStdio` script property; `stdioMode` is the only control. The schema error
 * alone would only call it an unknown property, so the script gets the exact replacement.
 */
const validateNoPipeStdio = ({ config }: { config: StacktapeConfig | null }) => {
  for (const [name, script] of Object.entries(config?.scripts || {})) {
    const properties = propertiesOf(script);
    if (!('pipeStdio' in properties)) continue;
    const { pipeStdio } = properties;
    const replacement =
      properties.stdioMode !== undefined
        ? `Delete \`pipeStdio\`; the script already sets \`stdioMode: ${valueText(properties.stdioMode)}\`.`
        : pipeStdio === false
          ? 'Replace it with `stdioMode: ignore`.'
          : 'Replace it with `stdioMode: capture`, or delete it: `capture` is the default.';
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_SCRIPT_PIPE_STDIO_REMOVED',
      message: `Script \`${name}\` uses \`pipeStdio\`, which Stacktape v4 removed. ${replacement}`,
      hints: [
        '`pipeStdio: true` becomes `stdioMode: capture` and `pipeStdio: false` becomes `stdioMode: ignore`.',
        'Use `stdioMode: inherit` for a script that needs interactive terminal input.'
      ]
    });
  }
};

const validateResourceNameUniqueness = ({ configManager }: { configManager: ConfigManager }) => {
  const resourceNames = configManager.allConfigResources.map(({ name }) => name);
  const duplicates = getUniqueDuplicates(resourceNames);
  if (duplicates.length) {
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_RESOURCE_NAME_DUPLICATE',
      message: `Resource names must be unique. Duplicates: ${duplicates.map((name) => `\`${name}\``).join(', ')}.`
    });
  }
  // The task that runs a function's or site's release command gets a name of its own, and with it AWS resource names.
  for (const { name: taskName, releaseTaskOf } of configManager.releaseTaskWorkloads) {
    const taken = resourceNames.find((name) => name.toLowerCase() === taskName.toLowerCase());
    if (taken) {
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'CONFIG_RESOURCE_NAME_RESERVED',
        message: `Resource name \`${taken}\` is the name Stacktape gives the release command task of \`${releaseTaskOf}\`.`,
        hints: `Rename \`${taken}\`.`
      });
    }
  }
};

const validateResourceNames = ({ configManager }: { configManager: ConfigManager }) => {
  configManager.allConfigResources.forEach(({ name }) => {
    if (!isAlphanumeric(name)) {
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'CONFIG_RESOURCE_NAME_INVALID',
        message: `Resource name \`${name}\` is invalid. Resource names must be alphanumeric.`
      });
    }
  });
};

/** Names the guardrail first: the developer must know an organization policy, not a config error, stopped them. */
const guardrailViolation = (type: GuardrailDefinition['type'], code: string, message: string) =>
  new CliError({
    category: 'GUARDRAIL',
    code,
    message: `Blocked by the organization guardrail "${GUARDRAIL_TITLES[type]}". ${message}`,
    hints: 'Change the configuration, or ask an organization admin to change the guardrail in the Stacktape Console.'
  });

export const validateGuardrails = ({
  guardrails,
  hasConfig,
  configManager,
  stackContext,
  isProduction
}: {
  guardrails: GuardrailDefinition[];
  hasConfig: boolean;
  configManager: ConfigManager;
  stackContext: StackContext;
  isProduction: boolean;
}) => {
  for (const guardrail of guardrails || []) {
    if (guardrailScope(guardrail) === 'PRODUCTION_STAGES' && !isProduction) continue;
    switch (guardrail.type) {
      case 'stage-restriction': {
        const { allowedStages } = guardrail.properties;
        if (allowedStages?.length && !allowedStages.includes(stackContext.stage)) {
          throw guardrailViolation(
            guardrail.type,
            'GUARDRAIL_STAGE_RESTRICTED',
            `Stage \`${stackContext.stage}\` is not allowed. Allowed stages: ${allowedStages.map((stage) => `\`${stage}\``).join(', ')}.`
          );
        }
        break;
      }
      case 'region-restriction': {
        const { allowedRegions } = guardrail.properties;
        if (allowedRegions?.length && !allowedRegions.includes(stackContext.region)) {
          throw guardrailViolation(
            guardrail.type,
            'GUARDRAIL_REGION_RESTRICTED',
            `Region \`${stackContext.region}\` is not allowed. Allowed regions: ${allowedRegions.map((region) => `\`${region}\``).join(', ')}.`
          );
        }
        break;
      }
      case 'command-restriction': {
        const { blockedCommands } = guardrail.properties;
        if (blockedCommands?.length && blockedCommands.includes(stackContext.command)) {
          throw guardrailViolation(
            guardrail.type,
            'GUARDRAIL_COMMAND_BLOCKED',
            `Command \`${publicCommandName(stackContext.command)}\` is blocked. Blocked commands: ${blockedCommands.map((command) => `\`${publicCommandName(command)}\``).join(', ')}.`
          );
        }
        break;
      }
      case 'resource-type-restriction': {
        if (!hasConfig) break;
        const { blockedResourceTypes } = guardrail.properties;
        if (!blockedResourceTypes?.length) break;
        for (const resource of configManager.allConfigResources) {
          // Guardrails saved before Stacktape v4 block Redis caches under their former `redis-cluster` type.
          const isBlocked =
            blockedResourceTypes.includes(resource.type) ||
            (resource.type === 'redis' && blockedResourceTypes.includes('redis-cluster'));
          if (isBlocked) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_RESOURCE_TYPE_BLOCKED',
              `Resource \`${resource.name}\` uses blocked type \`${resource.type}\`. Blocked resource types: ${blockedResourceTypes.map((type) => `\`${type}\``).join(', ')}.`
            );
          }
        }
        break;
      }
      case 'require-vpc-databases': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        const vpcOnlyModes = ['vpc', 'scoping-workloads-in-vpc'];
        for (const db of configManager.databases) {
          const accessibilityMode = (db as StpRelationalDatabase).accessibility?.accessibilityMode || 'internet';
          if (!vpcOnlyModes.includes(accessibilityMode)) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_DATABASE_VPC_REQUIRED',
              `Database \`${db.name}\` uses accessibility mode \`${accessibilityMode}\`. It must use \`vpc\` or \`scoping-workloads-in-vpc\`.`
            );
          }
        }
        for (const db of configManager.dsqlDatabases) {
          throw guardrailViolation(
            guardrail.type,
            'GUARDRAIL_DSQL_VPC_ACCESS_UNAVAILABLE',
            `Aurora DSQL database \`${db.name}\` uses the public service endpoint. This Stacktape version cannot configure the PrivateLink endpoint required by \`require-vpc-databases\`.`
          );
        }
        for (const os of configManager.openSearchDomains) {
          const accessibilityMode = (os as StpOpenSearchDomain).accessibility?.accessibilityMode || 'internet';
          if (!vpcOnlyModes.includes(accessibilityMode)) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_OPENSEARCH_VPC_REQUIRED',
              `OpenSearch domain \`${os.name}\` uses accessibility mode \`${accessibilityMode}\`. It must use \`vpc\` or \`scoping-workloads-in-vpc\`.`
            );
          }
        }
        break;
      }
      case 'require-deletion-protection': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        for (const db of configManager.databases) {
          if (!(db as StpRelationalDatabase).deletionProtection) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_DATABASE_DELETION_PROTECTION_REQUIRED',
              `Database \`${db.name}\` must enable \`deletionProtection\`.`
            );
          }
        }
        for (const db of configManager.dsqlDatabases) {
          if (!db.deletionProtection) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_DATABASE_DELETION_PROTECTION_REQUIRED',
              `Database \`${db.name}\` must enable \`deletionProtection\`.`
            );
          }
        }
        break;
      }
      case 'require-dead-letter-queue': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        const deadLetterQueues = getDeadLetterQueueNames(configManager.sqsQueues as StpSqsQueue[]);
        for (const queue of configManager.sqsQueues) {
          if (!(queue as StpSqsQueue).redrivePolicy && !deadLetterQueues.has(queue.name)) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_SQS_DEAD_LETTER_QUEUE_REQUIRED',
              `SQS queue \`${queue.name}\` must configure a \`redrivePolicy\` with a dead-letter queue.`
            );
          }
        }
        break;
      }
      case 'function-memory-limit': {
        if (!hasConfig) break;
        const { maxMemoryMB } = guardrail.properties;
        if (!maxMemoryMB) break;
        const allFnsForMemory = [...configManager.functions, ...configManager.edgeLambdaFunctions];
        for (const fn of allFnsForMemory) {
          const memory = (fn as StpLambdaFunction).memory || 1024;
          if (memory > maxMemoryMB) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_FUNCTION_MEMORY_EXCEEDED',
              `Function \`${fn.name}\` uses \`${memory} MB\`, exceeding the \`${maxMemoryMB} MB\` limit.`
            );
          }
        }
        break;
      }
      case 'function-timeout-limit': {
        if (!hasConfig) break;
        const { maxTimeoutSeconds } = guardrail.properties;
        if (!maxTimeoutSeconds) break;
        const allFnsForTimeout = [...configManager.functions, ...configManager.edgeLambdaFunctions];
        for (const fn of allFnsForTimeout) {
          const timeout = (fn as StpLambdaFunction).timeout || 20;
          if (timeout > maxTimeoutSeconds) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_FUNCTION_TIMEOUT_EXCEEDED',
              `Function \`${fn.name}\` uses a \`${timeout}s\` timeout, exceeding the \`${maxTimeoutSeconds}s\` limit.`
            );
          }
        }
        break;
      }
      case 'container-resource-limit': {
        if (!hasConfig) break;
        const { maxCpu, maxMemoryMB } = guardrail.properties;
        for (const workload of configManager.allContainerWorkloads) {
          const resources = (workload as StpContainerWorkload).resources;
          if (maxCpu && resources?.cpu && resources.cpu > maxCpu) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_CONTAINER_CPU_EXCEEDED',
              `Container workload \`${workload.name}\` uses \`${resources.cpu} vCPU\`, exceeding the \`${maxCpu} vCPU\` limit.`
            );
          }
          if (maxMemoryMB && resources?.memory && resources.memory > maxMemoryMB) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_CONTAINER_MEMORY_EXCEEDED',
              `Container workload \`${workload.name}\` uses \`${resources.memory} MB\`, exceeding the \`${maxMemoryMB} MB\` limit.`
            );
          }
        }
        break;
      }
      case 'database-engine-restriction': {
        if (!hasConfig) break;
        const { allowedEngines } = guardrail.properties;
        if (!allowedEngines?.length) break;
        for (const db of configManager.databases) {
          const engineType = (db as StpRelationalDatabase).engine?.type;
          if (engineType && !allowedEngines.includes(engineType)) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_DATABASE_ENGINE_RESTRICTED',
              `Database \`${db.name}\` uses disallowed engine \`${engineType}\`. Allowed engines: ${allowedEngines.map((engine) => `\`${engine}\``).join(', ')}.`
            );
          }
        }
        break;
      }
      case 'database-instance-restriction': {
        if (!hasConfig) break;
        const { allowedInstanceSizes, blockedInstanceSizes } = guardrail.properties;
        if (!allowedInstanceSizes?.length && !blockedInstanceSizes?.length) break;
        for (const db of configManager.databases) {
          const engine = (db as StpRelationalDatabase).engine;
          const instanceSizes = getDbInstanceSizes(engine);
          for (const size of instanceSizes) {
            if (allowedInstanceSizes?.length && !allowedInstanceSizes.includes(size)) {
              throw guardrailViolation(
                guardrail.type,
                'GUARDRAIL_DATABASE_INSTANCE_SIZE_NOT_ALLOWED',
                `Database \`${db.name}\` uses instance size \`${size}\`. Allowed sizes: ${allowedInstanceSizes.map((instanceSize) => `\`${instanceSize}\``).join(', ')}.`
              );
            }
            if (blockedInstanceSizes?.includes(size)) {
              throw guardrailViolation(
                guardrail.type,
                'GUARDRAIL_DATABASE_INSTANCE_SIZE_BLOCKED',
                `Database \`${db.name}\` uses blocked instance size \`${size}\`. Blocked sizes: ${blockedInstanceSizes.map((instanceSize) => `\`${instanceSize}\``).join(', ')}.`
              );
            }
          }
        }
        break;
      }
      case 'require-waf': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        // Convex owns a fixed internal ALB and does not expose `useFirewall`; enforcing the setting there would
        // create an impossible policy. Direct ALBs and ALBs generated for web/private services are configurable.
        const configurableLoadBalancers = configManager.allApplicationLoadBalancers.filter(
          ({ configParentResourceType }) => configParentResourceType !== 'convex'
        );
        for (const alb of configurableLoadBalancers) {
          if (!(alb as StpApplicationLoadBalancer).useFirewall) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_WAF_REQUIRED',
              `Application load balancer \`${alb.name}\` must enable \`useFirewall\`.`
            );
          }
        }
        break;
      }
      case 'require-stack-termination-protection': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        if (!configManager.deploymentConfig.terminationProtection) {
          throw guardrailViolation(
            guardrail.type,
            'GUARDRAIL_STACK_TERMINATION_PROTECTION_REQUIRED',
            'This stack must set `deploymentConfig.terminationProtection` to `true`.'
          );
        }
        break;
      }
      case 'require-data-backups': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        for (const db of configManager.dsqlDatabases) {
          throw guardrailViolation(
            guardrail.type,
            'GUARDRAIL_DSQL_BACKUP_UNVERIFIABLE',
            `Aurora DSQL database \`${db.name}\` has no Stacktape-managed backup policy. This Stacktape version cannot verify an external AWS Backup plan required by \`require-data-backups\`.`
          );
        }
        for (const db of configManager.databases) {
          if ((db as StpRelationalDatabase).automatedBackupRetentionDays === 0) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_DATABASE_BACKUP_REQUIRED',
              `Database \`${db.name}\` disables automated backups. Set \`automatedBackupRetentionDays\` to at least \`1\`.`
            );
          }
        }
        for (const table of configManager.dynamoDbTables) {
          if (!table.enablePointInTimeRecovery) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_DYNAMODB_BACKUP_REQUIRED',
              `DynamoDB table \`${table.name}\` must set \`enablePointInTimeRecovery\` to \`true\`.`
            );
          }
        }
        for (const filesystem of configManager.efsFilesystems) {
          if (!filesystem.backupEnabled) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_EFS_BACKUP_REQUIRED',
              `EFS filesystem \`${filesystem.name}\` must set \`backupEnabled\` to \`true\`.`
            );
          }
        }
        break;
      }
      case 'require-multiple-container-instances': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        // Self-hosted Convex has a fixed single-backend correctness invariant. Users cannot raise its instance count,
        // so only enforce this on container workloads whose scaling they can configure.
        const configurableContainerWorkloads = configManager.allContainerWorkloads.filter(
          ({ configParentResourceType }) => configParentResourceType !== 'convex'
        );
        for (const workload of configurableContainerWorkloads) {
          if (workload.scaling.minInstances < 2) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_MULTIPLE_CONTAINER_INSTANCES_REQUIRED',
              `Container workload \`${workload.name}\` must configure \`scaling.minInstances\` to at least \`2\` (currently \`${workload.scaling.minInstances}\`).`
            );
          }
        }
        break;
      }
      case 'require-custom-domain': {
        if (!hasConfig || !guardrail.properties.enabled) break;
        for (const ws of configManager.webServices) {
          if (!(ws as StpWebService).customDomains?.length) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_CUSTOM_DOMAIN_REQUIRED',
              `Web service \`${ws.name}\` must configure a custom domain.`
            );
          }
        }
        for (const hb of configManager.hostingBuckets) {
          if (!(hb as StpHostingBucket).customDomains?.length) {
            throw guardrailViolation(
              guardrail.type,
              'GUARDRAIL_CUSTOM_DOMAIN_REQUIRED',
              `Hosting bucket \`${hb.name}\` must configure a custom domain.`
            );
          }
        }
        break;
      }
      case 'resource-count-limit': {
        if (!hasConfig) break;
        const { maxResources } = guardrail.properties;
        if (!maxResources) break;
        const resourceCount = configManager.allConfigResources.length;
        if (resourceCount > maxResources) {
          throw guardrailViolation(
            guardrail.type,
            'GUARDRAIL_RESOURCE_COUNT_EXCEEDED',
            `Stack has \`${resourceCount}\` resources, exceeding the limit of \`${maxResources}\`.`
          );
        }
        break;
      }
    }
  }
};

const getDbInstanceSizes = (engine: StpRelationalDatabase['engine']): string[] => {
  if (!engine) return [];
  const engineType = engine.type;
  if (engineType === 'aurora-mysql-serverless-v2' || engineType === 'aurora-postgresql-serverless-v2') return [];
  if (engineType === 'aurora-mysql' || engineType === 'aurora-postgresql') {
    return ((engine as AuroraEngine).properties?.instances || []).map((i) => i.instanceSize).filter(Boolean);
  }
  // RDS engines
  const rdsProps = (engine as RdsEngine).properties;
  const sizes: string[] = [];
  if (rdsProps?.primaryInstance?.instanceSize) sizes.push(rdsProps.primaryInstance.instanceSize);
  if (rdsProps?.readReplicas) {
    for (const replica of rdsProps.readReplicas) {
      if (replica.instanceSize) sizes.push(replica.instanceSize);
    }
  }
  return sizes;
};

const validateBastionReferences = ({ configManager }: { configManager: ConfigManager }) => {
  [
    ...Object.values(configManager.scripts)
    // ...(Object.values(configManager.hooks) as InlineScriptLifecycleHook[][]).flat()
  ]
    .filter(({ type }) => type === 'bastion-script' || type === 'local-script-with-bastion-tunneling')
    .forEach(({ type, properties: { bastionResource } }: BastionScript | LocalScriptWithBastionTunneling) => {
      if (bastionResource) {
        const { resource, restPath, validPath, fullyResolved } = configManager.findResourceInConfig({
          nameChain: bastionResource.split('.')
        });
        if (!fullyResolved || resource.type !== 'bastion') {
          throw configErrors.unresolvedResourceReference({
            stpResourceName: bastionResource,
            stpResourceType: 'bastion',
            referencedFrom: type,
            validResourcePath: validPath,
            invalidRestResourcePath: restPath,
            possibleNestedResources: Object.keys(resource?._nestedResources || {}),
            incorrectResourceType: resource?.type !== 'bastion'
          });
        }
      } else if (!configManager.bastions.length) {
        throw configErrors.bastionScriptRequiresBastion({ scriptType: type });
      }
    });
};

const validateReuseVpcConfig = ({ configManager }: { configManager: ConfigManager }) => {
  const reuseVpc = configManager.config?.stackConfig?.vpc?.reuseVpc;

  if (!reuseVpc) {
    return; // No validation needed if not using reuseVpc
  }
  if (configManager.config?.stackConfig?.vpc?.shared === true) {
    throw configErrors.sharedVpcWithReuseVpc(null);
  }

  const hasVpcId = Boolean(reuseVpc.vpcId);
  const hasProjectStage = Boolean(reuseVpc.projectName && reuseVpc.stage);

  // XOR validation: exactly one method must be specified
  if (hasVpcId === hasProjectStage) {
    throw configErrors.reusedVpcSelectorInvalid(null);
  }

  // If using projectName/stage, both must be present
  if (!hasVpcId && (!reuseVpc.projectName || !reuseVpc.stage)) {
    throw configErrors.reusedVpcSelectorInvalid(null);
  }
};

/**
 * Stacktape owns every `stp:` stack tag. A user tag would replace Stacktape's own (`stp:dev-stack` on a deployed stack
 * would let `stacktape dev` take it over), so the prefix is refused.
 */
export const validateStackTags = ({ configManager }: { configManager: Pick<ConfigManager, 'config'> }) => {
  for (const { name } of configManager.config?.stackConfig?.tags ?? []) {
    if (name.trim().toLowerCase().startsWith('stp:')) throw configErrors.reservedStackTag({ tagName: name });
  }
};

const validateNatConfig = ({ configManager }: { configManager: ConfigManager }) => {
  const nat = configManager.config?.stackConfig?.nat;
  const required = configManager.resourcesRequiringNat;
  if (!nat) {
    // A reused VPC brings its owner's NAT; this stack creates none and cannot ask for one. Only commands that build
    // the template are blocked: logs, info, delete and the rest keep working on a stack that still has to add it.
    const buildsTemplate = ['deploy', 'package', 'synth', 'diff', 'validate'].includes(
      configManager.deploymentContext.command
    );
    if (required.length && !configManager.reuseVpcConfig && buildsTemplate) {
      throw configErrors.natRequired({ resourceNames: required.map(({ name }) => name) });
    }
    return;
  }
  if (typeof nat === 'string') return;
  if (nat.instanceSize && nat.type === 'gateway') {
    throw configErrors.natInstanceSizeRequiresInstanceType(null);
  }
  if (nat.instanceSize && !isGravitonInstanceSize(nat.instanceSize)) {
    throw configErrors.natInstanceSizeNotArm({ instanceSize: nat.instanceSize });
  }
  if (nat.availabilityZones && nat.type === 'ec2') {
    throw configErrors.natAvailabilityZonesWithSingleInstance(null);
  }
};

// these are only static validations that can be ran after the initial resolving of the config
// however there are some validations that can only be performed after domain services are initialized
// for example validating domain usability etc - those validation are mostly executed as a part of resource resolvers
export const runInitialValidations = ({
  configManager,
  stackContext
}: {
  configManager: ConfigManager;
  stackContext: StackContext;
}) => {
  validateResourceNameUniqueness({ configManager });
  validateResourceNames({ configManager });
  validateReuseVpcConfig({ configManager });
  validateNatConfig({ configManager });
  validateStackTags({ configManager });
  // `sleep` with hours or names it cannot work with, before anything is built (a production stage has none left). Only for
  // commands that build the template: logs, info and delete keep working on a stage that was reclassified.
  if (['deploy', 'package', 'synth', 'diff', 'validate'].includes(configManager.deploymentContext.command)) {
    const sleep = resolveStagePowerSettings({ config: configManager, stack: stackContext });
    // Nothing is lost (the stage check wakes the stage before a message expires), but the stage then wakes outside
    // the hours someone chose.
    describeQueueRetentionRisks(sleep).forEach((message) => tuiManager.warn(message));
    // `whenIdle` keeps running what functions use; the deploy says so once, so nobody expects it to stop.
    const keptAwake = sleep?.whenIdle ? describeKeptAwakeWhileIdle(configManager) : undefined;
    if (keptAwake) tuiManager.info(keptAwake);
  }
  // Rejects `autoRollback: false` next to rollback alarms before anything is built.
  resolveAutoRollback({ deploymentConfig: configManager.config?.deploymentConfig });
  // validateProviders();
  validateBastionReferences({ configManager });
  validateKafkaConsumerGroupUniqueness({ configManager });
  configManager.agentCoreRuntimes.forEach((resource) => {
    validateAgentCoreRuntimeConfig({ resource });
  });
  configManager.durableWorkflows.forEach((workflow) => {
    validateDurableWorkflowConfig({ workflow, region: stackContext.region });
  });
  // packaging props
  configManager.allContainerWorkloadContainers.forEach((props) =>
    validatePackagingProps({
      ...props,
      containerName: props.name,
      workingDir: stackContext.workingDir
    })
  );
  configManager.allBatchJobContainers.forEach((props) =>
    validatePackagingProps({
      ...props,
      workingDir: stackContext.workingDir
    })
  );
  configManager.allUserCodeLambdas.forEach((props) =>
    validatePackagingProps({
      ...props,
      workloadType: props.type,
      workloadName: props.name,
      lambdaRuntime: props.runtime,
      workingDir: stackContext.workingDir
    })
  );
  configManager.awsCdkConstructs.forEach((construct) => {
    validateAwsCdkConstructProps({ construct, workingDir: stackContext.workingDir });
  });
  configManager.convexes.forEach((resource) => {
    validateConvexConfig({ resource, workingDir: stackContext.workingDir });
  });
  // http-api-gateway
  configManager.allHttpApiGateways.forEach((resource) => {
    validateHttpApiGatewayConfig({ activeConfig: configManager, resource });
  });
  configManager.allWebsocketApiGateways.forEach((resource) => {
    validateWebsocketApiGatewayConfig({ activeConfig: configManager, resource });
  });
  validateAppSyncIntegrations({ activeConfig: configManager });
  configManager.allAppsyncApis.forEach((resource) => {
    validateAppSyncApiConfig({ activeConfig: configManager, resource, workingDir: stackContext.workingDir });
  });
  // application-load-balancer
  configManager.applicationLoadBalancers.forEach((definition) => {
    validateApplicationLoadBalancerConfig({ activeConfig: configManager, definition });
  });
  // network-load-balancer
  configManager.networkLoadBalancers.forEach((definition) => {
    validateNetworkLoadBalancerConfig({ activeConfig: configManager, definition });
  });
  configManager.hostingBuckets.forEach((definition) => {
    validateHostingBucketConfig({ definition, workingDir: stackContext.workingDir });
  });
  // relational databases
  configManager.databases.forEach((definition) => {
    validateRelationalDatabaseConfig({ resource: definition });
  });
  // web services
  configManager.webServices.forEach((resource) => {
    validateWebServiceConfig({ resource });
  });
  configManager.batchJobs.forEach((definition) => {
    validateContainerSecrets({
      environment: definition.container.environment,
      secrets: definition.container.secrets,
      workloadName: definition.name
    });
    // Batch jobs run on EC2 compute environments, where `Vcpus` is an integer. CloudFormation rejected a fraction
    // only after the deployment had started.
    if (!Number.isInteger(definition.resources.cpu)) {
      throw configErrors.batchJobCpuNotWholeNumber({ stpResourceName: definition.name, cpu: definition.resources.cpu });
    }
  });
  // multi container workload
  configManager.allContainerWorkloads.forEach((definition) => {
    validateMultiContainerWorkloadConfig({ activeConfig: configManager, definition, stageName: stackContext.stage });
  });
  // sns topics
  configManager.snsTopics.forEach((resource) => {
    validateSnsTopicConfig({ resource });
  });
  configManager.emailSenders.forEach((resource) => {
    validateEmailSenderConfig({ resource });
  });
  validateEmailSenderIdentityUniqueness(configManager.emailSenders);
  // sqs queues
  configManager.sqsQueues.forEach((resource) => {
    validateSqsQueueConfig({ resource });
  });
  validateSqsTriggerTimeouts({
    functions: [...configManager.functions, ...configManager.durableWorkflowFunctions],
    sqsQueues: configManager.sqsQueues
  });
  // nextjs-webs
  configManager.nextjsWebs.forEach((resource) => {
    validateNextjsWebConfig({ resource, workingDir: stackContext.workingDir });
  });
  // ssr-webs (astro, nuxt, sveltekit, solidstart, tanstack, remix)
  configManager.astroWebs.forEach((resource) => {
    validateSsrWebConfig({ resource, workingDir: stackContext.workingDir });
  });
  configManager.nuxtWebs.forEach((resource) => {
    validateSsrWebConfig({ resource, workingDir: stackContext.workingDir });
  });
  configManager.sveltekitWebs.forEach((resource) => {
    validateSsrWebConfig({ resource, workingDir: stackContext.workingDir });
  });
  configManager.solidstartWebs.forEach((resource) => {
    validateSsrWebConfig({ resource, workingDir: stackContext.workingDir });
  });
  configManager.tanstackWebs.forEach((resource) => {
    validateSsrWebConfig({ resource, workingDir: stackContext.workingDir });
  });
  configManager.remixWebs.forEach((resource) => {
    validateSsrWebConfig({ resource, workingDir: stackContext.workingDir });
  });
  // lambdas
  [...configManager.functions, ...configManager.durableWorkflowFunctions].forEach((resource) => {
    validateLambdaConfig({ definition: resource });
  });
};
