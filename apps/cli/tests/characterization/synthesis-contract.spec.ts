import { tagNames } from '@stacktape/naming/tag-names';
import { settleResourceResolvers } from '@domain-services/calculated-stack-overview-manager/resolver-lifecycle';
import { existingResourcesOf, synthesizeFixture, withCredentiallessSynthesisBoundary } from './synthesis-fixture';
import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import http from 'node:http';
import https from 'node:https';
import type {
  CloudFormationTemplate,
  KnownCloudFormationResource,
  KnownCloudFormationResourceType
} from '@stacktape/cloudformation/resource';
import { isIntrinsic, type CloudFormationValue } from '@stacktape/cloudformation/intrinsics';
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { tuiManager } from '@application-services/tui-manager';
import { join } from 'node:path';
import { globalStateManager } from '@application-services/global-state-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import type { StackContext } from '@domain-services/stack-context';
import { hasEnabledCdn } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/_utils/cdn';
import { configManager } from '@domain-services/config-manager';
import type { StpBucket } from '@domain-services/config-manager/resolved-types/buckets';

import { outputNames } from '@stacktape/naming/stack-output-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getStackCfTemplateDescription } from '@stacktape/naming/stacks';
import type { ResourceOverrides } from '@stacktape/config/shared';
import { CliError } from '@utils/errors';
import { defined } from '../defined';
import { at, listAt, listOrEmptyAt, optionalAt, recordAt, textAt } from '../../scripts/support/json-path';
import {
  ApplicationLoadBalancer,
  ApplicationLoadBalancerIntegration,
  AppSyncApi,
  AppSyncApiIntegration,
  Bucket,
  CloudwatchLogIntegration,
  DynamoDbTable,
  DsqlDatabase,
  EventBus,
  EventBusIntegration,
  HttpApiGateway,
  HttpApiIntegration,
  KafkaCluster,
  KafkaTopicIntegration,
  LambdaFunction,
  MultiContainerWorkload,
  MultiContainerWorkloadHttpApiIntegration,
  OpenSearchDomain,
  RdsEnginePostgres,
  RelationalDatabase,
  SqsIntegration,
  SqsQueue,
  SqsQueueEventBusIntegration,
  JsBundleImagePackaging,
  JsBundleLambdaPackaging,
  SyntheticTest,
  UptimeCheck,
  UserAuthPool,
  WebSocketApiGateway,
  WebSocketApiIntegration,
  WebService,
  defineConfig
} from '@stacktape/config-authoring';
import { compareCodeUnits } from '@utils/misc';

const createDenseConfig = ({
  includeAppsync = false,
  includeDsql = false,
  includeWebsocket = false,
  websocketIamConnect = false,
  includeKafka = false,
  kafkaConnectTo = true,
  kafkaRemoteInDev = false,
  infrequentAccessWorkerLogs = false,
  subscribeToWorkerLogs = false,
  includeUptimeCheck = false,
  includeTracing = false,
  includeSyntheticTest = false,
  webConnectsToRecords = false,
  scopedDatabase = false,
  includeOpenSearch = false
}: {
  includeAppsync?: boolean;
  includeDsql?: boolean;
  includeWebsocket?: boolean;
  websocketIamConnect?: boolean;
  includeKafka?: boolean;
  kafkaConnectTo?: boolean;
  kafkaRemoteInDev?: boolean;
  infrequentAccessWorkerLogs?: boolean;
  subscribeToWorkerLogs?: boolean;
  includeUptimeCheck?: boolean;
  includeTracing?: boolean;
  includeSyntheticTest?: boolean;
  webConnectsToRecords?: boolean;
  scopedDatabase?: boolean;
  includeOpenSearch?: boolean;
} = {}) =>
  defineConfig(() => {
    const apiGateway = new HttpApiGateway({
      cors: { enabled: true }
    });
    const authPool = new UserAuthPool({
      allowEmailAsUserName: true,
      userVerificationType: 'email-code',
      passwordPolicy: { minimumLength: 12 }
    });
    const graphql = new AppSyncApi({
      authentication: {
        type: 'user-auth-pool',
        properties: { userAuthPoolName: authPool }
      },
      schemaFilePath: 'schema.graphql'
    });
    const records = new DynamoDbTable({
      primaryKey: {
        partitionKey: { name: 'tenantId', type: 'string' },
        sortKey: { name: 'recordId', type: 'string' }
      }
    });
    const files = new Bucket({
      cors: { enabled: true },
      transforms: {
        bucket: (properties) => ({
          ...properties,
          VersioningConfiguration: { Status: 'Enabled' }
        })
      }
    });
    const deadLetters = new SqsQueue({
      fifoEnabled: true
    });
    const jobs = new SqsQueue({
      fifoEnabled: true,
      redrivePolicy: {
        targetSqsQueueName: 'deadLetters',
        maxReceiveCount: 4
      },
      events: [
        new SqsQueueEventBusIntegration({
          eventBusName: 'events',
          eventPattern: { source: ['queued.jobs'] },
          input: { source: 'event-bus' },
          messageGroupId: 'job-events',
          onDeliveryFailure: { sqsQueueName: 'deadLetters' }
        })
      ]
    });
    const events = new EventBus({});
    // Authors no listeners, so synthesis has to supply the defaulted HTTP-redirect/HTTPS pair. The CDN rewrite omits
    // routeTo and therefore has to reuse this load balancer as its origin.
    const edge = new ApplicationLoadBalancer({
      cdn: {
        enabled: true,
        originDomainName: 'edge.internal.example.com',
        defaultRoutePrefix: '/service',
        routeRewrites: [{ path: '/same-origin/*' }]
      }
    });
    const database = new RelationalDatabase({
      ...(scopedDatabase ? { accessibility: { accessibilityMode: 'scoping-workloads-in-vpc' as const } } : {}),
      credentials: {
        masterUserPassword: 'credential-placeholder'
      },
      engine: new RdsEnginePostgres({
        version: '18.1',
        primaryInstance: {
          instanceSize: 'db.t4g.micro'
        }
      })
    });
    const dsqlDatabase = new DsqlDatabase({
      deletionProtection: true,
      kmsKeyArn: 'arn:aws:kms:eu-west-1:123456789999:key/dsql-key'
    });
    const apiUptime = new UptimeCheck({
      url: 'https://api.example.com/health',
      intervalSeconds: 30,
      regions: ['eu-west-1', 'us-east-1'],
      assertions: [
        { type: 'status-code', properties: { accepted: [200] } },
        { type: 'body-contains', properties: { value: 'ok' } }
      ]
    });
    const homepageUptime = new UptimeCheck({
      url: 'https://example.com',
      regions: ['eu-west-1']
    });
    const homepageFlow = new SyntheticTest({
      test: { type: 'browser', properties: { scriptPath: './e2e-canary.ts' } },
      scheduleRate: 'rate(10 minutes)',
      notificationChannels: [{ type: 'console-channel', properties: { channelName: 'on-call' } }]
    });
    const kafkaCluster = new KafkaCluster(kafkaRemoteInDev ? { dev: { remote: true } } : {});
    const api = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({
        entryfilePath: './src/api.ts'
      }),
      memory: 512,
      // A database scoped to its workloads admits only workloads in the VPC.
      ...(scopedDatabase ? { joinDefaultVpc: true } : {}),
      connectTo: [
        records,
        files,
        jobs,
        events,
        database,
        ...(includeDsql ? [dsqlDatabase] : []),
        ...(includeKafka && kafkaConnectTo ? [kafkaCluster] : [])
      ],
      ...(includeKafka
        ? {
            ...(kafkaConnectTo ? { joinDefaultVpc: true } : {}),
            events: [
              new KafkaTopicIntegration({
                kafkaClusterName: kafkaCluster,
                topicName: 'orders',
                startFrom: 'latest'
              })
            ]
          }
        : {
            events: [
              new HttpApiIntegration({
                httpApiGatewayName: 'apiGateway',
                path: '/records/{proxy+}',
                method: '*',
                authorizer: {
                  type: 'cognito',
                  properties: { userPoolName: 'authPool' }
                }
              }),
              new ApplicationLoadBalancerIntegration({
                loadBalancerName: 'edge',
                priority: 1,
                paths: ['/*']
              })
            ]
          })
    });
    const worker = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({
        entryfilePath: './src/worker.ts'
      }),
      timeout: 30,
      ...(infrequentAccessWorkerLogs ? { logging: { logClass: 'infrequent-access' as const } } : {}),
      connectTo: [records, events],
      events: [
        new SqsIntegration({
          sqsQueueName: 'jobs',
          batchSize: 5
        })
      ]
    });
    const graphqlHandler = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({
        entryfilePath: './src/api.ts'
      }),
      connectTo: [graphql],
      events: [
        new AppSyncApiIntegration({
          appsyncApiName: graphql,
          field: 'Query.user'
        })
      ]
    });
    const logObserver = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({
        entryfilePath: './src/audit.ts'
      }),
      events: [
        new CloudwatchLogIntegration({
          logGroupArn: worker.logGroupArn
        })
      ]
    });
    const audit = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({
        entryfilePath: './src/audit.ts'
      }),
      events: [
        new EventBusIntegration({
          eventBusName: 'events',
          eventPattern: {
            source: ['characterization'],
            'detail-type': ['RecordChanged']
          },
          inputTransformer: {
            inputPathsMap: { recordId: '$.detail.recordId' },
            inputTemplate: { recordId: '<recordId>' }
          }
        })
      ]
    });
    const realtime = new WebSocketApiGateway({});
    const realtimeHandler = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({
        entryfilePath: './src/api.ts'
      }),
      timeout: 60,
      events: [
        new WebSocketApiIntegration({
          websocketApiGatewayName: realtime,
          routeKey: '$connect',
          authorizer: websocketIamConnect
            ? { type: 'aws-iam' }
            : { type: 'lambda', properties: { functionName: audit } }
        }),
        new WebSocketApiIntegration({
          websocketApiGatewayName: realtime,
          routeKey: 'sendMessage',
          returnResponse: true
        })
      ]
    });
    const web = new WebService({
      packaging: new JsBundleImagePackaging({
        entryfilePath: './src/web.ts'
      }),
      resources: {
        cpu: 0.25,
        memory: 512
      },
      connectTo: [database, ...(webConnectsToRecords ? [records] : [])],
      environment: {
        APP_MODE: 'baseline'
      }
    });

    return {
      resources: {
        apiGateway,
        authPool,
        ...(includeAppsync ? { graphql, graphqlHandler } : {}),
        edge,
        records,
        files,
        deadLetters,
        jobs,
        events,
        database,
        ...(includeDsql ? { dsqlDatabase } : {}),
        ...(includeKafka ? { kafkaCluster } : {}),
        ...(includeUptimeCheck ? { apiUptime, homepageUptime } : {}),
        ...(includeSyntheticTest ? { homepageFlow } : {}),
        ...(includeOpenSearch ? { search: new OpenSearchDomain({}) } : {}),
        api,
        worker,
        ...(subscribeToWorkerLogs ? { logObserver } : {}),
        audit,
        web,
        ...(includeWebsocket ? { realtime, realtimeHandler } : {})
      },
      stackConfig: {
        outputs: [
          {
            name: 'apiUrl',
            value: "$ResourceParam('apiGateway','url')",
            export: true
          }
        ],
        tags: [{ name: 'suite', value: 'characterization' }],
        ...(includeTracing ? { tracing: { enabled: true, samplingRate: 0.3 } } : {})
      },
      finalTransform: (template) => ({
        ...template,
        Metadata: { ...template.Metadata, ConfigAuthoringFinalTransform: true }
      })
    };
  })({
    projectName: 'characterization',
    stage: 'baseline',
    region: 'eu-west-1',
    cliArgs: {},
    command: 'synth',
    awsProfile: '',
    user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
  });

export const synthesizeDenseFixture = async ({
  synthesisContext,
  beforeFinalize,
  command = 'synth',
  includeWebsocket,
  websocketIamConnect,
  includeAppsync,
  includeDsql,
  includeKafka,
  kafkaConnectTo,
  kafkaRemoteInDev,
  infrequentAccessWorkerLogs,
  subscribeToWorkerLogs,
  includeUptimeCheck,
  includeTracing,
  includeSyntheticTest,
  webConnectsToRecords,
  scopedDatabase,
  includeOpenSearch,
  remoteResources,
  devSkippedFunctions,
  existingStackResources
}: {
  synthesisContext?: Partial<StackContext>;
  beforeFinalize?: () => void;
  command?: 'dev' | 'synth';
  includeWebsocket?: boolean;
  websocketIamConnect?: boolean;
  includeAppsync?: boolean;
  includeDsql?: boolean;
  includeKafka?: boolean;
  kafkaConnectTo?: boolean;
  kafkaRemoteInDev?: boolean;
  infrequentAccessWorkerLogs?: boolean;
  subscribeToWorkerLogs?: boolean;
  includeUptimeCheck?: boolean;
  includeTracing?: boolean;
  includeSyntheticTest?: boolean;
  webConnectsToRecords?: boolean;
  scopedDatabase?: boolean;
  includeOpenSearch?: boolean;
  remoteResources?: string[];
  devSkippedFunctions?: string[];
  existingStackResources?: EnrichedStackResourceInfo[];
} = {}) => {
  return synthesizeFixture({
    compiledConfig: createDenseConfig({
      includeAppsync,
      includeDsql,
      includeKafka,
      kafkaConnectTo,
      kafkaRemoteInDev,
      includeWebsocket,
      websocketIamConnect,
      infrequentAccessWorkerLogs,
      subscribeToWorkerLogs,
      includeUptimeCheck,
      includeTracing,
      includeSyntheticTest,
      webConnectsToRecords,
      scopedDatabase,
      includeOpenSearch
    }),
    workingDir: join(import.meta.dir, 'fixtures', 'dense-application'),
    synthesisContext,
    beforeFinalize,
    command,
    remoteResources,
    devSkippedFunctions,
    existingStackResources
  });
};

const setDatabaseOverrides = (overrides: ResourceOverrides) => {
  (defined(configManager.config, 'the config').resources.database as { overrides?: ResourceOverrides }).overrides =
    overrides;
};

const setWebServiceOverrides = (overrides: ResourceOverrides) => {
  (defined(configManager.config, 'the config').resources.web as { overrides?: ResourceOverrides }).overrides =
    overrides;
};

const captureRejectedError = async (operation: () => Promise<unknown>) => {
  try {
    await operation();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the operation to reject.');
};

const sortValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, sortValue(child)])
    );
  }
  return value;
};

export const findReferencedLogicalIds = (value: unknown, logicalIds: Set<string>) => {
  const references = new Set<string>();
  const visit = (child: unknown) => {
    if (Array.isArray(child)) {
      child.forEach(visit);
      return;
    }
    if (!child || typeof child !== 'object') {
      return;
    }

    const object = child as Record<string, unknown>;
    if (typeof object.Ref === 'string' && logicalIds.has(object.Ref)) {
      references.add(object.Ref);
    }
    if (Array.isArray(object['Fn::GetAtt']) && typeof object['Fn::GetAtt'][0] === 'string') {
      const logicalId = object['Fn::GetAtt'][0];
      if (logicalIds.has(logicalId)) references.add(logicalId);
    }
    if (typeof object['Fn::GetAtt'] === 'string') {
      const logicalId = object['Fn::GetAtt'].split('.')[0];
      if (logicalIds.has(logicalId)) references.add(logicalId);
    }
    const substitution = object['Fn::Sub'];
    const substitutionTemplate =
      typeof substitution === 'string'
        ? substitution
        : Array.isArray(substitution) && typeof substitution[0] === 'string'
          ? substitution[0]
          : undefined;
    if (substitutionTemplate) {
      for (const match of substitutionTemplate.matchAll(/\${([A-Za-z0-9]+)(?:\.[^}]*)?}/g)) {
        if (logicalIds.has(match[1])) references.add(match[1]);
      }
    }
    Object.values(object).forEach(visit);
  };

  visit(value);
  return [...references].sort();
};

const physicalNameKeys = new Set([
  'ApiName',
  'BucketName',
  'DBClusterIdentifier',
  'DBInstanceIdentifier',
  'DomainName',
  'EventBusName',
  'Family',
  'FunctionName',
  'LogGroupName',
  'QueueName',
  'RepositoryName',
  'RoleName',
  'TableName',
  'UserPoolName'
]);

const getPhysicalNames = ({ properties }: { properties: object | undefined }) =>
  Object.fromEntries(
    Object.entries(properties ?? {})
      .filter(([key]) => physicalNameKeys.has(key))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [
        key,
        key === 'DomainName' && typeof value === 'string' && value.endsWith('.stacktape-app.com')
          ? '<server-compiler-default-domain>'
          : sortValue(value)
      ])
  );

export const createSynthesisIdentityManifest = (template: CloudFormationTemplate) => {
  const logicalIds = new Set(Object.keys(template.Resources));
  const ignoredOutputNames = new Set([outputNames.deploymentVersion(), outputNames.stackInfoMap()]);

  return {
    description: template.Description,
    resources: Object.fromEntries(
      Object.entries(template.Resources)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([logicalId, resource]) => {
          const physicalNames = getPhysicalNames({ properties: resource.Properties });
          const updateReplacePolicy =
            'UpdateReplacePolicy' in resource && typeof resource.UpdateReplacePolicy === 'string'
              ? resource.UpdateReplacePolicy
              : undefined;
          const explicitDependencies = Array.isArray(resource.DependsOn)
            ? [...resource.DependsOn].sort()
            : resource.DependsOn
              ? [resource.DependsOn]
              : [];
          return [
            logicalId,
            {
              type: resource.Type,
              ...(resource.DeletionPolicy && { deletionPolicy: resource.DeletionPolicy }),
              ...(updateReplacePolicy && { updateReplacePolicy }),
              ...(Object.keys(physicalNames).length && { physicalNames }),
              dependencies: [...new Set([...explicitDependencies, ...findReferencedLogicalIds(resource, logicalIds)])]
                .filter((dependency) => dependency !== logicalId)
                .sort()
            }
          ];
        })
    ),
    outputs: Object.fromEntries(
      Object.entries(defined(template.Outputs, 'the template outputs'))
        .filter(([name]) => !ignoredOutputNames.has(name))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, output]) => [
          name,
          {
            dependencies: findReferencedLogicalIds(output, logicalIds)
          }
        ])
    )
  };
};

let synthesizedTemplate: CloudFormationTemplate;

beforeAll(async () => {
  synthesizedTemplate = await synthesizeDenseFixture();
  const outputPath = process.env.STACKTAPE_SYNTHESIS_TEMPLATE_OUTPUT;
  if (outputPath) {
    await Bun.write(outputPath, JSON.stringify(synthesizedTemplate, null, 2));
  }
  // Refreshes the identity fixture after a deliberate synthesis change; review the diff before committing it.
  const identityOutputPath = process.env.STACKTAPE_SYNTHESIS_IDENTITY_OUTPUT;
  if (identityOutputPath) {
    await Bun.write(
      identityOutputPath,
      `${JSON.stringify(createSynthesisIdentityManifest(synthesizedTemplate), null, 2)}\n`
    );
  }
});

const normalizeIamSequence = (value: unknown) =>
  (Array.isArray(value) ? value : [value])
    .map(sortValue)
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

const normalizePrincipal = (value: unknown) => {
  const principal = sortValue(value) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(principal).map(([key, child]) => [
      key,
      Array.isArray(child) ? [...child].sort((left, right) => String(left).localeCompare(String(right))) : child
    ])
  );
};

const normalizeIamStatement = (statement: Record<string, unknown>) => ({
  effect: statement.Effect,
  actions: normalizeIamSequence(statement.Action),
  ...(statement.Resource !== undefined && {
    resources: normalizeIamSequence(statement.Resource)
  }),
  ...(statement.Principal !== undefined && {
    principal:
      statement.Principal && typeof statement.Principal === 'object'
        ? normalizePrincipal(statement.Principal)
        : statement.Principal
  }),
  ...(statement.Condition !== undefined && { condition: sortValue(statement.Condition) })
});

const normalizeRoleTrust = (role: unknown) =>
  listAt(role, 'Properties', 'AssumeRolePolicyDocument', 'Statement').map((statement) =>
    normalizeIamStatement(recordAt(statement))
  );

const normalizeRolePolicies = (role: unknown) =>
  listOrEmptyAt(role, 'Properties', 'Policies').flatMap((policy) =>
    listAt(policy, 'PolicyDocument', 'Statement').map((statement) => ({
      policyName: at(policy, 'PolicyName'),
      ...normalizeIamStatement(recordAt(statement))
    }))
  );

/** Every statement of a role's inline policies. */
const roleStatementsOf = (role: unknown) =>
  listAt(role, 'Properties', 'Policies').flatMap((policy) => listAt(policy, 'PolicyDocument', 'Statement'));

/** Whether a policy statement grants `action`, read the way IAM lists it: one action or a list of them. */
const grantsAction = (statement: unknown, action: string) => {
  const actions = at(statement, 'Action');
  return (Array.isArray(actions) || typeof actions === 'string') && actions.includes(action);
};

const selectedIamRoleNames = ['ApiRole', 'WorkerRole', 'WebRole', 'StpEcsExecutionRole'] as const;

export const createNormalizedIamManifest = (template: CloudFormationTemplate) => {
  const resources = template.Resources;

  return Object.fromEntries(
    selectedIamRoleNames.map((roleName) => {
      const role = resources[roleName];
      const managedPolicyArns = at(role, 'Properties', 'ManagedPolicyArns');
      return [
        roleName,
        {
          ...(managedPolicyArns ? { managedPolicyArns: normalizeIamSequence(managedPolicyArns) } : {}),
          trust: normalizeRoleTrust(role),
          policies: normalizeRolePolicies(role).sort((left, right) =>
            JSON.stringify(left).localeCompare(JSON.stringify(right))
          )
        }
      ];
    })
  );
};

describe('full synthesis contract', () => {
  test('waits for every started resource resolver before returning the first observed failure', async () => {
    const { promise: earlierInList, reject: rejectEarlierInList } = Promise.withResolvers();
    const { promise: firstInTime, reject: rejectFirstInTime } = Promise.withResolvers();
    const { promise: lateResolver, resolve: finishLateResolver } = Promise.withResolvers<void>();
    const firstError = new Error('first resolver failure');
    const laterError = new Error('later resolver failure');
    const resolution = settleResourceResolvers([() => earlierInList, () => firstInTime, () => lateResolver]);
    let returned = false;
    void resolution.catch(() => {
      returned = true;
    });

    rejectFirstInTime(firstError);
    await Promise.resolve();
    rejectEarlierInList(laterError);
    await Promise.resolve();
    expect(returned).toBe(false);

    finishLateResolver();
    await expect(resolution).rejects.toBe(firstError);
    expect(returned).toBe(true);
  });

  test('settles earlier resolver work before propagating a later synchronous failure', async () => {
    const { promise: startedResolver, reject: rejectStartedResolver } = Promise.withResolvers();
    const synchronousError = new Error('synchronous resolver failure');
    const asynchronousError = new Error('asynchronous resolver failure');
    let startedAfterFailure = false;
    const resolution = settleResourceResolvers([
      () => startedResolver,
      () => {
        throw synchronousError;
      },
      () => {
        startedAfterFailure = true;
      }
    ]);
    let returned = false;
    void resolution.catch(() => {
      returned = true;
    });

    await Promise.resolve();
    expect(returned).toBe(false);
    expect(startedAfterFailure).toBe(false);
    rejectStartedResolver(asynchronousError);

    await expect(resolution).rejects.toBe(synchronousError);
    expect(returned).toBe(true);
  });

  test('resource resolvers use the immutable synthesis context instead of mutable CLI state', async () => {
    const template = await synthesizeDenseFixture({
      synthesisContext: {
        accountId: '987654321000',
        globallyUniqueStackHash: 'yyyyyyyy',
        projectName: 'context-project',
        region: 'us-west-2',
        stackName: 'context-owned-stack',
        stage: 'context-stage'
      }
    });
    const resources = template.Resources;

    expect(globalStateManager.targetStack.stackName).toBe('characterization-baseline');
    expect(globalStateManager.region).toBe('eu-west-1');
    expect(Object.isFrozen(calculatedStackOverviewManager.context)).toBe(true);
    expect(at(resources, 'ApiFunction', 'Properties', 'FunctionName')).toBe('context-owned-stack-api');
    expect(at(resources, 'JobsQueue', 'Properties', 'QueueName')).toBe('context-owned-stack-jobs.fifo');
    expect(at(resources, 'RecordsGlobalTable', 'Properties', 'TableName')).toBe('context-owned-stack-records-yyyyyyyy');
    expect(template.Description).toBe(getStackCfTemplateDescription('context-project', 'context-stage', 'yyyyyyyy'));
  });

  test('fails closed if credential-free synthesis attempts an unclassified network request', async () => {
    await expect(
      withCredentiallessSynthesisBoundary(async () => {
        expect(process.env.AWS_EC2_METADATA_DISABLED).toBe('true');
        expect(process.env.AWS_PROFILE).toBe('__stacktape_characterization_forbidden__');
        for (const request of [
          () => http.request('http://169.254.169.254/latest/meta-data'),
          () => http.get('http://169.254.169.254/latest/meta-data'),
          () => https.request('https://sts.amazonaws.com'),
          () => https.get('https://sts.amazonaws.com')
        ]) {
          expect(request).toThrow('Unclassified Node HTTP request during credential-free synthesis');
        }
        await fetch('https://sts.amazonaws.com');
      })
    ).rejects.toThrow('Unclassified network request during credential-free synthesis: https://sts.amazonaws.com');
  });

  test('discovers dependencies in both forms of Fn::Sub', () => {
    const logicalIds = new Set(['DirectResource', 'MappedResource']);
    expect(
      findReferencedLogicalIds(
        {
          'Fn::Sub': [
            // This string is CloudFormation syntax, not a JavaScript interpolation.
            '${DirectResource.Arn}/${Alias}',
            {
              Alias: { Ref: 'MappedResource' }
            }
          ]
        },
        logicalIds
      )
    ).toEqual(['DirectResource', 'MappedResource']);
  });

  test('synthesizes a dense application without AWS credentials', async () => {
    const resourceTypes = Object.values(synthesizedTemplate.Resources).map(({ Type }) => Type);

    expect(Object.keys(synthesizedTemplate.Resources).length).toBeGreaterThan(20);
    for (const expectedType of [
      'AWS::ApiGatewayV2::Api',
      'AWS::Cognito::UserPool',
      'AWS::DynamoDB::GlobalTable',
      'AWS::S3::Bucket',
      'AWS::SQS::Queue',
      'AWS::Events::EventBus',
      'AWS::Events::Rule',
      'AWS::Lambda::Function'
    ]) {
      expect(resourceTypes).toContain(expectedType);
    }
  });

  test('writes MultiAZ false for a database that does not set multiAz', () => {
    // CloudFormation leaves a property as it is when it disappears from the template. A database whose config drops
    // `multiAz: true` stayed Multi-AZ (the production Console deploy of 3 Dec 2026) while the estimate counted it off.
    expect(synthesizedTemplate.Resources[cfLogicalNames.dbInstance('database')]?.Properties).toMatchObject({
      MultiAZ: false
    });
  });

  test('synthesizes Infrequent Access on a managed log group and omits subscription-filter features', async () => {
    const template = await synthesizeDenseFixture({ infrequentAccessWorkerLogs: true });
    const workerLogGroupLogicalId = cfLogicalNames.lambdaLogGroup('worker');
    const workerLogGroup = template.Resources[workerLogGroupLogicalId];

    expect(workerLogGroup).toMatchObject({
      Type: 'AWS::Logs::LogGroup',
      Properties: { LogGroupClass: 'INFREQUENT_ACCESS' }
    });
    expect(template.Resources[cfLogicalNames.issueDetectionSubscriptionFilter('worker')]).toBeUndefined();
  });

  test('rejects a function subscription to a same-stack Infrequent Access log group', async () => {
    await expect(
      synthesizeDenseFixture({ infrequentAccessWorkerLogs: true, subscribeToWorkerLogs: true })
    ).rejects.toMatchObject({ code: 'CONFIG_LOG_CLASS_SUBSCRIPTION_UNSUPPORTED' });
  });

  test('synthesizes DSQL with connection metadata, scoped admin access, and deletion protection', async () => {
    const template = await synthesizeDenseFixture({ includeDsql: true });
    const resources = template.Resources;

    expect(resources.DsqlDatabaseDsqlCluster).toMatchObject({
      Type: 'AWS::DSQL::Cluster',
      Properties: {
        DeletionProtectionEnabled: true,
        KmsEncryptionKey: 'arn:aws:kms:eu-west-1:123456789999:key/dsql-key'
      }
    });
    expect(at(resources, 'DsqlDatabaseDsqlCluster', 'Properties', 'Tags')).toContainEqual({
      Key: 'stp:stack-name',
      Value: 'characterization-baseline'
    });

    const apiStatements = roleStatementsOf(resources.ApiRole);
    expect(apiStatements).toContainEqual({
      Effect: 'Allow',
      Action: ['dsql:DbConnectAdmin'],
      Resource: [{ 'Fn::GetAtt': ['DsqlDatabaseDsqlCluster', 'ResourceArn'] }]
    });

    const apiEnvironment = recordAt(resources, 'ApiFunction', 'Properties', 'Environment', 'Variables');
    expect(apiEnvironment).toMatchObject({
      STP_DSQL_DATABASE_DATABASE_NAME: 'postgres',
      STP_DSQL_DATABASE_ENDPOINT: { 'Fn::GetAtt': ['DsqlDatabaseDsqlCluster', 'Endpoint'] },
      STP_DSQL_DATABASE_PORT: '5432',
      STP_DSQL_DATABASE_USERNAME: 'admin'
    });

    expect(configManager.cfLogicalNamesToBeProtected).toContain('DsqlDatabaseDsqlCluster');
    expect(calculatedStackOverviewManager.stackInfoMap.resources.dsqlDatabase).toMatchObject({
      resourceType: 'dsql-database',
      cloudformationChildResources: {
        DsqlDatabaseDsqlCluster: { cloudformationResourceType: 'AWS::DSQL::Cluster' }
      },
      referencableParams: {
        databaseName: { value: 'postgres' },
        port: { value: 5432 },
        username: { value: 'admin' }
      }
    });
  });

  test('synthesizes uptime checks into the shared monitoring custom resource', async () => {
    const template = await synthesizeDenseFixture({ includeUptimeCheck: true });
    const resources = template.Resources;
    const monitoring = resources[cfLogicalNames.customResourceUptimeMonitoring()];

    expect(monitoring).toMatchObject({ Type: 'AWS::CloudFormation::CustomResource' });
    const props = at(monitoring, 'Properties', 'uptimeMonitoring');
    const regionAssignments = listAt(props, 'regionAssignments');
    // A check is assigned only to its own regions: the single-region homepage check must not leak
    // into us-east-1.
    expect(regionAssignments.map((assignment) => at(assignment, 'region'))).toEqual(['eu-west-1', 'us-east-1']);
    const byRegion = Object.fromEntries(
      regionAssignments.map((assignment) => [
        at(assignment, 'region'),
        listAt(assignment, 'checks')
          .map((check) => textAt(check, 'checkName'))
          .sort()
      ])
    );
    expect(byRegion['eu-west-1']).toEqual(['apiUptime', 'homepageUptime']);
    expect(byRegion['us-east-1']).toEqual(['apiUptime']);
    const apiCheck = listAt(regionAssignments, 0, 'checks').find((check) => at(check, 'checkName') === 'apiUptime');
    expect(apiCheck).toMatchObject({
      v: 1,
      checkName: 'apiUptime',
      project: 'characterization',
      stage: 'baseline',
      stackName: 'characterization-baseline',
      url: 'https://api.example.com/health',
      method: 'GET',
      intervalSeconds: 30,
      timeoutSeconds: 10,
      followRedirects: true,
      enabled: true
    });
    expect(typeof at(apiCheck, 'revision')).toBe('string');
    expect(at(apiCheck, 'revision')).toHaveLength(24);
    // The final-template override replaced the placeholder with the real upload key.
    expect(at(props, 'proberArtifact', 's3Key')).toContain('uptimeProber/');
    expect(at(props, 'proberArtifact', 'digest')).toBe('characterization');
    expect(at(props, 'apiUrl')).toMatch(/^https:\/\//);

    // The service lambda role gained the scoped provisioning permissions.
    const allStatements = Object.values(resources)
      .filter((resource) => resource.Type === 'AWS::IAM::Role')
      .flatMap((role) => listOrEmptyAt(role, 'Properties', 'Policies'))
      .flatMap((policy) => listAt(policy, 'PolicyDocument', 'Statement'));
    expect(
      allStatements.some(
        (statement) =>
          grantsAction(statement, 'ssm:PutParameter') &&
          listOrEmptyAt(statement, 'Resource').some(
            (resource) => typeof resource === 'string' && resource.includes('/stacktape/uptime-checks')
          )
      )
    ).toBe(true);

    // Dev stacks are ephemeral; they must not provision probers.
    const devTemplate = await synthesizeDenseFixture({ includeUptimeCheck: true, command: 'dev' });
    expect(devTemplate.Resources[cfLogicalNames.customResourceUptimeMonitoring()]).toBeUndefined();
  });

  test('synthesizes a synthetic test into a canary, execution role, alarm and notification rule', async () => {
    const template = await synthesizeDenseFixture({ includeSyntheticTest: true });
    const resources = template.Resources;

    const canary = resources[cfLogicalNames.syntheticCanary('homepageFlow')];
    expect(canary).toMatchObject({ Type: 'AWS::Synthetics::Canary' });
    expect(at(canary, 'Properties', 'Name')).toBe('characterization-baseline-homepageflow');
    expect(at(canary, 'Properties', 'RuntimeVersion')).toBe('syn-nodejs-playwright-8.0');
    expect(at(canary, 'Properties', 'Schedule')).toEqual({ Expression: 'rate(10 minutes)' });
    expect(at(canary, 'Properties', 'Code', 'Handler')).toBe('index.handler');
    // The script bundled to CJS: the runtime package stays external, the handler is exported.
    expect(at(canary, 'Properties', 'Code', 'Script')).toContain('@aws/synthetics-playwright');
    expect(at(canary, 'Properties', 'Code', 'Script')).toContain('handler');
    // The runtime import()s the script; without this lexer annotation the CJS named export is
    // invisible and every run fails.
    expect(at(canary, 'Properties', 'Code', 'Script')).toContain('0 && (module.exports = { handler });');
    expect(at(canary, 'Properties', 'RunConfig')).toMatchObject({ TimeoutInSeconds: 60, MemoryInMB: 1024 });
    expect(at(canary, 'Properties', 'ProvisionedResourceCleanup')).toBe('AUTOMATIC');
    expect(at(canary, 'Properties', 'ArtifactS3Location')).toMatch(/^s3:\/\/.+\/synthetics\/homepageFlow$/);

    const role = resources[cfLogicalNames.syntheticCanaryRole('homepageFlow')];
    const roleStatements = listAt(role, 'Properties', 'Policies', 0, 'PolicyDocument', 'Statement');
    expect(roleStatements.some((statement) => grantsAction(statement, 'cloudwatch:PutMetricData'))).toBe(true);

    const alarm = resources[cfLogicalNames.cloudwatchAlarm('homepageFlow-availability')];
    expect(at(alarm, 'Properties')).toMatchObject({
      Namespace: 'CloudWatchSynthetics',
      MetricName: 'SuccessPercent',
      Threshold: 100,
      ComparisonOperator: 'LessThanThreshold',
      // `ignore` holds the last real state between sparse runs: `breaching` would page phantom
      // failures on creation, `notBreaching` would fake a recovery once a failure ages out.
      TreatMissingData: 'ignore',
      Period: 600
    });
    expect(at(alarm, 'Properties', 'Dimensions')).toEqual([
      { Name: 'CanaryName', Value: 'characterization-baseline-homepageflow' }
    ]);

    const rule = resources[cfLogicalNames.cloudwatchAlarmEventBusNotificationRule('homepageFlow-availability')];
    // OK only counts as a recovery when it follows a real failure; INSUFFICIENT_DATA -> OK on a new
    // test's first passing run must not announce anything.
    expect(at(rule, 'Properties', 'EventPattern', 'detail')).toEqual({
      $or: [{ state: { value: ['ALARM'] } }, { state: { value: ['OK'] }, previousState: { value: ['ALARM'] } }]
    });
    const inputTemplate = at(rule, 'Properties', 'Targets', 0, 'InputTransformer', 'InputTemplate');
    const templateText = typeof inputTemplate === 'string' ? inputTemplate : JSON.stringify(inputTemplate);
    expect(templateText).toContain('synthetic-test-failure');
    expect(templateText).toContain('console-channel');

    // Dev stacks skip canaries entirely.
    const devTemplate = await synthesizeDenseFixture({ includeSyntheticTest: true, command: 'dev' });
    expect(devTemplate.Resources[cfLogicalNames.syntheticCanary('homepageFlow')]).toBeUndefined();
  });

  test('a new stack leaves its deployment bucket and image repository to the CLI; an older stack keeps them', async () => {
    const artifactStore = [
      cfLogicalNames.deploymentBucket(),
      cfLogicalNames.deploymentBucketPolicy(),
      cfLogicalNames.ecrRepo()
    ];
    const bucketName = 'stp-deployment-bucket-xxxxxxxx';

    // A stack `deploy` creates: the CLI creates the bucket and repository before the stack, so the template neither
    // contains nor references them.
    const created = await synthesizeDenseFixture();
    for (const logicalId of artifactStore) expect(created.Resources[logicalId]).toBeUndefined();
    expect([...findReferencedLogicalIds(created, new Set(artifactStore))]).toEqual([]);
    expect(JSON.stringify(created)).toContain(bucketName);

    // A stack that has them as resources keeps them with the settings the CLI gives new ones, and keeps referencing the
    // bucket resource.
    const existing = await synthesizeDenseFixture({
      existingStackResources: existingResourcesOf(created, artifactStore)
    });
    const resources = existing.Resources;
    expect(at(resources, 'StpDeploymentBucket', 'Properties')).toEqual({
      BucketName: bucketName,
      AccelerateConfiguration: { AccelerationStatus: 'Enabled' },
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }]
      },
      CorsConfiguration: { CorsRules: [{ AllowedHeaders: ['*'], AllowedMethods: ['GET'], AllowedOrigins: ['*'] }] }
    });
    expect(
      listAt(resources, 'StpDeploymentBucketPolicy', 'Properties', 'PolicyDocument', 'Statement').map(
        normalizeIamStatement
      )
    ).toEqual([
      {
        effect: 'Deny',
        actions: ['s3:*'],
        principal: '*',
        condition: { Bool: { 'aws:SecureTransport': false } },
        resources: [
          { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':s3:::', { Ref: 'StpDeploymentBucket' }, '/*']] }
        ]
      }
    ]);
    expect(at(resources, 'StpContainerRepository', 'Properties')).toMatchObject({
      RepositoryName: 'xxxxxxxx-stp-multi-container-workload-repo',
      ImageScanningConfiguration: { ScanOnPush: true }
    });
    expect(Object.keys(existing.Resources).toSorted()).toEqual(
      [...Object.keys(created.Resources), ...artifactStore].toSorted()
    );
    expect([...findReferencedLogicalIds(existing, new Set(artifactStore))]).toContain(
      cfLogicalNames.deploymentBucket()
    );

    // A dev stack is created with them, as before.
    const dev = await synthesizeDenseFixture({ command: 'dev' });
    for (const logicalId of artifactStore) expect(dev.Resources[logicalId]).toBeDefined();
  });

  test('synthesizes tracing: layers and env for functions, sidecar and IAM for containers', async () => {
    const template = await synthesizeDenseFixture({ includeTracing: true });
    const resources = template.Resources;

    // Account-level enablement exists exactly once. Traced workloads do not wait for it to activate.
    expect(resources[cfLogicalNames.customResourceTransactionSearch()]).toMatchObject({
      Type: 'AWS::CloudFormation::CustomResource'
    });

    // Lambda side: Node functions carry the OTel runtime inside their bundle — no AWS layer and no
    // exec wrapper (the layer cannot see bundled code or wrap ESM handlers). Only the activation
    // environment shows in the template.
    const workerFn = resources[cfLogicalNames.lambda('worker')];
    expect(
      listOrEmptyAt(workerFn, 'Properties', 'Layers').some(
        (layer) => typeof layer === 'string' && layer.includes('AWSOpenTelemetryDistro')
      )
    ).toBe(false);
    expect(at(workerFn, 'Properties', 'Environment', 'Variables', 'AWS_LAMBDA_EXEC_WRAPPER')).toBeUndefined();
    expect(at(workerFn, 'Properties', 'Environment', 'Variables')).toMatchObject({
      OTEL_SERVICE_NAME: 'worker',
      OTEL_TRACES_SAMPLER: 'parentbased_traceidratio',
      OTEL_TRACES_SAMPLER_ARG: '0.3',
      OTEL_RESOURCE_ATTRIBUTES:
        'stacktape.project=characterization,stacktape.stage=baseline,stacktape.resource=worker,deployment.environment.name=baseline'
    });
    expect(at(workerFn, 'DependsOn') ?? []).not.toContain(cfLogicalNames.customResourceTransactionSearch());
    // Active tracing is what gives the OTel distro its UDP export path in traces-only mode; without
    // it the daemon address does not exist and spans vanish silently.
    expect(at(workerFn, 'Properties', 'TracingConfig')).toEqual({ Mode: 'Active' });

    // Container side: the web service's task runs the hard-bounded collector sidecar.
    const webWorkloadName = 'web';
    const taskDefinition = resources[cfLogicalNames.ecsTaskDefinition(webWorkloadName)];
    const containers = listAt(taskDefinition, 'Properties', 'ContainerDefinitions');
    const containerNames = containers.map((container) => at(container, 'Name'));
    expect(containerNames).toContain('stp-otel-collector');
    const collector = containers.find((container) => at(container, 'Name') === 'stp-otel-collector');
    expect(at(collector, 'Essential')).toBe(false);
    expect(at(collector, 'Cpu')).toBe(128);
    expect(at(collector, 'Memory')).toBe(256);
    // The sidecar carries no ECS health check; see the Cloud Map registration test below.
    expect(at(collector, 'HealthCheck')).toBeUndefined();
    const collectorConfig = at(
      listAt(collector, 'Environment').find((variable) => at(variable, 'Name') === 'AOT_CONFIG_CONTENT'),
      'Value'
    );
    expect(collectorConfig).toContain('https://xray.eu-west-1.amazonaws.com/v1/traces');
    expect(collectorConfig).toContain('sigv4auth');
    expect(collectorConfig).toContain('memory_limiter');
    // connectTo variables (which can carry database credentials) never reach the collector.
    expect(listAt(collector, 'Environment').map((variable) => at(variable, 'Name'))).toEqual(['AOT_CONFIG_CONTENT']);

    const appContainer = containers.find((container) => !textAt(container, 'Name').startsWith('stp-otel'));
    const appEnvironment = Object.fromEntries(
      listAt(appContainer, 'Environment').map((variable) => [textAt(variable, 'Name'), at(variable, 'Value')])
    );
    expect(appEnvironment).toMatchObject({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_TRACES_SAMPLER_ARG: '0.3'
    });

    // Task role can write spans; the ECS service does not wait for Transaction Search.
    const taskRole = resources[cfLogicalNames.ecsTaskRole(webWorkloadName)];
    const taskRoleActions = listOrEmptyAt(taskRole, 'Properties', 'Policies')
      .flatMap((policy) => listAt(policy, 'PolicyDocument', 'Statement'))
      .flatMap((statement) => at(statement, 'Action') || []);
    expect(taskRoleActions).toContain('xray:PutSpans');
    expect(at(resources, cfLogicalNames.ecsService(webWorkloadName, false), 'DependsOn') ?? []).not.toContain(
      cfLogicalNames.customResourceTransactionSearch()
    );
    // The collector gets its own log group.
    expect(resources[cfLogicalNames.ecsLogGroup(webWorkloadName, 'stp-otel-collector')]).toBeDefined();

    // Zero churn without tracing: none of this exists in the baseline template.
    const baseline = await synthesizeDenseFixture();
    expect(baseline.Resources[cfLogicalNames.customResourceTransactionSearch()]).toBeUndefined();
    const baselineTask = baseline.Resources[cfLogicalNames.ecsTaskDefinition(webWorkloadName)];
    expect(
      listAt(baselineTask, 'Properties', 'ContainerDefinitions').map((container) => at(container, 'Name'))
    ).not.toContain('stp-otel-collector');
    const baselineWorker = baseline.Resources[cfLogicalNames.lambda('worker')];
    expect(at(baselineWorker, 'Properties', 'Environment', 'Variables', 'AWS_LAMBDA_EXEC_WRAPPER')).toBeUndefined();

    // Dev stacks skip tracing entirely.
    const devTemplate = await synthesizeDenseFixture({ includeTracing: true, command: 'dev' });
    expect(devTemplate.Resources[cfLogicalNames.customResourceTransactionSearch()]).toBeUndefined();
  });

  test('keeps Cloud Map registered tasks reachable by ECS health reporting', async () => {
    // A container workload with an `http-api-gateway` event is registered into a Cloud Map service
    // that ECS drives through custom health status. ECS registers the instance as UNHEALTHY and
    // waits for the *task* health status whenever the task definition declares any container health
    // check, but task health only aggregates essential containers. A health check that sits solely
    // on a non-essential container therefore pins the instance at UNHEALTHY, and the rolling
    // deployment never completes — CloudFormation eventually fails the ECS service with
    // "Exceeded attempts to wait". Assert the invariant over every registered workload so no future
    // sidecar can reintroduce it.
    for (const template of [await synthesizeDenseFixture({ includeTracing: true }), await synthesizeDenseFixture()]) {
      const resources = template.Resources;
      const registeredServices = Object.values(resources).filter(
        (resource) =>
          resource.Type === 'AWS::ECS::Service' && listOrEmptyAt(resource, 'Properties', 'ServiceRegistries').length > 0
      );
      expect(registeredServices.length).toBeGreaterThan(0);

      // The registries these services use are Cloud Map services with custom health config, which is
      // what makes ECS responsible for reporting instance health at all.
      for (const service of registeredServices) {
        for (const registry of listAt(service, 'Properties', 'ServiceRegistries')) {
          const registryLogicalName = textAt(registry, 'RegistryArn', 'Fn::GetAtt', 0);
          expect(at(resources, registryLogicalName, 'Type')).toBe('AWS::ServiceDiscovery::Service');
          expect(at(resources, registryLogicalName, 'Properties', 'HealthCheckCustomConfig')).toBeDefined();
        }
      }

      const unreportableTasks = registeredServices
        .map((service) => {
          const taskDefinitionLogicalName = textAt(service, 'Properties', 'TaskDefinition', 'Ref');
          const containers = listAt(resources, taskDefinitionLogicalName, 'Properties', 'ContainerDefinitions');
          const healthChecked = containers.filter((container) => at(container, 'HealthCheck'));
          const essentialHealthChecked = healthChecked.filter((container) => at(container, 'Essential') !== false);
          return healthChecked.length > 0 && essentialHealthChecked.length === 0
            ? {
                taskDefinitionLogicalName,
                healthCheckedContainers: healthChecked.map((container) => at(container, 'Name'))
              }
            : undefined;
        })
        .filter(Boolean);
      expect(unreportableTasks).toEqual([]);
    }
  });

  test('rejects a Cloud Map registered workload whose only health check is non-essential', async () => {
    // Same unsatisfiable gate as the test above, but reachable from authored config rather than from
    // a Stacktape-generated sidecar. Fail during synthesis instead of hanging the rollout for hours.
    const buildConfig = ({ sidecarEssential }: { sidecarEssential?: boolean }) =>
      defineConfig(() => {
        const gateway = new HttpApiGateway({});
        const app = new MultiContainerWorkload({
          containers: [
            {
              name: 'app',
              packaging: new JsBundleImagePackaging({ entryfilePath: './src/web.ts' }),
              events: [
                new MultiContainerWorkloadHttpApiIntegration({
                  httpApiGatewayName: gateway,
                  containerPort: 3000,
                  method: '*',
                  path: '/{proxy+}'
                })
              ]
            },
            {
              name: 'metrics',
              packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
              essential: sidecarEssential,
              internalHealthCheck: { healthCheckCommand: ['CMD-SHELL', 'exit 0'] }
            }
          ],
          resources: { cpu: 0.5, memory: 1024 }
        });
        return { resources: { gateway, app } };
      })({
        projectName: 'characterization',
        stage: 'baseline',
        region: 'eu-west-1',
        cliArgs: {},
        command: 'synth',
        awsProfile: '',
        user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
      });

    const error = await captureRejectedError(() =>
      synthesizeFixture({
        compiledConfig: buildConfig({ sidecarEssential: false }),
        workingDir: join(import.meta.dir, 'fixtures', 'dense-application')
      })
    );
    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_HEALTH_CHECK_ON_NON_ESSENTIAL_CONTAINER_ONLY'
    });
    expect((error as Error).message).toContain('`metrics`');

    // The same health check on an essential container is exactly what ECS needs, so it stays legal.
    const template = await synthesizeFixture({
      compiledConfig: buildConfig({ sidecarEssential: true }),
      workingDir: join(import.meta.dir, 'fixtures', 'dense-application')
    });
    const containers = listAt(
      template.Resources,
      cfLogicalNames.ecsTaskDefinition('app'),
      'Properties',
      'ContainerDefinitions'
    );
    expect(containers.find((container) => at(container, 'Name') === 'metrics')).toMatchObject({
      Essential: true,
      HealthCheck: { Command: ['CMD-SHELL', 'exit 0'] }
    });
  });

  test('synthesizes the complete AppSync Lambda-resolver and connectTo contract', async () => {
    const template = await synthesizeDenseFixture({ includeAppsync: true });
    const resources = template.Resources;
    const apiLogicalName = cfLogicalNames.appsyncApi('graphql');
    const schemaLogicalName = cfLogicalNames.appsyncApiSchema('graphql');
    const logRoleLogicalName = cfLogicalNames.appsyncApiLogRole('graphql');
    const logGroupLogicalName = cfLogicalNames.appsyncApiLogGroup('graphql');
    const dataSourceLogicalName = cfLogicalNames.appsyncApiDataSource({
      stpAppsyncApiName: 'graphql',
      stpLambdaFunctionName: 'graphqlHandler'
    });
    const dataSourceRoleLogicalName = cfLogicalNames.appsyncApiDataSourceRole({
      stpAppsyncApiName: 'graphql',
      stpLambdaFunctionName: 'graphqlHandler'
    });
    const resolverLogicalName = cfLogicalNames.appsyncApiResolver({
      fieldName: 'user',
      stpAppsyncApiName: 'graphql',
      typeName: 'Query'
    });
    const handlerLogicalName = cfLogicalNames.lambda('graphqlHandler');

    expect(resources[apiLogicalName]).toMatchObject({
      Type: 'AWS::AppSync::GraphQLApi',
      Properties: {
        AuthenticationType: 'AMAZON_COGNITO_USER_POOLS',
        IntrospectionConfig: 'ENABLED',
        QueryDepthLimit: 10,
        ResolverCountLimit: 1000,
        UserPoolConfig: {
          AppIdClientRegex: { Ref: cfLogicalNames.userPoolClient('authPool') },
          AwsRegion: { Ref: 'AWS::Region' },
          DefaultAction: 'ALLOW',
          UserPoolId: { Ref: cfLogicalNames.userPool('authPool') }
        },
        LogConfig: {
          CloudWatchLogsRoleArn: { 'Fn::GetAtt': [logRoleLogicalName, 'Arn'] },
          ExcludeVerboseContent: true,
          FieldLogLevel: 'ERROR'
        }
      }
    });
    expect(resources[schemaLogicalName]).toMatchObject({
      Type: 'AWS::AppSync::GraphQLSchema',
      Properties: { ApiId: { 'Fn::GetAtt': [apiLogicalName, 'ApiId'] } }
    });
    expect(at(resources, schemaLogicalName, 'Properties', 'Definition')).toContain('user(id: ID!): User');
    expect(resources[logGroupLogicalName]).toMatchObject({
      Type: 'AWS::Logs::LogGroup',
      Properties: { RetentionInDays: 30 }
    });
    expect(resources[dataSourceRoleLogicalName]).toMatchObject({
      Type: 'AWS::IAM::Role',
      Properties: {
        AssumeRolePolicyDocument: {
          Statement: [{ Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: 'appsync.amazonaws.com' } }]
        }
      }
    });
    expect(
      at(resources, dataSourceRoleLogicalName, 'Properties', 'Policies', 0, 'PolicyDocument', 'Statement')
    ).toEqual([
      {
        Action: ['lambda:InvokeFunction'],
        Effect: 'Allow',
        Resource: [{ 'Fn::GetAtt': [handlerLogicalName, 'Arn'] }]
      }
    ]);
    expect(resources[dataSourceLogicalName]).toMatchObject({
      Type: 'AWS::AppSync::DataSource',
      DependsOn: [dataSourceRoleLogicalName],
      Properties: {
        ApiId: { 'Fn::GetAtt': [apiLogicalName, 'ApiId'] },
        LambdaConfig: { LambdaFunctionArn: { 'Fn::GetAtt': [handlerLogicalName, 'Arn'] } },
        ServiceRoleArn: { 'Fn::GetAtt': [dataSourceRoleLogicalName, 'Arn'] },
        Type: 'AWS_LAMBDA'
      }
    });
    expect(resources[resolverLogicalName]).toMatchObject({
      Type: 'AWS::AppSync::Resolver',
      DependsOn: [schemaLogicalName, dataSourceLogicalName],
      Properties: {
        ApiId: { 'Fn::GetAtt': [apiLogicalName, 'ApiId'] },
        FieldName: 'user',
        TypeName: 'Query'
      }
    });

    const handlerEnvironment = at(resources, handlerLogicalName, 'Properties', 'Environment', 'Variables');
    expect(handlerEnvironment).toMatchObject({
      STP_GRAPHQL_API_ID: { 'Fn::GetAtt': [apiLogicalName, 'ApiId'] },
      STP_GRAPHQL_ARN: { 'Fn::GetAtt': [apiLogicalName, 'Arn'] },
      STP_GRAPHQL_URL: { 'Fn::GetAtt': [apiLogicalName, 'GraphQLUrl'] }
    });
    const handlerStatements = listAt(
      resources,
      cfLogicalNames.lambdaRole('graphqlHandler'),
      'Properties',
      'Policies'
    ).flatMap((policy) => listAt(policy, 'PolicyDocument', 'Statement'));
    expect(handlerStatements).toContainEqual({
      Effect: 'Allow',
      Action: ['appsync:GraphQL'],
      Resource: [
        {
          'Fn::Join': [
            '',
            [
              'arn:aws:appsync:eu-west-1:123456789999:apis/',
              { 'Fn::GetAtt': [apiLogicalName, 'ApiId'] },
              '/types/*/fields/*'
            ]
          ]
        }
      ]
    });
    expect(calculatedStackOverviewManager.stackInfoMap.resources.graphql).toMatchObject({
      resourceType: 'appsync-api',
      cloudformationChildResources: {
        [apiLogicalName]: { cloudformationResourceType: 'AWS::AppSync::GraphQLApi' },
        [schemaLogicalName]: { cloudformationResourceType: 'AWS::AppSync::GraphQLSchema' },
        [dataSourceLogicalName]: { cloudformationResourceType: 'AWS::AppSync::DataSource' },
        [resolverLogicalName]: { cloudformationResourceType: 'AWS::AppSync::Resolver' }
      },
      referencableParams: {
        apiId: { value: { 'Fn::GetAtt': [apiLogicalName, 'ApiId'] } },
        arn: { value: { 'Fn::GetAtt': [apiLogicalName, 'Arn'] } },
        url: { value: { 'Fn::GetAtt': [apiLogicalName, 'GraphQLUrl'] } },
        realtimeUrl: { value: { 'Fn::GetAtt': [apiLogicalName, 'RealtimeUrl'] } }
      }
    });
  });

  test('synthesizes MSK Serverless with IAM networking, scoped Lambda access, and on-demand endpoints', async () => {
    const template = await synthesizeDenseFixture({ includeKafka: true });
    const resources = template.Resources;
    const cluster = Object.values(resources).find(({ Type }) => Type === 'AWS::MSK::ServerlessCluster');
    const mapping = Object.values(resources).find(
      ({ Type, Properties }) =>
        Type === 'AWS::Lambda::EventSourceMapping' && optionalAt(Properties, 'Topics', 0) === 'orders'
    );
    const endpoints = Object.values(resources).filter(
      ({ Type, Properties }) => Type === 'AWS::EC2::VPCEndpoint' && at(Properties, 'VpcEndpointType') === 'Interface'
    );

    expect(at(cluster, 'Properties', 'ClientAuthentication')).toEqual({ Sasl: { Iam: { Enabled: true } } });
    expect(at(cluster, 'Properties', 'VpcConfigs', 0, 'SecurityGroups')).toHaveLength(1);
    // Brokers talk to each other through a standalone self-ingress; an inline self-reference would be a
    // CloudFormation circular dependency, and an open CIDR would expose the IAM port.
    const clusterSecurityGroupId = textAt(cluster, 'Properties', 'VpcConfigs', 0, 'SecurityGroups', 0, 'Ref');
    const selfIngress = Object.values(resources).find(
      ({ Type, Properties }) =>
        Type === 'AWS::EC2::SecurityGroupIngress' && optionalAt(Properties, 'GroupId', 'Ref') === clusterSecurityGroupId
    );
    expect(at(selfIngress, 'Properties')).toEqual({
      GroupId: { Ref: clusterSecurityGroupId },
      SourceSecurityGroupId: { Ref: clusterSecurityGroupId },
      FromPort: 9098,
      ToPort: 9098,
      IpProtocol: 'tcp'
    });
    const inlineIngress = listOrEmptyAt(resources, clusterSecurityGroupId, 'Properties', 'SecurityGroupIngress');
    expect(inlineIngress.map((rule) => at(rule, 'SourceSecurityGroupId'))).not.toContainEqual({
      Ref: clusterSecurityGroupId
    });
    expect(at(mapping, 'Properties')).toMatchObject({
      EventSourceArn: { Ref: expect.any(String) },
      StartingPosition: 'LATEST',
      Topics: ['orders']
    });
    expect(at(mapping, 'DependsOn')).toEqual([
      cfLogicalNames.kafkaOnDemandVpcEndpoint('lambda'),
      cfLogicalNames.kafkaOnDemandVpcEndpoint('sts')
    ]);
    expect(endpoints.map(({ Properties }) => textAt(Properties, 'ServiceName')).sort(compareCodeUnits)).toEqual([
      'com.amazonaws.eu-west-1.lambda',
      'com.amazonaws.eu-west-1.sts'
    ]);
    expect(endpoints.every(({ Properties }) => at(Properties, 'PrivateDnsEnabled') === true)).toBe(true);
    expect(endpoints.every(({ Properties }) => at(Properties, 'PolicyDocument') === undefined)).toBe(true);
    const endpointSecurityGroup = Object.values(resources).find(
      ({ Type, Properties }) =>
        Type === 'AWS::EC2::SecurityGroup' &&
        at(Properties, 'GroupDescription') ===
          'PrivateLink endpoints used by Lambda on-demand Kafka event-source mappings'
    );
    expect(at(endpointSecurityGroup, 'Properties', 'SecurityGroupIngress')).toEqual([
      { CidrIp: '172.16.0.0/16', FromPort: 443, ToPort: 443, IpProtocol: 'tcp' }
    ]);

    const apiRole = resources.ApiRole;
    const statements = roleStatementsOf(apiRole);
    expect(statements.some((statement) => grantsAction(statement, 'kafka:GetBootstrapBrokers'))).toBe(true);
    expect(statements.some((statement) => grantsAction(statement, 'kafka-cluster:ReadData'))).toBe(true);
    expect(statements.some((statement) => grantsAction(statement, 'kafka-cluster:DeleteTopic'))).toBe(false);
  });

  test('grants Kafka event-source permissions without requiring connectTo or function VPC attachment', async () => {
    const template = await synthesizeDenseFixture({ includeKafka: true, kafkaConnectTo: false });
    const resources = template.Resources;
    const apiFunction = resources[cfLogicalNames.lambda('api')];
    const statements = roleStatementsOf(resources[cfLogicalNames.lambdaRole('api')]);

    expect(at(apiFunction, 'Properties', 'VpcConfig')).toBeUndefined();
    expect(JSON.stringify(at(apiFunction, 'Properties', 'Environment', 'Variables'))).not.toContain(
      'STP_KAFKA_CLUSTER'
    );
    for (const action of [
      'kafka:DescribeClusterV2',
      'kafka:GetBootstrapBrokers',
      'kafka-cluster:Connect',
      'kafka-cluster:DescribeTopic',
      'kafka-cluster:ReadData',
      'kafka-cluster:DescribeGroup',
      'kafka-cluster:AlterGroup',
      'ec2:CreateNetworkInterface',
      'ec2:DescribeNetworkInterfaces',
      'ec2:DeleteNetworkInterface'
    ]) {
      expect(statements.some((statement) => grantsAction(statement, action))).toBe(true);
    }
    expect(statements.some((statement) => grantsAction(statement, 'kafka-cluster:CreateTopic'))).toBe(false);
    expect(statements.some((statement) => grantsAction(statement, 'kafka-cluster:WriteData'))).toBe(false);
    // Reads are scoped to the one topic on this cluster, never to every topic in the account.
    const clusterArn = { Ref: cfLogicalNames.kafkaServerlessCluster('kafkaCluster') };
    const topicRead = statements.find((statement) => grantsAction(statement, 'kafka-cluster:ReadData'));
    expect(at(topicRead, 'Resource')).toEqual([
      {
        'Fn::Join': [
          '',
          [
            'arn:aws:kafka:eu-west-1:123456789999:topic/',
            { 'Fn::Select': [1, { 'Fn::Split': ['/', clusterArn] }] },
            '/',
            { 'Fn::Select': [2, { 'Fn::Split': ['/', clusterArn] }] },
            '/orders'
          ]
        ]
      }
    ]);
  });

  test('keeps costly Kafka resources out of dev unless remote use is explicit', async () => {
    const localTemplate = await synthesizeDenseFixture({ includeKafka: true, command: 'dev' });
    expect(Object.values(localTemplate.Resources).some(({ Type }) => Type === 'AWS::MSK::ServerlessCluster')).toBe(
      false
    );
    expect(
      Object.values(localTemplate.Resources).some(
        ({ Type, Properties }) =>
          Type === 'AWS::Lambda::EventSourceMapping' && optionalAt(Properties, 'Topics', 0) === 'orders'
      )
    ).toBe(false);
    expect(JSON.stringify(localTemplate)).not.toContain('kafka:GetBootstrapBrokers');

    const remoteTemplate = await synthesizeDenseFixture({
      includeKafka: true,
      command: 'dev',
      remoteResources: ['kafkaCluster']
    });
    expect(Object.values(remoteTemplate.Resources).some(({ Type }) => Type === 'AWS::MSK::ServerlessCluster')).toBe(
      true
    );
    expect(JSON.stringify(remoteTemplate)).not.toMatch(/WorkloadSecurityGroup[^"}]*Ref/);

    const configOptInTemplate = await synthesizeDenseFixture({
      includeKafka: true,
      kafkaRemoteInDev: true,
      command: 'dev'
    });
    expect(
      Object.values(configOptInTemplate.Resources).some(({ Type }) => Type === 'AWS::MSK::ServerlessCluster')
    ).toBe(true);
  });

  test('grants the deployed function and the local container access to a table that dev mode deploys', async () => {
    const tableLogicalId = cfLogicalNames.dynamoGlobalTable('records');
    const tableActionsOf = (template: CloudFormationTemplate, roleName: string) =>
      normalizeRolePolicies(template.Resources[roleName])
        .filter(({ resources }: { resources?: unknown[] }) => JSON.stringify(resources ?? []).includes(tableLogicalId))
        .flatMap(({ actions }) => actions);

    const localTemplate = await synthesizeDenseFixture({ command: 'dev', webConnectsToRecords: true });
    expect(localTemplate.Resources[tableLogicalId]).toBeUndefined();
    expect(tableActionsOf(localTemplate, 'ApiRole')).toEqual([]);
    expect(tableActionsOf(localTemplate, 'WebRole')).toEqual([]);

    const remoteTemplate = await synthesizeDenseFixture({
      command: 'dev',
      webConnectsToRecords: true,
      remoteResources: ['records']
    });
    expect(remoteTemplate.Resources[tableLogicalId]?.Type).toBe('AWS::DynamoDB::GlobalTable');
    // The function is deployed; the web service runs on the developer's machine with its role from the dev stack.
    expect(remoteTemplate.Resources.WebService).toBeUndefined();
    for (const roleName of ['ApiRole', 'WebRole']) {
      expect(tableActionsOf(remoteTemplate, roleName)).toEqual(
        expect.arrayContaining(['dynamodb:Get*', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:Scan'])
      );
    }
  });

  test('a remote database scoped to its workloads admits deployed functions, not containers that run locally', async () => {
    const template = await synthesizeDenseFixture({
      command: 'dev',
      scopedDatabase: true,
      remoteResources: ['database']
    });
    const ingress = listAt(
      template.Resources,
      cfLogicalNames.dbSecurityGroup('database'),
      'Properties',
      'SecurityGroupIngress'
    );
    const sources = ingress
      .map((rule) => optionalAt(rule, 'SourceSecurityGroupId', 'Ref'))
      .filter((source): source is string => typeof source === 'string' && source !== '');
    expect(sources).not.toContain(cfLogicalNames.workloadSecurityGroup('web'));
    for (const source of sources) expect(template.Resources[source]).toBeDefined();
    // A full deployment admits the web service's tasks.
    const deployed = await synthesizeDenseFixture({ scopedDatabase: true });
    const deployedSources = listAt(
      deployed.Resources,
      cfLogicalNames.dbSecurityGroup('database'),
      'Properties',
      'SecurityGroupIngress'
    ).map((rule) => optionalAt(rule, 'SourceSecurityGroupId', 'Ref'));
    expect(deployedSources).toContain(cfLogicalNames.workloadSecurityGroup('web'));
  });

  test('keeps a function that a dev session leaves out, without its triggers', async () => {
    const queueMappings = (template: CloudFormationTemplate) =>
      Object.values(template.Resources).filter(({ Type }) => Type === 'AWS::Lambda::EventSourceMapping');

    expect(queueMappings(await synthesizeDenseFixture({ command: 'dev' }))).toHaveLength(1);
    const skipped = await synthesizeDenseFixture({ command: 'dev', devSkippedFunctions: ['worker'] });
    expect(queueMappings(skipped)).toEqual([]);
    expect(skipped.Resources[cfLogicalNames.lambda('worker')]?.Type).toBe('AWS::Lambda::Function');
  });

  // Seventh dogfood (r2ll): `GET /ping` answered "Healthy Connection" from API Gateway itself on the HTTP API's domain,
  // while the function behind the route was never invoked. A nested `/api/ping` reaches its route.
  test('warns about routes that API Gateway answers itself on custom domains', async () => {
    const compiledConfig = defineConfig(() => {
      const gateway = new HttpApiGateway({});
      const packaging = new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' });
      const status = new LambdaFunction({
        packaging,
        events: [new HttpApiIntegration({ httpApiGatewayName: 'gateway', path: '/ping', method: 'GET' })]
      });
      const nested = new LambdaFunction({
        packaging,
        events: [
          new HttpApiIntegration({ httpApiGatewayName: 'gateway', path: '/api/ping', method: 'GET' }),
          new HttpApiIntegration({ httpApiGatewayName: 'gateway', path: '/sping/{id}', method: 'GET' })
        ]
      });
      return { resources: { gateway, status, nested } };
    })({
      projectName: 'characterization',
      stage: 'baseline',
      region: 'eu-west-1',
      cliArgs: {},
      command: 'synth',
      awsProfile: '',
      user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
    });
    const warn = spyOn(tuiManager, 'warn');
    try {
      await synthesizeFixture({ compiledConfig, workingDir: join(import.meta.dir, 'fixtures', 'dense-application') });
      const warnings = warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes('ping'));
      expect(warnings).toEqual([
        'Route `GET /ping` of `status` on HTTP API `gateway` is answered by API Gateway itself on custom domains, including the Stacktape domain, so requests never reach `status`. Use another path, such as `/ping-status` or `/health`.'
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test('synthesizes a complete WebSocket API with automatic handler access', async () => {
    const template = await synthesizeDenseFixture({ includeWebsocket: true });
    const resources = template.Resources;
    const apiLogicalName = cfLogicalNames.websocketApi('realtime');
    const stageLogicalName = cfLogicalNames.websocketApiStage('realtime');
    const connectRouteLogicalName = cfLogicalNames.websocketApiRoute({
      routeKey: '$connect',
      stpResourceName: 'realtime'
    });
    const messageRouteLogicalName = cfLogicalNames.websocketApiRoute({
      routeKey: 'sendMessage',
      stpResourceName: 'realtime'
    });
    const messageRouteResponseLogicalName = cfLogicalNames.websocketApiRouteResponse({
      routeKey: 'sendMessage',
      stpResourceName: 'realtime'
    });

    expect(resources[apiLogicalName]).toMatchObject({
      Type: 'AWS::ApiGatewayV2::Api',
      Properties: { ProtocolType: 'WEBSOCKET', RouteSelectionExpression: '$request.body.action' }
    });
    expect(resources[stageLogicalName]).toMatchObject({
      Type: 'AWS::ApiGatewayV2::Stage',
      DependsOn: [connectRouteLogicalName, messageRouteLogicalName, messageRouteResponseLogicalName],
      Properties: { AutoDeploy: true, StageName: 'default' }
    });
    expect(at(resources, connectRouteLogicalName, 'Properties')).toMatchObject({
      AuthorizationType: 'CUSTOM',
      AuthorizerId: { Ref: cfLogicalNames.websocketApiAuthorizer('realtime') },
      RouteKey: '$connect'
    });
    expect(at(resources, messageRouteLogicalName, 'Properties')).toMatchObject({
      AuthorizationType: 'NONE',
      RouteKey: 'sendMessage',
      RouteResponseSelectionExpression: '$default'
    });
    expect(Object.values(resources).some(({ Type }) => Type === 'AWS::ApiGatewayV2::Deployment')).toBe(false);
    expect(resources[messageRouteResponseLogicalName]).toEqual({
      Type: 'AWS::ApiGatewayV2::RouteResponse',
      Properties: {
        ApiId: { Ref: apiLogicalName },
        RouteId: { Ref: messageRouteLogicalName },
        RouteResponseKey: '$default'
      }
    });
    expect(resources[cfLogicalNames.websocketApiAuthorizer('realtime')]).toMatchObject({
      Type: 'AWS::ApiGatewayV2::Authorizer',
      Properties: {
        AuthorizerType: 'REQUEST',
        IdentitySource: ['route.request.header.Authorization']
      }
    });
    expect(at(resources, cfLogicalNames.websocketApiAuthorizer('realtime'), 'Properties')).not.toHaveProperty(
      'AuthorizerPayloadFormatVersion'
    );

    const integrationLogicalName = cfLogicalNames.websocketApiLambdaIntegration({
      stpResourceName: 'realtimeHandler',
      stpWebsocketApiGatewayName: 'realtime'
    });
    expect(at(resources, integrationLogicalName, 'Properties')).toEqual({
      ApiId: { Ref: apiLogicalName },
      IntegrationMethod: 'POST',
      IntegrationType: 'AWS_PROXY',
      TimeoutInMillis: 29000,
      IntegrationUri: {
        'Fn::Sub': [
          'arn:aws:apigateway:eu-west-1:lambda:path/2015-03-31/functions/${lambdaEndpointArn}/invocations',
          { lambdaEndpointArn: { 'Fn::GetAtt': ['RealtimeHandlerFunction', 'Arn'] } }
        ]
      }
    });
    for (const route of [connectRouteLogicalName, messageRouteLogicalName]) {
      expect(at(resources, route, 'Properties', 'Target')).toEqual({
        'Fn::Join': ['/', ['integrations', { Ref: integrationLogicalName }]]
      });
    }
    const permissionName = cfLogicalNames.websocketApiLambdaPermission({
      stpResourceNameOfLambda: 'realtimeHandler',
      stpResourceNameOfWebsocketApiGateway: 'realtime'
    });
    expect(at(resources, permissionName, 'Properties')).toEqual({
      Action: 'lambda:InvokeFunction',
      FunctionName: { 'Fn::GetAtt': ['RealtimeHandlerFunction', 'Arn'] },
      Principal: 'apigateway.amazonaws.com',
      SourceAccount: '123456789999',
      SourceArn: {
        'Fn::Join': ['', ['arn:aws:execute-api:eu-west-1:123456789999:', { Ref: apiLogicalName }, '/default/*']]
      }
    });
    const handler = resources[cfLogicalNames.lambda('realtimeHandler')];
    // Clients connect to the `default` stage and the handler posts to connections through the same stage.
    expect(at(handler, 'Properties', 'Environment', 'Variables')).toMatchObject({
      STP_REALTIME_API_ID: { Ref: apiLogicalName },
      STP_REALTIME_MANAGEMENT_ENDPOINT: {
        'Fn::Sub': [
          'https://${ApiId}.execute-api.${AWS::Region}.${AWS::URLSuffix}/default',
          { ApiId: { Ref: apiLogicalName } }
        ]
      },
      STP_REALTIME_URL: { 'Fn::Join': ['', [{ 'Fn::GetAtt': [apiLogicalName, 'ApiEndpoint'] }, '/default']] }
    });
    const role = resources[cfLogicalNames.lambdaRole('realtimeHandler')];
    expect(
      listAt(role, 'Properties', 'Policies')
        .flatMap(({ PolicyDocument }: { PolicyDocument: { Statement: unknown[] } }) => PolicyDocument.Statement)
        .filter((statement: { Action: string[] }) => statement.Action.includes('execute-api:ManageConnections'))
    ).toEqual([
      {
        Effect: 'Allow',
        Action: ['execute-api:ManageConnections'],
        Resource: ['POST', 'GET', 'DELETE'].map((method) => ({
          'Fn::Join': [
            '',
            [
              'arn:aws:execute-api:eu-west-1:123456789999:',
              { Ref: apiLogicalName },
              `/default/${method}/@connections/*`
            ]
          ]
        }))
      }
    ]);
    expect(at(resources, stageLogicalName, 'Properties', 'AccessLogSettings')).toMatchObject({
      DestinationArn: { 'Fn::GetAtt': [cfLogicalNames.websocketApiLogGroup('realtime'), 'Arn'] }
    });
    // Access logs need the account's API Gateway CloudWatch role; dev stacks leave them out.
    const devTemplate = await synthesizeDenseFixture({ includeWebsocket: true, command: 'dev' });
    expect(devTemplate.Resources[stageLogicalName]).toMatchObject({ Type: 'AWS::ApiGatewayV2::Stage' });
    expect(devTemplate.Resources[stageLogicalName].Properties).not.toHaveProperty('AccessLogSettings');
    expect(devTemplate.Resources[cfLogicalNames.websocketApiLogGroup('realtime')]).toBeUndefined();
    const iamTemplate = await synthesizeDenseFixture({ includeWebsocket: true, websocketIamConnect: true });
    expect(iamTemplate.Resources[connectRouteLogicalName]).toMatchObject({
      Type: 'AWS::ApiGatewayV2::Route',
      Properties: { AuthorizationType: 'AWS_IAM' }
    });
    expect(iamTemplate.Resources[cfLogicalNames.websocketApiAuthorizer('realtime')]).toBeUndefined();
  });

  test('applies resource and final transforms during real template finalization', () => {
    const resources = synthesizedTemplate.Resources;

    expect(at(resources, 'FilesBucket', 'Properties', 'VersioningConfiguration')).toEqual({ Status: 'Enabled' });
    expect(synthesizedTemplate.Metadata).toMatchObject({ ConfigAuthoringFinalTransform: true });
  });

  test('reports a resource transform failure with its logical resource and original cause', async () => {
    const authoredError = new Error('Bucket encryption transform failed');
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.transforms.FilesBucket = () => {
            throw authoredError;
          };
        }
      })
    );

    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({
      category: 'SOURCE_CODE',
      code: 'CONFIG_RESOURCE_TRANSFORM_FAILED',
      message:
        'Resource transform for CloudFormation resource `FilesBucket` failed: Bucket encryption transform failed',
      userStackTrace: expect.stringContaining('synthesis-contract.spec.ts')
    });
    expect((error as Error).cause).toBe(authoredError);
  });

  test('reports a final transform failure with its original cause', async () => {
    const authoredError = new Error('Final policy transform failed');
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.finalTransform = () => {
            throw authoredError;
          };
        }
      })
    );

    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({
      category: 'SOURCE_CODE',
      code: 'CONFIG_FINAL_TRANSFORM_FAILED',
      message: 'Final template transform failed: Final policy transform failed',
      userStackTrace: expect.stringContaining('synthesis-contract.spec.ts')
    });
    expect((error as Error).cause).toBe(authoredError);
  });

  test('does not wrap a semantic error thrown by an authored transform', async () => {
    const authoredError = new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'AUTHORED_TRANSFORM_REJECTED',
      message: 'The authored transform rejected this configuration.'
    });
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.finalTransform = () => {
            throw authoredError;
          };
        }
      })
    );

    expect(error).toBe(authoredError);
  });

  test('rejects a resource transform that returns invalid CloudFormation properties', async () => {
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.transforms.FilesBucket = (() =>
            undefined) as unknown as (typeof configManager.transforms)[string];
        }
      })
    );

    expect(error).toMatchObject({
      category: 'SOURCE_CODE',
      code: 'CONFIG_RESOURCE_TRANSFORM_FAILED',
      message:
        'Resource transform for CloudFormation resource `FilesBucket` failed: Resource transforms must return a CloudFormation properties object, but this transform returned undefined.'
    });
    expect((error as Error).cause).toBeInstanceOf(TypeError);
  });

  test('rejects an accidental asynchronous resource transform', async () => {
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.transforms.FilesBucket = (async (properties) => properties) as unknown as (
            properties: Record<string, unknown>
          ) => Record<string, unknown>;
        }
      })
    );

    expect(error).toMatchObject({
      category: 'SOURCE_CODE',
      code: 'CONFIG_RESOURCE_TRANSFORM_FAILED',
      message:
        'Resource transform for CloudFormation resource `FilesBucket` failed: Resource transforms must return a CloudFormation properties object, but this transform returned a Promise.'
    });
    expect((error as Error).cause).toBeInstanceOf(TypeError);
  });

  test('rejects an accidental asynchronous final transform', async () => {
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.finalTransform = (async () => ({ Resources: {} })) as unknown as NonNullable<
            typeof configManager.finalTransform
          >;
        }
      })
    );

    expect(error).toMatchObject({
      category: 'SOURCE_CODE',
      code: 'CONFIG_FINAL_TRANSFORM_FAILED',
      message:
        'Final template transform failed: Final template transforms must return a CloudFormation template with a Resources object, but this transform returned a Promise.'
    });
    expect((error as Error).cause).toBeInstanceOf(TypeError);
  });

  test('preserves a primitive value thrown by an authored transform', async () => {
    // Typed as what a transform can throw: anything, not only an Error.
    const authoredError: unknown = 'plain authored transform failure';
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.finalTransform = () => {
            throw authoredError;
          };
        }
      })
    );

    expect(error).toMatchObject({
      category: 'SOURCE_CODE',
      code: 'CONFIG_FINAL_TRANSFORM_FAILED',
      message: 'Final template transform failed: plain authored transform failure',
      userStackTrace: undefined
    });
    expect((error as Error).cause).toBe(authoredError);
  });

  test('reports a transform whose CloudFormation target was not synthesized', async () => {
    const error = await captureRejectedError(() =>
      synthesizeDenseFixture({
        beforeFinalize: () => {
          configManager.transforms.MissingResource = (properties) => properties;
        }
      })
    );

    expect(error).toMatchObject({
      category: 'SOURCE_CODE',
      code: 'CONFIG_RESOURCE_TRANSFORM_TARGET_MISSING',
      message: 'Resource transform target `MissingResource` does not exist in the synthesized CloudFormation template.',
      hints: ['Check that the transform targets a resource synthesized by this command and configuration.']
    });
  });

  test('rejects a resource override that targets an unrelated CloudFormation resource', async () => {
    await expect(
      synthesizeDenseFixture({
        beforeFinalize: () => {
          const files = defined(configManager.config, 'the config').resources.files;
          if (files?.type !== 'bucket') throw new Error('Expected the fixture resource `files` to be a bucket.');
          files.overrides = {
            NotAChildResource: { BucketName: 'invalid-override-target' }
          };
        }
      })
    ).rejects.toMatchObject({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_RESOURCE_OVERRIDE_TARGET_INVALID',
      message: 'CloudFormation resource `NotAChildResource` is not a child of Stacktape resource `files`.',
      hints: [expect.stringContaining('`FilesBucket`')]
    });
  });

  test('ignores overrides for a database intentionally kept local in dev mode', async () => {
    const template = await synthesizeDenseFixture({
      command: 'dev',
      beforeFinalize: () => {
        setDatabaseOverrides({ DatabaseDbInstance: { DeletionProtection: true } });
      }
    });

    expect(template.Resources.DatabaseDbInstance).toBeUndefined();
  });

  test('applies the same database override during ordinary synthesis', async () => {
    const template = await synthesizeDenseFixture({
      beforeFinalize: () => {
        setDatabaseOverrides({ DatabaseDbInstance: { DeletionProtection: true } });
      }
    });

    expect(template.Resources.DatabaseDbInstance?.Properties).toMatchObject({ DeletionProtection: true });
  });

  test('applies overrides when the same dev database is selected as remote', async () => {
    const template = await synthesizeDenseFixture({
      command: 'dev',
      remoteResources: ['database'],
      beforeFinalize: () => {
        setDatabaseOverrides({ DatabaseDbInstance: { DeletionProtection: true } });
      }
    });

    expect(template.Resources.DatabaseDbInstance?.Properties).toMatchObject({ DeletionProtection: true });
  });

  test('ignores remote-service overrides when a web service runs locally in dev mode', async () => {
    const template = await synthesizeDenseFixture({
      command: 'dev',
      beforeFinalize: () => {
        setWebServiceOverrides({ WebService: { DesiredCount: 2 } });
      }
    });

    expect(template.Resources.WebService).toBeUndefined();
    expect(template.Resources.WebRole).toBeDefined();
  });

  test('still rejects an unrelated override target for a remote dev database', async () => {
    await expect(
      synthesizeDenseFixture({
        command: 'dev',
        remoteResources: ['database'],
        beforeFinalize: () => {
          setDatabaseOverrides({ NotADatabaseChild: { DeletionProtection: true } });
        }
      })
    ).rejects.toMatchObject({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_RESOURCE_OVERRIDE_TARGET_INVALID',
      message: 'CloudFormation resource `NotADatabaseChild` is not a child of Stacktape resource `database`.'
    });
  });

  test('names exported outputs from the explicitly initialized stack context', () => {
    expect(
      (defined(synthesizedTemplate.Outputs, 'the template outputs').apiUrl as { Export: { Name: string } }).Export.Name
    ).toBe('CharacterizationBaselineApiUrl');
  });

  test('preserves resource identities, physical names, and dependency edges', async () => {
    const expectedManifest = await Bun.file(
      new URL('./fixtures/dense-application.identity.json', import.meta.url)
    ).json();

    expect(createSynthesisIdentityManifest(synthesizedTemplate)).toEqual(expectedManifest);
    // A resource without dependencies carries no DependsOn at all. An empty list is harmless to CloudFormation, but
    // v3 templates never carried it, so it made the change plan report an update on almost every resource.
    expect(
      Object.entries(synthesizedTemplate.Resources)
        .filter(([, resource]) => Array.isArray(resource.DependsOn) && resource.DependsOn.length === 0)
        .map(([logicalId]) => logicalId)
    ).toEqual([]);
  });

  test('applies the shared EventBridge target contract to an SQS queue', () => {
    const rule = synthesizedTemplate.Resources.JobsEvent0Rule;

    expect(at(rule, 'Properties', 'Targets')).toEqual([
      expect.objectContaining({
        Arn: { 'Fn::GetAtt': ['JobsQueue', 'Arn'] },
        DeadLetterConfig: { Arn: { 'Fn::GetAtt': ['DeadLettersQueue', 'Arn'] } },
        Id: 'jobs-event-bus-target-0',
        Input: { 'Fn::Sub': '{"source":"event-bus"}' },
        SqsParameters: { MessageGroupId: 'job-events' }
      })
    ]);
  });

  test('preserves IAM principals, effects, actions, resources, and conditions', async () => {
    const expectedIamManifest = await Bun.file(
      new URL('./fixtures/dense-application.iam.json', import.meta.url)
    ).json();

    expect(createNormalizedIamManifest(synthesizedTemplate)).toEqual(expectedIamManifest);
  });

  test('characterizes selected encryption and public/network access controls', () => {
    const resources = synthesizedTemplate.Resources;

    expect(at(resources, 'FilesBucket', 'Properties', 'PublicAccessBlockConfiguration')).toEqual({
      BlockPublicAcls: false,
      BlockPublicPolicy: false,
      IgnorePublicAcls: false,
      RestrictPublicBuckets: false
    });
    expect(at(resources, 'DatabaseDbInstance', 'Properties')).toMatchObject({
      PubliclyAccessible: true,
      StorageEncrypted: true,
      VPCSecurityGroups: [{ Ref: 'DatabaseSecurityGroup' }]
    });
    expect(at(resources, 'DatabaseSecurityGroup', 'Properties', 'SecurityGroupIngress')).toEqual([
      {
        CidrIp: '0.0.0.0/0',
        FromPort: 5432,
        IpProtocol: 'tcp',
        ToPort: 5432
      }
    ]);
    expect(at(resources, 'WebSecurityGroup', 'Properties', 'SecurityGroupIngress')).toEqual([
      {
        Description: 'from http api gateway web.httpApiGateway to 3000',
        FromPort: 3000,
        IpProtocol: 'tcp',
        SourceSecurityGroupId: { Ref: 'WebVpcLinkSecurityGroup' },
        ToPort: 3000
      }
    ]);
    expect(at(resources, 'WebService', 'Properties', 'NetworkConfiguration')).toEqual({
      AwsvpcConfiguration: {
        AssignPublicIp: 'ENABLED',
        SecurityGroups: [{ Ref: 'WebSecurityGroup' }],
        Subnets: [{ Ref: 'StpPublicSubnet0' }, { Ref: 'StpPublicSubnet1' }, { Ref: 'StpPublicSubnet2' }]
      }
    });
  });

  test('preserves explicit infrastructure behavior across synthesis', () => {
    const resources = synthesizedTemplate.Resources;

    expect(at(resources, 'ApiFunction', 'Properties')).toMatchObject({
      FunctionName: 'characterization-baseline-api',
      MemorySize: 512,
      Role: { 'Fn::GetAtt': ['ApiRole', 'Arn'] }
    });
    expect(at(resources, 'WorkerFunction', 'Properties')).toMatchObject({
      FunctionName: 'characterization-baseline-worker',
      Timeout: 30
    });
    expect(at(resources, 'WorkerEvent0EventSourceMapping', 'Properties')).toMatchObject({
      BatchSize: 5,
      EventSourceArn: { 'Fn::GetAtt': ['JobsQueue', 'Arn'] },
      FunctionName: { 'Fn::GetAtt': ['WorkerFunction', 'Arn'] }
    });
    expect(at(resources, 'JobsQueue', 'Properties')).toMatchObject({
      FifoQueue: true,
      QueueName: 'characterization-baseline-jobs.fifo',
      RedrivePolicy: {
        maxReceiveCount: 4,
        deadLetterTargetArn: { 'Fn::GetAtt': ['DeadLettersQueue', 'Arn'] }
      }
    });
    expect(at(resources, 'RecordsGlobalTable', 'Properties')).toMatchObject({
      BillingMode: 'PAY_PER_REQUEST',
      TableName: 'characterization-baseline-records-xxxxxxxx',
      KeySchema: [
        { AttributeName: 'tenantId', KeyType: 'HASH' },
        { AttributeName: 'recordId', KeyType: 'RANGE' }
      ]
    });
    expect(at(resources, 'StpApiGatewayAnyRecordsProxyAuthorizer', 'Properties')).toMatchObject({
      AuthorizerType: 'JWT',
      ApiId: { Ref: 'ApiGatewayApi' },
      JwtConfiguration: {
        Audience: [{ Ref: 'AuthPoolUserPoolClient' }]
      }
    });
    expect(at(resources, 'AuditEvent0Rule', 'Properties')).toMatchObject({
      State: 'ENABLED',
      EventPattern: {
        source: ['characterization'],
        'detail-type': ['RecordChanged']
      },
      EventBusName: { 'Fn::GetAtt': ['EventsEventBus', 'Arn'] }
    });
    // A valid input transformer reaches the target with its paths map and templated input.
    const [auditTarget] = listAt(resources, 'AuditEvent0Rule', 'Properties', 'Targets');
    expect(at(auditTarget, 'InputTransformer', 'InputPathsMap')).toEqual({ recordId: '$.detail.recordId' });
    expect(JSON.stringify(at(auditTarget, 'InputTransformer', 'InputTemplate'))).toContain('<recordId>');

    const apiPolicyStatements = roleStatementsOf(resources.ApiRole);
    const apiActions = apiPolicyStatements.flatMap((statement) => at(statement, 'Action'));
    for (const action of ['dynamodb:PutItem', 's3:ListBucket', 'sqs:SendMessage', 'events:PutEvents']) {
      expect(apiActions).toContain(action);
    }
    // The debug agent only reads queues (see the agent role tests).
    const debugAgentSqsActions = at(
      listAt(resources, 'StpDebugAgentRole', 'Properties', 'Policies').find(
        (policy) => at(policy, 'PolicyName') === 'sqs-access'
      ),
      'PolicyDocument',
      'Statement',
      0,
      'Action'
    );
    expect(debugAgentSqsActions).toContain('sqs:GetQueueAttributes');
    expect(debugAgentSqsActions).not.toContain('sqs:SendMessage');
    for (const method of ['GET', 'PUT', 'POST', 'DELETE']) {
      expect(
        at(resources, 'FilesBucket', 'Properties', 'CorsConfiguration', 'CorsRules', 0, 'AllowedMethods')
      ).toContain(method);
    }
    expect(at(resources, 'ApiFunction', 'Properties', 'Tags')).toContainEqual({
      Key: 'suite',
      Value: 'characterization'
    });
    expect(at(resources, 'ApiFunction', 'Properties', 'Tags')).toContainEqual({
      Key: 'stp:stack-name',
      Value: 'characterization-baseline'
    });
    expect(at(resources, 'DatabaseDbInstance', 'Properties')).toMatchObject({
      DBInstanceIdentifier: 'characterization-baseline-database',
      DBInstanceClass: 'db.t4g.micro',
      Engine: 'postgres',
      EngineVersion: '18.1',
      StorageEncrypted: true,
      DBSubnetGroupName: { Ref: 'DatabaseDbSubnetGroup' },
      VPCSecurityGroups: [{ Ref: 'DatabaseSecurityGroup' }]
    });
    expect(at(resources, 'StpVpc', 'Properties')).toMatchObject({
      CidrBlock: '172.16.0.0/16',
      EnableDnsHostnames: true,
      EnableDnsSupport: true
    });
    expect(at(resources, 'WebTaskDefinition', 'Properties')).toMatchObject({
      Family: 'characterization-baseline-web-task-definition',
      NetworkMode: 'awsvpc',
      Cpu: '256',
      Memory: '512',
      RequiresCompatibilities: ['FARGATE'],
      ExecutionRoleArn: { 'Fn::GetAtt': ['StpEcsExecutionRole', 'Arn'] },
      TaskRoleArn: { 'Fn::GetAtt': ['WebRole', 'Arn'] }
    });
    expect(at(resources, 'WebTaskDefinition', 'Properties', 'ContainerDefinitions', 0)).toMatchObject({
      Name: 'service-container',
      PortMappings: [{ HostPort: 3000, ContainerPort: 3000, Protocol: 'tcp', Name: 'port-3000' }]
    });
    expect(at(resources, 'WebTaskDefinition', 'Properties', 'ContainerDefinitions', 0, 'Environment')).toContainEqual({
      Name: 'APP_MODE',
      Value: 'baseline'
    });
    expect(at(resources, 'WebService', 'Properties')).toMatchObject({
      LaunchType: 'FARGATE',
      Cluster: { Ref: 'WebCluster' },
      TaskDefinition: { Ref: 'WebTaskDefinition' },
      NetworkConfiguration: {
        AwsvpcConfiguration: {
          AssignPublicIp: 'ENABLED',
          SecurityGroups: [{ Ref: 'WebSecurityGroup' }]
        }
      }
    });
  });
});

describe('load balancer and CDN synthesis contract', () => {
  const literalValue = <Value>(value: CloudFormationValue<Value> | undefined, description: string): Value => {
    if (value === undefined) {
      throw new Error(`Expected a literal ${description}, but it is missing.`);
    }
    if (isIntrinsic(value)) {
      throw new Error(`Expected a literal ${description}, received a CloudFormation intrinsic.`);
    }
    return value as Value;
  };

  const resourcesOfType = <Type extends KnownCloudFormationResourceType>(type: Type) =>
    Object.values(synthesizedTemplate.Resources).filter(
      (resource): resource is KnownCloudFormationResource<Type> => resource.Type === type
    );

  test('supplies the defaulted listener pair for a load balancer that authored none', () => {
    const listenerPorts = resourcesOfType('AWS::ElasticLoadBalancingV2::Listener')
      .map((listener) => literalValue(listener.Properties.Port, 'listener port'))
      .sort((left, right) => left - right);

    expect(listenerPorts).toEqual([80, 443]);
  });

  test('redirects the plain HTTP listener and terminates TLS on the HTTPS one', () => {
    const byPort = new Map(
      resourcesOfType('AWS::ElasticLoadBalancingV2::Listener').map((listener) => [
        literalValue(listener.Properties.Port, 'listener port'),
        listener.Properties
      ])
    );

    expect(defined(byPort.get(80), 'the listener on port 80').Protocol).toBe('HTTP');
    expect(defined(byPort.get(80), 'the listener on port 80').DefaultActions[0]).toMatchObject({
      Type: 'redirect',
      RedirectConfig: { Protocol: 'HTTPS', Port: '443', StatusCode: 'HTTP_301' }
    });
    expect(defined(byPort.get(443), 'the listener on port 443').Protocol).toBe('HTTPS');
  });

  test('routes the integrated Lambda through a target group on the HTTPS listener', () => {
    const [rule] = resourcesOfType('AWS::ElasticLoadBalancingV2::ListenerRule');

    expect(at(rule, 'Properties', 'Priority')).toBe(1);
    expect(at(rule, 'Properties', 'Conditions')).toContainEqual({
      Field: 'path-pattern',
      PathPatternConfig: { Values: ['/*'] }
    });
    expect(at(rule, 'Properties', 'Actions', 0, 'Type')).toBe('forward');
    expect(resourcesOfType('AWS::ElasticLoadBalancingV2::TargetGroup')[0].Properties.TargetType).toBe('lambda');
  });

  test('attaches a CloudFront distribution whose default origin is the load balancer', () => {
    const distributions = resourcesOfType('AWS::CloudFront::Distribution');
    const [distribution] = distributions;
    const distributionConfig = literalValue(
      distribution.Properties.DistributionConfig,
      'CloudFront distribution configuration'
    );
    const origins = defined(distributionConfig.Origins, 'the distribution origins');

    // One enabled CDN on one load balancer synthesizes exactly one distribution: the guard the resolvers branch on
    // decides both whether any distribution is built and how many, so the count is part of what it contracts for.
    expect(distributions).toHaveLength(1);
    expect(distributionConfig.Enabled).toBe(true);
    expect(origins).toHaveLength(2);
    expect(origins[0].Id).toBe('edge0');
    expect(origins[0].DomainName).toBe('edge.internal.example.com');
    expect(origins[0].OriginPath).toBe('/service');
    expect(origins[0].OriginCustomHeaders).toContainEqual({
      HeaderName: 'X-Stp-Origin-Request-Origin-Type',
      HeaderValue: 'application-load-balancer'
    });
    expect(origins[0].CustomOriginConfig).toMatchObject({ OriginProtocolPolicy: 'https-only', HTTPSPort: 443 });
  });

  test('routes an omitted-target CDN rewrite back to the load balancer origin', () => {
    const [distribution] = resourcesOfType('AWS::CloudFront::Distribution');
    const distributionConfig = literalValue(
      distribution.Properties.DistributionConfig,
      'CloudFront distribution configuration'
    );
    const origins = defined(distributionConfig.Origins, 'the distribution origins');
    const cacheBehaviors = defined(distributionConfig.CacheBehaviors, 'the distribution cache behaviors');

    expect(origins[1]).toMatchObject({
      Id: 'edge1',
      DomainName: 'edge.internal.example.com',
      OriginPath: '/service',
      CustomOriginConfig: { OriginProtocolPolicy: 'https-only', HTTPSPort: 443 }
    });
    expect(cacheBehaviors[0]).toMatchObject({
      PathPattern: '/same-origin/*',
      TargetOriginId: 'edge1'
    });
  });
});

describe('enabled-CDN predicate', () => {
  // `hasEnabledCdn` is the branch the resolvers above already took. The dense fixture covers an enabled CDN and
  // resources without a CDN block; only the switched-off block has no synthesized counterpart.

  const bucketWith = (cdn?: StpBucket['cdn']): StpBucket => ({
    name: 'assets',
    type: 'bucket',
    nameChain: ['assets'],
    configParentResourceType: 'bucket',
    ...(cdn ? { cdn } : {})
  });

  test('rejects a CDN block that is present but switched off', () => {
    // A disabled block is authored, so absence alone is not the question the resolvers ask.
    expect(hasEnabledCdn(bucketWith({ enabled: false }))).toBe(false);
  });
});

test('the public codeSwap opt-in adds the protected runtime while ordinary synthesis stays unchanged', async () => {
  const { codeSwapIntegration } = await import('../../src/domain/code-swap/integration');
  const { installCodeSwap } = await import('../../src/domain/code-swap/install');
  const { templateManager } = await import('../../src/domain/template-manager');
  let previousTable: CloudFormationTemplate['Resources'][string] | undefined;
  const fixture = (codeSwap?: boolean, architecture?: 'arm64', desiredCount?: number, extraService = false) =>
    synthesizeFixture({
      compiledConfig: defineConfig(() => ({
        resources: {
          ...(extraService
            ? {
                billing: new WebService({
                  packaging: new JsBundleImagePackaging({ entryfilePath: './src/web.ts' }),
                  resources: { cpu: 0.25, memory: 1024 }
                })
              }
            : {}),
          orders: new WebService({
            ...(codeSwap === undefined ? {} : { codeSwap }),
            packaging: new JsBundleImagePackaging({ entryfilePath: './src/web.ts' }),
            resources: { cpu: 0.25, memory: 1024, ...(architecture && { architecture }) },
            scaling: { minInstances: 1, maxInstances: 2 }
          })
        }
      }))({
        projectName: 'characterization',
        stage: 'baseline',
        region: 'eu-west-1',
        cliArgs: {},
        command: 'synth',
        awsProfile: '',
        user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
      }),
      beforeFinalize: () => {
        if (extraService && previousTable) templateManager.oldTemplate.Resources.StacktapeCodeSwapTable = previousTable;
        if (desiredCount !== undefined) {
          const service = templateManager.template.Resources[cfLogicalNames.ecsService('orders', false)];
          service.Properties = { ...service.Properties, DesiredCount: desiredCount };
        }
      },
      workingDir: join(import.meta.dir, 'fixtures', 'dense-application')
    });
  const previous = { ...codeSwapIntegration };
  try {
    codeSwapIntegration.template = async () => {};
    const baseline = structuredClone(await fixture());
    installCodeSwap();
    codeSwapIntegration.imageHasSupervisor = new Map();
    expect(await fixture()).toEqual(baseline);
    expect(await fixture(false)).toEqual(baseline);
    const enabled = await fixture(true);
    expect(enabled.Resources.StacktapeCodeSwapTable).toMatchObject({
      Type: 'AWS::DynamoDB::Table',
      Metadata: { CodeSwapServices: ['orders'] }
    });
    const definition = JSON.stringify(enabled.Resources[cfLogicalNames.ecsTaskDefinition('orders')]);
    expect(definition).toContain('/stacktape-supervisor');
    expect(definition).toContain('"StopTimeout":60');
    const role = JSON.stringify(enabled.Resources[cfLogicalNames.ecsTaskRole('orders')]);
    expect(role).toContain('code-swap-table-protection');
    expect(role).toContain('code-swap-runtime');
    await expect(fixture(true, undefined, 6)).rejects.toThrow('final template cannot run');
    previousTable = enabled.Resources.StacktapeCodeSwapTable;
    const optingOut = await fixture(true, undefined, undefined, true);
    expect(optingOut.Resources.StacktapeCodeSwapTable).toBeDefined();
    for (const name of ['orders', 'billing']) {
      expect(JSON.stringify(optingOut.Resources[cfLogicalNames.ecsTaskRole(name)])).toContain(
        'code-swap-table-protection'
      );
    }
    const unsupported = await fixture(true, 'arm64');
    expect(unsupported.Resources.StacktapeCodeSwapTable).toBeUndefined();
    expect(JSON.stringify(unsupported.Resources[cfLogicalNames.ecsTaskDefinition('orders')])).not.toContain(
      '/stacktape-supervisor'
    );
  } finally {
    Object.assign(codeSwapIntegration, previous);
  }
});

const region = 'eu-west-1' as const;
const accountId = '111111111111';

/**
 * IAM's answers for the Allow statements of an agent role in a template synthesized for stack `shop-dev`: what
 * CloudFormation substitutes for this test's account and region, where a logical ID becomes the resource's name.
 */
/** A policy statement's condition block: operator, then condition key, then the value it compares with. */
const conditionOf = (condition: unknown) =>
  condition === undefined
    ? undefined
    : Object.fromEntries(Object.entries(recordAt(condition)).map(([operator, keys]) => [operator, recordAt(keys)]));

const agentRoleAccess = (template: CloudFormationTemplate, roleLogicalId: string) => {
  const resources = template.Resources;
  const statements = roleStatementsOf(resources[roleLogicalId]).map((statement) => ({
    Effect: at(statement, 'Effect'),
    Action: listAt(statement, 'Action').map((action) => textAt(action)),
    Resource: at(statement, 'Resource'),
    Condition: conditionOf(at(statement, 'Condition'))
  }));
  const allows = statements.filter(({ Effect }) => Effect === 'Allow');
  const physicalName = (logicalName: string) => {
    const properties = resources[logicalName]?.Properties ?? {};
    const name = ['DBInstanceIdentifier', 'DBClusterIdentifier', 'ReplicationGroupId', 'DomainName', 'Name']
      .map((key) => at(properties, key))
      .find((value) => value !== undefined && value !== null);
    return name === undefined ? `${logicalName}-id` : textAt(name);
  };
  const resolve = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (at(value, 'Ref') === 'AWS::Region') return region;
    return textAt(value, 'Fn::Sub').replaceAll(/\$\{([^}]+)\}/g, (_, name: string) =>
      name === 'AWS::Region'
        ? region
        : name === 'AWS::AccountId'
          ? accountId
          : name === 'AWS::StackId'
            ? `arn:aws:cloudformation:${region}:${accountId}:stack/shop-dev/abc`
            : physicalName(name)
    );
  };
  const matches = (pattern: string, value: string) =>
    new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(value);
  /** IAM's answer for one request, with the stack-name tag the resource carries and the region the call goes to. */
  const isAllowed = (
    action: string,
    arn: string,
    { tag, requestRegion, cluster }: { tag: string; requestRegion: string; cluster?: string }
  ) =>
    allows.some(({ Action, Resource, Condition }) => {
      if (!Action.some((pattern) => matches(pattern, action))) return false;
      if (![Resource].flat().some((pattern) => matches(resolve(pattern), arn))) return false;
      const clusters = Condition?.ArnEquals?.['ecs:cluster'];
      if (clusters && !(cluster && [clusters].flat().map(resolve).includes(cluster))) return false;
      return Object.entries(Condition?.StringEquals ?? {}).every(([key, expected]) =>
        key === 'aws:RequestedRegion'
          ? resolve(expected) === requestRegion
          : key === `aws:ResourceTag/${tagNames.stackName()}`
            ? expected === tag
            : false
      );
    });
  /** Every statement names this region, or is limited to it; S3 bucket names have no region. */
  const expectEveryStatementInRegion = () => {
    for (const { Resource, Condition } of allows) {
      for (const pattern of [Resource].flat().map(resolve)) {
        if (pattern === '*' && Condition?.ArnEquals) {
          for (const cluster of [Condition.ArnEquals['ecs:cluster']].flat().map(resolve)) {
            expect(cluster.split(':')[3]).toBe(region);
          }
        } else if (pattern === '*') {
          expect(Condition?.StringEquals?.['aws:RequestedRegion']).toEqual({ Ref: 'AWS::Region' });
        } else if (!pattern.startsWith('arn:aws:s3:')) expect(pattern.split(':')[3]).toBe(region);
      }
    }
  };
  /** The allowed actions IAM does not count as reads. */
  const nonReadActions = () =>
    allows
      .flatMap(({ Action }) => Action)
      .filter(
        (action) => !/^[a-z0-9-]+:(Admin)?(Get|Describe|List|Query|Scan|BatchGet|Filter|StartQuery|GET)/.test(action)
      );
  const firstOfType = (type: string) =>
    defined(
      Object.keys(resources).find((name) => resources[name]?.Type === type),
      `a ${type} resource`
    );
  return { isAllowed, allows, resolve, physicalName, firstOfType, expectEveryStatementInRegion, nonReadActions };
};

const own = { tag: 'shop-dev', requestRegion: region };
const otherStage = { tag: 'shop-dev-production', requestRegion: region };
const lambdaArn = (name: string, inRegion: string = region) =>
  `arn:aws:lambda:${inRegion}:${accountId}:function:${name}`;
const tableArn = (name: string, inRegion: string = region) => `arn:aws:dynamodb:${inRegion}:${accountId}:table/${name}`;
const shopDev = { stackName: 'shop-dev', projectName: 'shop', stage: 'dev', region, accountId };

// r2af finding 2 and its follow-up: the dev and debug agent roles of `shop-dev` granted Lambda, DynamoDB and other
// actions on `shop-dev-*` in every region, which also names the resources of a stage `dev-production`. The debug role
// also read Secrets Manager values, SSM parameters, every database and cache of the account and the spans of every
// project.
test('the debug agent role reads only its own stack, in its own region', async () => {
  const template = await synthesizeDenseFixture({
    synthesisContext: shopDev,
    includeSyntheticTest: true,
    includeOpenSearch: true
  });
  const resources = template.Resources;
  const { isAllowed, physicalName, firstOfType, expectEveryStatementInRegion, nonReadActions } = agentRoleAccess(
    template,
    'StpDebugAgentRole'
  );

  expect(isAllowed('lambda:GetFunctionConfiguration', lambdaArn('shop-dev-api'), own)).toBe(true);
  expect(isAllowed('lambda:GetFunctionConfiguration', lambdaArn('shop-dev-production-api'), otherStage)).toBe(false);
  expect(isAllowed('dynamodb:Query', tableArn('shop-dev-records'), own)).toBe(true);
  expect(isAllowed('dynamodb:Query', tableArn('shop-dev-production-orders'), otherStage)).toBe(false);
  // The same stack name in another region is another stack.
  expect(
    isAllowed('dynamodb:Scan', tableArn('shop-dev-records', 'eu-west-3'), {
      tag: 'shop-dev',
      requestRegion: 'eu-west-3'
    })
  ).toBe(false);
  expect(isAllowed('cloudwatch:GetMetricData', '*', { tag: '', requestRegion: 'eu-west-3' })).toBe(false);
  expect(
    isAllowed(
      'cloudformation:GetTemplate',
      `arn:aws:cloudformation:${region}:${accountId}:stack/shop-dev-production/x`,
      otherStage
    )
  ).toBe(false);
  expect(
    isAllowed('logs:FilterLogEvents', `arn:aws:logs:${region}:${accountId}:log-group:/aws/lambda/shop-dev-api`, own)
  ).toBe(true);
  expect(
    isAllowed(
      'logs:FilterLogEvents',
      `arn:aws:logs:${region}:${accountId}:log-group:/aws/lambda/shop-dev-production-api`,
      otherStage
    )
  ).toBe(false);
  // X-Ray writes every project's spans to one log group, which carries no stack tag.
  expect(
    isAllowed('logs:FilterLogEvents', `arn:aws:logs:${region}:${accountId}:log-group:aws/spans`, {
      tag: '',
      requestRegion: region
    })
  ).toBe(false);

  // ECS lists services and tasks by cluster; a task definition read has no resource, only the region.
  const clusterArn = `arn:aws:ecs:${region}:${accountId}:cluster/${textAt(resources, firstOfType('AWS::ECS::Cluster'), 'Properties', 'ClusterName')}`;
  expect(isAllowed('ecs:ListServices', '*', { ...own, cluster: clusterArn })).toBe(true);
  expect(
    isAllowed('ecs:ListServices', '*', {
      ...otherStage,
      cluster: clusterArn.replace('shop-dev', 'shop-dev-production')
    })
  ).toBe(false);
  expect(isAllowed('ecs:DescribeTaskDefinition', '*', { tag: '', requestRegion: region })).toBe(true);
  expect(isAllowed('ecs:DescribeTaskDefinition', '*', { tag: '', requestRegion: 'eu-west-3' })).toBe(false);
  expect(isAllowed('ecs:DescribeServices', `arn:aws:ecs:${region}:${accountId}:service/x/y`, otherStage)).toBe(false);

  // Databases, caches, search domains, canaries and APIs by their identifiers in the template; another stage's are not
  // among them.
  const databaseArn = `arn:aws:rds:${region}:${accountId}:db:${physicalName(firstOfType('AWS::RDS::DBInstance'))}`;
  expect(isAllowed('rds:DescribeDBInstances', databaseArn, own)).toBe(true);
  expect(isAllowed('rds:DescribeDBInstances', databaseArn.replace('shop-dev', 'shop-dev-production'), otherStage)).toBe(
    false
  );
  expect(isAllowed('rds:DescribeDBSnapshots', '*', own)).toBe(false);
  const api = firstOfType('AWS::ApiGatewayV2::Api');
  expect(isAllowed('apigateway:GET', `arn:aws:apigateway:${region}::/apis/${physicalName(api)}/routes`, own)).toBe(
    true
  );
  expect(isAllowed('apigateway:GET', `arn:aws:apigateway:${region}::/apis/another-api/routes`, own)).toBe(false);
  const canary = physicalName(firstOfType('AWS::Synthetics::Canary'));
  expect(canary).toStartWith('shop-dev-');
  const canaryArn = `arn:aws:synthetics:${region}:${accountId}:canary:${canary}`;
  expect(isAllowed('synthetics:GetCanaryRuns', canaryArn, own)).toBe(true);
  expect(isAllowed('synthetics:GetCanaryRuns', canaryArn.replace('shop-dev', 'shop-dev-production'), own)).toBe(false);
  const canaryLogGroup = `arn:aws:logs:${region}:${accountId}:log-group:/aws/lambda/cwsyn-${canary}-0a1b2c3d`;
  expect(isAllowed('logs:FilterLogEvents', canaryLogGroup, { tag: '', requestRegion: region })).toBe(true);

  // `query opensearch` reads and searches with GET; the role allows no other method. A POST path pattern would not
  // hold: `POST /orders/_doc/_search` indexes a document named `_search`.
  const domainArn = `arn:aws:es:${region}:${accountId}:domain/${physicalName(firstOfType('AWS::OpenSearchService::Domain'))}`;
  expect(isAllowed('es:ESHttpGet', `${domainArn}/_cat/indices`, own)).toBe(true);
  expect(isAllowed('es:ESHttpGet', `${domainArn}/orders/_search`, own)).toBe(true);
  for (const method of ['Post', 'Put', 'Delete', 'Patch']) {
    for (const path of ['orders/_search', 'orders/_doc/_search', 'orders/_doc', '_bulk', 'orders']) {
      expect(isAllowed(`es:ESHttp${method}`, `${domainArn}/${path}`, own)).toBe(false);
    }
  }
  expect(isAllowed('es:ESHttpGet', `${domainArn.replace('shop-dev', 'shop-dev-production')}/_cat/indices`, own)).toBe(
    false
  );

  // Secret metadata of this stack only, and no secret values, parameters or writes.
  const secretArn = `arn:aws:secretsmanager:${region}:${accountId}:secret:shop-dev-api-key-AbCdEf`;
  expect(isAllowed('secretsmanager:DescribeSecret', secretArn, own)).toBe(true);
  expect(isAllowed('secretsmanager:ListSecretVersionIds', secretArn, own)).toBe(true);
  expect(isAllowed('secretsmanager:DescribeSecret', secretArn, otherStage)).toBe(false);
  expect(isAllowed('secretsmanager:GetSecretValue', secretArn, own)).toBe(false);
  expect(isAllowed('ssm:GetParameter', `arn:aws:ssm:${region}:${accountId}:parameter/stp/x/shop-dev/y`, own)).toBe(
    false
  );
  expect(nonReadActions()).toEqual(['es:ESHttpGet', 'es:ESHttpHead']);
  expectEveryStatementInRegion();

  // Only `stacktape dev` uses the dev agent role, so a deployed stage has none.
  expect(resources.StpDevAgentRole).toBeUndefined();
  expect(template.Outputs?.DevAgentRoleArn).toBeUndefined();
});

test('the dev agent role reads only its own stack, in its own region', async () => {
  const template = await synthesizeDenseFixture({
    synthesisContext: shopDev,
    command: 'dev',
    remoteResources: ['records', 'database']
  });
  const resources = template.Resources;
  const { isAllowed, physicalName, firstOfType, expectEveryStatementInRegion, nonReadActions } = agentRoleAccess(
    template,
    'StpDevAgentRole'
  );

  expect(isAllowed('lambda:GetFunctionConfiguration', lambdaArn('shop-dev-api'), own)).toBe(true);
  expect(isAllowed('lambda:GetFunctionConfiguration', lambdaArn('shop-dev-production-api'), otherStage)).toBe(false);
  expect(isAllowed('dynamodb:Query', tableArn('shop-dev-records'), own)).toBe(true);
  expect(isAllowed('dynamodb:Query', tableArn('shop-dev-production-orders'), otherStage)).toBe(false);
  expect(
    isAllowed('dynamodb:Scan', tableArn('shop-dev-records', 'eu-west-3'), {
      tag: 'shop-dev',
      requestRegion: 'eu-west-3'
    })
  ).toBe(false);
  const databaseArn = `arn:aws:rds:${region}:${accountId}:db:${physicalName(firstOfType('AWS::RDS::DBInstance'))}`;
  expect(isAllowed('rds:DescribeDBInstances', databaseArn, own)).toBe(true);
  expect(isAllowed('rds:DescribeDBInstances', databaseArn.replace('shop-dev', 'shop-dev-production'), otherStage)).toBe(
    false
  );
  // r2an: a stream's first event vanished, and the agent could read neither the mapping's state nor the custom bus's
  // rules. It reads its own mappings and rules; listing mappings has no stack scope in IAM, so it stays denied.
  const mappingArn = (uuid: string) => `arn:aws:lambda:${region}:${accountId}:event-source-mapping:${uuid}`;
  expect(isAllowed('lambda:GetEventSourceMapping', mappingArn('0de2cd96'), own)).toBe(true);
  expect(isAllowed('lambda:GetEventSourceMapping', mappingArn('ba3b41e9'), otherStage)).toBe(false);
  expect(isAllowed('lambda:ListEventSourceMappings', '*', own)).toBe(false);
  const bus = physicalName(firstOfType('AWS::Events::EventBus'));
  expect(bus).toStartWith('shop-dev-');
  const rulesOf = (busName: string) => `arn:aws:events:${region}:${accountId}:rule/${busName}/*`;
  expect(isAllowed('events:ListRules', rulesOf(bus), { tag: '', requestRegion: region })).toBe(true);
  expect(
    isAllowed('events:ListRules', rulesOf(bus.replace('shop-dev', 'shop-dev-production')), {
      tag: '',
      requestRegion: region
    })
  ).toBe(false);
  expect(isAllowed('events:ListRules', rulesOf('default'), { tag: '', requestRegion: region })).toBe(false);
  const ruleArn = `arn:aws:events:${region}:${accountId}:rule/${bus}/shop-dev-ApiEvent0Rule-AbC`;
  expect(isAllowed('events:DescribeRule', ruleArn, own)).toBe(true);
  expect(isAllowed('events:ListTargetsByRule', ruleArn, own)).toBe(true);
  expect(isAllowed('events:DescribeRule', ruleArn.replaceAll('shop-dev', 'shop-dev-production'), otherStage)).toBe(
    false
  );
  // Reads only: the agent's executor sends nothing else, and the role grants nothing else.
  expect(nonReadActions()).toEqual([]);
  expectEveryStatementInRegion();

  // A failed start is read through the debug role, so a dev stack keeps it.
  expect(resources.StpDebugAgentRole).toBeDefined();
  expect(template.Outputs?.DevAgentRoleArn).toBeDefined();
});

describe('a feature that acts inside the stack', () => {
  // The example feature stands in for sleep and spend protection.
  const EXAMPLE_FEATURE_ENV = 'STP_INTERNAL_EXAMPLE_FEATURE';

  test('without one, the dense application has nothing of them', () => {
    const traces = Object.keys(synthesizedTemplate.Resources).filter((logicalId) =>
      /^Stp(Example|StageCheck|StagePower|SpendStop)/.test(logicalId)
    );
    expect(traces).toEqual([]);
    expect(JSON.stringify(synthesizedTemplate)).not.toContain('STP_STAGE_SETTINGS_REVISION');
    expect(JSON.stringify(synthesizedTemplate)).not.toContain('stageSettingsRevision');
    expect(configManager.stacktapeFeatures).toEqual([]);
    expect(configManager.stageSettings).toBeUndefined();
  });

  test('with one, every resource the stack had stays byte for byte the same', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    let withFeature: CloudFormationTemplate;
    try {
      withFeature = await synthesizeDenseFixture();
    } finally {
      delete process.env[EXAMPLE_FEATURE_ENV];
    }
    const added = Object.keys(withFeature.Resources).filter((logicalId) => !synthesizedTemplate.Resources[logicalId]);
    expect(added.toSorted()).toEqual([
      'StpExampleFunction',
      'StpExampleLogGroup',
      'StpExampleRole',
      'StpExampleStpAlias',
      'StpExampleVersionCustomResource',
      'StpStageCheckEventInvokeConfig',
      'StpStageCheckFunction',
      'StpStageCheckLogGroup',
      'StpStageCheckPermission',
      'StpStageCheckRole',
      'StpStageCheckRule'
    ]);
    for (const [logicalId, resource] of Object.entries(synthesizedTemplate.Resources)) {
      expect(JSON.stringify(withFeature.Resources[logicalId]), logicalId).toBe(JSON.stringify(resource));
    }
    // Besides the resources, only the stack info output changes: it lists the workflow and the settings revision.
    const { [outputNames.stackInfoMap()]: _withFeatureInfo, ...otherOutputsWithFeature } = defined(
      withFeature.Outputs,
      'the template outputs'
    );
    const { [outputNames.stackInfoMap()]: _info, ...otherOutputs } = defined(
      synthesizedTemplate.Outputs,
      'the template outputs'
    );
    expect(JSON.stringify(otherOutputsWithFeature)).toBe(JSON.stringify(otherOutputs));
    expect(JSON.stringify({ ...withFeature, Resources: undefined, Outputs: undefined })).toBe(
      JSON.stringify({ ...synthesizedTemplate, Resources: undefined, Outputs: undefined })
    );
  });
});
