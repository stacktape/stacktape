import { describe, expect, test } from 'bun:test';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { service as fargateService, snapshot, TAKEN_AT } from './__fixtures__/snapshot';
import { createConfigEditSupport } from './edit-support';
import { FINDING_TEXT_LIMITS } from './findings';
import { runCostRules } from './rules';
import {
  readDeployedConfigText,
  readStageFacts,
  recordingFailures,
  type CostScanApi,
  type CostScanOperation,
  type CostScanSend,
  type ScannedStack
} from './stage-reads';
import { deployedConfigOf } from './stage-scan';

/** Names a stack's resources could have that are also properties of every plain object. */
const RESERVED = ['__proto__', 'constructor', 'prototype'] as const;

const fail = (name: string) => () => {
  throw Object.assign(new Error('refused'), { name });
};

/** A send that answers from `answers` and fails anything else, as the account would refuse it. */
const sendOf = (
  answers: Partial<{ [Operation in CostScanOperation]: (input: CostScanApi[Operation]['input']) => unknown }>
) =>
  (async (operation: CostScanOperation, input: never) => {
    const answer = answers[operation] as ((input: never) => unknown) | undefined;
    if (!answer) throw Object.assign(new Error(`unexpected ${operation}`), { name: 'Unexpected' });
    return answer(input);
  }) as CostScanSend;

const service = (resourceName: string) => ({
  resourceType: 'worker-service',
  referencableParams: {},
  links: {},
  outputs: {},
  cloudformationChildResources: { [`${resourceName}Service`]: { cloudformationResourceType: 'AWS::ECS::Service' } }
});

const stackWith = (names: readonly string[]): ScannedStack => {
  const resources: Record<string, unknown> = Object.create(null);
  for (const name of names) Object.defineProperty(resources, name, { value: service(name), enumerable: true });
  return {
    stackName: 'shop-dev',
    stackId: 'arn:aws:cloudformation:eu-west-1:111111111111:stack/shop-dev/1',
    projectName: 'shop',
    stage: 'dev',
    createdAt: '2026-06-01T00:00:00.000Z',
    lastUpdatedAt: '2026-11-01T00:00:00.000Z',
    deploymentVersion: '7',
    stackInfo: {
      metadata: { deploymentBucket: { showDuringPrint: false, value: 'stp-deployment-bucket-x' } },
      customOutputs: {},
      resources
    } as unknown as ScannedStack['stackInfo']
  };
};

const accountWith = (names: readonly string[], overrides: Parameters<typeof sendOf>[0] = {}) =>
  sendOf({
    'cloudformation:ListStackResources': () => ({
      StackResourceSummaries: names.map((name) => ({
        LogicalResourceId: `${name}Service`,
        PhysicalResourceId: `arn:aws:ecs:eu-west-1:111111111111:service/shop-dev-cluster/${encodeURIComponent(name)}`,
        ResourceType: 'AWS::ECS::Service'
      }))
    }),
    'ecs:DescribeServices': () => ({
      services: [{ taskDefinition: 'td:1', launchType: 'FARGATE', desiredCount: 1, createdAt: new Date(TAKEN_AT) }]
    }),
    'ecs:DescribeTaskDefinition': () => ({
      taskDefinition: { cpu: '1024', memory: '2048', containerDefinitions: [{ cpu: 0 }] }
    }),
    'ecs:ListServiceDeployments': () => ({ serviceDeployments: [] }),
    ...overrides
  });

const read = (send: CostScanSend, names: readonly string[]) =>
  readStageFacts({
    send,
    stack: stackWith(names),
    awsAccountId: '111111111111',
    region: 'eu-west-1',
    takenAt: new Date(TAKEN_AT),
    windowDays: 14,
    stageType: { type: 'non-production', source: 'name' }
  });

describe('a read that failed is known to the caller (review P1-1)', () => {
  test('a denied deployment history leaves the facts readable and names the failed operation', async () => {
    const { send, failures } = recordingFailures(
      accountWith(['api'], { 'ecs:ListServiceDeployments': fail('AccessDeniedException') })
    );
    const { facts } = await read(send, ['api']);
    // The CLI still reports what it could read: the service, with an unknown size history.
    expect(facts.containerServices.map(({ resourceName, sizeSince }) => [resourceName, sizeSince])).toEqual([
      ['api', null]
    ]);
    // The Console sees the failure, so a scan with it is partial and retires nothing.
    expect(failures).toEqual(['ecs:ListServiceDeployments: AccessDeniedException']);
  });
});

describe('how other resources find a service’s tasks (Astra P0 5, P0 6)', () => {
  const discoveryOf = async (fields: Record<string, unknown>) => {
    const send = accountWith(['api'], {
      'ecs:DescribeServices': () => ({
        services: [
          { taskDefinition: 'td:1', launchType: 'FARGATE', desiredCount: 1, createdAt: new Date(TAKEN_AT), ...fields }
        ]
      })
    });
    return (await read(send, ['api'])).facts.containerServices[0]?.serviceDiscovery;
  };

  test('a Cloud Map registry (behind an HTTP API), Service Connect, or neither', async () => {
    expect(await discoveryOf({ serviceRegistries: [{ registryArn: 'arn:aws:servicediscovery:x' }] })).toBe('cloud-map');
    expect(
      await discoveryOf({ deployments: [{ status: 'PRIMARY', serviceConnectConfiguration: { enabled: true } }] })
    ).toBe('service-connect');
    expect(await discoveryOf({})).toBeNull();
  });
});

const configOf = (stackConfig: unknown) =>
  deployedConfigOf({ state: 'read', text: JSON.stringify({ stackConfig, resources: {} }) }, JSON.parse);

describe('the stored config (review P1-3)', () => {
  const stack = stackWith(['api']);
  test('NoSuchKey is known to be absent, not a failure; a refusal is a failure', async () => {
    expect(await readDeployedConfigText(sendOf({ 's3:GetObject': fail('NoSuchKey') }), stack)).toEqual({
      state: 'absent',
      reason: 'the deployed config is no longer stored'
    });
    expect(await readDeployedConfigText(sendOf({ 's3:GetObject': fail('SlowDown') }), stack)).toMatchObject({
      state: 'unreadable',
      failedRead: 'SlowDown'
    });
  });

  test('a 403 is checked with a listing of that one key: empty is absent, listed or refused is unreadable (re-check P1-3)', async () => {
    const denied = fail('AccessDenied');
    expect(
      await readDeployedConfigText(
        sendOf({ 's3:GetObject': denied, 's3:ListObjectsV2': () => ({ Contents: [] }) }),
        stack
      )
    ).toEqual({ state: 'absent', reason: 'the deployed config is no longer stored' });
    expect(
      await readDeployedConfigText(
        sendOf({ 's3:GetObject': denied, 's3:ListObjectsV2': (input) => ({ Contents: [{ Key: input.Prefix }] }) }),
        stack
      )
    ).toMatchObject({ state: 'unreadable', failedRead: 'AccessDenied' });
    expect(
      await readDeployedConfigText(sendOf({ 's3:GetObject': denied, 's3:ListObjectsV2': fail('AccessDenied') }), stack)
    ).toMatchObject({ state: 'unreadable', failedRead: 'AccessDenied, listing AccessDenied' });
  });

  test('an empty stored config is read, not absent, so nothing about the stage is taken from it (re-check P1-2)', async () => {
    const empty = await readDeployedConfigText(
      sendOf({ 's3:GetObject': () => ({ Body: { transformToString: async () => '' } }) }),
      stack
    );
    expect(empty).toEqual({ state: 'read', text: '' });
    expect(deployedConfigOf(empty, JSON.parse).state).toBe('unreadable');
  });

  test('a declared stage type is kept as written, so an unreadable one can be told from none (review P1-2)', () => {
    expect(configOf({ stageType: "$CfOutput('x')" })).toMatchObject({
      declaredStageType: { state: 'present', value: "$CfOutput('x')" }
    });
    expect(configOf({})).toMatchObject({ declaredStageType: { state: 'absent' } });
  });
});

describe('names that are properties of every object never reach a prototype (review P1-6)', () => {
  test('the scan reads resources named __proto__, constructor and prototype as resources', async () => {
    const { facts } = await read(accountWith(RESERVED), RESERVED);
    expect(facts.containerServices.map(({ resourceName }) => resourceName).toSorted()).toEqual(
      [...RESERVED].toSorted()
    );
    expect(Object.prototype).not.toHaveProperty('type');
    expect(({} as Record<string, unknown>).resourceType).toBeUndefined();
  });

  test('the edit probe builds a fresh own-property config for every probe and touches no shared object', () => {
    const seen: unknown[] = [];
    const supports = createConfigEditSupport({
      safeParse: (value) => {
        seen.push(value);
        return {};
      }
    });
    for (const name of RESERVED) {
      expect(
        supports({
          resourceType: 'web-service',
          path: ['resources', name, 'properties', 'resources', 'cpu'],
          value: 0.5
        })
      ).toBe(true);
    }
    expect(({} as Record<string, unknown>).properties).toBeUndefined();
    expect(({} as Record<string, unknown>).type).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('resources');
    expect(seen).toHaveLength(3);
    // Each probe holds only its own resource, as an own property.
    const [first, second] = seen as Array<{ resources: Record<string, unknown> }>;
    expect(Object.keys(first!.resources)).toEqual(['__proto__']);
    expect(Object.keys(second!.resources)).toEqual(['constructor']);
  });
});

describe('a finding’s text fits what the Console stores (review P1-4)', () => {
  test('twelve uncounted entry points give a short summary that names a few and counts the rest', () => {
    const gaps = Array.from({ length: 12 }, (_, index) => `the REST API rest${index} is not counted`);
    const findings = runCostRules(snapshot({ containerServices: [fargateService()], entryPointGaps: gaps }), {
      supportsEdit: () => true
    });
    const sleep = findings.find(({ ruleId }) => ruleId === 'non-production-always-on');
    expect(sleep?.evidence.summary).toContain('and 9 more');
    for (const finding of findings) {
      expect(finding.evidence.summary.length).toBeLessThanOrEqual(FINDING_TEXT_LIMITS.summary);
      expect(finding.title.length).toBeLessThanOrEqual(FINDING_TEXT_LIMITS.title);
    }
  });
});

describe('what decides a smaller database class and a bastion (recorded in eu-west-1, 2 Dec 2026)', () => {
  /** `DescribeOrderableDBInstanceOptions` for PostgreSQL 18.7 and `db.t4g.small`, the fields the scan reads. */
  const ORDERABLE_T4G_SMALL = {
    OrderableDBInstanceOptions: [
      { StorageType: 'gp2', MultiAZCapable: true, MinStorageSize: 20, MaxStorageSize: 16384 },
      { StorageType: 'gp3', MultiAZCapable: true, MinStorageSize: 20, MaxStorageSize: 16384 },
      { StorageType: 'io1', MultiAZCapable: true, MinStorageSize: 100, MaxStorageSize: 16384 },
      { StorageType: 'io2', MultiAZCapable: true, MinStorageSize: 100, MaxStorageSize: 16384 }
    ]
  };
  /** `DescribeInstanceTypes`: the EBS-optimized baselines of the EC2 equivalents. */
  const INSTANCE_TYPES: Record<string, unknown> = {
    't4g.small': { BaselineThroughputInMBps: 21.75, BaselineIops: 1000 },
    't4g.micro': { BaselineThroughputInMBps: 10.875, BaselineIops: 500 }
  };
  const stack: ScannedStack = {
    ...stackWith([]),
    stackInfo: {
      metadata: { deploymentBucket: { showDuringPrint: false, value: 'stp-deployment-bucket-x' } },
      customOutputs: {},
      resources: {
        db: {
          resourceType: 'relational-database',
          referencableParams: {},
          links: {},
          outputs: {},
          cloudformationChildResources: { DbInstance: { cloudformationResourceType: 'AWS::RDS::DBInstance' } }
        },
        jump: {
          resourceType: 'bastion',
          referencableParams: {},
          links: {},
          outputs: {},
          cloudformationChildResources: {
            JumpAsg: { cloudformationResourceType: 'AWS::AutoScaling::AutoScalingGroup' }
          }
        }
      }
    } as unknown as ScannedStack['stackInfo']
  };
  const account = (overrides: Parameters<typeof sendOf>[0] = {}, allocatedGib = 20) =>
    sendOf({
      'cloudformation:ListStackResources': () => ({
        StackResourceSummaries: [
          { LogicalResourceId: 'DbInstance', PhysicalResourceId: 'shop-dev-db', ResourceType: 'AWS::RDS::DBInstance' },
          {
            LogicalResourceId: 'JumpAsg',
            PhysicalResourceId: 'shop-dev-jump',
            ResourceType: 'AWS::AutoScaling::AutoScalingGroup'
          }
        ]
      }),
      'rds:DescribeDBInstances': () => ({
        DBInstances: [
          {
            DBInstanceIdentifier: 'shop-dev-db',
            DBInstanceClass: 'db.t4g.medium',
            Engine: 'postgres',
            EngineVersion: '18.7',
            LicenseModel: 'postgresql-license',
            MultiAZ: false,
            AllocatedStorage: allocatedGib,
            StorageType: 'gp3',
            InstanceCreateTime: new Date('2026-06-01T00:00:00.000Z')
          }
        ]
      }),
      'rds:DescribeEvents': () => ({ Events: [] }),
      // db.t4g.small is offered; db.t4g.micro answers as AWS does for a class it does not offer.
      'rds:DescribeOrderableDBInstanceOptions': (input) =>
        input.DBInstanceClass === 'db.t4g.small' ? ORDERABLE_T4G_SMALL : { OrderableDBInstanceOptions: [] },
      'ec2:DescribeInstanceTypes': (input) => {
        const ebs = INSTANCE_TYPES[input.InstanceTypes[0]!];
        if (!ebs) throw Object.assign(new Error('refused'), { name: 'InvalidInstanceType' });
        return { InstanceTypes: [{ InstanceType: input.InstanceTypes[0], EbsInfo: { EbsOptimizedInfo: ebs } }] };
      },
      'autoscaling:DescribeAutoScalingGroups': () => ({
        AutoScalingGroups: [{ Instances: [{ InstanceType: 't3.micro' }] }]
      }),
      ...overrides
    });
  const readStage = (send: CostScanSend) =>
    readStageFacts({
      send,
      stack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date(TAKEN_AT),
      windowDays: 14,
      stageType: { type: 'non-production', source: 'name' }
    });

  test('each smaller class with whether AWS offers it for the engine version and storage, and its EBS baseline', async () => {
    const { facts } = await readStage(account());
    expect(facts.databases[0]?.instances[0]?.smallerClasses).toEqual([
      { instanceClass: 'db.t4g.small', orderable: true, ebsBaseline: { throughputMBps: 21.75, iops: 1000 } },
      { instanceClass: 'db.t4g.micro', orderable: false, ebsBaseline: { throughputMBps: 10.875, iops: 500 } }
    ]);
    expect(facts.databases[0]?.autoResize).toBeNull();
    expect(facts.bastions).toEqual([{ resourceName: 'jump', instanceTypes: ['t3.micro'] }]);
    expect(facts.notScanned).toEqual([]);
  });

  test('a caller that does not wire the class reads (the Console today) gets no smaller classes, and the database stays', async () => {
    const { facts } = await readStage(
      account({ 'rds:DescribeOrderableDBInstanceOptions': fail('CostScanReadNotWired') })
    );
    expect(facts.databases[0]?.instances[0]?.instanceClass).toBe('db.t4g.medium');
    expect(facts.databases[0]?.instances[0]?.smallerClasses).toBeUndefined();
  });

  test('a stage asleep: the bastion and NAT groups have no instance, and the empty NAT groups are counted', async () => {
    const natGroup = cfLogicalNames.natInstanceAutoscalingGroup(0);
    const { facts } = await readStage(
      account({
        'cloudformation:ListStackResources': () => ({
          StackResourceSummaries: [
            {
              LogicalResourceId: 'JumpAsg',
              PhysicalResourceId: 'shop-dev-jump',
              ResourceType: 'AWS::AutoScaling::AutoScalingGroup'
            },
            {
              LogicalResourceId: natGroup,
              PhysicalResourceId: 'shop-dev-nat-0',
              ResourceType: 'AWS::AutoScaling::AutoScalingGroup'
            }
          ]
        }),
        'autoscaling:DescribeAutoScalingGroups': () => ({ AutoScalingGroups: [{ Instances: [] }] })
      })
    );
    expect(facts.bastions).toEqual([{ resourceName: 'jump', instanceTypes: [] }]);
    expect(facts.natInstances).toEqual([]);
    expect(facts.emptyNatInstanceGroups).toBe(1);
  });

  test('a storage type the class is not offered with makes it not orderable', async () => {
    const { facts } = await readStage(
      account({
        'rds:DescribeOrderableDBInstanceOptions': () => ({
          OrderableDBInstanceOptions: [{ StorageType: 'gp2', MultiAZCapable: true }]
        })
      })
    );
    expect(facts.databases[0]?.instances[0]?.smallerClasses?.every((candidate) => !candidate.orderable)).toBe(true);
  });

  test('allocated storage above the class’s maximum makes it not orderable (Astra P0 3: 17 TiB on a db.t4g.small)', async () => {
    const { facts } = await readStage(account({}, 17 * 1024));
    expect(facts.databases[0]?.instances[0]?.smallerClasses?.[0]).toMatchObject({
      instanceClass: 'db.t4g.small',
      orderable: false
    });
    const atMaximum = await readStage(account({}, 16384));
    expect(atMaximum.facts.databases[0]?.instances[0]?.smallerClasses?.[0]?.orderable).toBe(true);
  });

  test('a read replica in another stack is what AWS says, and the sleep workflow would skip the database (Astra P0 1)', async () => {
    const { facts } = await readStage(
      account({
        'rds:DescribeDBInstances': () => ({
          DBInstances: [
            {
              DBInstanceIdentifier: 'shop-dev-db',
              DBInstanceClass: 'db.t4g.medium',
              Engine: 'postgres',
              EngineVersion: '18.7',
              MultiAZ: false,
              AllocatedStorage: 20,
              StorageType: 'gp3',
              InstanceCreateTime: new Date('2026-06-01T00:00:00.000Z'),
              ReadReplicaDBInstanceIdentifiers: ['reporting-prod-replica']
            }
          ]
        })
      })
    );
    expect(facts.databases[0]?.cannotStop).toBe('it has read replicas');
    expect((await readStage(account())).facts.databases[0]?.cannotStop).toBeNull();
  });

  test('allocated storage below the storage type’s minimum makes it not orderable', async () => {
    const { facts } = await readStage(
      account({
        'rds:DescribeOrderableDBInstanceOptions': () => ({
          OrderableDBInstanceOptions: [{ StorageType: 'gp3', MultiAZCapable: true, MinStorageSize: 100 }]
        })
      })
    );
    expect(facts.databases[0]?.instances[0]?.smallerClasses?.[0]?.orderable).toBe(false);
  });
});

const resourceWith = (resourceType: string, children: Record<string, string>) => ({
  resourceType,
  referencableParams: {},
  links: {},
  outputs: {},
  cloudformationChildResources: Object.fromEntries(
    Object.entries(children).map(([logicalId, type]) => [logicalId, { cloudformationResourceType: type }])
  )
});

describe("Stacktape's own functions", () => {
  test('their functions and log groups are marked, the config’s are not', async () => {
    const stack = stackWith([]);
    stack.stackInfo = {
      ...stack.stackInfo,
      resources: {
        SHARED_GLOBAL: resourceWith('SHARED_GLOBAL', { StacktapeServiceLambdaLogGroup: 'AWS::Logs::LogGroup' }),
        stp_stagePower: resourceWith('durable-workflow', {
          StpStagePowerFunction: 'AWS::Lambda::Function',
          StpStagePowerLogGroup: 'AWS::Logs::LogGroup'
        }),
        api: resourceWith('function', { ApiFunction: 'AWS::Lambda::Function', ApiLogGroup: 'AWS::Logs::LogGroup' })
      }
    } as unknown as ScannedStack['stackInfo'];
    const physical: Record<string, [string, string]> = {
      StacktapeServiceLambdaLogGroup: ['/aws/lambda/shop-dev-stpService-CR', 'AWS::Logs::LogGroup'],
      StpStagePowerFunction: ['shop-dev-stp_stagePower', 'AWS::Lambda::Function'],
      StpStagePowerLogGroup: ['/aws/lambda/shop-dev-stp_stagePower', 'AWS::Logs::LogGroup'],
      ApiFunction: ['shop-dev-api', 'AWS::Lambda::Function'],
      ApiLogGroup: ['/aws/lambda/shop-dev-api', 'AWS::Logs::LogGroup']
    };
    const send = sendOf({
      'cloudformation:ListStackResources': () => ({
        StackResourceSummaries: Object.entries(physical).map(
          ([LogicalResourceId, [PhysicalResourceId, ResourceType]]) => ({
            LogicalResourceId,
            PhysicalResourceId,
            ResourceType
          })
        )
      }),
      'lambda:GetFunctionConfiguration': () => ({ MemorySize: 256, Architectures: ['arm64'] }),
      'logs:DescribeLogGroups': (input) => ({
        logGroups: [{ logGroupName: (input as { logGroupNamePrefix: string }).logGroupNamePrefix, storedBytes: 10 }]
      })
    });
    const { facts } = await readStageFacts({
      send,
      stack,
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      takenAt: new Date(TAKEN_AT),
      windowDays: 14,
      stageType: { type: 'non-production', source: 'name' }
    });
    expect(facts.functions.map(({ resourceName, stacktapeOwn }) => ({ resourceName, stacktapeOwn }))).toEqual([
      { resourceName: 'stp_stagePower', stacktapeOwn: true },
      { resourceName: 'api', stacktapeOwn: undefined }
    ]);
    expect(
      Object.fromEntries(facts.logGroups.map(({ logGroupName, stacktapeOwn }) => [logGroupName, !!stacktapeOwn]))
    ).toEqual({
      '/aws/lambda/shop-dev-stpService-CR': true,
      '/aws/lambda/shop-dev-stp_stagePower': true,
      '/aws/lambda/shop-dev-api': false
    });
  });
});
