import {
  $CfFormat,
  Alarm,
  ApplicationLoadBalancer,
  ApplicationLoadBalancerRedirect,
  ApplicationLoadBalancerUnhealthyTargetsTrigger,
  AppSyncApi,
  AppSyncUserAuthPoolAuthentication,
  ClassTransitionLifecycleRule,
  ExpirationLifecycleRule,
  IamAuthorizer,
  PrebuiltImagePackaging,
  Redis,
  SlackAppIntegration,
  StatusCodeAssertion,
  SyntheticBrowserTest,
  SyntheticTest,
  UptimeCheck,
  UserAuthPool,
  ValkeyServerlessEngine,
  WebService,
  WebServiceAlbLoadBalancing,
  WebSocketLambdaAuthorizer,
  Bucket,
  DsqlDatabase,
  DeploymentScript,
  KafkaCluster,
  EmailSender,
  EfsFilesystem,
  HttpApiGateway,
  HttpApiIntegration,
  LambdaFunction,
  LambdaErrorRateTrigger,
  LambdaS3FilesMount,
  HostingBucket,
  LocalScript,
  MultiContainerWorkload,
  MultiContainerWorkloadNetworkLoadBalancerIntegration,
  NetworkLoadBalancer,
  RdsEnginePostgres,
  RelationalDatabase,
  SqsQueueNotEmptyTrigger,
  StateMachine,
  JsBundleLambdaPackaging,
  WebSocketApiGateway,
  WebSocketApiIntegration,
  defineConfig
} from './index.js';

const database = new RelationalDatabase({
  credentials: { masterUserPassword: 'secret' },
  engine: new RdsEnginePostgres({
    version: '16.6',
    primaryInstance: { instanceSize: 'db.t4g.micro' }
  })
});
const dsqlDatabase = new DsqlDatabase({});
const kafkaCluster = new KafkaCluster({});
const kafkaClusterWithUnsupportedOverride = new KafkaCluster({
  // @ts-expect-error Kafka networking, authentication, and naming invariants cannot be overridden in v1
  overrides: { cluster: { ClusterName: 'detached' } }
});
void kafkaClusterWithUnsupportedOverride;
const emailSender = new EmailSender({ identity: 'example.com' });
const filesystem = new EfsFilesystem({});
const api = new HttpApiGateway({});
const packaging = new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' });
const topicSetup = new DeploymentScript({
  trigger: 'after:deploy',
  packaging,
  joinDefaultVpc: true,
  connectTo: [kafkaCluster]
});
const integration = new HttpApiIntegration({
  httpApiGatewayName: api,
  method: 'GET',
  path: '/',
  authorizer: { type: 'aws-iam' }
});
const realtime = new WebSocketApiGateway({});
const websocketIntegration = new WebSocketApiIntegration({
  websocketApiGatewayName: realtime,
  routeKey: '$connect',
  authorizer: { type: 'aws-iam' }
});
const mount = new LambdaS3FilesMount({
  accessPointArn: 'arn:aws:s3files:us-east-1:111111111111:fs/fs-abc/ap-abc',
  mountPath: '/mnt/data'
});
const highErrorRate = new Alarm({
  trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }),
  evaluation: { period: 60, evaluationPeriods: 3, breachedPeriods: 2 },
  includeInHistory: false,
  description: 'Handler error rate is too high'
});
const worker = new LambdaFunction({
  packaging,
  events: [integration],
  volumeMounts: [mount],
  alarms: [highErrorRate],
  connectTo: [filesystem]
});
const uploads = new Bucket({});
const workerUsingNamedReference = new LambdaFunction({ packaging, connectTo: ['uploads'] });
const workerWithInvalidConnection = new LambdaFunction({
  packaging,
  connectTo: [
    // @ts-expect-error Lambda functions cannot connect to an HTTP API Gateway
    api
  ]
});
const workflow = new StateMachine({
  definition: { StartAt: 'Done', States: { Done: { Type: 'Succeed' } } },
  connectTo: [worker]
});
const workflowWithInvalidConnection = new StateMachine({
  definition: { StartAt: 'Done', States: { Done: { Type: 'Succeed' } } },
  connectTo: [
    // @ts-expect-error state machines can connect only to Lambda functions and batch jobs
    uploads
  ]
});
const networkLoadBalancer = new NetworkLoadBalancer({ listeners: [{ port: 5432, protocol: 'TCP' }] });
const networkIntegration = new MultiContainerWorkloadNetworkLoadBalancerIntegration({
  loadBalancerName: networkLoadBalancer,
  listenerPort: 5432,
  containerPort: 5432
});
const wrongLoadBalancerTarget = new MultiContainerWorkloadNetworkLoadBalancerIntegration({
  // @ts-expect-error unrelated resource objects are rejected for either load-balancer integration
  loadBalancerName: uploads,
  listenerPort: 5432,
  containerPort: 5432
});
const seed = new LocalScript({
  executeCommand: 'bun run seed.ts',
  connectTo: [database, dsqlDatabase, emailSender, uploads],
  environment: { RETRIES: 3 }
});

const integrationType: 'http-api-gateway' = integration.type;
const websocketIntegrationType: 'websocket-api-gateway' = websocketIntegration.type;
const triggerType: 'sqs-queue-not-empty' = new SqsQueueNotEmptyTrigger().type;
const alarmThreshold: number = highErrorRate.trigger.properties.thresholdPercent;

// @ts-expect-error alarm triggers retain their specific properties instead of exposing `any`
void highErrorRate.trigger.properties.propertyThatDoesNotExist;

const invalidIntegration = new HttpApiIntegration({
  httpApiGatewayName: api,
  // @ts-expect-error methods are checked by the workspace source, not only generated npm declarations
  method: 'TRACE',
  path: '/'
});

const wrongIntegrationTarget = new HttpApiIntegration({
  // @ts-expect-error a bucket cannot be used where an HTTP API Gateway resource is required
  httpApiGatewayName: uploads,
  method: 'GET',
  path: '/wrong-target'
});

const invalidPackaging = new JsBundleLambdaPackaging({
  entryfilePath: './src/handler.ts',
  // @ts-expect-error packaging constructors reject unknown properties
  unknownOption: true
});

const invalidMount = new LambdaS3FilesMount({
  // @ts-expect-error volume-mount constructors take the inner properties, not a nested type/properties structure
  type: 's3files',
  properties: { accessPointArn: 'arn', mountPath: '/mnt/data' }
});

const users = new UserAuthPool({});
const graphApi = new AppSyncApi({
  authentication: new AppSyncUserAuthPoolAuthentication({ userAuthPoolName: users }),
  schemaFilePath: './schema.graphql'
});
const cache = new Redis({ engine: new ValkeyServerlessEngine(), defaultUserPassword: 'secret' });
const boundedCache = new Redis({ engine: new ValkeyServerlessEngine({ maxDataGb: 5 }), defaultUserPassword: 'secret' });
const bucketWithRules = new Bucket({
  lifecycleRules: [
    new ClassTransitionLifecycleRule({ daysAfterUpload: 30, storageClass: 'GLACIER' }),
    new ExpirationLifecycleRule({ daysAfterUpload: 365 })
  ]
});
const site = new WebService({
  packaging: new PrebuiltImagePackaging({ image: 'nginx' }),
  resources: { cpu: 1, memory: 1024 },
  loadBalancing: new WebServiceAlbLoadBalancing({ healthcheckPath: '/health' }),
  alarms: [
    new Alarm({
      trigger: new ApplicationLoadBalancerUnhealthyTargetsTrigger({ thresholdPercent: 50 }),
      notificationChannels: [
        new SlackAppIntegration({ channel: '#alerts' }),
        { type: 'email', properties: { sender: 'a@example.com', recipient: 'b@example.com' } }
      ]
    })
  ]
});
const loadBalancer = new ApplicationLoadBalancer({
  listeners: [
    { port: 80, protocol: 'HTTP', defaultAction: new ApplicationLoadBalancerRedirect({ statusCode: 'HTTP_301' }) }
  ]
});
const connectRoute = new WebSocketApiIntegration({
  websocketApiGatewayName: realtime,
  routeKey: '$connect',
  authorizer: new WebSocketLambdaAuthorizer({ functionName: worker })
});
const signedRoute = new HttpApiIntegration({
  httpApiGatewayName: api,
  method: 'GET',
  path: '/signed',
  authorizer: new IamAuthorizer()
});
const check = new UptimeCheck({ url: api.url, assertions: [new StatusCodeAssertion({ accepted: [200] })] });

// Variables are an object or the model's list, in a resource and deeper inside it.
const browser = new SyntheticBrowserTest({ scriptPath: 'login.ts' });
const browserTest = new SyntheticTest({ test: browser, environment: { USER: 'a', RETRIES: 2 } });
const listedVariables = new SyntheticTest({ test: browser, environment: [{ name: 'USER', value: 'a' }] });
const siteWithVariables = new HostingBucket({ uploadDirectoryPath: 'dist', injectEnvironment: { API_URL: api.url } });
const workload = new MultiContainerWorkload({
  resources: { cpu: 1, memory: 1024 },
  containers: [
    {
      name: 'web',
      packaging: new PrebuiltImagePackaging({ image: 'nginx' }),
      environment: { PORT: 80 },
      secrets: { KEY: "$Secret('key')" }
    },
    {
      name: 'sidecar',
      packaging: new PrebuiltImagePackaging({ image: 'nginx' }),
      environment: [{ name: 'PORT', value: 81 }]
    }
  ]
});
const wrongVariable = new SyntheticTest({
  test: browser,
  // @ts-expect-error a variable is a string, a number or a boolean
  environment: { USER: { name: 'a' } }
});

const wrongFunctionTarget = new WebSocketLambdaAuthorizer({
  // @ts-expect-error references inside new option classes are checked too
  functionName: uploads
});
const wrongEngine = new Redis({
  // @ts-expect-error a relational engine does not fit a Redis resource
  engine: new RdsEnginePostgres({ version: '17', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
  defaultUserPassword: 'secret'
});
const wrongTransition = new ClassTransitionLifecycleRule({
  daysAfterUpload: 30,
  // @ts-expect-error option properties keep their authored values
  storageClass: 'FROZEN'
});
// @ts-expect-error options without properties take no argument
void new IamAuthorizer({});
const databaseUrl: string = $CfFormat('postgres://{}:{}', database.host, database.port);

const config = defineConfig(() => ({
  resources: {
    api,
    database,
    dsqlDatabase,
    filesystem,
    uploads,
    worker,
    plain: { type: 'function', properties: { packaging, environment: { STAGE: 'dev' } } }
  },
  scripts: { seed },
  hooks: { afterDeploy: [{ scriptName: seed }, { scriptName: 'seed' }] },
  stackConfig: { sleep: { keepAwake: [worker, 'database'] } }
}));
const invalidHooks = defineConfig(() => ({
  resources: { uploads },
  // @ts-expect-error a hook runs a script, not a resource
  hooks: { afterDeploy: [{ scriptName: uploads }] }
}));
void [
  boundedCache,
  browserTest,
  listedVariables,
  siteWithVariables,
  workload,
  wrongVariable,
  bucketWithRules,
  cache,
  check,
  connectRoute,
  databaseUrl,
  graphApi,
  invalidHooks,
  loadBalancer,
  signedRoute,
  site,
  wrongEngine,
  wrongFunctionTarget,
  wrongTransition,
  alarmThreshold,
  config,
  integrationType,
  kafkaCluster,
  invalidIntegration,
  invalidMount,
  invalidPackaging,
  networkIntegration,
  triggerType,
  topicSetup,
  workerUsingNamedReference,
  workerWithInvalidConnection,
  workflow,
  workflowWithInvalidConnection,
  websocketIntegration,
  websocketIntegrationType,
  wrongIntegrationTarget,
  wrongLoadBalancerTarget
];
