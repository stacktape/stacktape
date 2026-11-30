import type { StacktapeResourceType } from '@stacktape/config/resource-types';

type KebabToPascalCase<Value extends string> = Value extends `${infer First}-${infer Rest}`
  ? `${Capitalize<First>}${KebabToPascalCase<Rest>}`
  : Capitalize<Value>;
/**
 * This file defines type-properties shaped definitions (e.g. Stacktape resources, packaging types etc.)
 * that can be converted to a Typescript class. These classes are then exported from stacktape/classes
 *
 * @example import {  } from 'stacktape/classes';
 */

export type ResourceClassName =
  | Exclude<KebabToPascalCase<StacktapeResourceType>, 'AppsyncApi' | 'Function' | 'WebsocketApiGateway'>
  | 'Script'
  | 'LambdaFunction'
  | 'SvelteKitWeb'
  | 'SolidStartWeb'
  | 'TanStackWeb'
  | 'AgentCoreRuntime'
  | 'AgentCoreMemory'
  | 'AgentCoreGateway'
  | 'AgentCoreBrowser'
  | 'AgentCoreCodeInterpreter'
  | 'AppSyncApi'
  | 'WebSocketApiGateway';

export type ResourceDefinition = {
  /** Class name for the resource (e.g., 'LambdaFunction') */
  className: ResourceClassName;
  /** Resource type identifier used in config (e.g., 'function') */
  resourceType: StacktapeResourceType;
  /** Props type name (e.g., 'LambdaFunctionProps') */
  propsType: string;
  /** Interface name in the source .d.ts file (e.g., 'LambdaFunction') */
  interfaceName: string;
  /** Source .d.ts file name (e.g., 'functions.d.ts') */
  sourceFile: string;
  /** Resources this resource can connect to. */
  canConnectTo?: readonly ResourceClassName[];
  /** Whether this resource supports overrides (default: true) */
  supportsOverrides?: boolean;
  /** Whether this resource has augmented connectTo/environment props (default: false) */
  hasAugmentedProps?: boolean;
};

const AGENTCORE_CONNECT_TO_TARGET_CLASSES = [
  'AgentCoreRuntime',
  'AgentCoreMemory',
  'AgentCoreGateway',
  'AgentCoreBrowser',
  'AgentCoreCodeInterpreter'
] as const satisfies readonly ResourceClassName[];

// Keep connection capabilities grouped by the runtime behavior that makes them possible. These tuples are also used
// by the declaration generator, so adding a new connectable resource in one place reaches every matching workload.
const STANDARD_COMPUTE_CONNECTION_TARGET_CLASSES = [
  'RelationalDatabase',
  'DsqlDatabase',
  'EmailSender',
  'AppSyncApi',
  ...AGENTCORE_CONNECT_TO_TARGET_CLASSES,
  'Bucket',
  'HostingBucket',
  'DynamoDbTable',
  'EventBus',
  'Redis',
  'MongoDbAtlasCluster',
  'UpstashRedis',
  'SqsQueue',
  'SnsTopic',
  'KinesisStream',
  'StateMachine',
  'DurableWorkflow',
  'OpenSearchDomain',
  'EfsFilesystem'
] as const satisfies readonly ResourceClassName[];

const VPC_COMPUTE_CONNECTION_TARGET_CLASSES = [
  'RelationalDatabase',
  'DsqlDatabase',
  'KafkaCluster',
  'EmailSender',
  'AppSyncApi',
  ...AGENTCORE_CONNECT_TO_TARGET_CLASSES,
  'Bucket',
  'HostingBucket',
  'DynamoDbTable',
  'EventBus',
  'Redis',
  'MongoDbAtlasCluster',
  'UpstashRedis',
  'SqsQueue',
  'SnsTopic',
  'KinesisStream',
  'StateMachine',
  'DurableWorkflow',
  'OpenSearchDomain',
  'EfsFilesystem'
] as const satisfies readonly ResourceClassName[];

const VPC_SERVICE_CONNECTION_TARGET_CLASSES = [
  ...VPC_COMPUTE_CONNECTION_TARGET_CLASSES,
  'WebSocketApiGateway'
] as const satisfies readonly ResourceClassName[];

const APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES = [
  ...STANDARD_COMPUTE_CONNECTION_TARGET_CLASSES,
  'PrivateService',
  'WebService',
  'LambdaFunction',
  'BatchJob',
  'UserAuthPool'
] as const satisfies readonly ResourceClassName[];

/**
 * Complete list of all Stacktape resources.
 * This is the single source of truth - all code generation derives from this.
 */
export const RESOURCES_CONVERTIBLE_TO_CLASSES = [
  {
    className: 'RelationalDatabase',
    resourceType: 'relational-database',
    propsType: 'RelationalDatabaseProps',
    interfaceName: 'RelationalDatabase',
    sourceFile: 'relational-databases.d.ts',
    canConnectTo: []
  },
  {
    className: 'DsqlDatabase',
    resourceType: 'dsql-database',
    propsType: 'DsqlDatabaseProps',
    interfaceName: 'DsqlDatabase',
    sourceFile: 'dsql-databases.d.ts',
    canConnectTo: []
  },
  {
    className: 'KafkaCluster',
    resourceType: 'kafka-cluster',
    propsType: 'KafkaClusterProps',
    interfaceName: 'KafkaCluster',
    sourceFile: 'kafka-clusters.d.ts',
    canConnectTo: [],
    supportsOverrides: false
  },
  {
    className: 'AppSyncApi',
    resourceType: 'appsync-api',
    propsType: 'AppSyncApiProps',
    interfaceName: 'AppSyncApi',
    sourceFile: 'appsync-apis.d.ts',
    canConnectTo: []
  },
  {
    className: 'EmailSender',
    resourceType: 'email-sender',
    propsType: 'EmailSenderProps',
    interfaceName: 'EmailSender',
    sourceFile: 'email-senders.d.ts',
    canConnectTo: [],
    supportsOverrides: false
  },
  {
    className: 'WebService',
    resourceType: 'web-service',
    propsType: 'WebServiceProps',
    interfaceName: 'WebService',
    sourceFile: 'web-services.d.ts',
    hasAugmentedProps: true,
    canConnectTo: [...VPC_SERVICE_CONNECTION_TARGET_CLASSES, 'PrivateService']
  },
  {
    className: 'PrivateService',
    resourceType: 'private-service',
    propsType: 'PrivateServiceProps',
    interfaceName: 'PrivateService',
    sourceFile: 'private-services.d.ts',
    hasAugmentedProps: true,
    canConnectTo: VPC_SERVICE_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'WorkerService',
    resourceType: 'worker-service',
    propsType: 'WorkerServiceProps',
    interfaceName: 'WorkerService',
    sourceFile: 'worker-services.d.ts',
    hasAugmentedProps: true,
    canConnectTo: VPC_SERVICE_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'MultiContainerWorkload',
    resourceType: 'multi-container-workload',
    propsType: 'ContainerWorkloadProps',
    interfaceName: 'MultiContainerWorkload',
    sourceFile: 'multi-container-workloads.d.ts',
    hasAugmentedProps: true,
    canConnectTo: [...VPC_SERVICE_CONNECTION_TARGET_CLASSES, 'LambdaFunction', 'BatchJob', 'UserAuthPool']
  },
  {
    className: 'LambdaFunction',
    resourceType: 'function',
    propsType: 'LambdaFunctionProps',
    interfaceName: 'LambdaFunction',
    sourceFile: 'functions.d.ts',
    hasAugmentedProps: true,
    canConnectTo: [
      ...VPC_SERVICE_CONNECTION_TARGET_CLASSES,
      'PrivateService',
      'WebService',
      'LambdaFunction',
      'BatchJob',
      'UserAuthPool'
    ]
  },
  {
    className: 'DurableWorkflow',
    resourceType: 'durable-workflow',
    propsType: 'DurableWorkflowProps',
    interfaceName: 'DurableWorkflow',
    sourceFile: 'durable-workflows.d.ts',
    hasAugmentedProps: true,
    canConnectTo: [
      ...VPC_SERVICE_CONNECTION_TARGET_CLASSES,
      'PrivateService',
      'WebService',
      'LambdaFunction',
      'BatchJob',
      'UserAuthPool'
    ]
  },
  {
    className: 'BatchJob',
    resourceType: 'batch-job',
    propsType: 'BatchJobProps',
    interfaceName: 'BatchJob',
    sourceFile: 'batch-jobs.d.ts',
    hasAugmentedProps: true,
    canConnectTo: VPC_SERVICE_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'Convex',
    resourceType: 'convex',
    propsType: 'ConvexProps',
    interfaceName: 'Convex',
    sourceFile: 'convex.d.ts',
    canConnectTo: [],
    // Convex's CloudFormation children are not modelled yet (see the TODO in child-resources.ts), so there is
    // nothing to override or transform. Claiming otherwise emitted `ConvexPropsWithOverrides`, `ConvexOverrides`
    // and `ConvexTransforms` into the published declarations with no definition anywhere.
    supportsOverrides: false
  },
  {
    className: 'Bucket',
    resourceType: 'bucket',
    propsType: 'BucketProps',
    interfaceName: 'Bucket',
    sourceFile: 'buckets.d.ts',
    canConnectTo: []
  },
  {
    className: 'HostingBucket',
    resourceType: 'hosting-bucket',
    propsType: 'HostingBucketProps',
    interfaceName: 'HostingBucket',
    sourceFile: 'hosting-buckets.d.ts',
    canConnectTo: []
  },
  {
    className: 'DynamoDbTable',
    resourceType: 'dynamo-db-table',
    propsType: 'DynamoDbTableProps',
    interfaceName: 'DynamoDbTable',
    sourceFile: 'dynamo-db-tables.d.ts',
    canConnectTo: []
  },
  {
    className: 'EventBus',
    resourceType: 'event-bus',
    propsType: 'EventBusProps',
    interfaceName: 'EventBus',
    sourceFile: 'event-buses.d.ts',
    canConnectTo: []
  },
  {
    className: 'HttpApiGateway',
    resourceType: 'http-api-gateway',
    propsType: 'HttpApiGatewayProps',
    interfaceName: 'HttpApiGateway',
    sourceFile: 'http-api-gateways.d.ts',
    canConnectTo: []
  },
  {
    className: 'WebSocketApiGateway',
    resourceType: 'websocket-api-gateway',
    propsType: 'WebSocketApiGatewayProps',
    interfaceName: 'WebSocketApiGateway',
    sourceFile: 'websocket-api-gateways.d.ts',
    canConnectTo: []
  },
  {
    className: 'ApplicationLoadBalancer',
    resourceType: 'application-load-balancer',
    propsType: 'ApplicationLoadBalancerProps',
    interfaceName: 'ApplicationLoadBalancer',
    sourceFile: 'application-load-balancers.d.ts',
    canConnectTo: []
  },
  {
    className: 'NetworkLoadBalancer',
    resourceType: 'network-load-balancer',
    propsType: 'NetworkLoadBalancerProps',
    interfaceName: 'NetworkLoadBalancer',
    sourceFile: 'network-load-balancer.d.ts',
    canConnectTo: []
  },
  {
    className: 'Redis',
    resourceType: 'redis',
    propsType: 'RedisProps',
    interfaceName: 'Redis',
    sourceFile: 'redis.d.ts',
    canConnectTo: []
  },
  {
    className: 'MongoDbAtlasCluster',
    resourceType: 'mongo-db-atlas-cluster',
    propsType: 'MongoDbAtlasClusterProps',
    interfaceName: 'MongoDbAtlasCluster',
    sourceFile: 'mongo-db-atlas-clusters.d.ts',
    supportsOverrides: false,
    canConnectTo: []
  },
  {
    className: 'StateMachine',
    resourceType: 'state-machine',
    propsType: 'StateMachineProps',
    interfaceName: 'StateMachine',
    sourceFile: 'state-machines.d.ts',
    hasAugmentedProps: true,
    canConnectTo: ['LambdaFunction', 'BatchJob']
  },
  {
    className: 'UserAuthPool',
    resourceType: 'user-auth-pool',
    propsType: 'UserAuthPoolProps',
    interfaceName: 'UserAuthPool',
    sourceFile: 'user-pools.d.ts',
    canConnectTo: []
  },
  {
    className: 'UpstashRedis',
    resourceType: 'upstash-redis',
    propsType: 'UpstashRedisProps',
    interfaceName: 'UpstashRedis',
    sourceFile: 'upstash-redis.d.ts',
    supportsOverrides: false,
    canConnectTo: []
  },
  {
    className: 'UptimeCheck',
    resourceType: 'uptime-check',
    propsType: 'UptimeCheckProps',
    interfaceName: 'UptimeCheck',
    sourceFile: 'uptime-checks.d.ts',
    supportsOverrides: false,
    canConnectTo: []
  },
  {
    className: 'SyntheticTest',
    resourceType: 'synthetic-test',
    propsType: 'SyntheticTestProps',
    interfaceName: 'SyntheticTest',
    sourceFile: 'synthetic-tests.d.ts',
    canConnectTo: []
  },
  {
    className: 'SqsQueue',
    resourceType: 'sqs-queue',
    propsType: 'SqsQueueProps',
    interfaceName: 'SqsQueue',
    sourceFile: 'sqs-queues.d.ts',
    canConnectTo: []
  },
  {
    className: 'SnsTopic',
    resourceType: 'sns-topic',
    propsType: 'SnsTopicProps',
    interfaceName: 'SnsTopic',
    sourceFile: 'sns-topic.d.ts',
    canConnectTo: []
  },
  {
    className: 'KinesisStream',
    resourceType: 'kinesis-stream',
    propsType: 'KinesisStreamProps',
    interfaceName: 'KinesisStream',
    sourceFile: 'kinesis-streams.d.ts',
    canConnectTo: []
  },
  {
    className: 'WebAppFirewall',
    resourceType: 'web-app-firewall',
    propsType: 'WebAppFirewallProps',
    interfaceName: 'WebAppFirewall',
    sourceFile: 'web-app-firewall.d.ts',
    canConnectTo: []
  },
  {
    className: 'OpenSearchDomain',
    resourceType: 'open-search-domain',
    propsType: 'OpenSearchDomainProps',
    interfaceName: 'OpenSearchDomain',
    sourceFile: 'open-search.d.ts',
    canConnectTo: []
  },
  {
    className: 'EfsFilesystem',
    resourceType: 'efs-filesystem',
    propsType: 'EfsFilesystemProps',
    interfaceName: 'EfsFilesystem',
    sourceFile: 'efs-filesystem.d.ts',
    canConnectTo: []
  },
  {
    className: 'NextjsWeb',
    resourceType: 'nextjs-web',
    propsType: 'NextjsWebProps',
    interfaceName: 'NextjsWeb',
    sourceFile: 'nextjs-web.d.ts',
    hasAugmentedProps: true,
    canConnectTo: [
      ...STANDARD_COMPUTE_CONNECTION_TARGET_CLASSES,
      'WebSocketApiGateway',
      'PrivateService',
      'WebService',
      'LambdaFunction',
      'BatchJob',
      'UserAuthPool'
    ]
  },
  {
    className: 'AstroWeb',
    resourceType: 'astro-web',
    propsType: 'AstroWebProps',
    interfaceName: 'AstroWeb',
    sourceFile: 'astro-web.d.ts',
    hasAugmentedProps: true,
    canConnectTo: APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'NuxtWeb',
    resourceType: 'nuxt-web',
    propsType: 'NuxtWebProps',
    interfaceName: 'NuxtWeb',
    sourceFile: 'nuxt-web.d.ts',
    hasAugmentedProps: true,
    canConnectTo: APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'SvelteKitWeb',
    resourceType: 'sveltekit-web',
    propsType: 'SvelteKitWebProps',
    interfaceName: 'SvelteKitWeb',
    sourceFile: 'sveltekit-web.d.ts',
    hasAugmentedProps: true,
    canConnectTo: APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'SolidStartWeb',
    resourceType: 'solidstart-web',
    propsType: 'SolidStartWebProps',
    interfaceName: 'SolidStartWeb',
    sourceFile: 'solidstart-web.d.ts',
    hasAugmentedProps: true,
    canConnectTo: APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'TanStackWeb',
    resourceType: 'tanstack-web',
    propsType: 'TanStackWebProps',
    interfaceName: 'TanStackWeb',
    sourceFile: 'tanstack-web.d.ts',
    hasAugmentedProps: true,
    canConnectTo: APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'RemixWeb',
    resourceType: 'remix-web',
    propsType: 'RemixWebProps',
    interfaceName: 'RemixWeb',
    sourceFile: 'remix-web.d.ts',
    hasAugmentedProps: true,
    canConnectTo: APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'Bastion',
    resourceType: 'bastion',
    propsType: 'BastionProps',
    interfaceName: 'Bastion',
    sourceFile: 'bastion.d.ts',
    canConnectTo: []
  },
  {
    className: 'AgentCoreRuntime',
    resourceType: 'agentcore-runtime',
    propsType: 'AgentCoreRuntimeProps',
    interfaceName: 'AgentCoreRuntime',
    sourceFile: 'agentcore.d.ts',
    hasAugmentedProps: true,
    canConnectTo: APPLICATION_RUNTIME_CONNECTION_TARGET_CLASSES
  },
  {
    className: 'AgentCoreMemory',
    resourceType: 'agentcore-memory',
    propsType: 'AgentCoreMemoryProps',
    interfaceName: 'AgentCoreMemory',
    sourceFile: 'agentcore.d.ts',
    canConnectTo: []
  },
  {
    className: 'AgentCoreGateway',
    resourceType: 'agentcore-gateway',
    propsType: 'AgentCoreGatewayProps',
    interfaceName: 'AgentCoreGateway',
    sourceFile: 'agentcore.d.ts',
    canConnectTo: []
  },
  {
    className: 'AgentCoreBrowser',
    resourceType: 'agentcore-browser',
    propsType: 'AgentCoreBrowserProps',
    interfaceName: 'AgentCoreBrowser',
    sourceFile: 'agentcore.d.ts',
    canConnectTo: []
  },
  {
    className: 'AgentCoreCodeInterpreter',
    resourceType: 'agentcore-code-interpreter',
    propsType: 'AgentCoreCodeInterpreterProps',
    interfaceName: 'AgentCoreCodeInterpreter',
    sourceFile: 'agentcore.d.ts',
    canConnectTo: []
  },
  {
    className: 'AwsCdkConstruct',
    resourceType: 'aws-cdk-construct',
    propsType: 'AwsCdkConstructProps',
    interfaceName: 'AwsCdkConstruct',
    sourceFile: 'aws-cdk-construct.d.ts',
    supportsOverrides: false,
    canConnectTo: []
  },
  {
    className: 'CustomResourceDefinition',
    resourceType: 'custom-resource-definition',
    propsType: 'CustomResourceDefinitionProps',
    interfaceName: 'CustomResourceDefinition',
    sourceFile: 'custom-resources.d.ts',
    supportsOverrides: false,
    hasAugmentedProps: true,
    canConnectTo: [...STANDARD_COMPUTE_CONNECTION_TARGET_CLASSES, 'PrivateService']
  },
  {
    className: 'CustomResourceInstance',
    resourceType: 'custom-resource-instance',
    propsType: 'CustomResourceInstanceProps',
    interfaceName: 'CustomResourceInstance',
    sourceFile: 'custom-resources.d.ts',
    supportsOverrides: false,
    canConnectTo: []
  },
  {
    className: 'DeploymentScript',
    resourceType: 'deployment-script',
    propsType: 'DeploymentScriptProps',
    interfaceName: 'DeploymentScript',
    sourceFile: 'deployment-script.d.ts',
    supportsOverrides: false,
    hasAugmentedProps: true,
    canConnectTo: [...VPC_COMPUTE_CONNECTION_TARGET_CLASSES, 'PrivateService']
  },
  {
    className: 'EdgeLambdaFunction',
    resourceType: 'edge-lambda-function',
    propsType: 'EdgeLambdaFunctionProps',
    interfaceName: 'EdgeLambdaFunction',
    sourceFile: 'edge-lambda-functions.d.ts',
    hasAugmentedProps: true,
    canConnectTo: [...STANDARD_COMPUTE_CONNECTION_TARGET_CLASSES, 'PrivateService']
  }
] as const satisfies readonly ResourceDefinition[];

/**
 * Defines all type + properties shaped definitions that can be converted to a Typescript class
 */
export type TypePropertiesDefinition = {
  className: string;
  typeValue: string;
  propsType: string;
  interfaceName: string;
  sourceFile: string;
  /** If true, this type has no properties field - just a type discriminator */
  typeOnly?: boolean;
  /** Custom JSDoc description for the class constructor */
  jsdoc?: string;
};

export const MISC_TYPES_CONVERTIBLE_TO_CLASSES = [
  // Database Engines
  {
    className: 'RdsEnginePostgres',
    typeValue: 'postgres',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineMariadb',
    typeValue: 'mariadb',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineMysql',
    typeValue: 'mysql',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineOracleEE',
    typeValue: 'oracle-ee',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineOracleSE2',
    typeValue: 'oracle-se2',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineSqlServerEE',
    typeValue: 'sqlserver-ee',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineSqlServerEX',
    typeValue: 'sqlserver-ex',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineSqlServerSE',
    typeValue: 'sqlserver-se',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'RdsEngineSqlServerWeb',
    typeValue: 'sqlserver-web',
    propsType: 'RdsEngineProperties',
    interfaceName: 'RdsEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'AuroraEnginePostgresql',
    typeValue: 'aurora-postgresql',
    propsType: 'AuroraEngineProperties',
    interfaceName: 'AuroraEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'AuroraEngineMysql',
    typeValue: 'aurora-mysql',
    propsType: 'AuroraEngineProperties',
    interfaceName: 'AuroraEngine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'AuroraServerlessV2EnginePostgresql',
    typeValue: 'aurora-postgresql-serverless-v2',
    propsType: 'AuroraServerlessV2EngineProperties',
    interfaceName: 'AuroraServerlessV2Engine',
    sourceFile: 'relational-databases.d.ts'
  },
  {
    className: 'AuroraServerlessV2EngineMysql',
    typeValue: 'aurora-mysql-serverless-v2',
    propsType: 'AuroraServerlessV2EngineProperties',
    interfaceName: 'AuroraServerlessV2Engine',
    sourceFile: 'relational-databases.d.ts'
  },
  // Lambda Packaging
  {
    className: 'JsBundleLambdaPackaging',
    typeValue: 'js-bundle',
    propsType: 'JsBundleLambdaPackagingProps',
    interfaceName: 'JsBundleLambdaPackaging',
    sourceFile: 'deployment-artifacts.d.ts'
  },
  {
    className: 'BuildpackLambdaPackaging',
    typeValue: 'buildpack',
    propsType: 'BuildpackLambdaPackagingProps',
    interfaceName: 'BuildpackLambdaPackaging',
    sourceFile: 'deployment-artifacts.d.ts'
  },
  {
    className: 'CustomArtifactLambdaPackaging',
    typeValue: 'custom-artifact',
    propsType: 'CustomArtifactLambdaPackagingProps',
    interfaceName: 'CustomArtifactLambdaPackaging',
    sourceFile: 'deployment-artifacts.d.ts'
  },
  // Container Packaging
  {
    className: 'JsBundleImagePackaging',
    typeValue: 'js-bundle',
    propsType: 'JsBundleCwImagePackagingProps',
    interfaceName: 'JsBundleCwImagePackaging',
    sourceFile: 'deployment-artifacts.d.ts'
  },
  {
    className: 'BuildpackImagePackaging',
    typeValue: 'buildpack',
    propsType: 'BuildpackCwImagePackagingProps',
    interfaceName: 'BuildpackCwImagePackaging',
    sourceFile: 'deployment-artifacts.d.ts'
  },
  {
    className: 'DockerfilePackaging',
    typeValue: 'dockerfile',
    propsType: 'DockerfileCwImagePackagingProps',
    interfaceName: 'DockerfileCwImagePackaging',
    sourceFile: 'deployment-artifacts.d.ts'
  },
  {
    className: 'PrebuiltImagePackaging',
    typeValue: 'prebuilt-image',
    propsType: 'PrebuiltImageCwPackagingProps',
    interfaceName: 'PrebuiltCwImagePackaging',
    sourceFile: 'deployment-artifacts.d.ts'
  },
  // Lambda Function Events/Integrations
  {
    className: 'HttpApiIntegration',
    typeValue: 'http-api-gateway',
    propsType: 'HttpApiIntegrationProps',
    interfaceName: 'HttpApiIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'AppSyncApiIntegration',
    typeValue: 'appsync-api',
    propsType: 'AppSyncApiIntegrationProps',
    interfaceName: 'AppSyncApiIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'WebSocketApiIntegration',
    typeValue: 'websocket-api-gateway',
    propsType: 'WebSocketApiIntegrationProps',
    interfaceName: 'WebSocketApiIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'S3Integration',
    typeValue: 's3',
    propsType: 'S3IntegrationProps',
    interfaceName: 'S3Integration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'ScheduleIntegration',
    typeValue: 'schedule',
    propsType: 'ScheduleIntegrationProps',
    interfaceName: 'ScheduleIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'SnsIntegration',
    typeValue: 'sns',
    propsType: 'SnsIntegrationProps',
    interfaceName: 'SnsIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'SqsIntegration',
    typeValue: 'sqs',
    propsType: 'SqsIntegrationProps',
    interfaceName: 'SqsIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'KinesisIntegration',
    typeValue: 'kinesis-stream',
    propsType: 'KinesisIntegrationProps',
    interfaceName: 'KinesisIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'DynamoDbIntegration',
    typeValue: 'dynamo-db-stream',
    propsType: 'DynamoDbIntegrationProps',
    interfaceName: 'DynamoDbIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'CloudwatchLogIntegration',
    typeValue: 'cloudwatch-log',
    propsType: 'CloudwatchLogIntegrationProps',
    interfaceName: 'CloudwatchLogIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'ApplicationLoadBalancerIntegration',
    typeValue: 'application-load-balancer',
    propsType: 'ApplicationLoadBalancerIntegrationProps',
    interfaceName: 'ApplicationLoadBalancerIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'EventBusIntegration',
    typeValue: 'event-bus',
    propsType: 'EventBusIntegrationProps',
    interfaceName: 'EventBusIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'KafkaTopicIntegration',
    typeValue: 'kafka-topic',
    propsType: 'KafkaTopicIntegrationProps',
    interfaceName: 'KafkaTopicIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'AlarmIntegration',
    typeValue: 'cloudwatch-alarm',
    propsType: 'AlarmIntegrationProps',
    interfaceName: 'AlarmIntegration',
    sourceFile: 'events.d.ts'
  },
  {
    className: 'IotIntegration',
    typeValue: 'iot',
    propsType: 'IotIntegrationProps',
    interfaceName: 'IotIntegration',
    sourceFile: 'events.d.ts'
  },
  // CDN Routes
  {
    className: 'CdnLoadBalancerRoute',
    typeValue: 'application-load-balancer',
    propsType: 'CdnLoadBalancerOrigin',
    interfaceName: 'CdnLoadBalancerOrigin',
    sourceFile: 'cdn.d.ts'
  },
  {
    className: 'CdnHttpApiGatewayRoute',
    typeValue: 'http-api-gateway',
    propsType: 'CdnHttpApiGatewayOrigin',
    interfaceName: 'CdnHttpApiGatewayOrigin',
    sourceFile: 'cdn.d.ts'
  },
  {
    className: 'CdnLambdaFunctionRoute',
    typeValue: 'function',
    propsType: 'CdnLambdaFunctionOrigin',
    interfaceName: 'CdnLambdaFunctionOrigin',
    sourceFile: 'cdn.d.ts'
  },
  {
    className: 'CdnCustomDomainRoute',
    typeValue: 'custom-origin',
    propsType: 'CdnCustomOrigin',
    interfaceName: 'CdnCustomOrigin',
    sourceFile: 'cdn.d.ts'
  },
  {
    className: 'CdnBucketRoute',
    typeValue: 'bucket',
    propsType: 'CdnBucketOrigin',
    interfaceName: 'CdnBucketOrigin',
    sourceFile: 'cdn.d.ts'
  },
  // Web App Firewall Rules
  {
    className: 'ManagedRuleGroup',
    typeValue: 'managed-rule-group',
    propsType: 'ManagedRuleGroupProps',
    interfaceName: 'ManagedRuleGroup',
    sourceFile: 'web-app-firewall.d.ts'
  },
  {
    className: 'CustomRuleGroup',
    typeValue: 'custom-rule-group',
    propsType: 'CustomRuleGroupProps',
    interfaceName: 'CustomRuleGroup',
    sourceFile: 'web-app-firewall.d.ts'
  },
  {
    className: 'RateBasedRule',
    typeValue: 'rate-based-rule',
    propsType: 'RateBasedStatementProps',
    interfaceName: 'RateBasedRule',
    sourceFile: 'web-app-firewall.d.ts'
  },
  // SQS Queue Integrations
  {
    className: 'SqsQueueEventBusIntegration',
    typeValue: 'event-bus',
    propsType: 'SqsQueueEventBusIntegrationProps',
    interfaceName: 'SqsQueueEventBusIntegration',
    sourceFile: 'sqs-queues.d.ts'
  },
  // Multi Container Workload Integrations
  {
    className: 'MultiContainerWorkloadHttpApiIntegration',
    typeValue: 'http-api-gateway',
    propsType: 'ContainerWorkloadHttpApiIntegrationProps',
    interfaceName: 'ContainerWorkloadHttpApiIntegration',
    sourceFile: 'multi-container-workloads.d.ts'
  },
  {
    className: 'MultiContainerWorkloadLoadBalancerIntegration',
    typeValue: 'application-load-balancer',
    propsType: 'ContainerWorkloadLoadBalancerIntegrationProps',
    interfaceName: 'ContainerWorkloadLoadBalancerIntegration',
    sourceFile: 'multi-container-workloads.d.ts'
  },
  {
    className: 'MultiContainerWorkloadNetworkLoadBalancerIntegration',
    typeValue: 'network-load-balancer',
    propsType: 'ContainerWorkloadNetworkLoadBalancerIntegrationProps',
    interfaceName: 'ContainerWorkloadNetworkLoadBalancerIntegration',
    sourceFile: 'multi-container-workloads.d.ts'
  },
  {
    className: 'MultiContainerWorkloadInternalIntegration',
    typeValue: 'workload-internal',
    propsType: 'ContainerWorkloadInternalIntegrationProps',
    interfaceName: 'ContainerWorkloadInternalIntegration',
    sourceFile: 'multi-container-workloads.d.ts'
  },
  {
    className: 'MultiContainerWorkloadServiceConnectIntegration',
    typeValue: 'service-connect',
    propsType: 'ContainerWorkloadServiceConnectIntegrationProps',
    interfaceName: 'ContainerWorkloadServiceConnectIntegration',
    sourceFile: 'multi-container-workloads.d.ts'
  },
  // Scripts
  {
    className: 'LocalScript',
    typeValue: 'local-script',
    propsType: 'LocalScriptProps',
    interfaceName: 'LocalScript',
    sourceFile: '__helpers.d.ts'
  },
  {
    className: 'BastionScript',
    typeValue: 'bastion-script',
    propsType: 'BastionScriptProps',
    interfaceName: 'BastionScript',
    sourceFile: '__helpers.d.ts'
  },
  {
    className: 'LocalScriptWithBastionTunneling',
    typeValue: 'local-script-with-bastion-tunneling',
    propsType: 'LocalScriptWithBastionTunnelingProps',
    interfaceName: 'LocalScriptWithBastionTunneling',
    sourceFile: '__helpers.d.ts'
  },
  // Log Forwarding
  {
    className: 'HttpEndpointLogForwarding',
    typeValue: 'http-endpoint',
    propsType: 'HttpEndpointLogForwardingProps',
    interfaceName: 'HttpEndpointLogForwarding',
    sourceFile: '__helpers.d.ts'
  },
  {
    className: 'HighlightLogForwarding',
    typeValue: 'highlight',
    propsType: 'HighlightLogForwardingProps',
    interfaceName: 'HighlightLogForwarding',
    sourceFile: '__helpers.d.ts'
  },
  {
    className: 'DatadogLogForwarding',
    typeValue: 'datadog',
    propsType: 'DatadogLogForwardingProps',
    interfaceName: 'DatadogLogForwarding',
    sourceFile: '__helpers.d.ts'
  },
  // Bucket Lifecycle Rules
  {
    className: 'ExpirationLifecycleRule',
    typeValue: 'expiration',
    propsType: 'ExpirationProps',
    interfaceName: 'ExpirationLifecycleRule',
    sourceFile: 'buckets.d.ts'
  },
  {
    className: 'NonCurrentVersionExpirationLifecycleRule',
    typeValue: 'non-current-version-expiration',
    propsType: 'NonCurrentVersionExpirationProps',
    interfaceName: 'NonCurrentVersionExpirationLifecycleRule',
    sourceFile: 'buckets.d.ts'
  },
  // Volume Mounts
  {
    className: 'ContainerEfsMount',
    typeValue: 'efs',
    propsType: 'ContainerEfsMountProps',
    interfaceName: 'ContainerEfsMount',
    sourceFile: '__helpers.d.ts'
  },
  {
    className: 'LambdaEfsMount',
    typeValue: 'efs',
    propsType: 'LambdaEfsMountProps',
    interfaceName: 'LambdaEfsMount',
    sourceFile: 'functions.d.ts'
  },
  {
    className: 'LambdaS3FilesMount',
    typeValue: 's3files',
    propsType: 'LambdaS3FilesMountProps',
    interfaceName: 'LambdaS3FilesMount',
    sourceFile: 'functions.d.ts'
  },
  // Authorizers
  {
    className: 'CognitoAuthorizer',
    typeValue: 'cognito',
    propsType: 'CognitoAuthorizerProperties',
    interfaceName: 'CognitoAuthorizer',
    sourceFile: 'user-pools.d.ts'
  },
  {
    className: 'LambdaAuthorizer',
    typeValue: 'lambda',
    propsType: 'LambdaAuthorizerProperties',
    interfaceName: 'LambdaAuthorizer',
    sourceFile: 'user-pools.d.ts'
  },
  // Alarm Triggers
  {
    className: 'ApplicationLoadBalancerCustomTrigger',
    typeValue: 'application-load-balancer-custom',
    propsType: 'ApplicationLoadBalancerCustomTriggerProps',
    interfaceName: 'ApplicationLoadBalancerCustomTrigger',
    sourceFile: 'alarm-metrics.d.ts',
    jsdoc:
      'Triggers an alarm based on any Application Load Balancer CloudWatch metric (e.g., connection counts, request counts, target response times).'
  },
  {
    className: 'ApplicationLoadBalancerErrorRateTrigger',
    typeValue: 'application-load-balancer-error-rate',
    propsType: 'ApplicationLoadBalancerErrorRateTriggerProps',
    interfaceName: 'ApplicationLoadBalancerErrorRateTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc:
      'Triggers an alarm when the Application Load Balancer error rate (percentage of 4xx/5xx responses) exceeds the threshold.'
  },
  {
    className: 'ApplicationLoadBalancerUnhealthyTargetsTrigger',
    typeValue: 'application-load-balancer-unhealthy-targets',
    propsType: 'ApplicationLoadBalancerUnhealthyTargetsTriggerProps',
    interfaceName: 'ApplicationLoadBalancerUnhealthyTargetsTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc:
      'Triggers an alarm when the percentage of unhealthy targets behind the Application Load Balancer exceeds the threshold.'
  },
  {
    className: 'HttpApiGatewayErrorRateTrigger',
    typeValue: 'http-api-gateway-error-rate',
    propsType: 'HttpApiGatewayErrorRateTriggerProps',
    interfaceName: 'HttpApiGatewayErrorRateTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc:
      'Triggers an alarm when the HTTP API Gateway error rate (percentage of 4xx/5xx responses) exceeds the threshold.'
  },
  {
    className: 'HttpApiGatewayLatencyTrigger',
    typeValue: 'http-api-gateway-latency',
    propsType: 'HttpApiGatewayLatencyTriggerProps',
    interfaceName: 'HttpApiGatewayLatencyTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc:
      'Triggers an alarm when HTTP API Gateway latency exceeds the threshold. Latency is measured from request receipt to response sent.'
  },
  {
    className: 'RelationalDatabaseReadLatencyTrigger',
    typeValue: 'database-read-latency',
    propsType: 'RelationalDatabaseReadLatencyTriggerProps',
    interfaceName: 'RelationalDatabaseReadLatencyTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc: 'Triggers an alarm when database read latency (average time for read I/O operations) exceeds the threshold.'
  },
  {
    className: 'RelationalDatabaseWriteLatencyTrigger',
    typeValue: 'database-write-latency',
    propsType: 'RelationalDatabaseWriteLatencyTriggerProps',
    interfaceName: 'RelationalDatabaseWriteLatencyTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc:
      'Triggers an alarm when database write latency (average time for write I/O operations) exceeds the threshold.'
  },
  {
    className: 'RelationalDatabaseCPUUtilizationTrigger',
    typeValue: 'database-cpu-utilization',
    propsType: 'RelationalDatabaseCPUUtilizationTriggerProps',
    interfaceName: 'RelationalDatabaseCPUUtilizationTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc: 'Triggers an alarm when database CPU utilization exceeds the threshold percentage.'
  },
  {
    className: 'RelationalDatabaseFreeStorageTrigger',
    typeValue: 'database-free-storage',
    propsType: 'RelationalDatabaseFreeStorageTriggerProps',
    interfaceName: 'RelationalDatabaseFreeStorageTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc: 'Triggers an alarm when available database storage falls below the threshold (in MB).'
  },
  {
    className: 'RelationalDatabaseFreeMemoryTrigger',
    typeValue: 'database-free-memory',
    propsType: 'RelationalDatabaseFreeMemoryTriggerProps',
    interfaceName: 'RelationalDatabaseFreeMemoryTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc: 'Triggers an alarm when available database memory falls below the threshold (in MB).'
  },
  {
    className: 'RelationalDatabaseConnectionCountTrigger',
    typeValue: 'database-connection-count',
    propsType: 'RelationalDatabaseConnectionCountTriggerProps',
    interfaceName: 'RelationalDatabaseConnectionCountTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc: 'Triggers an alarm when the number of database connections exceeds the threshold.'
  },
  {
    className: 'SqsQueueReceivedMessagesCountTrigger',
    typeValue: 'sqs-queue-received-messages-count',
    propsType: 'SqsQueueReceivedMessagesCountTriggerProps',
    interfaceName: 'SqsQueueReceivedMessagesCountTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc: 'Triggers an alarm when the number of messages received from an SQS queue crosses the threshold.'
  },
  {
    className: 'DurableWorkflowFailedRunsTrigger',
    typeValue: 'durable-workflow-failed-runs',
    propsType: 'DurableWorkflowFailedRunsTrigger',
    interfaceName: 'DurableWorkflowFailedRunsTrigger',
    sourceFile: 'alarms.d.ts',
    typeOnly: true,
    jsdoc: 'Triggers an alarm when a run of a durable workflow fails.'
  },
  {
    className: 'DurableWorkflowTimedOutRunsTrigger',
    typeValue: 'durable-workflow-timed-out-runs',
    propsType: 'DurableWorkflowTimedOutRunsTrigger',
    interfaceName: 'DurableWorkflowTimedOutRunsTrigger',
    sourceFile: 'alarms.d.ts',
    typeOnly: true,
    jsdoc: 'Triggers an alarm when a run of a durable workflow exceeds its run timeout.'
  },
  {
    className: 'SqsQueueNotEmptyTrigger',
    typeValue: 'sqs-queue-not-empty',
    propsType: 'SqsQueueNotEmptyTrigger',
    interfaceName: 'SqsQueueNotEmptyTrigger',
    sourceFile: 'alarms.d.ts',
    typeOnly: true,
    jsdoc: 'Triggers an alarm if the SQS queue is not empty. Useful for monitoring dead-letter queues.'
  },
  {
    className: 'LambdaErrorRateTrigger',
    typeValue: 'lambda-error-rate',
    propsType: 'LambdaErrorRateTriggerProps',
    interfaceName: 'LambdaErrorRateTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc:
      'Triggers an alarm when the Lambda function error rate (percentage of failed invocations) exceeds the threshold.'
  },
  {
    className: 'LambdaDurationTrigger',
    typeValue: 'lambda-duration',
    propsType: 'LambdaDurationTriggerProps',
    interfaceName: 'LambdaDurationTrigger',
    sourceFile: 'alarms.d.ts',
    jsdoc: 'Triggers an alarm when Lambda function execution duration exceeds the threshold (in milliseconds).'
  }
] as const satisfies readonly TypePropertiesDefinition[];

// ==================== HELPER FUNCTIONS ====================

export function getResourceByClassName(className: string): ResourceDefinition | undefined {
  return RESOURCES_CONVERTIBLE_TO_CLASSES.find((r) => r.className === className);
}

export function getResourceByType(resourceType: string): ResourceDefinition | undefined {
  return RESOURCES_CONVERTIBLE_TO_CLASSES.find((r) => r.resourceType === resourceType);
}

export function getResourcesWithAugmentedProps(): ResourceDefinition[] {
  return RESOURCES_CONVERTIBLE_TO_CLASSES.filter((resource) => {
    const definition: ResourceDefinition = resource;
    return definition.hasAugmentedProps;
  });
}

/**
 * Resources whose generated props carry `overrides` and `transforms`.
 *
 * This metadata is the single source of truth: the props type, the override and transform types, and the
 * generated constructor signature all read it, so a resource whose CloudFormation children are not modelled
 * says so here rather than being filtered out in one generator and not another.
 */
export function getResourcesWithOverrides(): ResourceDefinition[] {
  return RESOURCES_CONVERTIBLE_TO_CLASSES.filter((resource) => {
    const definition: ResourceDefinition = resource;
    return definition.supportsOverrides !== false;
  });
}

export function getTypePropertiesByClassName(className: string): TypePropertiesDefinition | undefined {
  return MISC_TYPES_CONVERTIBLE_TO_CLASSES.find((t) => t.className === className);
}

export function getTypePropertiesByTypeValue(typeValue: string): TypePropertiesDefinition | undefined {
  return MISC_TYPES_CONVERTIBLE_TO_CLASSES.find((t) => t.typeValue === typeValue);
}

// ==================== DERIVED MAPPINGS ====================

/** Resource type → class name mapping */
export const RESOURCE_TYPE_TO_CLASS: Record<string, ResourceClassName> = Object.fromEntries(
  RESOURCES_CONVERTIBLE_TO_CLASSES.map((r) => [r.resourceType, r.className])
);

/** Script type → class name mapping */
export const SCRIPT_TYPE_TO_CLASS: Record<string, string> = Object.fromEntries(
  MISC_TYPES_CONVERTIBLE_TO_CLASSES.filter(
    (t) => t.sourceFile === '__helpers.d.ts' && t.propsType.includes('Script')
  ).map((t) => [t.typeValue, t.className])
);

/** Lambda packaging type → class name mapping (`function`, `edge-lambda-function`, deployment scripts, custom resources) */
export const LAMBDA_PACKAGING_TYPE_TO_CLASS: Record<string, string> = Object.fromEntries(
  MISC_TYPES_CONVERTIBLE_TO_CLASSES.filter(
    (t) => t.sourceFile === 'deployment-artifacts.d.ts' && t.className.endsWith('LambdaPackaging')
  ).map((t) => [t.typeValue, t.className])
);

/** Container packaging type → class name mapping (services, multi-container workloads, batch jobs, AgentCore runtimes) */
export const CONTAINER_PACKAGING_TYPE_TO_CLASS: Record<string, string> = Object.fromEntries(
  MISC_TYPES_CONVERTIBLE_TO_CLASSES.filter(
    (t) => t.sourceFile === 'deployment-artifacts.d.ts' && !t.className.endsWith('LambdaPackaging')
  ).map((t) => [t.typeValue, t.className])
);

/** Resource types whose `packaging` is a Lambda packaging. Every other packaging-bearing resource holds a container. */
export const LAMBDA_PACKAGING_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'function',
  'durable-workflow',
  'edge-lambda-function',
  'deployment-script',
  'custom-resource-definition'
]);

/** Packaging type → class name mapping for the given resource type. */
export const getPackagingTypeToClass = (resourceType: string | undefined): Record<string, string> =>
  resourceType !== undefined && LAMBDA_PACKAGING_RESOURCE_TYPES.has(resourceType)
    ? LAMBDA_PACKAGING_TYPE_TO_CLASS
    : CONTAINER_PACKAGING_TYPE_TO_CLASS;

/** Engine type → class name mapping */
export const ENGINE_TYPE_TO_CLASS: Record<string, string> = Object.fromEntries(
  MISC_TYPES_CONVERTIBLE_TO_CLASSES.filter((t) => t.propsType.includes('Engine')).map((t) => [t.typeValue, t.className])
);
