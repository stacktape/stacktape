import type { StacktapeResourceType } from '@stacktape/config/resource-types';

type KebabToPascalCase<Value extends string> = Value extends `${infer First}-${infer Rest}`
  ? `${Capitalize<First>}${KebabToPascalCase<Rest>}`
  : Capitalize<Value>;

/**
 * The classes of the entries in `resources`. The classes of nested options, such as a packaging or an event, are in
 * `type-properties.ts` and need no definition here.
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

// ==================== DERIVED MAPPINGS ====================

/** Resource type → class name mapping */
export const RESOURCE_TYPE_TO_CLASS: Record<string, ResourceClassName> = Object.fromEntries(
  RESOURCES_CONVERTIBLE_TO_CLASSES.map((r) => [r.resourceType, r.className])
);
