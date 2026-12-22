import type {
  CfInfrastructureModuleData,
  StpCfInfrastructureModuleType
} from '@domain-services/cloudformation-registry-manager/types';
import type { StacktapeCommand } from 'src/config/cli/types';
import type { StacktapeResourceDefinition } from '@stacktape/config/shared';
import type { LambdaRuntime } from '@stacktape/config/primitives';

export const IS_DEV = process.env.STP_DEV_MODE === 'true';

export const VALID_CONFIG_PATHS = ['stacktape.yaml', 'stacktape.yml', 'stacktape.js', 'stacktape.ts'];
export const ANNOUNCEMENTS_ENDPOINT = 'https://announcements.stacktape-dev.com';
export const SCHEMAS_BUCKET_NAME =
  process.env.SCHEMAS_BUCKET_NAME || 'internal-services-production-schemasbucket-eb6fca19';
export const DEFAULT_STARTER_PROJECT_TARGET_DIRECTORY = 'stacktape-project';

/** `STP_DISABLE_TELEMETRY=1` or the cross-tool `DO_NOT_TRACK=1` turns anonymous usage telemetry off. */
export const IS_TELEMETRY_DISABLED =
  process.env.STP_DISABLE_TELEMETRY === '1' || ['1', 'true'].includes(process.env.DO_NOT_TRACK ?? '');
/** Disables the desktop notification fired when a long command finishes while the terminal is unfocused. */
export const ARE_NOTIFICATIONS_DISABLED = process.env.STP_DISABLE_NOTIFICATIONS === '1';
/** A command must run at least this long before a completion notification fires. */
export const NOTIFICATION_MIN_DURATION_MS = 20_000;
export const possiblySupportedLangExtensions = [
  'js',
  'ts',
  'mjs',
  'mts',
  'cjs',
  'cts',
  'py',
  'java',
  'rb',
  'go',
  'php',
  'cs',
  'rs',
  'jsx',
  'tsx'
] as const;

export const lambdaRuntimesForFileExtension: {
  [_ext in (typeof possiblySupportedLangExtensions)[number]]: LambdaRuntime[];
} = {
  // Node.js 24 stays the default: Node.js 26 reached Lambda in November 2026, and native modules often publish
  // prebuilt binaries for a new major months later.
  js: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  ts: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  mjs: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  mts: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  cjs: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  cts: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  jsx: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  tsx: ['nodejs24.x', 'nodejs26.x', 'nodejs22.x', 'nodejs20.x', 'nodejs18.x'],
  // The first entry is the default runtime, and the build uses the same version. Python's native wheels are built per
  // minor version: many packages pinned before late 2025 (psycopg-binary 3.2.3, pydantic-core 2.27, numpy 2.2) have
  // wheels for 3.13 but not for 3.14, so a 3.14 default would fail their install. 3.13 is also v3's default runtime.
  py: ['python3.13', 'python3.14', 'python3.12', 'python3.11', 'python3.10'],
  java: ['java25', 'java21', 'java17', 'java11'],
  rb: ['ruby4.0', 'ruby3.4', 'ruby3.3'],
  // PHP runs only as a container (buildpack packaging); no Lambda runtime is offered for it.
  php: [],
  go: ['provided.al2023', 'provided.al2'],
  rs: ['provided.al2023', 'provided.al2'],
  cs: ['dotnet10', 'dotnet8', 'dotnet6']
};
/**
 * Every entry-file extension `js-bundle` packaging bundles: JavaScript and TypeScript in their plain, ES-module
 * (`.mjs`/`.mts`) and CommonJS (`.cjs`/`.cts`) spellings, and JSX/TSX. The bundler accepts them all; this list is the
 * one place that says so, for validation and for choosing the Node.js packaging path.
 */
export const jsEntryFileExtensions = ['js', 'ts', 'jsx', 'tsx', 'mjs', 'mts', 'cjs', 'cts'] as const;
export const isJsEntryFileExtension = (extension: string): boolean =>
  (jsEntryFileExtensions as readonly string[]).includes(extension);

export const supportedWorkloadExtensions: (typeof possiblySupportedLangExtensions)[number][] = [
  ...jsEntryFileExtensions,
  'py',
  'java',
  'go',
  'rb',
  'cs',
  'rs'
];
export const supportedAwsCdkConstructExtensions: (typeof possiblySupportedLangExtensions)[number][] = ['js', 'ts'];
export const supportedCodeConfigLanguages: (typeof possiblySupportedLangExtensions)[number][] = ['js', 'ts', 'py'];

export const DEFAULT_CLOUDFORMATION_REGISTRY_BUCKET_NAME = 'stacktape-infrastructure-modules';
export const DEFAULT_CLOUDFORMATION_REGISTRY_BUCKET_REGION = 'eu-west-1' as const;

export const DEFAULT_KEEP_PREVIOUS_DEPLOYMENT_ARTIFACTS_COUNT = 25;

export const DEFAULT_MAXIMUM_PARALLEL_ARTIFACT_UPLOADS = 10;
export const DEFAULT_MAXIMUM_PARALLEL_BUCKET_SYNCS = 10;
// @todo
export const linksMap = {
  pricingPage: 'https://stacktape.com#pricing',
  docs: 'https://docs.stacktape.com',
  javaWorkloadIssue: 'https://github.com/stacktape/stacktape/issues/5',
  pythonWorkloadIssue: 'https://github.com/stacktape/stacktape/issues/4',
  csharpWorkloadIssue: 'https://github.com/stacktape/stacktape/issues/3',
  rubyWorkloadIssue: 'https://github.com/stacktape/stacktape/issues/2',
  goWorkloadIssue: 'https://github.com/stacktape/stacktape/issues/1',
  newIssue: 'https://github.com/stacktape/stacktape/issues/new'
};

export const defaultLogRetentionDays = {
  httpApiGateway: 30,
  batchJob: 90,
  containerWorkload: 90,
  lambdaFunction: 90,
  redis: 30,
  relationalDatabase: 90
};

/**
 * What each resource type's defaults entry is allowed to contain, correlated to that type.
 *
 * Keying off the authored union rather than `Partial<StpResource>` is what makes the constraint mean anything: a
 * union of partials accepts any variant's property under any key, so it would have allowed a bastion default to
 * supply `memory`. Mapping `as TResource['type']` checks each entry against its own resource.
 *
 * `batch-job` is the one entry that reaches into a nested bag, and `BatchJobResources` requires `cpu` alongside
 * `memory`, so its `resources` is admitted one level shallower. That single explicit exception is deliberate: a
 * general recursive partial would stop the constraint from describing what this table actually is.
 */
type ResourceDefaultsByType = {
  [TResource in StacktapeResourceDefinition as TResource['type']]: TResource extends { type: 'batch-job' }
    ? Omit<Partial<NonNullable<TResource['properties']>>, 'resources'> & {
        resources?: Partial<NonNullable<TResource['properties']>['resources']>;
      }
    : Partial<NonNullable<TResource['properties']>>;
};

/**
 * The per-type defaults `mergeStacktapeDefaults` merges into a normalized resource.
 *
 * The constraint is applied with `satisfies` rather than as an annotation so the inferred type keeps each entry's
 * actual keys: `DefaultedResource` reads them back off this table instead of restating them somewhere they could
 * drift. Every resource type still needs an entry. Do not add `as const` — it would narrow each default to its own
 * literal and claim, for instance, that a Lambda's memory can only ever be 1024.
 */
export const RESOURCE_DEFAULTS = {
  'batch-job': {
    resources: {
      memory: 1024
    }
  },
  'web-service': {
    scaling: {
      scalingPolicy: {
        keepAvgCpuUtilizationUnder: 80,
        keepAvgMemoryUtilizationUnder: 80
      },
      minInstances: 1,
      maxInstances: 1
    }
  },
  'private-service': {
    scaling: {
      scalingPolicy: {
        keepAvgCpuUtilizationUnder: 80,
        keepAvgMemoryUtilizationUnder: 80
      },
      minInstances: 1,
      maxInstances: 1
    }
  },
  'worker-service': {
    scaling: {
      scalingPolicy: {
        keepAvgCpuUtilizationUnder: 80,
        keepAvgMemoryUtilizationUnder: 80
      },
      minInstances: 1,
      maxInstances: 1
    }
  },
  'multi-container-workload': {
    scaling: {
      scalingPolicy: {
        keepAvgCpuUtilizationUnder: 80,
        keepAvgMemoryUtilizationUnder: 80
      },
      minInstances: 1,
      maxInstances: 1
    }
  },
  function: {
    memory: 1024,
    timeout: 20
  },
  'edge-lambda-function': {
    memory: 128,
    timeout: 3
  },
  'durable-workflow': {
    memory: 1024,
    timeout: 300,
    runTimeout: 31622400,
    historyRetentionDays: 14
  },
  'application-load-balancer': {},
  'custom-resource-instance': {},
  'custom-resource-definition': {},
  'event-bus': {},
  'http-api-gateway': {},
  'websocket-api-gateway': {
    routeSelectionExpression: '$request.body.action'
  },
  'appsync-api': {
    schemaFilePath: 'schema.graphql',
    logging: {
      fieldLogLevel: 'error',
      includeVerboseContent: false,
      retentionDays: 30
    },
    queryDepthLimit: 10,
    resolverCountLimit: 1000,
    introspectionEnabled: true,
    xrayEnabled: false
  },
  'mongo-db-atlas-cluster': {},
  'relational-database': {},
  'state-machine': {},
  'user-auth-pool': {},
  'dynamo-db-table': {},
  'dsql-database': {},
  'email-sender': {
    manageIdentity: true as boolean
  },
  redis: {},
  'deployment-script': {},
  'upstash-redis': {},
  bucket: {},
  'hosting-bucket': {},
  'aws-cdk-construct': {},
  'sns-topic': {},
  'sqs-queue': {},
  'kinesis-stream': {},
  'kafka-cluster': {},
  'web-app-firewall': {},
  bastion: {
    instanceSize: 't3.micro'
  },
  'nextjs-web': {},
  'astro-web': {},
  'nuxt-web': {},
  'sveltekit-web': {},
  'solidstart-web': {},
  'tanstack-web': {},
  'remix-web': {},
  'open-search-domain': {},
  'efs-filesystem': {},
  'network-load-balancer': {},
  'uptime-check': {
    method: 'GET',
    intervalSeconds: 60,
    timeoutSeconds: 10,
    followRedirects: true,
    enabled: true,
    evaluation: {
      consecutiveFailures: 2,
      consecutiveSuccesses: 2
    }
  },
  'synthetic-test': {
    scheduleRate: 'rate(5 minutes)',
    timeoutSeconds: 60,
    memory: 1024,
    retentionDays: 31
  },
  convex: {},
  'agentcore-runtime': {},
  'agentcore-memory': {},
  'agentcore-gateway': {},
  'agentcore-browser': {},
  'agentcore-code-interpreter': {}
} satisfies ResourceDefaultsByType;

export const configurableGlobalDefaultCliArgs = {
  region: { description: 'AWS region', default: null, isSensitive: false },
  profile: { description: 'AWS profile', default: 'default', isSensitive: false },
  stage: { description: 'Stage', default: null, isSensitive: false },
  projectName: { description: 'Project name', default: null, isSensitive: false },
  awsAccount: { description: 'AWS Account name', default: null, isSensitive: false }
};

export const configurableGlobalDefaultOtherProps = {
  apiKey: { description: 'Stacktape API Key', default: null, isSensitive: true },
  executablePython: { description: 'Python executable', default: 'python', isSensitive: false },
  executableJavascript: { description: 'Node.js executable', default: 'node', isSensitive: false }
  // { name: 'logLevel', description: 'Default log level', default: 'info' },
  // { name: 'logType', description: 'Default log type', default: 'fancy' }
};

export const INITIAL_CF_TEMPLATE_FILE_NAME = 'initial-template.yml';
export const CF_TEMPLATE_FILE_NAME_WITHOUT_EXT = 'cf-template';
export const STP_TEMPLATE_FILE_NAME_WITHOUT_EXT = 'stp-template';
export const CF_TEMPLATE_FILE_NAME = `${CF_TEMPLATE_FILE_NAME_WITHOUT_EXT}.yml`;
export const STP_TEMPLATE_FILE_NAME = `${STP_TEMPLATE_FILE_NAME_WITHOUT_EXT}.yml`;
export const IDENTIFIER_FOR_MISSING_OUTPUT = '<<missing_output>>';

export const HELPER_LAMBDA_NAMES = [
  'batchJobTriggerLambda',
  'stacktapeServiceLambda',
  'cdnOriginRequestLambda',
  'cdnOriginResponseLambda',
  'uptimeProber',
  // Functions of the features that act inside a stack. A stack gets them only when it uses such a feature. Their
  // artifacts are named like the functions (`names.ts`), which no user resource can be named.
  'stp_stageCheck',
  'stp_example',
  'stp_stagePower',
  'stp_stageWaker',
  'stp_spendStop'
] as const;

export type HelperLambdaName = (typeof HELPER_LAMBDA_NAMES)[number];

export const SUPPORTED_CF_INFRASTRUCTURE_MODULES: {
  [_infrastructureModuleType in StpCfInfrastructureModuleType]: CfInfrastructureModuleData;
} = {
  // WARNING: before editing anything in this section please read info about CfInfrastructureModuleData interface
  atlasMongo: {
    type: 'atlasMongo',
    privateTypesMajorVersionUsed: 'V1',
    privateTypesMinimalRequiredSubversion: '0000010',
    privateTypesSpecs: {
      'MongoDB::StpAtlasV1::Project': {
        packagePrefix: 'mongodb-stpatlasv1-project'
      },
      'MongoDB::StpAtlasV1::NetworkPeering': {
        packagePrefix: 'mongodb-stpatlasv1-networkpeering'
      },
      'MongoDB::StpAtlasV1::NetworkContainer': {
        packagePrefix: 'mongodb-stpatlasv1-networkcontainer'
      },
      'MongoDB::StpAtlasV1::ProjectIpAccessList': {
        packagePrefix: 'mongodb-stpatlasv1-projectipaccesslist'
      },
      'MongoDB::StpAtlasV1::EncryptionAtRest': {
        packagePrefix: 'mongodb-stpatlasv1-encryptionatrest'
      },
      'MongoDB::StpAtlasV1::DatabaseUser': {
        packagePrefix: 'mongodb-stpatlasv1-databaseuser'
      },
      'MongoDB::StpAtlasV1::Cluster': {
        packagePrefix: 'mongodb-stpatlasv1-cluster'
      }
    }
  },
  upstashRedis: {
    type: 'upstashRedis',
    privateTypesMajorVersionUsed: 'V1',
    privateTypesMinimalRequiredSubversion: '0000014',
    privateTypesSpecs: {
      'Upstash::DatabasesV1::Database': {
        packagePrefix: 'upstash-databasesv1-database'
      }
    }
  },
  ecsBlueGreen: {
    type: 'ecsBlueGreen',
    privateTypesMajorVersionUsed: 'V1',
    privateTypesMinimalRequiredSubversion: '0000008',
    privateTypesSpecs: {
      'Stacktape::ECSBlueGreenV1::Service': {
        packagePrefix: 'stacktape-ecsbluegreenv1-service'
      }
    }
  }
} as const;

export const HELPER_LAMBDAS = [
  'batchJobTriggerLambda',
  'cdnOriginRequestLambda',
  'cdnOriginResponseLambda',
  'stacktapeServiceLambda',
  'uptimeProber',
  'stp_stageCheck',
  'stp_example',
  'stp_stagePower',
  'stp_stageWaker',
  'stp_spendStop'
] as const satisfies readonly HelperLambdaName[];

// The console API/table still use the legacy "StackOperation" name, but these
// are recorded CLI operations and may include commands that do not mutate a
// CloudFormation stack.
export const RECORDED_STACKTAPE_COMMANDS = [
  'deploy',
  'delete',
  'deployment-script:run',
  'bucket:sync',
  'script:run',
  'rollback'
] as const satisfies readonly StacktapeCommand[];

export type StacktapeRecordedCommand = (typeof RECORDED_STACKTAPE_COMMANDS)[number];

/**
 * Commands recorded as operations (who changed which run of which workflow, and whether it worked) without their
 * output: their output can hold run payloads, which never go to Stacktape or to the operation log. The record keeps
 * only the flags `recordedCommandArgs` allows (stage, region, resource name), never payloads, answers, reasons or
 * callback IDs.
 */
export const RECORDED_COMMANDS_WITHOUT_LOGS = [
  'workflow:start',
  'workflow:stop',
  'workflow:resume',
  'workflow:rerun',
  'workflow:approve',
  'workflow:reject'
] as const satisfies readonly StacktapeCommand[];

export const isRecordedCommand = (command: string) =>
  (RECORDED_STACKTAPE_COMMANDS as readonly string[]).includes(command) ||
  (RECORDED_COMMANDS_WITHOUT_LOGS as readonly string[]).includes(command);
