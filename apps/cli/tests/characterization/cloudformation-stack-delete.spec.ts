import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import type { ReplicationGroup } from '@aws-sdk/client-elasticache';
import type { TableDescription } from '@aws-sdk/client-dynamodb';
import type { DomainStatus } from '@aws-sdk/client-opensearch';
import type { DBCluster, DBInstance } from '@aws-sdk/client-rds';
import type { EnrichedStackResourceInfo, StackDetails } from '../../src/domain/cloudformation-stack-manager/types';
import { stackManager } from '../../src/domain/cloudformation-stack-manager';
import { applicationManager } from '../../src/app/application-manager';
import { globalStateManager } from '../../src/app/global-state-manager';
import { operationProgress } from '../../src/app/operation-manager';
import { configManager } from '../../src/domain/config-manager';
import { deployedStackOverviewManager } from '../../src/domain/deployed-stack-overview-manager';
import { templateManager } from '../../src/domain/template-manager';
import { getInitialCfTemplate } from '../../src/domain/template-manager/utils';
import { awsSdkManager } from '../../src/utils/aws-sdk-manager';
import { tuiManager } from '../../src/app/tui-manager';
import { planEarlyDeletes } from '../../src/domain/cloudformation-stack-manager/early-deletes';
import { planBackgroundDeleteChecks } from '../../src/domain/cloudformation-stack-manager/background-delete';
import { findDeletionProtectedResources } from '../../src/domain/cloudformation-stack-manager/deletion-protection';
import { executeDeleteOperation } from '../../src/commands/delete';
import { AwsEdgeFunctions } from '../../src/aws/edge-functions';
import { IAMClient } from '@aws-sdk/client-iam';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { withCredentiallessSynthesisBoundary } from './synthesis-fixture';
import * as time from '../../src/utils/time';

/**
 * `delete` starts slow AWS-side work before CloudFormation's DeleteStack: it scales ECS services to 0 and disables
 * CloudFront distributions while the buckets are being emptied, and it does not hold DeleteStack until the tasks have
 * drained. A delete that never reaches CloudFormation enables the distributions again. Once CloudFormation has started
 * deleting the stack's resources, databases, caches and search domains that CloudFormation would delete without a
 * snapshot, and load balancers, are deleted at once instead of after the workloads that reference them. A delete that
 * CloudFormation cancels (another stack imports an output) deletes nothing.
 */

const stackName = 'delete-test';
const serviceArn = 'arn:aws:ecs:eu-west-1:123456789012:service/delete-test-cluster/web';
const distributionId = 'E2DISTRIBUTION';

/** The stack's lock as a delete uses it. `confirm` throws to say that another operation took it over. */
const stackLock =
  ({ calls = [], confirm = () => {} }: { calls?: string[]; confirm?: () => void } = {}) =>
  async () => ({
    confirm: async () => {
      calls.push('lock:confirm');
      confirm();
    },
    confirmIfStale: async () => {},
    isHeld: () => true,
    remove: async () => {
      calls.push('lock:remove');
    }
  });

/** A stack resource as the tests build it: always with its logical ID. */
type FixtureResource = EnrichedStackResourceInfo & { LogicalResourceId: string };

const resource = (
  ResourceType: string,
  PhysicalResourceId: string,
  LogicalResourceId = ResourceType.replaceAll(':', '')
) =>
  ({
    ResourceType,
    PhysicalResourceId,
    LogicalResourceId
  }) as FixtureResource;

const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

type MonitorOptions = NonNullable<Parameters<typeof stackManager.monitorStack>[3]>;
/** Replaces the fixture's CloudFormation monitoring for one test. */
const monitorThat = (behavior: (options: MonitorOptions) => unknown) =>
  (stackManager.monitorStack as unknown as ReturnType<typeof spyOn>).mockImplementation(async (...args: unknown[]) =>
    behavior((args[3] ?? {}) as MonitorOptions)
  );

const withDeleteFixture = async (
  resources: FixtureResource[],
  run: (fixture: {
    calls: string[];
    warnings: string[];
    runCleanUpHooks: (outcome?: { success: boolean; interrupted?: boolean }) => Promise<void>;
  }) => Promise<void>,
  {
    deletionPolicies = {},
    properties = {},
    liveInstances = {},
    liveClusters = {},
    liveReplicationGroups = {},
    liveDomains = {},
    liveLoadBalancers = {},
    liveTables = {},
    priorEvents = [],
    currentTemplate,
    currentResources,
    stackRoleArn
  }: {
    deletionPolicies?: Record<string, string>;
    properties?: Record<string, Record<string, unknown>>;
    liveInstances?: Record<string, Partial<DBInstance>>;
    liveClusters?: Record<string, Partial<DBCluster>>;
    liveReplicationGroups?: Record<string, Partial<ReplicationGroup>>;
    liveDomains?: Record<string, Partial<DomainStatus>>;
    liveLoadBalancers?: Record<string, { deletionProtection: boolean }>;
    liveTables?: Record<string, Partial<TableDescription>>;
    /** The stack's events before DeleteStack; an Error when they cannot be read. */
    priorEvents?: { Timestamp: Date }[] | Error;
    /** The template CloudFormation reports once the delete has started, when it differs from the one loaded first. */
    currentTemplate?: unknown;
    /** The resources CloudFormation lists once the delete has started, when they differ from the ones loaded first. */
    currentResources?: EnrichedStackResourceInfo[];
    stackRoleArn?: string;
  } = {}
) => {
  await withCredentiallessSynthesisBoundary(async () => {
    operationProgress.setSilentMode(true);
    globalStateManager.rawCommands = ['delete'];
    globalStateManager.rawArgs = { region: 'eu-west-1' };
    const calls: string[] = [];
    const warnings: string[] = [];
    const hooks: ((args: { success: boolean; interrupted?: boolean }) => Promise<unknown>)[] = [];
    const spies: { mockRestore: () => void }[] = [
      spyOn(applicationManager, 'registerCleanUpHook').mockImplementation((hook) => {
        hooks.push(hook as (typeof hooks)[number]);
      }),
      spyOn(awsSdkManager.ecs, 'startRollingUpdate').mockImplementation(async ({ service, desiredCount }) => {
        calls.push(`ecs:scale ${service} ${desiredCount}`);
        return { deploymentId: undefined };
      }),
      spyOn(awsSdkManager.ecs, 'getService').mockImplementation(async () => {
        calls.push('ecs:describe');
        return { runningCount: 1 } as Awaited<ReturnType<typeof awsSdkManager.ecs.getService>>;
      }),
      spyOn(awsSdkManager.cloudFront, 'setDistributionEnabled').mockImplementation(
        async ({ distributionId: id, enabled }) => {
          calls.push(`cloudfront:${enabled ? 'enable' : 'disable'} ${id}`);
          return true;
        }
      ),
      spyOn(awsSdkManager.cloudFormation, 'getNewestEventTime').mockImplementation(async () => {
        if (priorEvents instanceof Error) throw priorEvents;
        return priorEvents
          .map(({ Timestamp }) => Timestamp)
          .sort((first, second) => second.getTime() - first.getTime())[0];
      }),
      spyOn(awsSdkManager.lambda, 'functionUrlExists').mockResolvedValue(true),
      spyOn(awsSdkManager.lambda, 'deleteFunctionUrl').mockImplementation(async ({ functionName, qualifier }) => {
        calls.push(`lambda:delete-url ${functionName}${qualifier ? ` (${qualifier})` : ''}`);
      }),
      spyOn(awsSdkManager.cloudFormation, 'delete').mockImplementation(async (name, { express }) => {
        calls.push(`cloudformation:delete ${name}${express ? ' (express mode)' : ''}`);
        return {} as never;
      }),
      // CloudFormation starts deleting resources right away unless a test says otherwise.
      spyOn(stackManager, 'monitorStack').mockImplementation(async (_action, _stackId, _onProgress, options) => {
        options?.onResourceDeletesStarted?.();
        calls.push('cloudformation:monitor');
        return {};
      }),
      spyOn(awsSdkManager.loadBalancers, 'getLoadBalancer').mockImplementation(
        async ({ loadBalancerArn }) =>
          liveLoadBalancers[loadBalancerArn] as Awaited<ReturnType<typeof awsSdkManager.loadBalancers.getLoadBalancer>>
      ),
      spyOn(awsSdkManager.loadBalancers, 'deleteLoadBalancer').mockImplementation(async ({ loadBalancerArn }) => {
        calls.push(`elb:delete ${loadBalancerArn}`);
      }),
      spyOn(awsSdkManager.rds, 'getInstance').mockImplementation(
        async ({ identifier }) => liveInstances[identifier] as DBInstance
      ),
      spyOn(awsSdkManager.rds, 'getCluster').mockImplementation(
        async ({ identifier }) => liveClusters[identifier] as DBCluster
      ),
      spyOn(awsSdkManager.rds, 'deleteInstance').mockImplementation(async (input) => {
        calls.push(`rds:delete ${JSON.stringify(input)}`);
        return {};
      }),
      spyOn(awsSdkManager.elastiCache, 'getReplicationGroup').mockImplementation(
        async ({ replicationGroupId }) => liveReplicationGroups[replicationGroupId] as ReplicationGroup
      ),
      spyOn(awsSdkManager.elastiCache, 'deleteReplicationGroup').mockImplementation(async ({ replicationGroupId }) => {
        calls.push(`elasticache:delete ${replicationGroupId}`);
        return {};
      }),
      spyOn(awsSdkManager.openSearch, 'getDomain').mockImplementation(
        async ({ domainName }) => liveDomains[domainName] as DomainStatus
      ),
      spyOn(awsSdkManager.openSearch, 'deleteDomain').mockImplementation(async ({ domainName }) => {
        calls.push(`opensearch:delete ${domainName}`);
        return {} as DomainStatus;
      }),
      spyOn(awsSdkManager.dynamoDb, 'getTable').mockImplementation(
        async ({ tableName }) => liveTables[tableName] as TableDescription
      ),
      spyOn(awsSdkManager.dynamoDb, 'deleteTable').mockImplementation(async ({ tableName }) => {
        calls.push(`dynamodb:delete ${tableName}`);
      }),
      spyOn(tuiManager, 'warn').mockImplementation((message: string) => {
        warnings.push(message);
      }),
      spyOn(tuiManager, 'info').mockImplementation(() => {}),
      // AWS's clock, read before DeleteStack.
      spyOn(time, 'getAwsSynchronizedTime').mockResolvedValue(new Date('2026-10-29T12:00:00Z'))
    ];
    // A delete without a CloudFormation role in the config or the stack metadata.
    Object.defineProperty(configManager, 'deploymentConfig', { configurable: true, get: () => undefined });
    spies.push(spyOn(deployedStackOverviewManager, 'getStackMetadata').mockReturnValue(undefined));
    stackManager.existingStackResources = resources;
    // The deployed template: CloudFormation deletes each resource with the stack unless a DeletionPolicy says otherwise.
    templateManager.oldTemplate = {
      Resources: Object.fromEntries(
        resources.map(({ LogicalResourceId, ResourceType }) => [
          LogicalResourceId,
          {
            Type: ResourceType,
            ...(deletionPolicies[LogicalResourceId] ? { DeletionPolicy: deletionPolicies[LogicalResourceId] } : {}),
            ...(properties[LogicalResourceId] ? { Properties: properties[LogicalResourceId] } : {})
          }
        ])
      )
    } as typeof templateManager.oldTemplate;
    // What CloudFormation is deleting, read again once DeleteStack is accepted.
    spies.push(
      spyOn(awsSdkManager.cloudFormation, 'getTemplate').mockImplementation(
        async () => (currentTemplate ?? templateManager.oldTemplate) as never
      ),
      spyOn(awsSdkManager.cloudFormation, 'getResources').mockImplementation(
        async () =>
          (currentResources ?? resources).map(({ LogicalResourceId, ResourceType, PhysicalResourceId }) => ({
            LogicalResourceId,
            ResourceType,
            PhysicalResourceId,
            ResourceStatus: 'DELETE_IN_PROGRESS'
          })) as never
      )
    );
    spies.push(
      spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(
        async () => stackManager.deployedStackDetails
      )
    );
    stackManager.existingStackDetails = {
      StackName: stackName,
      StackId: stackName,
      StackStatus: 'UPDATE_COMPLETE',
      ...(stackRoleArn && { RoleARN: stackRoleArn }),
      CreationTime: new Date('2026-10-01'),
      stackOutput: {}
    } as StackDetails;
    try {
      await run({
        calls,
        warnings,
        runCleanUpHooks: async (outcome = { success: false }) => {
          for (const hook of hooks) await hook(outcome);
        }
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
      delete (configManager as { deploymentConfig?: unknown }).deploymentConfig;
      stackManager.existingStackResources = [];
      templateManager.oldTemplate = getInitialCfTemplate();
    }
  });
};

describe('stack delete', () => {
  afterEach(() => {
    stackManager.existingStackResources = [];
  });

  test('scales ECS down and disables CloudFront while the buckets are emptied, then deletes without a drain wait', async () => {
    await withDeleteFixture(
      [resource('AWS::ECS::Service', serviceArn), resource('AWS::CloudFront::Distribution', distributionId)],
      async ({ calls, runCleanUpHooks }) => {
        const emptying = deferred();
        const deleting = stackManager.deleteStack({ beforeDelete: () => emptying.promise });
        await settle();
        // Both started while emptying is still running, and CloudFormation has not been asked yet.
        expect(calls).toEqual(
          expect.arrayContaining([`ecs:scale ${serviceArn} 0`, `cloudfront:disable ${distributionId}`])
        );
        expect(calls.some((call) => call.startsWith('cloudformation:'))).toBe(false);

        emptying.resolve();
        await deleting;
        expect(calls.slice(-2)).toEqual([expect.stringMatching(/^cloudformation:delete /), 'cloudformation:monitor']);
        // DeleteStack does not wait for the tasks to drain: CloudFormation's service delete does that.
        expect(calls).not.toContain('ecs:describe');

        // The delete reached CloudFormation, so nothing is enabled again.
        await runCleanUpHooks();
        expect(calls.filter((call) => call.startsWith('cloudfront:enable'))).toEqual([]);
      }
    );
  });

  test('enables the distribution again when the delete never reaches CloudFormation', async () => {
    await withDeleteFixture(
      [resource('AWS::CloudFront::Distribution', distributionId)],
      async ({ calls, runCleanUpHooks }) => {
        const emptying = deferred();
        const deleting = stackManager.deleteStack({ beforeDelete: () => emptying.promise });
        await settle();
        emptying.reject(new Error('AccessDenied while emptying the bucket'));
        await expect(deleting).rejects.toThrow('AccessDenied while emptying the bucket');
        expect(calls.some((call) => call.startsWith('cloudformation:'))).toBe(false);

        await runCleanUpHooks();
        expect(calls).toContain(`cloudfront:enable ${distributionId}`);
      }
    );
  });

  test('a stack without services or distributions goes straight to CloudFormation', async () => {
    await withDeleteFixture([resource('AWS::S3::Bucket', 'delete-test-bucket')], async ({ calls }) => {
      let emptied = false;
      await stackManager.deleteStack({
        beforeDelete: async () => {
          emptied = true;
        }
      });
      expect(emptied).toBe(true);
      // Express mode: CloudFormation still waits for the slow deletes, but not for queues, topics, rules or listeners.
      expect(calls).toEqual([
        expect.stringMatching(/^cloudformation:delete .+ \(express mode\)$/),
        'cloudformation:monitor'
      ]);
    });
  });

  test('runs the step after the delete request once CloudFormation accepted it, and survives its failure', async () => {
    await withDeleteFixture([resource('AWS::S3::Bucket', 'delete-test-bucket')], async ({ calls }) => {
      let callsAtTheStep: string[] = [];
      await stackManager.deleteStack({
        onDeleteRequested: async () => {
          callsAtTheStep = [...calls];
          throw new Error('removing the lock failed');
        }
      });
      expect(callsAtTheStep).toEqual([expect.stringMatching(/^cloudformation:delete /)]);
      expect(calls.at(-1)).toBe('cloudformation:monitor');
    });
  });

  test('a failure right before the delete request stops the delete', async () => {
    await withDeleteFixture([resource('AWS::S3::Bucket', 'delete-test-bucket')], async ({ calls }) => {
      await expect(
        stackManager.deleteStack({
          beforeDeleteRequest: async () => {
            throw new Error('another operation took over');
          }
        })
      ).rejects.toThrow('another operation took over');
      expect(calls).toEqual([]);
    });
  });

  test('a stack with an ElastiCache user group uses the standard delete', async () => {
    await withDeleteFixture(
      [resource('AWS::ElastiCache::UserGroup', 'cache-users'), resource('AWS::ElastiCache::User', 'cache-default')],
      async ({ calls }) => {
        await stackManager.deleteStack();
        // Express mode reports the user group deleted while it is still deleting, and then fails to delete its user.
        expect(calls).toEqual([expect.stringMatching(/^cloudformation:delete [^(]+$/), 'cloudformation:monitor']);
      }
    );
  });

  test('a failed disable leaves the distribution to CloudFormation and still deletes the stack', async () => {
    await withDeleteFixture(
      [resource('AWS::CloudFront::Distribution', distributionId)],
      async ({ calls, runCleanUpHooks }) => {
        (awsSdkManager.cloudFront.setDistributionEnabled as unknown as ReturnType<typeof spyOn>).mockImplementation(
          async () => {
            throw new Error('AccessDenied: cloudfront:UpdateDistribution');
          }
        );
        await stackManager.deleteStack();
        expect(calls).toEqual([expect.stringMatching(/^cloudformation:delete /), 'cloudformation:monitor']);
        await runCleanUpHooks();
        expect(calls).toHaveLength(2);
      }
    );
  });
  test('a distribution or service the stack retains keeps running', async () => {
    const service = resource('AWS::ECS::Service', serviceArn);
    const distribution = resource('AWS::CloudFront::Distribution', distributionId);
    await withDeleteFixture(
      [service, distribution],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls).toEqual([expect.stringMatching(/^cloudformation:delete /), 'cloudformation:monitor']);
      },
      {
        deletionPolicies: {
          [service.LogicalResourceId]: 'Retain',
          [distribution.LogicalResourceId]: 'RetainExceptOnCreate'
        }
      }
    );
  });

  test('a failed DeleteStack request enables the distribution again', async () => {
    await withDeleteFixture(
      [resource('AWS::CloudFront::Distribution', distributionId)],
      async ({ calls, runCleanUpHooks }) => {
        (awsSdkManager.cloudFormation.delete as unknown as ReturnType<typeof spyOn>).mockImplementation(async () => {
          throw new Error('Stack is in UPDATE_IN_PROGRESS state and can not be deleted');
        });
        await expect(stackManager.deleteStack()).rejects.toThrow('can not be deleted');
        await runCleanUpHooks();
        expect(calls).toEqual([`cloudfront:disable ${distributionId}`, `cloudfront:enable ${distributionId}`]);
      }
    );
  });
});

describe('early database and cache deletes', () => {
  const plan = (
    resources: Record<
      string,
      { type: string; physicalId?: string; deletionPolicy?: string; properties?: Record<string, unknown> }
    >
  ) =>
    planEarlyDeletes({
      resources: Object.entries(resources).map(([LogicalResourceId, { type, physicalId }]) => ({
        LogicalResourceId,
        ResourceType: type,
        PhysicalResourceId: physicalId ?? LogicalResourceId.toLowerCase()
      })),
      template: {
        Resources: Object.fromEntries(
          Object.entries(resources).map(([logicalId, { type, deletionPolicy, properties }]) => [
            logicalId,
            {
              Type: type,
              ...(deletionPolicy && { DeletionPolicy: deletionPolicy }),
              ...(properties && { Properties: properties })
            }
          ])
        )
      } as never
    }).map((item) => item.logicalId);

  const instance = 'AWS::RDS::DBInstance';
  const cluster = 'AWS::RDS::DBCluster';
  const cache = 'AWS::ElastiCache::ReplicationGroup';
  const serverlessCache = 'AWS::ElastiCache::ServerlessCache';
  const domain = 'AWS::OpenSearchService::Domain';
  const loadBalancer = 'AWS::ElasticLoadBalancingV2::LoadBalancer';
  const globalTable = 'AWS::DynamoDB::GlobalTable';
  const table = 'AWS::DynamoDB::Table';

  test.each([
    ['a standalone instance with DeletionPolicy Delete', { Db: { type: instance, deletionPolicy: 'Delete' } }, ['Db']],
    // CloudFormation's default for a standalone instance is Snapshot.
    ['a standalone instance without a DeletionPolicy', { Db: { type: instance } }, []],
    [
      // RDS releases the option group only a while after the instance; CloudFormation must delete the two in order.
      "a MySQL instance with the stack's option group",
      {
        Db: { type: instance, deletionPolicy: 'Delete', properties: { OptionGroupName: { Ref: 'DbOptionGroup' } } },
        DbOptionGroup: { type: 'AWS::RDS::OptionGroup' }
      },
      []
    ],
    [
      "a MySQL instance that names the stack's option group through Fn::Sub",
      {
        Db: {
          type: instance,
          deletionPolicy: 'Delete',
          properties: { OptionGroupName: { 'Fn::Sub': '${DbOptionGroup}' } }
        },
        DbOptionGroup: { type: 'AWS::RDS::OptionGroup' }
      },
      []
    ],
    [
      'an instance with an option group from outside the stack',
      { Db: { type: instance, deletionPolicy: 'Delete', properties: { OptionGroupName: 'shared-mysql-options' } } },
      ['Db']
    ],
    ['a standalone instance with Snapshot', { Db: { type: instance, deletionPolicy: 'Snapshot' } }, []],
    ['a standalone instance with Retain', { Db: { type: instance, deletionPolicy: 'Retain' } }, []],
    [
      'a standalone instance with RetainExceptOnCreate',
      { Db: { type: instance, deletionPolicy: 'RetainExceptOnCreate' } },
      []
    ],
    [
      'a primary with a read replica, and the replica',
      {
        Db: { type: instance, deletionPolicy: 'Delete' },
        Replica: { type: instance, deletionPolicy: 'Delete', properties: { SourceDBInstanceIdentifier: { Ref: 'Db' } } }
      },
      []
    ],
    [
      'an instance whose DeleteAutomatedBackups is not a literal',
      {
        Db: {
          type: instance,
          deletionPolicy: 'Delete',
          properties: { DeleteAutomatedBackups: { 'Fn::If': ['Prod', false, true] } }
        }
      },
      []
    ],
    [
      'the instances of an Aurora cluster with DeletionPolicy Delete',
      {
        Cluster: { type: cluster, deletionPolicy: 'Delete' },
        Writer: { type: instance, deletionPolicy: 'Delete', properties: { DBClusterIdentifier: { Ref: 'Cluster' } } },
        Reader: { type: instance, properties: { DBClusterIdentifier: { Ref: 'Cluster' } } }
      },
      ['Writer', 'Reader']
    ],
    [
      'an Aurora instance of a cluster without a DeletionPolicy (Snapshot)',
      {
        Cluster: { type: cluster },
        Writer: { type: instance, deletionPolicy: 'Delete', properties: { DBClusterIdentifier: { Ref: 'Cluster' } } }
      },
      []
    ],
    [
      'an Aurora instance of a retained cluster',
      {
        Cluster: { type: cluster, deletionPolicy: 'Retain' },
        Writer: { type: instance, deletionPolicy: 'Delete', properties: { DBClusterIdentifier: { Ref: 'Cluster' } } }
      },
      []
    ],
    [
      'an Aurora instance that is retained itself',
      {
        Cluster: { type: cluster, deletionPolicy: 'Delete' },
        Writer: { type: instance, deletionPolicy: 'Retain', properties: { DBClusterIdentifier: { Ref: 'Cluster' } } }
      },
      []
    ],
    [
      'an Aurora instance of a global cluster',
      {
        Cluster: { type: cluster, deletionPolicy: 'Delete', properties: { GlobalClusterIdentifier: 'global' } },
        Writer: { type: instance, properties: { DBClusterIdentifier: { Ref: 'Cluster' } } }
      },
      []
    ],
    [
      'an Aurora instance of a cluster outside the stack',
      { Writer: { type: instance, deletionPolicy: 'Delete', properties: { DBClusterIdentifier: 'other-cluster' } } },
      []
    ],
    ['a replication group without a DeletionPolicy (Delete)', { Cache: { type: cache } }, ['Cache']],
    ['a replication group with Snapshot', { Cache: { type: cache, deletionPolicy: 'Snapshot' } }, []],
    ['a replication group with Retain', { Cache: { type: cache, deletionPolicy: 'Retain' } }, []],
    [
      'a replication group in a global datastore',
      { Cache: { type: cache, properties: { GlobalReplicationGroupId: 'global' } } },
      []
    ],
    // CloudFormation fails the delete of a serverless cache that is already deleting.
    ['a serverless cache without a DeletionPolicy (Delete)', { Cache: { type: serverlessCache } }, []],
    ['a resource without a physical ID', { Db: { type: instance, deletionPolicy: 'Delete', physicalId: '' } }, []],
    ['an OpenSearch domain without a DeletionPolicy (Delete)', { Search: { type: domain } }, ['Search']],
    ['a retained OpenSearch domain', { Search: { type: domain, deletionPolicy: 'Retain' } }, []],
    [
      'a stack with a before:delete deployment script, which may still read the data',
      {
        Db: { type: instance, deletionPolicy: 'Delete' },
        ExportScriptCustomResource: {
          type: 'AWS::CloudFormation::CustomResource',
          properties: {
            ServiceToken: { 'Fn::GetAtt': ['StacktapeServiceLambdaCustomResourceFunction', 'Arn'] },
            scriptFunction: { functionName: { Ref: 'ExportFunction' }, triggerType: 'before:delete' }
          }
        }
      },
      []
    ],
    [
      'a stack with an after:deploy script and Stacktape-internal custom resources',
      {
        Db: { type: instance, deletionPolicy: 'Delete' },
        SeedScriptCustomResource: {
          type: 'AWS::CloudFormation::CustomResource',
          properties: {
            ServiceToken: { 'Fn::GetAtt': ['StacktapeServiceLambdaCustomResourceFunction', 'Arn'] },
            scriptFunction: { functionName: { Ref: 'SeedFunction' }, triggerType: 'after:deploy' }
          }
        },
        StpSensitiveDataCustomResource: {
          type: 'AWS::CloudFormation::CustomResource',
          properties: { ServiceToken: { 'Fn::GetAtt': 'StacktapeServiceLambdaCustomResourceFunction.Arn' } }
        }
      },
      ['Db']
    ],
    [
      'a stack with queues, a queue policy and a rule the service Lambda created',
      {
        Lb: { type: loadBalancer },
        ...Object.fromEntries(
          [
            ['Queue', 'Custom::StpSqsQueue', 'sqsQueue'],
            ['QueuePolicy', 'Custom::StpSqsQueuePolicy', 'sqsQueuePolicy'],
            ['Rule', 'Custom::StpEventsRule', 'eventsRule']
          ].map(([logicalId, type, resolver]) => [
            logicalId,
            {
              type,
              properties: {
                ServiceToken: { 'Fn::GetAtt': ['StacktapeServiceLambdaCustomResourceFunction', 'Arn'] },
                [resolver]: {}
              }
            }
          ])
        )
      },
      ['Lb']
    ],
    [
      "a stack with a custom resource of the user's own",
      {
        Cache: { type: cache },
        Backup: { type: 'Custom::Backup', properties: { ServiceToken: { 'Fn::GetAtt': ['BackupFunction', 'Arn'] } } }
      },
      []
    ],
    [
      'an Aurora cluster itself, which CloudFormation still deletes',
      { Cluster: { type: cluster, deletionPolicy: 'Delete' } },
      []
    ],
    [
      'a single-region global table without a DeletionPolicy (Delete)',
      { Records: { type: globalTable, properties: { Replicas: [{ Region: 'eu-west-1' }] } } },
      ['Records']
    ],
    ['a table without a DeletionPolicy (Delete)', { Records: { type: table } }, ['Records']],
    ['a retained table', { Records: { type: table, deletionPolicy: 'Retain' } }, []],
    [
      'a table with deletion protection',
      { Records: { type: table, properties: { DeletionProtectionEnabled: true } } },
      []
    ],
    [
      'a table whose deletion protection is not a literal',
      { Records: { type: table, properties: { DeletionProtectionEnabled: { 'Fn::If': ['Prod', true, false] } } } },
      []
    ],
    [
      'a global table with a replica in another region',
      {
        Records: {
          type: globalTable,
          properties: { Replicas: [{ Region: 'eu-west-1' }, { Region: 'us-east-1' }] }
        }
      },
      []
    ],
    [
      'a global table whose replica has deletion protection',
      {
        Records: {
          type: globalTable,
          properties: { Replicas: [{ Region: 'eu-west-1', DeletionProtectionEnabled: true }] }
        }
      },
      []
    ],
    ['a load balancer without a DeletionPolicy (Delete)', { Lb: { type: loadBalancer } }, ['Lb']],
    ['a function URL without a DeletionPolicy (Delete)', { ApiUrl: { type: 'AWS::Lambda::Url' } }, ['ApiUrl']],
    ['a retained function URL', { ApiUrl: { type: 'AWS::Lambda::Url', deletionPolicy: 'Retain' } }, []],
    ['a retained load balancer', { Lb: { type: loadBalancer, deletionPolicy: 'Retain' } }, []],
    [
      'a load balancer with listeners, rules, a certificate, a firewall, DNS records and the default domain',
      {
        Lb: { type: loadBalancer },
        Listener: { type: 'AWS::ElasticLoadBalancingV2::Listener', properties: { LoadBalancerArn: { Ref: 'Lb' } } },
        Rule: { type: 'AWS::ElasticLoadBalancingV2::ListenerRule', properties: { ListenerArn: { Ref: 'Listener' } } },
        Cert: {
          type: 'AWS::ElasticLoadBalancingV2::ListenerCertificate',
          properties: { ListenerArn: { Ref: 'Listener' } }
        },
        Firewall: { type: 'AWS::WAFv2::WebACLAssociation', properties: { ResourceArn: { Ref: 'Lb' } } },
        Record: {
          type: 'AWS::Route53::RecordSet',
          properties: { AliasTarget: { DNSName: { 'Fn::GetAtt': ['Lb', 'DNSName'] } } }
        },
        Domain: {
          type: 'AWS::CloudFormation::CustomResource',
          properties: {
            ServiceToken: { 'Fn::GetAtt': ['StacktapeServiceLambdaCustomResourceFunction', 'Arn'] },
            defaultDomain: { targetInfo: { domainName: { 'Fn::Sub': '${Lb.DNSName}' } } }
          }
        }
      },
      ['Lb']
    ],
    [
      'a load balancer an API Gateway VPC link targets, whose delete was not measured without it',
      {
        Lb: { type: loadBalancer },
        Link: { type: 'AWS::ApiGateway::VpcLink', properties: { TargetArns: [{ Ref: 'Lb' }] } }
      },
      []
    ],
    [
      'a load balancer whose listener an unknown resource references',
      {
        Lb: { type: loadBalancer },
        Listener: { type: 'AWS::ElasticLoadBalancingV2::Listener', properties: { LoadBalancerArn: { Ref: 'Lb' } } },
        Accelerator: {
          type: 'AWS::GlobalAccelerator::EndpointGroup',
          properties: { ListenerArn: { 'Fn::Sub': ['${Arn}', { Arn: { Ref: 'Listener' } }] } }
        }
      },
      []
    ]
  ])('%s', (_name, resources, expected) => {
    expect(plan(resources as Parameters<typeof plan>[0])).toEqual(expected as string[]);
  });

  test('a resource missing from the deployed template is left alone', () => {
    expect(
      planEarlyDeletes({
        resources: [{ LogicalResourceId: 'Db', ResourceType: instance, PhysicalResourceId: 'db' }],
        template: undefined
      })
    ).toEqual([]);
  });

  const db = resource('AWS::RDS::DBInstance', 'stack-db', 'DatabaseDbInstance');
  const redis = resource('AWS::ElastiCache::ReplicationGroup', 'stack-cache', 'CacheReplicationGroup');
  const auroraCluster = resource('AWS::RDS::DBCluster', 'stack-aurora', 'DatabaseDbCluster');
  const auroraInstance = resource('AWS::RDS::DBInstance', 'stack-aurora-0', 'DatabaseDbInstance0');
  const search = resource('AWS::OpenSearchService::Domain', 'stack-search', 'SearchDomain');
  const serverless = resource('AWS::ElastiCache::ServerlessCache', 'stack-sessions', 'SessionsServerlessCache');
  const available = {
    liveDomains: { 'stack-search': { Deleted: false, Processing: false } },
    liveInstances: {
      'stack-db': { DBInstanceStatus: 'available', DeletionProtection: false },
      'stack-aurora-0': { DBInstanceStatus: 'available', DBClusterIdentifier: 'stack-aurora' }
    },
    liveClusters: { 'stack-aurora': { Status: 'available', DeletionProtection: false } },
    liveReplicationGroups: { 'stack-cache': { Status: 'available' } }
  };
  // Stacktape sets DeletionPolicy Delete on its database instances and clusters.
  const deletionPolicies = { DatabaseDbInstance: 'Delete', DatabaseDbCluster: 'Delete' };
  const auroraMember = { DatabaseDbInstance0: { DBClusterIdentifier: { Ref: 'DatabaseDbCluster' } } };

  test('deletes databases and caches right after CloudFormation accepted DeleteStack, without final snapshots', async () => {
    await withDeleteFixture(
      [db, redis, serverless, auroraCluster, auroraInstance, search],
      async ({ calls, warnings, runCleanUpHooks }) => {
        await stackManager.deleteStack();
        expect(calls[0]).toMatch(/^cloudformation:delete /);
        expect(calls.slice(1).sort()).toEqual(
          [
            'cloudformation:monitor',
            'opensearch:delete stack-search',
            `rds:delete ${JSON.stringify({ identifier: 'stack-db', skipFinalSnapshot: true })}`,
            `rds:delete ${JSON.stringify({ identifier: 'stack-aurora-0' })}`,
            // The serverless cache stays with CloudFormation, which fails on one that is already deleting.
            'elasticache:delete stack-cache'
          ].sort()
        );
        // A successful delete says nothing more about them.
        await runCleanUpHooks({ success: true });
        expect(warnings).toEqual([]);
      },
      { ...available, deletionPolicies, properties: auroraMember }
    );
  });

  test('passes the template DeleteAutomatedBackups on, as CloudFormation does', async () => {
    await withDeleteFixture(
      [db],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls).toContain(
          `rds:delete ${JSON.stringify({ identifier: 'stack-db', skipFinalSnapshot: true, deleteAutomatedBackups: false })}`
        );
      },
      { ...available, deletionPolicies, properties: { DatabaseDbInstance: { DeleteAutomatedBackups: false } } }
    );
  });

  test('leaves protected, busy and replicated resources to CloudFormation', async () => {
    await withDeleteFixture(
      [db, redis, auroraCluster, auroraInstance, search],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls).toEqual([expect.stringMatching(/^cloudformation:delete /), 'cloudformation:monitor']);
      },
      {
        deletionPolicies,
        properties: auroraMember,
        liveInstances: {
          // Stacktape's `deletionProtection` turns this on through a custom resource.
          'stack-db': { DBInstanceStatus: 'available', DeletionProtection: true },
          'stack-aurora-0': { DBInstanceStatus: 'available', DBClusterIdentifier: 'stack-aurora' }
        },
        liveClusters: { 'stack-aurora': { Status: 'available', DeletionProtection: true } },
        liveReplicationGroups: { 'stack-cache': { Status: 'modifying' } },
        liveDomains: { 'stack-search': { Deleted: false, Processing: true } }
      }
    );
    await withDeleteFixture(
      [db],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls.some((call) => call.startsWith('rds:'))).toBe(false);
      },
      {
        deletionPolicies,
        liveInstances: { 'stack-db': { DBInstanceStatus: 'available', ReadReplicaDBInstanceIdentifiers: ['replica'] } }
      }
    );
  });

  test('deletes a DynamoDB table early unless it is protected, busy or has replicas', async () => {
    const tables = ['ready', 'protected', 'updating', 'replicated', 'legacy-global'].map((name) =>
      resource('AWS::DynamoDB::GlobalTable', `stack-${name}`, `${name.replace('-', '')}Table`)
    );
    await withDeleteFixture(
      tables,
      async ({ calls, warnings, runCleanUpHooks }) => {
        await stackManager.deleteStack();
        expect(calls.filter((call) => call.startsWith('dynamodb:'))).toEqual(['dynamodb:delete stack-ready']);
        // A failed delete names the table among the data stores Stacktape had already started deleting.
        await runCleanUpHooks({ success: false });
        expect(warnings.join('\n')).toContain('readyTable (DynamoDB table stack-ready)');
      },
      {
        properties: Object.fromEntries(
          tables.map(({ LogicalResourceId }) => [LogicalResourceId, { Replicas: [{ Region: 'eu-west-1' }] }])
        ),
        liveTables: {
          'stack-ready': { TableStatus: 'ACTIVE', DeletionProtectionEnabled: false },
          'stack-protected': { TableStatus: 'ACTIVE', DeletionProtectionEnabled: true },
          'stack-updating': { TableStatus: 'UPDATING' },
          // Replicas added outside the template, or a global table of the 2017 version.
          'stack-replicated': { TableStatus: 'ACTIVE', Replicas: [{ RegionName: 'us-east-1' }] },
          'stack-legacy-global': { TableStatus: 'ACTIVE', GlobalTableVersion: '2017.11.29' }
        }
      }
    );
  });

  describe('a process that freezes between reading a table and deleting it', () => {
    const ordersTable = resource('AWS::DynamoDB::Table', 'orders', 'OrdersTable');
    /**
     * Deletes the stack; CloudFormation lists the table with `statusAfterFreeze` once the process runs again, with its
     * clock moved by `clockMs`. Every list takes `listMs`.
     */
    const deleteWithFreeze = async (statusAfterFreeze: string, { clockMs = 60_000, listMs = 0 } = {}) => {
      let tableDeletes: string[] = [];
      let lists = 0;
      await withDeleteFixture([ordersTable], async ({ calls }) => {
        let status = 'DELETE_IN_PROGRESS';
        const spies = [
          spyOn(awsSdkManager.cloudFormation, 'getResources').mockImplementation(async () => {
            lists += 1;
            if (listMs) setSystemTime(Date.now() + listMs);
            return [{ ...ordersTable, ResourceStatus: status }] as never;
          }),
          spyOn(awsSdkManager.dynamoDb, 'getTable').mockImplementation(async () => {
            lists = 0;
            setSystemTime(Date.now() + clockMs);
            status = statusAfterFreeze;
            return { TableStatus: 'ACTIVE' };
          })
        ];
        try {
          await stackManager.deleteStack();
        } finally {
          setSystemTime();
          spies.forEach((spy) => spy.mockRestore());
        }
        tableDeletes = calls.filter((call) => call.startsWith('dynamodb:'));
      });
      return { tableDeletes, lists };
    };

    test('leaves the table of a stage that was created again', async () => {
      expect((await deleteWithFreeze('DELETE_COMPLETE')).tableDeletes).toEqual([]);
    });

    test('leaves it also when the clock was set back', async () => {
      expect((await deleteWithFreeze('DELETE_COMPLETE', { clockMs: -15_000 })).tableDeletes).toEqual([]);
    });

    test('leaves the table to CloudFormation when one more list is too slow to prove anything', async () => {
      expect(await deleteWithFreeze('DELETE_IN_PROGRESS', { listMs: 11_000 })).toEqual({ tableDeletes: [], lists: 1 });
    });

    test('still deletes the table while the stack has it', async () => {
      expect((await deleteWithFreeze('DELETE_IN_PROGRESS')).tableDeletes).toEqual(['dynamodb:delete orders']);
    });
  });

  test('a delete CloudFormation cancels before deleting any resource deletes no database', async () => {
    await withDeleteFixture(
      [db, redis],
      async ({ calls, warnings, runCleanUpHooks }) => {
        // Measured: DeleteStack is accepted, then CloudFormation cancels the delete about a second later.
        monitorThat(() => {
          throw new Error('Delete canceled. Cannot delete export X as it is in use by other-stack.');
        });
        await expect(stackManager.deleteStack()).rejects.toThrow('Delete canceled');
        await runCleanUpHooks();
        expect(calls).toEqual([expect.stringMatching(/^cloudformation:delete /)]);
        expect(warnings).toEqual([]);
      },
      { ...available, deletionPolicies }
    );
  });

  test('requests the delete once more when it failed only because Lambda kept a function locked', async () => {
    const locked =
      'Resource handler returned message: "The function could not be updated due to a concurrent update operation. (Service: Lambda, Status Code: 409)"';
    const failures = (reasons: string[], stackStatus = 'DELETE_FAILED') => {
      const spies = [
        spyOn(awsSdkManager.cloudFormation, 'getDetails').mockResolvedValue({ StackStatus: stackStatus } as never),
        spyOn(awsSdkManager.cloudFormation, 'getResources').mockResolvedValue([
          { LogicalResourceId: 'Role', ResourceType: 'AWS::IAM::Role', ResourceStatus: 'DELETE_COMPLETE' },
          ...reasons.map((ResourceStatusReason, index) => ({
            LogicalResourceId: `Permission${index}`,
            ResourceType: 'AWS::Lambda::Permission',
            ResourceStatus: 'DELETE_FAILED',
            ResourceStatusReason
          }))
        ] as never)
      ];
      return () => spies.forEach((spy) => spy.mockRestore());
    };
    for (const { reasons, stackStatus, failingAttempts, requests } of [
      { reasons: [locked, locked], failingAttempts: 1, requests: 2 },
      // Only once: a lock that outlasts the second attempt is reported.
      { reasons: [locked], failingAttempts: 2, requests: 2 },
      { reasons: [locked, 'Cannot delete entity, must detach all policies first.'], failingAttempts: 1, requests: 1 },
      { reasons: [], failingAttempts: 1, requests: 1 },
      // The monitoring failed, not the delete, which goes on.
      { reasons: [locked], stackStatus: 'DELETE_IN_PROGRESS', failingAttempts: 1, requests: 1 }
    ]) {
      await withDeleteFixture([resource('AWS::Lambda::Permission', 'permission')], async ({ calls }) => {
        let attempts = 0;
        monitorThat(() => {
          if (++attempts <= failingAttempts) throw new Error('DELETE_FAILED');
          return {};
        });
        let artifactDeletes = 0;
        const restore = failures(reasons, stackStatus);
        try {
          const deleting = stackManager.deleteStack({
            beforeDelete: async () => {
              artifactDeletes++;
            }
          });
          if (requests > failingAttempts) await deleting;
          else await expect(deleting).rejects.toThrow('DELETE_FAILED');
        } finally {
          restore();
        }
        expect(calls.filter((call) => call.startsWith('cloudformation:delete'))).toHaveLength(requests);
        // The buckets were emptied before the first request, and the stack's lock is gone since.
        expect(artifactDeletes).toBe(1);
      });
    }

    // An earlier delete failed on the lock, and this one fails before it asks for anything.
    for (const failingStep of ['beforeDelete', 'beforeDeleteRequest']) {
      await withDeleteFixture([resource('AWS::Lambda::Permission', 'permission')], async ({ calls }) => {
        const restore = failures([locked]);
        try {
          await expect(
            stackManager.deleteStack({
              [failingStep]: async () => {
                throw new Error('The bucket could not be emptied');
              }
            })
          ).rejects.toThrow('The bucket could not be emptied');
        } finally {
          restore();
        }
        expect(calls.filter((call) => call.startsWith('cloudformation:delete'))).toEqual([]);
      });
    }
  });

  describe('when another operation deletes the stack and creates it again under the same name', () => {
    const originalId = 'arn:aws:cloudformation:eu-west-1:123456789012:stack/delete-test/original';
    const locked = 'The function could not be updated due to a concurrent update operation.';
    /** The original stack fails its first delete on a locked function, and is gone once `replace` ran. */
    const withReplaceableStack = async (run: (fixture: { calls: string[]; replace: () => void }) => Promise<void>) =>
      withDeleteFixture([resource('AWS::ECS::Service', serviceArn)], async ({ calls }) => {
        stackManager.existingStackDetails = { ...stackManager.existingStackDetails!, StackId: originalId };
        let originalStatus = 'UPDATE_COMPLETE';
        const spies = [
          // The name now means the replacement; only the ID still means the original stack.
          spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(
            async (stack) => ({ StackStatus: stack === originalId ? originalStatus : 'CREATE_COMPLETE' }) as never
          ),
          spyOn(awsSdkManager.cloudFormation, 'getResources').mockResolvedValue([
            {
              LogicalResourceId: 'Permission',
              ResourceType: 'AWS::Lambda::Permission',
              ResourceStatus: 'DELETE_FAILED',
              ResourceStatusReason: locked
            }
          ] as never)
        ];
        monitorThat(() => {
          originalStatus = 'DELETE_FAILED';
          throw new Error('DELETE_FAILED');
        });
        try {
          await run({
            calls,
            replace: () => {
              originalStatus = 'DELETE_COMPLETE';
            }
          });
        } finally {
          spies.forEach((spy) => spy.mockRestore());
        }
      });
    const deleteRequests = (calls: string[]) => calls.filter((call) => call.startsWith('cloudformation:delete'));

    test('both delete requests name the original stack by its ID', async () => {
      await withReplaceableStack(async ({ calls }) => {
        await expect(stackManager.deleteStack()).rejects.toThrow('DELETE_FAILED');
        expect(deleteRequests(calls)).toEqual(Array(2).fill(`cloudformation:delete ${originalId} (express mode)`));
        // The replacement's services have the names of the original's, so only the first request may scale them down.
        expect(calls.filter((call) => call.startsWith('ecs:scale'))).toHaveLength(1);
      });
    });

    test('the retry stops once the original stack is gone', async () => {
      await withReplaceableStack(async ({ calls, replace }) => {
        // The CLI is paused just after it found the locked function.
        const info = spyOn(tuiManager, 'info').mockImplementation(replace);
        try {
          await expect(stackManager.deleteStack()).rejects.toThrow('Another operation deleted stack');
        } finally {
          info.mockRestore();
        }
        expect(deleteRequests(calls)).toHaveLength(1);
        expect(calls.filter((call) => call.startsWith('ecs:scale'))).toHaveLength(1);
      });
    });

    test('a first request stops as well when the stack is gone by then', async () => {
      await withReplaceableStack(async ({ calls, replace }) => {
        await expect(stackManager.deleteStack({ beforeDelete: async () => replace() })).rejects.toThrow(
          'Another operation deleted stack'
        );
        expect(deleteRequests(calls)).toEqual([]);
      });
    });
  });

  test('deletes a load balancer early unless it is protected or gone, and does not warn about it', async () => {
    const lb = (name: string) =>
      resource(
        'AWS::ElasticLoadBalancingV2::LoadBalancer',
        `arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/${name}/1`,
        name
      );
    await withDeleteFixture(
      [lb('Live'), lb('Protected'), lb('Gone')],
      async ({ calls, warnings, runCleanUpHooks }) => {
        monitorThat(({ onResourceDeletesStarted }) => {
          onResourceDeletesStarted?.();
          throw new Error('DELETE_FAILED');
        });
        await expect(stackManager.deleteStack()).rejects.toThrow('DELETE_FAILED');
        await runCleanUpHooks();
        expect(calls.filter((call) => call.startsWith('elb:'))).toEqual([
          'elb:delete arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/Live/1'
        ]);
        // A load balancer holds no data, so a failed delete says nothing about it.
        expect(warnings).toEqual([]);
      },
      {
        liveLoadBalancers: {
          'arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/Live/1': { deletionProtection: false },
          'arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/Protected/1': {
            deletionProtection: true
          }
        }
      }
    );
  });

  test('asks the monitor to finish in the background only when the caller allows it', async () => {
    for (const finishInBackground of [false, true]) {
      await withDeleteFixture([db], async () => {
        let asked: boolean | undefined;
        monitorThat(({ canFinishDeleteInBackground }) => {
          asked = !!canFinishDeleteInBackground;
          return {};
        });
        await stackManager.deleteStack({ finishInBackground });
        expect(asked).toBe(finishInBackground);
      });
    }
  });

  test("decides from CloudFormation's current resource list and live checks what can finish in the background", async () => {
    const decide = async (
      live: { LogicalResourceId: string; ResourceType: string; ResourceStatus: string }[],
      { tasksRunning = false, bucketEmpty = true } = {}
    ) => {
      let decision: unknown;
      await withDeleteFixture([], async () => {
        const spies = [
          spyOn(awsSdkManager.cloudFormation, 'getResources').mockResolvedValue(
            live.map((item) => ({ ...item, PhysicalResourceId: `${item.LogicalResourceId}-id` })) as never
          ),
          spyOn(awsSdkManager.ecs, 'serviceHasUnstoppedTasks').mockResolvedValue(tasksRunning),
          spyOn(awsSdkManager.cloudFront, 'isDistributionDisabled').mockResolvedValue(true),
          spyOn(awsSdkManager.loadBalancers, 'exists').mockResolvedValue(false),
          spyOn(awsSdkManager.s3, 'isBucketEmpty').mockResolvedValue(bucketEmpty),
          spyOn(awsSdkManager.rds, 'instanceExists').mockResolvedValue(true)
        ];
        try {
          monitorThat(async ({ canFinishDeleteInBackground }) => {
            // The events show only the network and the service as pending.
            decision = await canFinishDeleteInBackground?.([
              { logicalId: 'StpVpc', resourceType: 'AWS::EC2::VPC', physicalId: 'StpVpc-id' },
              { logicalId: 'ApiService', resourceType: 'AWS::ECS::Service', physicalId: 'ApiService-id' }
            ]);
            return {};
          });
          await stackManager.deleteStack({ finishInBackground: true });
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      });
      return decision as { logicalId: string }[] | undefined;
    };
    const network = [
      { LogicalResourceId: 'StpVpc', ResourceType: 'AWS::EC2::VPC', ResourceStatus: 'DELETE_IN_PROGRESS' },
      { LogicalResourceId: 'ApiService', ResourceType: 'AWS::ECS::Service', ResourceStatus: 'DELETE_IN_PROGRESS' },
      { LogicalResourceId: 'Queue', ResourceType: 'AWS::SQS::Queue', ResourceStatus: 'DELETE_COMPLETE' },
      { LogicalResourceId: 'Logs', ResourceType: 'AWS::S3::Bucket', ResourceStatus: 'DELETE_SKIPPED' }
    ];
    expect((await decide(network))?.map(({ logicalId }) => logicalId)).toEqual(['StpVpc', 'ApiService']);
    // A task that has not stopped yet still runs (and costs).
    expect(await decide(network, { tasksRunning: true })).toBeUndefined();
    // A database a failed deploy left in CREATE_FAILED is missing from the events' view, but CloudFormation deletes it
    // (and it still exists).
    expect(
      await decide([
        ...network,
        { LogicalResourceId: 'Db', ResourceType: 'AWS::RDS::DBInstance', ResourceStatus: 'CREATE_FAILED' }
      ])
    ).toBeUndefined();
    // A failure CloudFormation already reports, before its event reached the monitor.
    expect(
      await decide([
        ...network,
        { LogicalResourceId: 'StpSubnet', ResourceType: 'AWS::EC2::Subnet', ResourceStatus: 'DELETE_FAILED' }
      ])
    ).toBeUndefined();
    // `delete` empties the stack's buckets first; a bucket that is empty again costs nothing.
    const site = {
      LogicalResourceId: 'SiteBucket',
      ResourceType: 'AWS::S3::Bucket',
      ResourceStatus: 'DELETE_IN_PROGRESS'
    };
    expect((await decide([...network, site]))?.map(({ logicalId }) => logicalId)).toContain('SiteBucket');
    expect(await decide([...network, site], { bucketEmpty: false })).toBeUndefined();
  });

  test("monitors only events newer than the stack's newest event before the request", async () => {
    const previousAttemptFailedAt = new Date('2026-10-29T11:59:59.500Z');
    for (const [priorEvents, expected] of [
      // An attempt that failed half a second before the request (AWS's clock reads 12:00:00).
      [
        [{ Timestamp: new Date('2026-10-29T11:59:50Z') }, { Timestamp: previousAttemptFailedAt }],
        previousAttemptFailedAt
      ],
      // An attempt of an hour ago: the monitor can look that far back when the machine's clock is off, and the
      // boundary is AWS's own time, not the machine's.
      [[{ Timestamp: new Date('2026-10-29T11:00:00Z') }], new Date('2026-10-29T11:00:00Z')],
      // A stack without a single event (CloudFormation always lists some).
      [[], new Date('2026-10-29T11:59:58Z')]
    ] as const) {
      await withDeleteFixture(
        [db],
        async () => {
          let startedAfter: Date | undefined;
          monitorThat((options) => {
            startedAfter = options.startedAfter;
            return {};
          });
          await stackManager.deleteStack();
          expect(startedAfter).toEqual(expected);
        },
        { ...available, deletionPolicies, priorEvents: [...priorEvents] }
      );
    }
  });

  test('does not start the delete when the stack events before the request cannot be read', async () => {
    await withDeleteFixture(
      [db, redis],
      async ({ calls }) => {
        await expect(stackManager.deleteStack()).rejects.toThrow(/its delete was not started/);
        expect(calls).toEqual([]);
      },
      { ...available, deletionPolicies, priorEvents: new Error('Throttling: Rate exceeded') }
    );
  });

  test('deletes a function URL early, so the function stops answering direct calls', async () => {
    await withDeleteFixture(
      [resource('AWS::Lambda::Url', 'arn:aws:lambda:eu-west-1:123456789012:function:stack-api:live', 'ApiUrl')],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls).toContain('lambda:delete-url arn:aws:lambda:eu-west-1:123456789012:function:stack-api (live)');
      }
    );
  });

  test('a refused DeleteStack request deletes no database', async () => {
    await withDeleteFixture(
      [db, redis],
      async ({ calls, warnings, runCleanUpHooks }) => {
        (awsSdkManager.cloudFormation.delete as unknown as ReturnType<typeof spyOn>).mockImplementation(async () => {
          throw new Error('Stack cannot be deleted while TerminationProtection is enabled');
        });
        await expect(stackManager.deleteStack()).rejects.toThrow('TerminationProtection');
        await runCleanUpHooks();
        expect(calls).toEqual([]);
        expect(warnings).toEqual([]);
      },
      { ...available, deletionPolicies }
    );
  });

  test('names the deleted resources when CloudFormation then fails or the user stops watching', async () => {
    for (const interrupted of [false, true]) {
      await withDeleteFixture(
        [db, redis],
        async ({ warnings, runCleanUpHooks }) => {
          monitorThat(({ onResourceDeletesStarted }) => {
            onResourceDeletesStarted?.();
            throw new Error('DELETE_FAILED');
          });
          await expect(stackManager.deleteStack()).rejects.toThrow('DELETE_FAILED');
          await runCleanUpHooks({ success: false, interrupted });
          expect(warnings).toHaveLength(1);
          expect(warnings[0]).toContain('DatabaseDbInstance (RDS DB instance stack-db)');
          expect(warnings[0]).toContain('CacheReplicationGroup (ElastiCache replication group stack-cache)');
          expect(warnings[0]).toContain(interrupted ? 'keeps deleting the stack' : 'did not finish');
        },
        { ...available, deletionPolicies }
      );
    }
  });

  test('a database CloudFormation started deleting first is not reported as deleted by Stacktape', async () => {
    await withDeleteFixture(
      [db],
      async ({ calls, warnings, runCleanUpHooks }) => {
        (awsSdkManager.rds.deleteInstance as unknown as ReturnType<typeof spyOn>).mockImplementation(async () => {
          throw new Error('InvalidDBInstanceState: Instance stack-db is already being deleted.');
        });
        monitorThat(({ onResourceDeletesStarted }) => {
          onResourceDeletesStarted?.();
          throw new Error('DELETE_FAILED');
        });
        await expect(stackManager.deleteStack()).rejects.toThrow('DELETE_FAILED');
        await runCleanUpHooks();
        expect(calls).toEqual([expect.stringMatching(/^cloudformation:delete /)]);
        expect(warnings).toEqual([]);
      },
      { ...available, deletionPolicies }
    );
  });

  test('a stack deleted through a CloudFormation service role keeps its data stores for CloudFormation', async () => {
    await withDeleteFixture(
      [db, redis],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls).toEqual([expect.stringMatching(/^cloudformation:delete /), 'cloudformation:monitor']);
      },
      { ...available, deletionPolicies, stackRoleArn: 'arn:aws:iam::123456789012:role/CloudFormationDeployRole' }
    );
  });

  test('plans from the template CloudFormation is deleting, not the one loaded before the prompt', async () => {
    await withDeleteFixture(
      [db],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls.some((call) => call.startsWith('rds:'))).toBe(false);
      },
      {
        ...available,
        deletionPolicies,
        // A deploy between loading the stack and the DeleteStack request switched the database to Retain.
        currentTemplate: {
          Resources: { DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance', DeletionPolicy: 'Retain' } }
        }
      }
    );
  });

  test('deletes the resource CloudFormation lists now, not one a deploy before the request replaced and kept', async () => {
    await withDeleteFixture(
      [redis],
      async ({ calls }) => {
        await stackManager.deleteStack();
        expect(calls.filter((call) => call.startsWith('elasticache:'))).toEqual(['elasticache:delete stack-cache-2']);
      },
      {
        liveReplicationGroups: {
          'stack-cache': { Status: 'available' },
          'stack-cache-2': { Status: 'available' }
        },
        // The replaced cache was kept (UpdateReplacePolicy Retain); CloudFormation now deletes its replacement.
        currentResources: [resource('AWS::ElastiCache::ReplicationGroup', 'stack-cache-2', 'CacheReplicationGroup')]
      }
    );
  });

  test('chooses the delete mode from the resources the stack has when the delete is requested', async () => {
    const requestedDelete = async (currentResources: EnrichedStackResourceInfo[]) => {
      let request: string | undefined;
      await withDeleteFixture(
        [redis],
        async ({ calls }) => {
          await stackManager.deleteStack();
          request = calls.find((call) => call.startsWith('cloudformation:delete'));
        },
        { currentResources }
      );
      return request;
    };
    expect(await requestedDelete([redis])).toContain('(express mode)');
    // A deploy after the stack was loaded added a serverless cache's user group, which needs the standard mode.
    const withUserGroup = await requestedDelete([
      redis,
      resource('AWS::ElastiCache::UserGroup', 'stack-users', 'CacheUserGroup')
    ]);
    expect(withUserGroup).toBeDefined();
    expect(withUserGroup).not.toContain('(express mode)');
  });

  test('Ctrl+C while the DeleteStack request was in flight starts no deletes', async () => {
    await withDeleteFixture(
      [db],
      async ({ calls }) => {
        (awsSdkManager.cloudFormation.delete as unknown as ReturnType<typeof spyOn>).mockImplementation(async () => {
          applicationManager.isInterrupted = true;
          return {} as never;
        });
        try {
          await stackManager.deleteStack();
        } finally {
          applicationManager.isInterrupted = false;
        }
        expect(calls.some((call) => call.startsWith('rds:'))).toBe(false);
      },
      { ...available, deletionPolicies }
    );
  });
});

describe('finishing a delete in the background', () => {
  const stacktapeCustomResource = (properties: Record<string, unknown>) => ({
    Type: 'AWS::CloudFormation::CustomResource',
    Properties: {
      ServiceToken: { 'Fn::GetAtt': ['StacktapeServiceLambdaCustomResourceFunction', 'Arn'] },
      ...properties
    }
  });
  test.each<{ name: string; pending: [string, string][]; template?: Record<string, unknown>; expected: unknown }>([
    {
      name: 'the empty network, roles, logs and a VPC function releasing its network interfaces',
      pending: [
        ['StpVpc', 'AWS::EC2::VPC'],
        ['StpPublicSubnet0', 'AWS::EC2::Subnet'],
        ['WorkerFunction', 'AWS::Lambda::Function'],
        ['WorkerRole', 'AWS::IAM::Role'],
        ['ApiLogGroup', 'AWS::Logs::LogGroup'],
        ['StpDiscoveryService', 'AWS::ServiceDiscovery::PrivateDnsNamespace']
      ],
      expected: []
    },
    {
      name: 'an ECS service, a distribution and a load balancer need live checks',
      pending: [
        ['ApiService', 'AWS::ECS::Service'],
        ['SiteCdn', 'AWS::CloudFront::Distribution'],
        ['ApiLoadBalancer', 'AWS::ElasticLoadBalancingV2::LoadBalancer']
      ],
      expected: [
        { kind: 'ecs-service-stopped', serviceArn: 'ApiService-id' },
        { kind: 'distribution-disabled', distributionId: 'SiteCdn-id' },
        { kind: 'load-balancer-gone', loadBalancerArn: 'ApiLoadBalancer-id' }
      ]
    },
    {
      name: "Stacktape's edge function and default domain custom resources",
      pending: [
        ['EdgeLambda', 'AWS::CloudFormation::CustomResource'],
        ['Domain', 'AWS::CloudFormation::CustomResource']
      ],
      template: {
        EdgeLambda: stacktapeCustomResource({ edgeLambda: {} }),
        Domain: stacktapeCustomResource({ defaultDomain: {} })
      },
      expected: []
    },
    {
      name: 'a database instance and a cache, billed until they are gone',
      pending: [
        ['Db', 'AWS::RDS::DBInstance'],
        ['Cache', 'AWS::ElastiCache::ReplicationGroup']
      ],
      expected: [
        { kind: 'db-instance-gone', instanceId: 'Db-id' },
        { kind: 'replication-group-gone', replicationGroupId: 'Cache-id' }
      ]
    },
    { name: 'an Aurora cluster', pending: [['Cluster', 'AWS::RDS::DBCluster']], expected: undefined },
    { name: 'a NAT gateway', pending: [['Nat', 'AWS::EC2::NatGateway']], expected: undefined },
    {
      name: 'a serverless cache, billed until it is gone, and its users',
      pending: [
        ['Cache', 'AWS::ElastiCache::ServerlessCache'],
        ['CacheUserGroup', 'AWS::ElastiCache::UserGroup'],
        ['CacheUser', 'AWS::ElastiCache::User']
      ],
      expected: [{ kind: 'serverless-cache-gone', serverlessCacheName: 'Cache-id' }]
    },
    { name: 'a queue, billed per request', pending: [['Queue', 'AWS::SQS::Queue']], expected: [] },
    ...[
      ['Custom::StpSqsQueue', 'sqsQueue', []],
      ['Custom::StpSqsQueuePolicy', 'sqsQueuePolicy', []],
      // A rule can still invoke its targets.
      ['Custom::StpEventsRule', 'eventsRule', undefined]
    ].map(([type, resolver, expected]) => ({
      name: `a ${type} the service Lambda creates`,
      pending: [['Created', type]] as [string, string][],
      template: { Created: { ...stacktapeCustomResource({ [resolver as string]: {} }), Type: type } },
      expected
    })),
    {
      name: 'a global table with replicas in other regions, which bill until CloudFormation removed them',
      pending: [['Records', 'AWS::DynamoDB::GlobalTable']],
      template: {
        Records: {
          Type: 'AWS::DynamoDB::GlobalTable',
          Properties: { Replicas: [{ Region: 'eu-west-1' }, { Region: 'us-east-1' }] }
        }
      },
      expected: undefined
    },
    {
      name: 'DynamoDB tables, which hold data until they are gone',
      pending: [
        ['Records', 'AWS::DynamoDB::GlobalTable'],
        ['Plain', 'AWS::DynamoDB::Table']
      ],
      template: {
        Records: { Type: 'AWS::DynamoDB::GlobalTable', Properties: { Replicas: [{ Region: 'eu-west-1' }] } }
      },
      expected: [
        { kind: 'dynamodb-table-gone', tableName: 'Records-id' },
        { kind: 'dynamodb-table-gone', tableName: 'Plain-id' }
      ]
    },
    {
      name: 'a topic, which can still invoke its subscribers',
      pending: [['Topic', 'AWS::SNS::Topic']],
      expected: undefined
    },
    {
      name: 'a bucket and a function URL behind a disabled distribution',
      pending: [
        ['SiteBucket', 'AWS::S3::Bucket'],
        ['ApiUrl', 'AWS::Lambda::Url']
      ],
      expected: [
        { kind: 'bucket-empty', bucketName: 'SiteBucket-id' },
        { kind: 'function-url-gone', functionArn: 'ApiUrl-id' }
      ]
    },
    {
      name: 'an interface VPC endpoint, billed per hour',
      pending: [['Endpoint', 'AWS::EC2::VPCEndpoint']],
      template: { Endpoint: { Type: 'AWS::EC2::VPCEndpoint', Properties: { VpcEndpointType: 'Interface' } } },
      expected: undefined
    },
    {
      name: 'a gateway VPC endpoint',
      pending: [['Endpoint', 'AWS::EC2::VPCEndpoint']],
      template: { Endpoint: { Type: 'AWS::EC2::VPCEndpoint', Properties: {} } },
      expected: []
    },
    {
      name: 'a before:delete deployment script',
      pending: [['Script', 'AWS::CloudFormation::CustomResource']],
      template: { Script: stacktapeCustomResource({ scriptFunction: { triggerType: 'before:delete' } }) },
      expected: undefined
    },
    {
      name: "a custom resource of the user's own",
      pending: [['Backup', 'Custom::Backup']],
      template: { Backup: { Type: 'Custom::Backup', Properties: { ServiceToken: 'arn:aws:lambda:backup' } } },
      expected: undefined
    },
    {
      name: 'a Stacktape custom resource that force-deletes an auto scaling group',
      pending: [['ForceDelete', 'AWS::CloudFormation::CustomResource']],
      template: { ForceDelete: stacktapeCustomResource({ forceDeleteAsg: {} }) },
      expected: undefined
    }
  ])('$name', ({ pending, template = {}, expected }) => {
    expect(
      planBackgroundDeleteChecks({
        pending: pending.map(([logicalId, resourceType]) => ({
          logicalId,
          resourceType,
          physicalId: `${logicalId}-id`
        })),
        template: { Resources: template } as never
      })
    ).toEqual(expected as never);
  });
});

describe('deletion protection', () => {
  const db = (overrides: Partial<EnrichedStackResourceInfo> = {}) =>
    ({
      ...resource('AWS::RDS::DBInstance', 'project-prod-db', 'DatabaseDbInstance'),
      ...overrides
    }) as EnrichedStackResourceInfo;
  const protectionCustomResource = (target: Record<string, unknown>) => ({
    Type: 'AWS::CloudFormation::CustomResource',
    Properties: { ServiceToken: 'arn', setDatabaseDeletionProtection: target }
  });

  test.each<{
    name: string;
    resources: EnrichedStackResourceInfo[];
    template: Record<string, unknown>;
    stackStatus?: string;
    expected: string[];
  }>([
    {
      name: 'AWS reports protection on an RDS instance',
      resources: [db({ rdsInstanceDetail: { DeletionProtection: true } })],
      template: { DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance' } },
      expected: ['DatabaseDbInstance']
    },
    {
      name: 'AWS reports protection on an Aurora cluster',
      resources: [
        {
          ...resource('AWS::RDS::DBCluster', 'project-prod-aurora', 'AuroraDbCluster'),
          auroraClusterDetail: { DeletionProtection: true }
        } as EnrichedStackResourceInfo
      ],
      template: { AuroraDbCluster: { Type: 'AWS::RDS::DBCluster' } },
      expected: ['AuroraDbCluster']
    },
    {
      name: "Stacktape's custom resource protects a database whose details could not be read",
      resources: [db()],
      template: {
        DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance' },
        DatabaseDeletionProtectionCustomResource: protectionCustomResource({
          instanceId: { Ref: 'DatabaseDbInstance' }
        })
      },
      expected: ['DatabaseDbInstance']
    },
    {
      name: 'AWS reporting protection off wins over the custom resource in the template',
      resources: [db({ rdsInstanceDetail: { DeletionProtection: false } })],
      template: {
        DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance' },
        DatabaseDeletionProtectionCustomResource: protectionCustomResource({
          instanceId: { Ref: 'DatabaseDbInstance' }
        })
      },
      expected: []
    },
    {
      name: 'a stack whose delete failed: protection turned off in AWS does not show in its template',
      resources: [resource('AWS::DSQL::Cluster', 'abc123', 'LedgerDsqlCluster')],
      template: { LedgerDsqlCluster: { Type: 'AWS::DSQL::Cluster', Properties: { DeletionProtectionEnabled: true } } },
      stackStatus: 'DELETE_FAILED',
      expected: []
    },
    {
      name: 'a stack whose delete failed still counts what AWS reports',
      resources: [db({ rdsInstanceDetail: { DeletionProtection: true } })],
      template: { DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance' } },
      stackStatus: 'DELETE_FAILED',
      expected: ['DatabaseDbInstance']
    },
    {
      name: 'a DSQL cluster with DeletionProtectionEnabled',
      resources: [resource('AWS::DSQL::Cluster', 'abc123', 'LedgerDsqlCluster')],
      template: { LedgerDsqlCluster: { Type: 'AWS::DSQL::Cluster', Properties: { DeletionProtectionEnabled: true } } },
      expected: ['LedgerDsqlCluster']
    },
    {
      name: 'a DSQL cluster without protection',
      resources: [resource('AWS::DSQL::Cluster', 'abc123', 'LedgerDsqlCluster')],
      template: { LedgerDsqlCluster: { Type: 'AWS::DSQL::Cluster', Properties: { DeletionProtectionEnabled: false } } },
      expected: []
    },
    {
      name: 'an unprotected database',
      resources: [db({ rdsInstanceDetail: { DeletionProtection: false } })],
      template: { DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance' } },
      expected: []
    },
    {
      name: 'a protected database that CloudFormation retains',
      resources: [db({ rdsInstanceDetail: { DeletionProtection: true } })],
      template: { DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance', DeletionPolicy: 'Retain' } },
      expected: []
    }
  ])('$name', ({ resources, template, stackStatus = 'UPDATE_COMPLETE', expected }) => {
    expect(
      findDeletionProtectedResources({ resources, template: { Resources: template } as never, stackStatus }).map(
        ({ logicalId }) => logicalId
      )
    ).toEqual(expected);
  });

  const runDelete = async ({
    resources,
    stackStatus = 'UPDATE_COMPLETE',
    deleteResult,
    deployedTemplate = { Resources: { DatabaseDbInstance: { Type: 'AWS::RDS::DBInstance' } } },
    edgeFunctions = {
      functionExists: async () => {
        throw new Error('No edge function was expected');
      }
    },
    holdLock,
    removeStageRecords,
    prepareDatabaseResizes,
    reconcileStage,
    taskDefinitions,
    failedDeletes = 0,
    calls = [],
    ensureStackNotReplaced = async () => {},
    deleteArtifactStore
  }: {
    resources: EnrichedStackResourceInfo[];
    ensureStackNotReplaced?: () => Promise<void>;
    deleteArtifactStore?: () => Promise<unknown>;
    removeStageRecords?: () => Promise<void>;
    reconcileStage?: () => Promise<void>;
    prepareDatabaseResizes?: Parameters<typeof executeDeleteOperation>[0]['prepareDatabaseResizes'];
    /** How many delete requests CloudFormation fails before one succeeds. */
    failedDeletes?: number;
    stackStatus?: string;
    deleteResult?: Awaited<ReturnType<Parameters<typeof executeDeleteOperation>[0]['stack']['deleteStack']>>;
    deployedTemplate?: Record<string, unknown>;
    edgeFunctions?: Parameters<typeof executeDeleteOperation>[0]['edgeFunctions'];
    holdLock?: Parameters<typeof executeDeleteOperation>[0]['holdLock'];
    taskDefinitions?: Parameters<typeof executeDeleteOperation>[0]['taskDefinitions'];
    calls?: string[];
  }) => {
    const infos: string[] = [];
    const warnings: string[] = [];
    let result: unknown;
    const error = await executeDeleteOperation({
      awsAccountId: '123456789012',
      edgeFunctions,
      config: { config: {}, hooks: [] } as never,
      deploymentArtifacts: {
        artifactStoreIsStackResource: !deleteArtifactStore,
        deploymentBucketName: 'deployment-bucket',
        deleteAllArtifacts: async () => calls.push('artifacts:delete'),
        deleteAllObjects: async () => calls.push('objects:delete'),
        deleteArtifactStore: deleteArtifactStore ?? (async () => calls.push('artifact-store:delete'))
      },
      ...(holdLock ? { holdLock } : {}),
      ...(removeStageRecords ? { removeStageRecords } : {}),
      ...(prepareDatabaseResizes ? { prepareDatabaseResizes } : {}),
      ...(reconcileStage ? { reconcileStage } : {}),
      ...(taskDefinitions ? { taskDefinitions } : {}),
      deployedTemplate: deployedTemplate as never,
      lifecycle: {
        registerHooks: async () => {
          calls.push('hooks:register');
        },
        processHooks: async () => {
          calls.push('hooks:run');
        }
      } as never,
      notification: { sendDeploymentNotification: async () => calls.push('notify') } as never,
      progress: { setPhase: () => {} } as never,
      stack: {
        deleteStack: async ({ beforeDelete, beforeDeleteRequest, onDeleteRequested, finishInBackground }) => {
          await beforeDelete();
          await beforeDeleteRequest();
          calls.push(`stack:delete${finishInBackground ? ' (may finish in background)' : ''}`);
          await onDeleteRequested();
          if (failedDeletes > 0) {
            failedDeletes -= 1;
            calls.push('stack:delete-failed');
            throw new Error('The stack delete failed: DbOptionGroup is in use.');
          }
          return deleteResult;
        },
        ensureStackNotReplaced,
        existingStackDetails: { StackStatus: stackStatus },
        existingStackResources: resources
      },
      stackName: 'project-prod',
      finishInBackground: true,
      region: 'eu-west-1',
      resourceNameOf: (logicalId) => (logicalId === 'DatabaseDbInstance' ? 'database' : undefined),
      tui: {
        colorize: (_color: string, text: string) => text,
        info: (message: string) => infos.push(message),
        warn: (message: string) => warnings.push(message),
        setPendingCompletion: () => {}
      } as never
    }).then(
      (value) => {
        result = value;
        return undefined;
      },
      (err: Error) => err
    );
    return { calls, error, infos, warnings, result };
  };

  // The message is all a Console-run delete (a closed pull request's preview) reports back, so it carries the name of
  // the database and the exact command that releases it.
  test('delete refuses before anything runs or is deleted, and names the database and the command that releases it', async () => {
    const { calls, error } = await runDelete({ resources: [db({ rdsInstanceDetail: { DeletionProtection: true } })] });
    expect(calls).toEqual([]);
    expect(error?.message).toBe(
      [
        'Unable to delete stack "project-prod". Deletion protection is on for:',
        '- `database` (RDS instance project-prod-db)',
        'Nothing was deleted.',
        '',
        'Turn the protection off in AWS account 123456789012, with credentials for that account, then run the delete again:',
        '  aws rds modify-db-instance --db-instance-identifier project-prod-db --no-deletion-protection --apply-immediately --region eu-west-1',
        '',
        'To keep previews and other non-production stages deletable, set `deletionProtection: production` on `database` in the config: it protects production stages only.'
      ].join('\n')
    );
  });

  test("the stage's records stay until CloudFormation accepted the delete, so a delete that stops earlier can be undone", async () => {
    const calls: string[] = [];
    const { error } = await runDelete({
      resources: [],
      calls,
      holdLock: stackLock(),
      removeStageRecords: async () => {
        calls.push('stage-records:remove');
      }
    });
    expect(error).toBeUndefined();
    // A sleeping stage is only partly woken before a delete. Its record says what is still stopped: it goes only once
    // the stack is being deleted, before the rest of the bucket.
    expect(calls.slice(calls.indexOf('artifacts:delete'))).toEqual([
      'artifacts:delete',
      'stack:delete (may finish in background)',
      'stage-records:remove',
      'objects:delete',
      'notify'
    ]);
  });

  test('a stack that failed to delete gets the same AWS command, since only the state AWS reports counts', async () => {
    const { calls, error } = await runDelete({
      resources: [db({ rdsInstanceDetail: { DeletionProtection: true } })],
      stackStatus: 'DELETE_FAILED'
    });
    expect(calls).toEqual([]);
    expect(error?.message).toContain(
      'aws rds modify-db-instance --db-instance-identifier project-prod-db --no-deletion-protection --apply-immediately --region eu-west-1'
    );
  });

  test('an Aurora cluster gets its own command, and a resource only the template protects is released by a deploy', async () => {
    const { error } = await runDelete({
      resources: [
        {
          ...resource('AWS::RDS::DBCluster', 'project-prod-aurora', 'AuroraDbCluster'),
          auroraClusterDetail: { DeletionProtection: true }
        } as EnrichedStackResourceInfo,
        resource('AWS::DSQL::Cluster', 'dsql-id', 'LedgerDsqlCluster') as EnrichedStackResourceInfo
      ],
      deployedTemplate: {
        Resources: {
          AuroraDbCluster: { Type: 'AWS::RDS::DBCluster' },
          LedgerDsqlCluster: { Type: 'AWS::DSQL::Cluster', Properties: { DeletionProtectionEnabled: true } }
        }
      }
    });
    expect(error?.message).toContain(
      'aws rds modify-db-cluster --db-cluster-identifier project-prod-aurora --no-deletion-protection --apply-immediately --region eu-west-1'
    );
    expect(error?.message).toContain(
      'Deploy this stage with `deletionProtection: false` on LedgerDsqlCluster (AWS::DSQL::Cluster dsql-id)'
    );
    // Neither resource is named by the stack info, so there is no config name to suggest `production` for.
    expect(error?.message).not.toContain('deletionProtection: production');
  });

  test('an unprotected stack is deleted', async () => {
    const { calls, error } = await runDelete({ resources: [db({ rdsInstanceDetail: { DeletionProtection: false } })] });
    expect(error).toBeUndefined();
    expect(calls).toContain('stack:delete (may finish in background)');
  });

  test('keeps the stack lock until CloudFormation has accepted the delete, then removes it', async () => {
    const calls: string[] = [];
    await runDelete({
      resources: [],
      calls,
      holdLock: stackLock({ calls })
    });
    const order = [
      'lock:confirm',
      'hooks:run',
      'lock:confirm',
      'artifacts:delete',
      'lock:confirm',
      'stack:delete (may finish in background)',
      'objects:delete',
      'lock:remove'
    ];
    expect(calls.filter((call) => order.includes(call))).toEqual(order);
  });

  test('a delete that lost the stack lock while it emptied the buckets does not delete the stack', async () => {
    const calls: string[] = [];
    let confirmations = 0;
    const { error } = await runDelete({
      resources: [],
      calls,
      holdLock: stackLock({
        calls,
        confirm: () => {
          confirmations += 1;
          if (confirmations === 3) throw new Error('another operation took over');
        }
      })
    });
    expect(error?.message).toContain('another operation took over');
    expect(calls).toContain('artifacts:delete');
    expect(calls.some((call) => call.startsWith('stack:delete'))).toBe(false);
    expect(calls).not.toContain('lock:remove');
  });

  test('a delete that found no deployment bucket leaves one that exists by the time it ends', async () => {
    const { calls, error } = await runDelete({ resources: [] });
    expect(error).toBeUndefined();
    expect(calls).toContain('stack:delete (may finish in background)');
    expect(calls).not.toContain('objects:delete');
  });

  test('a delete whose stack was replaced while it asked or waited changes nothing', async () => {
    const { calls, error } = await runDelete({
      resources: [],
      ensureStackNotReplaced: async () => {
        throw new Error('Another operation deleted the stack');
      }
    });
    expect(error?.message).toContain('Another operation deleted the stack');
    expect(calls).toEqual([]);
  });

  test('a delete that lost the stack lock during its hooks empties and scales down nothing', async () => {
    let confirmations = 0;
    const { calls, error } = await runDelete({
      resources: [],
      holdLock: stackLock({
        confirm: () => {
          confirmations += 1;
          if (confirmations === 2) throw new Error('another operation took over');
        }
      })
    });
    expect(error?.message).toContain('another operation took over');
    expect(calls).toEqual(['notify', 'hooks:register', 'hooks:run']);
  });

  test('a resource AWS fails to delete in the background fails the delete', async () => {
    const { calls, error } = await runDelete({
      resources: [],
      deleteArtifactStore: async () => {
        throw new Error('AWS could not delete every resource');
      }
    });
    expect(error?.message).toContain('AWS could not delete every resource');
    // Only the message that the delete started.
    expect(calls.filter((call) => call === 'notify')).toHaveLength(1);
  });

  describe('what database resizes left outside CloudFormation', () => {
    const resizes =
      (calls: string[], { deleteAgain = true, keepsInstances = false } = {}) =>
      async () => {
        calls.push('resize:prepare');
        return {
          keepsInstances,
          afterDelete: async () => {
            calls.push('resize:after-delete');
          },
          afterFailedDelete: async () => {
            calls.push('resize:after-failed-delete');
            return deleteAgain;
          }
        };
      };

    test('is deleted only once CloudFormation has deleted the stack', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({ resources: [], calls, prepareDatabaseResizes: resizes(calls) });
      expect(error).toBeUndefined();
      expect(calls.filter((call) => call.startsWith('resize:') || call.startsWith('stack:'))).toEqual([
        'resize:prepare',
        'stack:delete (may finish in background)',
        'resize:after-delete'
      ]);
    });

    test('is handed to the resize cleanup when CloudFormation fails the delete for another reason', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({
        resources: [],
        calls,
        failedDeletes: 1,
        prepareDatabaseResizes: resizes(calls, { deleteAgain: false })
      });
      // The cleanup deletes what was kept once the databases are gone (`afterFailedDelete`), and the delete still fails.
      expect(error?.message).toBe('The stack delete failed: DbOptionGroup is in use.');
      expect(calls.filter((call) => call.startsWith('resize:') || call.startsWith('stack:'))).toEqual([
        'resize:prepare',
        'stack:delete (may finish in background)',
        'stack:delete-failed',
        'resize:after-failed-delete'
      ]);
    });

    test('a delete that failed only on what it kept in use runs once more after it is gone', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({
        resources: [],
        calls,
        failedDeletes: 1,
        prepareDatabaseResizes: resizes(calls)
      });
      expect(error).toBeUndefined();
      expect(calls.filter((call) => call.startsWith('resize:') || call.startsWith('stack:'))).toEqual([
        'resize:prepare',
        'stack:delete (may finish in background)',
        'stack:delete-failed',
        'resize:after-failed-delete',
        'stack:delete (may finish in background)',
        'resize:after-delete'
      ]);
      // The second request does not empty the buckets again.
      expect(calls.filter((call) => call === 'artifacts:delete')).toHaveLength(1);
    });

    test('a kept previous instance makes the delete wait for CloudFormation to finish, then run once more', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({
        resources: [],
        calls,
        failedDeletes: 1,
        prepareDatabaseResizes: resizes(calls, { keepsInstances: true })
      });
      expect(error).toBeUndefined();
      // The first request waits for the end, where the groups the instance holds fail; once it is gone, the second may
      // finish in the background.
      expect(calls.filter((call) => call.startsWith('resize:') || call.startsWith('stack:'))).toEqual([
        'resize:prepare',
        'stack:delete',
        'stack:delete-failed',
        'resize:after-failed-delete',
        'stack:delete (may finish in background)',
        'resize:after-delete'
      ]);
    });

    // PR "cross-feature interactions" P0 2, the reviewer's scenario: an approved stop holds a function at zero
    // concurrency, and the deleting role may not list the backups a resize kept.
    test('a failed listing of kept backups stops the delete before a spend stop ends or a workflow run stops', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({
        resources: [],
        calls,
        holdLock: stackLock(),
        reconcileStage: async () => {
          calls.push('stage:reconcile');
        },
        prepareDatabaseResizes: async () => {
          calls.push('resize:prepare');
          throw Object.assign(new Error('User is not authorized to perform: rds:DescribeDBInstanceAutomatedBackups'), {
            name: 'AccessDenied'
          });
        }
      });
      expect(error?.message).toContain('rds:DescribeDBInstanceAutomatedBackups');
      expect(calls).toEqual(['resize:prepare']);
    });

    test('the stage is reconciled after every check, and before the hooks and the delete', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({
        resources: [],
        calls,
        holdLock: () => {
          calls.push('lock:hold');
          return stackLock()();
        },
        reconcileStage: async () => {
          calls.push('stage:reconcile');
        },
        prepareDatabaseResizes: resizes(calls)
      });
      expect(error).toBeUndefined();
      expect(calls.slice(0, 6)).toEqual([
        'lock:hold',
        'resize:prepare',
        'stage:reconcile',
        'notify',
        'hooks:register',
        'hooks:run'
      ]);
    });

    test('an unfinished resize refuses the delete before anything is emptied', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({
        resources: [],
        calls,
        prepareDatabaseResizes: async () => {
          throw new Error('A resize of database db is not finished.');
        }
      });
      expect(error?.message).toBe('A resize of database db is not finished.');
      expect(calls).not.toContain('artifacts:delete');
      expect(calls.some((call) => call.startsWith('stack:delete'))).toBe(false);
    });
  });

  test('a delete that lost the stack lock empties nothing', async () => {
    const calls: string[] = [];
    const { error } = await runDelete({
      resources: [],
      calls,
      holdLock: stackLock({
        confirm: () => {
          throw new Error('another operation took over');
        }
      })
    });
    expect(error?.message).toContain('another operation took over');
    expect(calls).not.toContain('artifacts:delete');
    expect(calls.some((call) => call.startsWith('stack:delete'))).toBe(false);
  });

  test('says what AWS still removes in the background and what a later deploy or delete does about it', async () => {
    const { infos } = await runDelete({
      resources: [],
      deleteResult: {
        deletionContinuesInBackground: [
          { logicalId: 'ApiService', resourceType: 'AWS::ECS::Service' },
          { logicalId: 'StpVpc', resourceType: 'AWS::EC2::VPC' }
        ]
      }
    });
    expect(infos).toHaveLength(1);
    expect(infos[0]).toContain('2 resources that cost nothing: ApiService, StpVpc');
    expect(infos[0]).toContain('A deploy of this stage waits');
    expect(infos[0]).toContain('next delete retries');
  });

  describe('a Lambda@Edge function AWS keeps after the stack is deleted', () => {
    const functionName = 'docs-prod-stpOReq-ap-southeast-1';
    const functionArn = `arn:aws:lambda:us-east-1:123456789012:function:${functionName}`;
    const edgeTemplate = {
      Resources: {
        CustomResourceEdgeLambdaOriginRequest: {
          Type: 'AWS::CloudFormation::CustomResource',
          Properties: {
            ServiceToken: 'arn',
            edgeLambda: { name: 'cdnOriginRequestLambda', resourceName: functionName }
          }
        },
        CustomResourceEdgeFunctions: {
          Type: 'AWS::CloudFormation::CustomResource',
          Properties: { ServiceToken: 'arn', edgeFunctions: [{ name: 'rewrite', resourceName: 'docs-prod-rewrite' }] }
        }
      }
    };

    /**
     * The real Lambda client against a loopback endpoint that answers GetFunctionConfiguration like us-east-1: the
     * function exists while CloudFront still has its replicas, and is not found once it is deleted.
     */
    const withLambdaEndpoint = async <T>(
      existing: string[],
      run: (edgeFunctions: AwsEdgeFunctions, requests: string[]) => Promise<T>
    ) => {
      const requests: string[] = [];
      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: (request) => {
          const name = decodeURIComponent(new URL(request.url).pathname.split('/')[3] ?? '');
          requests.push(`${request.method} ${name}`);
          return existing.includes(name)
            ? Response.json({
                FunctionName: name,
                FunctionArn: `arn:aws:lambda:us-east-1:123456789012:function:${name}`
              })
            : Response.json(
                { Type: 'User', Message: `Function not found: ${name}` },
                { status: 404, headers: { 'x-amzn-errortype': 'ResourceNotFoundException' } }
              );
        }
      });
      const clientArgs = {
        region: 'us-east-1',
        endpoint: `http://127.0.0.1:${server.port}`,
        credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
        maxAttempts: 1
      };
      try {
        return await run(
          new AwsEdgeFunctions({
            createLambdaClient: () => new LambdaClient(clientArgs),
            createIamClient: () => new IAMClient(clientArgs)
          }),
          requests
        );
      } finally {
        await server.stop(true);
      }
    };

    test('the deletion succeeds and names the function AWS refused to delete, with its region and commands', async () => {
      const { error, warnings, result, requests } = await withLambdaEndpoint(
        [functionName],
        async (edge, edgeRequests) => ({
          ...(await runDelete({ resources: [], deployedTemplate: edgeTemplate, edgeFunctions: edge })),
          requests: edgeRequests
        })
      );
      expect(error).toBeUndefined();
      expect(requests.toSorted()).toEqual(['GET docs-prod-rewrite', `GET ${functionName}`]);
      expect(result).toEqual({
        retainedEdgeFunctions: [
          {
            functionArn,
            region: 'us-east-1',
            status: 'retained',
            checkCommand: `aws lambda get-function --region us-east-1 --function-name ${functionArn}`,
            deleteCommand: `aws lambda delete-function --region us-east-1 --function-name ${functionArn}`
          }
        ]
      });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`${functionArn} still exists in us-east-1`);
      expect(warnings[0]).toContain(`\`aws lambda delete-function --region us-east-1 --function-name ${functionArn}\``);
      expect(warnings[0]).toContain('ResourceNotFoundException');
    });

    test('says nothing when AWS deleted the functions with the stack', async () => {
      const { error, warnings, result } = await withLambdaEndpoint([], (edge) =>
        runDelete({ resources: [], deployedTemplate: edgeTemplate, edgeFunctions: edge })
      );
      expect(error).toBeUndefined();
      expect(warnings).toEqual([]);
      expect(result).toBeNull();
    });

    test('a function whose custom resource CloudFormation still deletes in the background is named as unverified', async () => {
      const { warnings, result } = await runDelete({
        resources: [],
        deployedTemplate: edgeTemplate,
        deleteResult: {
          deletionContinuesInBackground: [
            { logicalId: 'CustomResourceEdgeLambdaOriginRequest', resourceType: 'AWS::CloudFormation::CustomResource' }
          ]
        },
        edgeFunctions: { functionExists: async ({ functionName: name }) => name === functionName }
      });
      expect(
        (result as { retainedEdgeFunctions: { functionArn: string; status: string }[] }).retainedEdgeFunctions
      ).toEqual([expect.objectContaining({ functionArn, status: 'unverified' })]);
      expect(warnings[0]).toContain('may remain');
    });

    test('a failed check does not fail the deletion and leaves the function unverified', async () => {
      const { error, result } = await runDelete({
        resources: [],
        deployedTemplate: edgeTemplate,
        edgeFunctions: {
          functionExists: async () => {
            throw Object.assign(new Error('not authorized to perform: lambda:GetFunctionConfiguration'), {
              name: 'AccessDeniedException'
            });
          }
        }
      });
      expect(error).toBeUndefined();
      expect(
        (result as { retainedEdgeFunctions: { status: string }[] }).retainedEdgeFunctions.map(({ status }) => status)
      ).toEqual(['unverified', 'unverified']);
    });
  });
  describe('task definition revisions registered outside CloudFormation', () => {
    const revision = (family: string, number: number) =>
      `arn:aws:ecs:eu-west-1:123456789012:task-definition/${family}:${number}`;
    const family = 'project-prod-web-task-definition';
    const cloudformationRevision = revision(family, 1);
    const containerTemplate = {
      Resources: { WebTaskDefinition: { Type: 'AWS::ECS::TaskDefinition', Properties: { Family: family } } }
    };
    const containerResources = [resource('AWS::ECS::TaskDefinition', cloudformationRevision, 'WebTaskDefinition')];

    /** Two fast deployments registered revisions 2 and 3; CloudFormation registered revision 1. */
    const ecsWith = ({ calls, refuse = [] as string[] }: { calls: string[]; refuse?: string[] }) => {
      const active = [1, 2, 3].map((number) => revision(family, number));
      const api: NonNullable<Parameters<typeof executeDeleteOperation>[0]['taskDefinitions']> = {
        listActiveTaskDefinitions: async ({ familyPrefix }) => {
          calls.push(`ecs:list ${familyPrefix}`);
          return active.filter((arn) => arn.includes(`/${familyPrefix}`));
        },
        getTaskDefinitionTags: async () => [{ key: 'stp:stack-name', value: 'project-prod' }],
        deregisterTaskDefinition: async ({ taskDefinitionArn }) => {
          if (refuse.includes(taskDefinitionArn)) {
            throw Object.assign(new Error('User is not authorized to perform: ecs:DeregisterTaskDefinition'), {
              name: 'AccessDeniedException'
            });
          }
          calls.push(`ecs:deregister ${taskDefinitionArn.split('/')[1]}`);
        }
      };
      return api;
    };

    test('deregisters them once the stack is deleted, and leaves CloudFormation its own revision', async () => {
      const calls: string[] = [];
      const { error, warnings } = await runDelete({
        resources: containerResources,
        deployedTemplate: containerTemplate,
        calls,
        holdLock: stackLock(),
        taskDefinitions: ecsWith({ calls })
      });
      expect(error).toBeUndefined();
      expect(warnings).toEqual([]);
      expect(calls.slice(calls.indexOf('stack:delete (may finish in background)'))).toEqual([
        'stack:delete (may finish in background)',
        'objects:delete',
        `ecs:list ${family}`,
        `ecs:deregister ${family}:2`,
        `ecs:deregister ${family}:3`,
        'notify'
      ]);
    });

    test('a refused deregistration still deletes the stack, and the warning names what is left', async () => {
      const calls: string[] = [];
      const {
        error,
        warnings,
        calls: recorded
      } = await runDelete({
        resources: containerResources,
        deployedTemplate: containerTemplate,
        calls,
        taskDefinitions: ecsWith({ calls, refuse: [revision(family, 3)] })
      });
      expect(error).toBeUndefined();
      expect(recorded).toContain(`ecs:deregister ${family}:2`);
      expect(recorded.at(-1)).toBe('notify');
      expect(warnings).toEqual([
        [
          'Could not deregister every ECS task definition revision that Stacktape registered for project-prod outside CloudFormation. They cost nothing and nothing uses them, but they stay ACTIVE in the AWS account.',
          `- ${revision(family, 3)} (AccessDeniedException: User is not authorized to perform: ecs:DeregisterTaskDefinition)`,
          'Deregister a revision with `aws ecs deregister-task-definition --region eu-west-1 --task-definition <ARN>`.'
        ].join('\n')
      ]);
    });

    test('a failed stack delete deregisters nothing', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({
        resources: containerResources,
        deployedTemplate: containerTemplate,
        calls,
        failedDeletes: 1,
        taskDefinitions: ecsWith({ calls })
      });
      expect(error?.message).toContain('The stack delete failed');
      expect(calls.filter((call) => call.startsWith('ecs:'))).toEqual([]);
    });

    test('a stack without containers asks ECS nothing', async () => {
      const calls: string[] = [];
      const { error } = await runDelete({ resources: [], calls, taskDefinitions: ecsWith({ calls }) });
      expect(error).toBeUndefined();
      expect(calls.filter((call) => call.startsWith('ecs:'))).toEqual([]);
    });
  });
});
