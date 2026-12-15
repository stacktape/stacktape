import { describe, expect, spyOn, test } from 'bun:test';
import {
  consoleStageTypesFor,
  decideStageType,
  listStacktapeStacks,
  readMetrics,
  readStageFacts,
  type ConsoleStageTypes,
  type CostScanClients
} from './stage-facts';
import { stageSavingsInputSchema } from '@stacktape/console-api/cost-findings';
import { STAGE_STATE_KEY, type ScannedStack } from '@stacktape/cost/stage-reads';
import { STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import { deployedConfigOf } from '@stacktape/cost/stage-scan';
import { parseYamlQuietly } from '@utils/yaml';
import { loadPriceSnapshot } from '@domain-services/price-estimate/snapshot';
import { scanStage } from '../../commands/cost';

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

const TASK_DEFINITION = 'arn:aws:ecs:eu-west-1:111111111111:task-definition/shop-dev-api:7';

/** The deployed config. The unknown tag makes a default YAML parse print a warning that quotes the line. */
const deployedConfig = (stageType: string | null) =>
  `${stageType ? `stackConfig:\n  stageType: ${stageType}\n` : ''}resources:\n  api:\n    type: web-service\n    properties:\n      environment:\n        - name: DB\n          value: !Unknown ${ENV_VALUE}\n`;

/** The stage's state record (`stacktape-feature-state.json`) is not there unless `stateRecord` gives its body. */
const s3With = (text: string, stateRecord?: string) =>
  fakeClient({
    GetObjectCommand: (input) => {
      if (input.Key === 'stacktape-feature-state.json') {
        expect(input.Bucket).toBe('shop-dev-bucket');
        if (stateRecord === undefined) throw Object.assign(new Error('not there'), { name: 'NoSuchKey' });
        return { Body: { transformToString: async () => stateRecord } };
      }
      expect(input).toEqual({ Bucket: 'shop-dev-bucket', Key: 'stp-template/v000012.yml' });
      return { Body: { transformToString: async () => text } };
    }
  });

/** A state record whose production mark a failed promotion left. */
const MARKED_STATE = JSON.stringify({
  formatVersion: 1,
  generation: 1,
  features: {},
  production: {
    since: '2026-12-02T10:00:00.000Z',
    why: 'The stage counted as production when an earlier release came back.'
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
    s3: s3With(deployedConfig('non-production')),
    ecs: fakeClient({
      DescribeServicesCommand: () => ({
        services: [
          {
            taskDefinition: TASK_DEFINITION,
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
          // The app reserves nothing; a sidecar reserves 512 CPU units, which a smaller task must still hold.
          containerDefinitions: [
            {
              environment: [{ name: 'DATABASE_URL', value: ENV_VALUE }],
              secrets: [{ name: 'KEY', valueFrom: SECRET }]
            },
            { name: 'sidecar', cpu: 512 }
          ]
        }
      }),
      // One deployment in the window, of today's size: the size held since it started.
      ListServiceDeploymentsCommand: () => ({
        serviceDeployments: [
          { targetServiceRevisionArn: 'rev-1', startedAt: new Date('2026-11-28T09:00:00Z'), status: 'SUCCESSFUL' }
        ]
      }),
      DescribeServiceRevisionsCommand: () => ({
        serviceRevisions: [
          { serviceRevisionArn: 'rev-1', taskDefinition: TASK_DEFINITION, containerImages: [{ image: SECRET }] }
        ]
      })
    }),
    httpApis: fakeClient({
      GetApiCommand: () => ({ ApiId: 'a1b2c3', CreatedDate: new Date('2026-06-01T00:00:00Z'), Name: SECRET })
    }),
    applicationAutoScaling: fakeClient({}),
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
            StorageType: 'gp3',
            DeletionProtection: false,
            InstanceCreateTime: new Date('2026-06-01T00:00:00Z'),
            MasterUsername: SECRET
          }
        ]
      }),
      // Two pages: the class change is on the second, so a scan that reads only the first misses it.
      DescribeEventsCommand: (input) =>
        input.Marker === 'page-2'
          ? {
              Events: [
                {
                  Date: new Date('2026-11-25T10:00:00Z'),
                  Message: 'Finished applying modification to DB instance class'
                }
              ]
            }
          : {
              Events: [{ Date: new Date('2026-11-20T10:00:00Z'), Message: 'Backing up DB instance' }],
              Marker: 'page-2'
            }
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

const NOT_CONNECTED: ConsoleStageTypes = { state: 'not-connected' };

describe('readStageFacts', () => {
  const readAll = (scanClients = clients(), consoleStageTypes: ConsoleStageTypes = NOT_CONNECTED) =>
    readStageFacts({
      clients: scanClients,
      stack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date('2026-12-01T12:00:00Z'),
      windowDays: 14,
      consoleStageTypes
    });
  const read = async (scanClients = clients(), consoleStageTypes: ConsoleStageTypes = NOT_CONNECTED) =>
    (await readAll(scanClients, consoleStageTypes)).facts;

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
        containerCpuUnits: 512,
        architecture: 'x86_64',
        publicIp: true,
        autoscaling: false,
        minCount: null,
        deploymentController: 'ecs',
        sizeSince: '2026-11-28T09:00:00.000Z'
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
      auroraStorage: null,
      instances: [
        {
          role: 'standalone',
          instanceClass: 'db.t4g.micro',
          multiAz: true,
          classSince: '2026-11-25T10:00:00.000Z',
          storage: { gib: 20, type: 'gp3' }
        }
      ]
    });
    expect(facts.natGateways).toEqual([
      { natGatewayId: 'nat-0abc', createdAt: '2026-06-02T00:00:00.000Z', managedByStacktape: true }
    ]);
    expect(facts.logGroups[0]).toMatchObject({
      resourceName: 'api',
      retentionConfigPath: ['resources', 'api', 'properties', 'logging', 'retentionDays'],
      retentionDays: 90
    });
    expect(facts.httpApis).toEqual([{ resourceName: 'api', apiId: 'a1b2c3', createdAt: '2026-06-01T00:00:00.000Z' }]);
    expect(facts.notScanned).toEqual([{ resourceName: 'files', resourceType: 'bucket' }]);
    expect(facts.unreadable).toEqual([]);
  });

  test('the stage type comes from stageType in the deployed config, and says so', async () => {
    const facts = await read();
    expect(facts.stageType).toEqual({ type: 'non-production', source: 'explicit' });
  });

  test("the stage's production mark outweighs a deployed config that says non-production", async () => {
    const facts = await read(clients({ s3: s3With(deployedConfig('non-production'), MARKED_STATE) }));
    expect(facts.stageType).toEqual({
      type: 'production',
      source: 'marked',
      detail: 'The stage counted as production when an earlier release came back.'
    });
  });

  test('the scan reads the state record where the runtime keeps it', () => {
    expect(STAGE_STATE_KEY).toBe(STAGE_STATE_S3_KEY);
  });

  test('a state record that cannot be read makes the stage production', async () => {
    const facts = await read(clients({ s3: s3With(deployedConfig('non-production'), '{not json') }));
    expect(facts.stageType).toMatchObject({ type: 'production', source: 'unreadable' });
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

  test('the deployed config is kept for the estimate and never reaches the facts', async () => {
    const { deployed, sharedNetwork } = await readAll();
    expect(deployed.state).toBe('read');
    expect(sharedNetwork).toBe(true);
  });

  test('nothing from the deployed config reaches a stream, even when its YAML makes the parser warn', async () => {
    const written: string[] = [];
    const record = (...parts: unknown[]) => {
      written.push(parts.map(String).join(' '));
    };
    const spies = [
      spyOn(process, 'emitWarning').mockImplementation(record),
      spyOn(console, 'warn').mockImplementation(record),
      spyOn(console, 'error').mockImplementation(record),
      spyOn(console, 'log').mockImplementation(record),
      spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        record(chunk);
        return true;
      })
    ];
    let facts;
    try {
      facts = await read(clients({ s3: s3With(deployedConfig(null)) }));
      // An invalid file says where it is broken, never what the line says.
      await read(clients({ s3: s3With(`resources:\n  api: [${ENV_VALUE}\n`) }));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(written.join('\n')).not.toContain(ENV_VALUE);
    expect(JSON.stringify(facts)).not.toContain(ENV_VALUE);
  });

  test('a deployed config that cannot be read makes the stage production, whatever its name', async () => {
    const facts = await read(clients({ s3: fakeClient({}) }));
    expect(facts.stageType).toEqual({
      type: 'production',
      source: 'unreadable',
      detail: 'the deployed config could not be read (Unexpected)'
    });
  });

  test('in an account that is not connected and without stageType, the name decides', async () => {
    const facts = await read(clients({ s3: s3With(deployedConfig(null)) }));
    expect(facts.stageType).toEqual({ type: 'non-production', source: 'name' });
  });

  test('the type chosen in the Console wins over the name', async () => {
    const facts = await read(clients({ s3: s3With(deployedConfig(null)) }), {
      state: 'read',
      projectFound: true,
      projectScoped: false,
      deployedStageTypes: {},
      consoleStageTypes: { dev: 'production' },
      unreadableStages: []
    });
    expect(facts.stageType).toEqual({ type: 'production', source: 'console' });
  });

  test('a member who cannot see the project gets production, not the name', async () => {
    const facts = await read(clients({ s3: s3With(deployedConfig(null)) }), {
      state: 'read',
      projectFound: false,
      projectScoped: true,
      deployedStageTypes: {},
      consoleStageTypes: {},
      unreadableStages: []
    });
    expect(facts.stageType).toMatchObject({ type: 'production', source: 'unreadable' });
  });

  test('an entry point the scan could not read or does not count is a gap, so sleep is never priced on it', async () => {
    const base = clients();
    const withEntryPoints = fakeClient({
      ListStackResourcesCommand: async (input) => {
        const page = (await (base.cloudFormation as ReturnType<typeof fakeClient>).send({
          constructor: { name: 'ListStackResourcesCommand' },
          input
        })) as { StackResourceSummaries: object[] };
        return {
          StackResourceSummaries: [
            ...page.StackResourceSummaries,
            {
              LogicalResourceId: 'WebLoadBalancer',
              PhysicalResourceId: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/shop-dev/abc',
              ResourceType: 'AWS::ElasticLoadBalancingV2::LoadBalancer'
            },
            { LogicalResourceId: 'SiteCdn', PhysicalResourceId: 'E123', ResourceType: 'AWS::CloudFront::Distribution' }
          ]
        };
      }
    });
    const denied = fakeClient({
      DescribeLoadBalancersCommand: () => {
        throw Object.assign(new Error('denied'), { name: 'AccessDenied' });
      }
    });
    const facts = await read(clients({ cloudFormation: withEntryPoints, loadBalancers: denied }));
    expect(facts.entryPointGaps).toEqual([
      'a load balancer could not be read',
      'the CloudFront distribution SiteCdn is not counted'
    ]);
    expect((await read()).entryPointGaps).toEqual([]);
  });

  test('a stage name never makes a stage a preview', async () => {
    const facts = await read();
    expect(facts.preview).toBe(false);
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
    expect(Object.keys(result.series)).toEqual(['service:api|cpuMaxPercent']);
    expect(result.series['service:api|cpuMaxPercent']?.values[22]).toBe(42);
    // Refused is unknown, never a series of zeros.
    expect(result.unreadable).toEqual(['service:api|memoryMaxPercent']);
  });
});

describe('decideStageType (review P1-2)', () => {
  const read = (stageType?: unknown) => ({
    state: 'read' as const,
    config: { resources: {} },
    declaredStageType:
      stageType === undefined ? { state: 'absent' as const } : { state: 'present' as const, value: stageType },
    pricedDirectives: []
  });
  const consoleWith = (deployedStageTypes: Record<string, string>): ConsoleStageTypes => ({
    state: 'read',
    projectFound: true,
    projectScoped: false,
    deployedStageTypes,
    consoleStageTypes: {},
    unreadableStages: []
  });

  test('a declared stage type that is not one (an unresolved directive) makes `dev` production', () => {
    expect(
      decideStageType({ stage: 'dev', projectName: 'shop', deployed: read("$CfOutput('x')"), console: NOT_CONNECTED })
    ).toMatchObject({ type: 'production', source: 'unreadable' });
  });

  test('an unreadable deployed config wins over an old recorded non-production type', () => {
    expect(
      decideStageType({
        stage: 'dev',
        projectName: 'shop',
        deployed: { state: 'unreadable', reason: 'the deployed config could not be read (AccessDenied)' },
        console: consoleWith({ dev: 'non-production' })
      })
    ).toMatchObject({ type: 'production', source: 'unreadable' });
  });

  test('no stored config says nothing: the recorded type, then the name, decide', () => {
    const absent = { state: 'absent' as const, reason: 'the deployed config is no longer stored' };
    expect(
      decideStageType({
        stage: 'main',
        projectName: 'shop',
        deployed: absent,
        console: consoleWith({ main: 'non-production' })
      })
    ).toEqual({ type: 'non-production', source: 'explicit' });
    expect(
      decideStageType({ stage: 'dev', projectName: 'shop', deployed: absent, console: NOT_CONNECTED })
    ).toMatchObject({
      type: 'non-production',
      source: 'name'
    });
  });

  test('a stage named like an object property reads nothing inherited from the Console record', () => {
    for (const stage of ['__proto__', 'constructor', 'prototype']) {
      expect(decideStageType({ stage, projectName: 'shop', deployed: read(), console: consoleWith({}) }).type).toBe(
        'production'
      );
    }
  });

  test('an empty stored config is read but unusable: production, before the Console or the name (re-check P1-2)', () => {
    const empty = deployedConfigOf({ state: 'read', text: '' }, parseYamlQuietly);
    expect(empty.state).toBe('unreadable');
    expect(
      decideStageType({
        stage: 'dev',
        projectName: 'shop',
        deployed: empty,
        console: consoleWith({ dev: 'non-production' })
      })
    ).toMatchObject({ type: 'production', source: 'unreadable' });
  });

  test('a stored stage type the Console does not recognize counts as production (re-check P1-2)', () => {
    const absent = { state: 'absent' as const, reason: 'the deployed config is no longer stored' };
    expect(
      decideStageType({
        stage: 'dev',
        projectName: 'shop',
        deployed: absent,
        console: { ...consoleWith({}), unreadableStages: ['dev'] } as ConsoleStageTypes
      })
    ).toMatchObject({ type: 'production', source: 'unreadable' });
  });

  test("another account's stage of the same name takes no type from this organization (re-check: foreign settings)", () => {
    // Signed into A, which marked its own `staging` non-production; scanning B's production `staging` stack, whose
    // config is not stored. A's setting must not make B's stage non-production.
    const data = {
      isProjectScoped: false,
      connectedAwsAccounts: [
        {
          id: 'c1',
          organizationId: 'a',
          name: 'a',
          awsAccountId: '111111111111',
          state: 'ACTIVE',
          primaryRegions: [],
          defaultRegion: null,
          connectionMode: 'BASIC',
          deleted: false
        }
      ],
      projects: [
        {
          id: 'p',
          organizationId: 'a',
          name: 'shop',
          configPath: null,
          defaultRegion: null,
          consoleStageTypes: { staging: 'production' }
        }
      ]
    } as unknown as Parameters<typeof consoleStageTypesFor>[0]['data'];
    const absent = { state: 'absent' as const, reason: 'the deployed config is no longer stored' };
    const own = consoleStageTypesFor({ data, projectName: 'shop', awsAccountId: '111111111111' });
    const foreign = consoleStageTypesFor({ data, projectName: 'shop', awsAccountId: '222222222222' });
    expect(foreign).toEqual({ state: 'not-connected' });
    expect(decideStageType({ stage: 'staging', projectName: 'shop', deployed: absent, console: own })).toEqual({
      type: 'production',
      source: 'console'
    });
    // B's stage is judged without A's settings.
    expect(decideStageType({ stage: 'staging', projectName: 'shop', deployed: absent, console: foreign }).source).toBe(
      'name'
    );
  });
});

describe('the stage estimate of stacktape cost', () => {
  /** The rules run in the Console API and are tested there; here only what the scan sends them matters. */
  const withoutRules = {
    runRules: async () => ({ proposed: [], tooLittleHistory: [] }),
    supportsEdit: () => true
  };
  /** As authored: the stored config keeps its directives, so the scan sees `$Secret()` and `$ResourceParam()`. */
  const REALISTIC_CONFIG = `serviceName: shop
stackConfig:
  stageType: non-production
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: stacktape-image-buildpack
        properties:
          entryfilePath: src/index.ts
      resources:
        cpu: 1
        memory: 2048
      environment:
        - name: DATABASE_URL
          value: $ResourceParam('db', 'connectionString')
        - name: STRIPE_KEY
          value: $Secret('stripe-key')
      connectTo:
        - db
  worker:
    type: function
    properties:
      packaging:
        type: stacktape-lambda-buildpack
        properties:
          entryfilePath: src/worker.ts
      memory: 1024
  db:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: $Secret('db-password')
      engine:
        type: postgres
        properties:
          primaryInstance:
            instanceSize: db.t4g.micro
            multiAz: true
  files:
    type: bucket
`;

  test('a stage whose database password comes from $Secret() gets an estimate from its deployed config', async () => {
    const prices = await loadPriceSnapshot();
    const { stage } = await scanStage({
      clients: clients({
        s3: s3With(REALISTIC_CONFIG),
        cloudWatch: fakeClient({ GetMetricDataCommand: () => ({ MetricDataResults: [] }) })
      }),
      prices,
      stack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date('2026-12-01T12:00:00Z'),
      consoleStageTypes: NOT_CONNECTED,
      ...withoutRules
    });
    expect(stage.estimate.basis).not.toBe('unavailable');
    expect(JSON.stringify(stage)).not.toContain('db-password');
  });

  test('a failed promotion: the rules are told a stage the runtime counts as production is production', async () => {
    const prices = await loadPriceSnapshot();
    const stageTypeSent = async (stateRecord?: string) => {
      let sent: unknown;
      const { stage } = await scanStage({
        clients: clients({
          s3: s3With(REALISTIC_CONFIG, stateRecord),
          cloudWatch: fakeClient({ GetMetricDataCommand: () => ({ MetricDataResults: [] }) })
        }),
        prices,
        stack,
        awsAccountId: '111111111111',
        region: 'eu-west-1',
        takenAt: new Date('2026-12-01T12:00:00Z'),
        consoleStageTypes: NOT_CONNECTED,
        runRules: async (input) => {
          sent = input.stageType;
          return { proposed: [], tooLittleHistory: [] };
        },
        supportsEdit: () => true
      });
      expect(stage.stageType).toMatchObject(sent as object);
      return sent;
    };
    // The restored config says non-production: without a mark, changes allowed only there may be offered.
    expect(await stageTypeSent()).toEqual({ type: 'non-production', source: 'explicit' });
    expect(await stageTypeSent(MARKED_STATE)).toEqual({ type: 'production', source: 'marked' });
  });

  test('what is sent to the rules passes the API schema and holds no environment value, secret or config text', async () => {
    const prices = await loadPriceSnapshot();
    let sent: unknown;
    await scanStage({
      clients: clients({
        s3: s3With(REALISTIC_CONFIG),
        cloudWatch: fakeClient({ GetMetricDataCommand: () => ({ MetricDataResults: [] }) })
      }),
      prices,
      stack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date('2026-12-01T12:00:00Z'),
      consoleStageTypes: NOT_CONNECTED,
      runRules: async (input) => {
        sent = JSON.parse(JSON.stringify(input));
        return { proposed: [], tooLittleHistory: [] };
      },
      supportsEdit: () => true
    });
    // The schema is strict: a field it does not list would be refused here.
    expect(stageSavingsInputSchema.parse(sent)).toEqual(sent as never);
    const text = JSON.stringify(sent);
    for (const secret of [SECRET, ENV_VALUE, 'STRIPE_KEY', 'stripe-key', 'db-password', 'src/index.ts'])
      expect(text).not.toContain(secret);
  });

  test("on a stage that already sleeps, the rules and the cost lines get the sleep's awake hours", async () => {
    const prices = await loadPriceSnapshot();
    // The deployed sleep workflow, and the config's awake hours: weekdays 08:00 to 19:00.
    const sleepingStack: ScannedStack = {
      ...stack,
      stackInfo: {
        ...stack.stackInfo!,
        resources: {
          ...stack.stackInfo!.resources,
          stpStagePower: {
            resourceType: 'durable-workflow',
            referencableParams: {},
            links: {},
            outputs: { stacktapeFeature: 'stage-power' },
            cloudformationChildResources: {}
          }
        }
      } as unknown as ScannedStack['stackInfo']
    };
    const config = REALISTIC_CONFIG.replace(
      'stackConfig:\n  stageType: non-production\n',
      "stackConfig:\n  stageType: non-production\n  sleep:\n    awakeHours:\n      timezone: Europe/Prague\n      from: '08:00'\n      to: '19:00'\n"
    );
    const { snapshot, scenario } = await scanStage({
      clients: clients({
        s3: s3With(config),
        cloudWatch: fakeClient({ GetMetricDataCommand: () => ({ MetricDataResults: [] }) })
      }),
      prices,
      stack: sleepingStack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date('2026-12-01T12:00:00Z'),
      consoleStageTypes: NOT_CONNECTED,
      ...withoutRules
    });
    // 11 hours on weekdays, with the wake that starts 12 minutes before 08:00 (a database has to start) and 7 minutes of
    // going to sleep.
    const awakeShare = (5 * (11 + 19 / 60)) / 168;
    expect(snapshot.existingSleep).toEqual({ awakeShare, whenIdle: false });
    const lines = new Map(scenario.before.lines.map((line) => [line.productName, line.quantityPerMonth]));
    expect(lines.get('RDS-instance-multi-az-db.t4g.micro-postgres')).toBeCloseTo(720 * awakeShare, 6);
    // Storage bills all month.
    expect(lines.get('RDS-gp3-storage-multi-az-postgres')).toBe(20);
  });

  test("a sleeping stage's service is priced for its awake hours, also when the scan finds it asleep", async () => {
    const prices = await loadPriceSnapshot();
    const sleepingStack: ScannedStack = {
      ...stack,
      stackInfo: {
        ...stack.stackInfo!,
        resources: {
          ...stack.stackInfo!.resources,
          stpStagePower: {
            resourceType: 'durable-workflow',
            referencableParams: {},
            links: {},
            outputs: { stacktapeFeature: 'stage-power' },
            cloudformationChildResources: {}
          }
        }
      } as unknown as ScannedStack['stackInfo']
    };
    const config = REALISTIC_CONFIG.replace(
      'stackConfig:\n  stageType: non-production\n',
      "stackConfig:\n  stageType: non-production\n  sleep:\n    awakeHours:\n      timezone: Europe/Prague\n      from: '08:00'\n      to: '19:00'\n"
    );
    const base = clients();
    // While asleep, the sleep has set the service's task count to 0.
    const ecsWithCount = (desiredCount: number) =>
      fakeClient({
        DescribeServicesCommand: async (input) => {
          const { services } = (await base.ecs.send({
            constructor: { name: 'DescribeServicesCommand' },
            input
          } as never)) as unknown as { services: Array<Record<string, unknown>> };
          return { services: services.map((service) => ({ ...service, desiredCount })) };
        },
        DescribeTaskDefinitionCommand: (input) =>
          base.ecs.send({ constructor: { name: 'DescribeTaskDefinitionCommand' }, input } as never),
        ListServiceDeploymentsCommand: (input) =>
          base.ecs.send({ constructor: { name: 'ListServiceDeploymentsCommand' }, input } as never),
        DescribeServiceRevisionsCommand: (input) =>
          base.ecs.send({ constructor: { name: 'DescribeServiceRevisionsCommand' }, input } as never)
      });
    const scan = (desiredCount: number) =>
      scanStage({
        clients: clients({
          s3: s3With(config),
          ecs: ecsWithCount(desiredCount),
          cloudWatch: fakeClient({ GetMetricDataCommand: () => ({ MetricDataResults: [] }) })
        }),
        prices,
        stack: sleepingStack,
        awsAccountId: '111111111111',
        region: 'eu-west-1',
        takenAt: new Date('2026-12-01T12:00:00Z'),
        consoleStageTypes: NOT_CONNECTED,
        ...withoutRules
      });
    // 11 hours on weekdays, with the wake that starts 12 minutes before 08:00 (a database has to start) and 7 minutes of
    // going to sleep.
    const awakeShare = (5 * (11 + 19 / 60)) / 168;
    const awake = await scan(1);
    const asleep = await scan(0);
    const taskLines = (result: Awaited<ReturnType<typeof scan>>) =>
      result.scenario.before.lines.filter((line) => line.resourceName === 'api');
    expect(awake.snapshot.asleepAtScan).toBeUndefined();
    expect(asleep.snapshot.asleepAtScan).toEqual(['api']);
    const vcpu = taskLines(awake).find((line) => line.id === 'api:fargate-vcpu');
    expect(vcpu?.quantityPerMonth).toBeCloseTo(720 * awakeShare, 6);
    expect(vcpu?.sleepShare).toBeCloseTo(awakeShare, 6);
    expect(taskLines(asleep)).toEqual(taskLines(awake));
    // The scaled lines do not read as a task count different from the config.
    expect(asleep.stage.estimate).toMatchObject({ basis: 'deployed-config' });
  });

  test('what connects to what comes from the deployed config, so sleep is priced as the deploy would plan it', async () => {
    const prices = await loadPriceSnapshot();
    const { snapshot } = await scanStage({
      clients: clients({
        s3: s3With(REALISTIC_CONFIG),
        cloudWatch: fakeClient({ GetMetricDataCommand: () => ({ MetricDataResults: [] }) })
      }),
      prices,
      stack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date('2026-12-01T12:00:00Z'),
      consoleStageTypes: NOT_CONNECTED,
      ...withoutRules
    });
    expect(snapshot.connections).toEqual({
      connectTo: { api: ['db'], worker: [], db: [], files: [] },
      keepAwake: []
    });
  });
});
