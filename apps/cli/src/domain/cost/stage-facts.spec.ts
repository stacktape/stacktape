import { describe, expect, test } from 'bun:test';
import {
  listStacktapeStacks,
  readMetrics,
  readStageFacts,
  type CostScanClients,
  type ScannedStack
} from './stage-facts';

/** Stand-ins for a secret and an environment value: neither may appear in what the scan returns. */
const SECRET = 'placeholder-secret-value-0123';
const ENV_VALUE = 'placeholder-environment-value-4567';

const stackInfo = {
  metadata: { deploymentBucket: { showDuringPrint: false, value: 'shop-dev-bucket' } },
  customOutputs: {},
  resources: {
    SHARED_GLOBAL: {
      resourceType: 'SHARED_GLOBAL',
      referencableParams: {},
      links: {},
      outputs: {},
      cloudformationChildResources: { StpNatGateway0: { cloudformationResourceType: 'AWS::EC2::NatGateway' } }
    },
    // A web service keeps its container workload and HTTP API as nested resources.
    api: {
      resourceType: 'web-service',
      referencableParams: {},
      links: {},
      outputs: {},
      cloudformationChildResources: {},
      _nestedResources: {
        containerWorkload: {
          resourceType: 'multi-container-workload',
          referencableParams: {},
          links: {},
          outputs: {},
          cloudformationChildResources: {
            ApiService: { cloudformationResourceType: 'AWS::ECS::Service' },
            ApiLogGroup: { cloudformationResourceType: 'AWS::Logs::LogGroup' },
            // Present with a fixed count of one task, too; only scaling policies mean the count can change.
            ApiScalableTarget: { cloudformationResourceType: 'AWS::ApplicationAutoScaling::ScalableTarget' }
          }
        },
        httpApiGateway: {
          resourceType: 'http-api-gateway',
          referencableParams: {},
          links: {},
          outputs: {},
          cloudformationChildResources: { ApiHttpApi: { cloudformationResourceType: 'AWS::ApiGatewayV2::Api' } }
        }
      }
    },
    worker: {
      resourceType: 'function',
      referencableParams: {},
      links: {},
      outputs: {},
      cloudformationChildResources: { WorkerFunction: { cloudformationResourceType: 'AWS::Lambda::Function' } }
    },
    db: {
      resourceType: 'relational-database',
      referencableParams: {},
      links: {},
      outputs: {},
      cloudformationChildResources: { DbDbInstance: { cloudformationResourceType: 'AWS::RDS::DBInstance' } }
    },
    files: { resourceType: 'bucket', referencableParams: {}, links: {}, outputs: {}, cloudformationChildResources: {} }
  }
};

const stack: ScannedStack = {
  stackName: 'shop-dev',
  stackId: 'arn:aws:cloudformation:eu-west-1:111111111111:stack/shop-dev/abc',
  projectName: 'shop',
  stage: 'dev',
  createdAt: '2026-06-01T00:00:00.000Z',
  lastUpdatedAt: '2026-11-20T00:00:00.000Z',
  deploymentVersion: 'v000012',
  stackInfo: stackInfo as unknown as ScannedStack['stackInfo']
};

/** Answers each command by its name, like the real clients do; anything unexpected fails the test. */
const fakeClient = (answers: Record<string, (input: any) => unknown>) => ({
  send: async (command: { constructor: { name: string }; input: unknown }) => {
    const answer = answers[command.constructor.name];
    if (!answer) throw Object.assign(new Error(`unexpected ${command.constructor.name}`), { name: 'Unexpected' });
    return answer(command.input);
  }
});

const clients = (overrides: Partial<Record<keyof CostScanClients, ReturnType<typeof fakeClient>>> = {}) =>
  ({
    cloudFormation: fakeClient({
      ListStackResourcesCommand: () => ({
        StackResourceSummaries: [
          { LogicalResourceId: 'StpNatGateway0', PhysicalResourceId: 'nat-0abc', ResourceType: 'AWS::EC2::NatGateway' },
          {
            LogicalResourceId: 'ApiService',
            PhysicalResourceId: 'arn:aws:ecs:eu-west-1:111111111111:service/shop-dev-cluster/api',
            ResourceType: 'AWS::ECS::Service'
          },
          {
            LogicalResourceId: 'ApiLogGroup',
            PhysicalResourceId: '/stp/shop-dev/api',
            ResourceType: 'AWS::Logs::LogGroup'
          },
          { LogicalResourceId: 'ApiHttpApi', PhysicalResourceId: 'a1b2c3', ResourceType: 'AWS::ApiGatewayV2::Api' },
          {
            LogicalResourceId: 'ApiScalableTarget',
            PhysicalResourceId: 'service/shop-dev-cluster/api|ecs:service:DesiredCount|ecs',
            ResourceType: 'AWS::ApplicationAutoScaling::ScalableTarget'
          },
          {
            LogicalResourceId: 'WorkerFunction',
            PhysicalResourceId: 'shop-dev-worker',
            ResourceType: 'AWS::Lambda::Function'
          },
          { LogicalResourceId: 'DbDbInstance', PhysicalResourceId: 'shop-dev-db', ResourceType: 'AWS::RDS::DBInstance' }
        ]
      })
    }),
    s3: fakeClient({
      GetObjectCommand: (input) => {
        expect(input).toEqual({ Bucket: 'shop-dev-bucket', Key: 'stp-template/v000012.yml' });
        return {
          Body: {
            transformToString: async () =>
              `stackConfig:\n  stageType: non-production\nresources:\n  api:\n    properties:\n      environment:\n        - name: DB\n          value: ${ENV_VALUE}\n`
          }
        };
      }
    }),
    ecs: fakeClient({
      DescribeServicesCommand: () => ({
        services: [
          {
            taskDefinition: 'arn:aws:ecs:eu-west-1:111111111111:task-definition/shop-dev-api:7',
            launchType: 'FARGATE',
            desiredCount: 1,
            deploymentController: { type: 'ECS' },
            networkConfiguration: { awsvpcConfiguration: { assignPublicIp: 'ENABLED' } },
            createdAt: new Date('2026-06-01T00:00:00Z'),
            tags: [{ key: 'owner', value: SECRET }]
          }
        ]
      }),
      DescribeTaskDefinitionCommand: () => ({
        taskDefinition: {
          family: 'shop-dev-api',
          cpu: '1024',
          memory: '2048',
          registeredAt: new Date('2026-05-01T00:00:00Z'),
          runtimePlatform: { cpuArchitecture: 'X86_64' },
          containerDefinitions: [
            { environment: [{ name: 'DATABASE_URL', value: ENV_VALUE }], secrets: [{ name: 'KEY', valueFrom: SECRET }] }
          ]
        }
      })
    }),
    lambda: fakeClient({
      GetFunctionConfigurationCommand: () => ({
        MemorySize: 1024,
        Architectures: ['x86_64'],
        Environment: { Variables: { STRIPE_KEY: SECRET, DATABASE_URL: ENV_VALUE } }
      })
    }),
    rds: fakeClient({
      DescribeDBInstancesCommand: () => ({
        DBInstances: [
          {
            DBInstanceIdentifier: 'shop-dev-db',
            DBInstanceClass: 'db.t4g.micro',
            Engine: 'postgres',
            MultiAZ: true,
            AllocatedStorage: 20,
            DeletionProtection: false,
            InstanceCreateTime: new Date('2026-06-01T00:00:00Z'),
            MasterUsername: SECRET
          }
        ]
      }),
      DescribeEventsCommand: () => ({
        Events: [
          { Date: new Date('2026-11-25T10:00:00Z'), Message: 'Finished applying modification to DB instance class' },
          { Date: new Date('2026-11-26T10:00:00Z'), Message: 'Backing up DB instance' }
        ]
      })
    }),
    ec2: fakeClient({
      DescribeNatGatewaysCommand: () => ({
        NatGateways: [{ NatGatewayId: 'nat-0abc', State: 'available', CreateTime: new Date('2026-06-02T00:00:00Z') }]
      })
    }),
    logs: fakeClient({
      DescribeLogGroupsCommand: () => ({
        logGroups: [
          {
            logGroupName: '/stp/shop-dev/api',
            retentionInDays: 90,
            storedBytes: 5_000,
            creationTime: Date.parse('2026-06-01')
          }
        ]
      })
    }),
    loadBalancers: fakeClient({}),
    autoScaling: fakeClient({}),
    cloudWatch: fakeClient({}),
    ...overrides
  }) as unknown as CostScanClients;

describe('readStageFacts', () => {
  const read = (scanClients = clients()) =>
    readStageFacts({
      clients: scanClients,
      stack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date('2026-12-01T12:00:00Z'),
      windowDays: 14
    });

  test('copies sizes, counts and dates, never environment values, secrets or tags', async () => {
    const facts = await read();
    const serialized = JSON.stringify(facts);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain(ENV_VALUE);

    expect(facts.containerServices).toEqual([
      expect.objectContaining({
        resourceName: 'api',
        capacity: 'fargate',
        cpuVcpu: 1,
        memoryMiB: 2048,
        architecture: 'x86_64',
        publicIp: true,
        autoscaling: false,
        deploymentController: 'ecs'
      })
    ]);
    expect(facts.functions).toEqual([
      {
        resourceName: 'worker',
        resourceType: 'function',
        functionName: 'shop-dev-worker',
        memoryMiB: 1024,
        architecture: 'x86_64'
      }
    ]);
    expect(facts.databases[0]).toMatchObject({
      engineType: 'postgres',
      kind: 'rds',
      storageGib: 20,
      instances: [{ instanceClass: 'db.t4g.micro', multiAz: true, classSince: '2026-11-25T10:00:00.000Z' }]
    });
    expect(facts.natGateways).toEqual([{ natGatewayId: 'nat-0abc', createdAt: '2026-06-02T00:00:00.000Z' }]);
    expect(facts.logGroups[0]).toMatchObject({
      resourceName: 'api',
      retentionConfigPath: ['resources', 'api', 'properties', 'logging', 'retentionDays'],
      retentionDays: 90
    });
    expect(facts.httpApis).toEqual([{ resourceName: 'api', apiId: 'a1b2c3' }]);
    expect(facts.notScanned).toEqual([{ resourceName: 'files', resourceType: 'bucket' }]);
    expect(facts.unreadable).toEqual([]);
  });

  test('the stage type comes from stageType in the deployed config, and says so', async () => {
    const facts = await read();
    expect(facts.stageType).toEqual({ type: 'non-production', source: 'explicit' });
  });

  test('a read that fails is named, without its message, and the scan goes on', async () => {
    const denied = fakeClient({
      GetFunctionConfigurationCommand: () => {
        throw Object.assign(new Error(`User arn:aws:iam::111111111111:user/x is not authorized ${SECRET}`), {
          name: 'AccessDeniedException'
        });
      }
    });
    const facts = await read(clients({ lambda: denied }));
    expect(facts.unreadable).toEqual(['function worker: AccessDeniedException']);
    expect(JSON.stringify(facts)).not.toContain(SECRET);
    expect(facts.containerServices).toHaveLength(1);
  });

  test('without a readable deployed config, the name decides', async () => {
    const facts = await read(clients({ s3: fakeClient({}) }));
    expect(facts.stageType).toEqual({ type: 'non-production', source: 'name' });
    expect(facts.unreadable).toEqual(['the deployed config: Unexpected']);
  });
});

describe('listStacktapeStacks', () => {
  test('keeps settled Stacktape stacks of the chosen stage', async () => {
    const cloudFormation = fakeClient({
      DescribeStacksCommand: () => ({
        Stacks: [
          stackRow('shop-dev', 'dev', 'UPDATE_COMPLETE'),
          stackRow('shop-prod', 'prod', 'UPDATE_COMPLETE'),
          stackRow('shop-broken', 'dev', 'UPDATE_IN_PROGRESS'),
          { StackName: 'not-stacktape', StackId: 'x', StackStatus: 'CREATE_COMPLETE', CreationTime: new Date() }
        ]
      })
    });
    const stacks = await listStacktapeStacks({ cloudFormation: cloudFormation as any }, { stage: 'dev' });
    expect(stacks.map((candidate) => candidate.stackName)).toEqual(['shop-dev']);
    expect(stacks[0]?.deploymentVersion).toBe('v000012');
  });
});

const stackRow = (name: string, stage: string, status: string) => ({
  StackName: name,
  StackId: `arn:aws:cloudformation:eu-west-1:111111111111:stack/${name}/id`,
  StackStatus: status,
  CreationTime: new Date('2026-06-01T00:00:00Z'),
  Tags: [
    { Key: 'stp:stage', Value: stage },
    { Key: 'stp:project-name', Value: 'shop' }
  ],
  Outputs: [
    { OutputKey: 'StpDeploymentVersion', OutputValue: 'v000012' },
    { OutputKey: 'StpStackInfoMap', OutputValue: JSON.stringify(stackInfo) }
  ]
});

describe('readMetrics', () => {
  test('places each query’s values by hour and skips series CloudWatch refused', async () => {
    const cloudWatch = fakeClient({
      GetMetricDataCommand: () => ({
        MetricDataResults: [
          { Id: 'm0', Timestamps: [new Date('2026-12-01T10:00:00Z')], Values: [42], StatusCode: 'Complete' },
          { Id: 'm1', StatusCode: 'Forbidden' }
        ]
      })
    });
    const query = (id: string) => ({
      Id: id,
      MetricStat: {
        Metric: { Namespace: 'AWS/ECS', MetricName: 'CPUUtilization', Dimensions: [] },
        Period: 3600,
        Stat: 'Maximum'
      }
    });
    const result = await readMetrics({
      cloudWatch: cloudWatch as any,
      requests: [
        { key: 'service:api|cpuMaxPercent', subject: 'service:api', metric: 'cpuMaxPercent', query: query('m0') },
        { key: 'service:api|memoryMaxPercent', subject: 'service:api', metric: 'memoryMaxPercent', query: query('m1') }
      ],
      windowEnd: new Date('2026-12-01T12:00:00Z'),
      windowDays: 1
    });
    expect(Object.keys(result)).toEqual(['service:api|cpuMaxPercent']);
    expect(result['service:api|cpuMaxPercent']?.values[22]).toBe(42);
  });
});
