/**
 * `stackConfig.sleep`: what a deploy writes for the stage-power workflow, what the workflow and the check may touch,
 * which configs are refused, and that a production stage leaves `sleep` out.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { configManager } from '@domain-services/config-manager';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { checkRollbackCapacity } from '../../src/commands/rollback';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import type { StacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import {
  assertRollbackMaySleep,
  deploySuggestsSleep,
  describeQueueRetentionRisks,
  describeSleepOnDeploy,
  sleepPlanOf
} from '@domain-services/stacktape-features/stage-power-feature';
import { planSleepOfConfig } from '@stacktape/cost/sleep-plan';
import { describeSleepOffForProduction } from '@domain-services/config-manager/utils/production-sleep';
import type { CliError } from '@utils/errors';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const fixturesDir = join(import.meta.dir, 'fixtures');

const packaging = { type: 'js-bundle', properties: { entryfilePath: './src/web.ts' } };
const resources = { cpu: 0.25, memory: 512 };
const database = (engine: Record<string, unknown>) => ({
  type: 'relational-database',
  properties: { credentials: { masterUserPassword: 'not-a-real-password' }, engine }
});

const stageResources = {
  api: {
    type: 'web-service',
    properties: { packaging, resources, loadBalancing: { type: 'application-load-balancer' }, connectTo: ['mainDb'] }
  },
  worker: {
    type: 'worker-service',
    properties: { packaging, resources, scaling: { minInstances: 1, maxInstances: 3 } }
  },
  mainDb: database({
    type: 'postgres',
    properties: { version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } }
  }),
  replicated: database({
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' },
      readReplicas: [{ instanceSize: 'db.t4g.micro' }]
    }
  }),
  pausing: database({ type: 'aurora-postgresql-serverless-v2', properties: { version: '16', maxCapacity: 2 } }),
  neverPausing: database({
    type: 'aurora-postgresql-serverless-v2',
    properties: { version: '16', minCapacity: 0.5, maxCapacity: 2 }
  }),
  reportsDb: database({
    type: 'aurora-postgresql',
    properties: { version: '16', instances: [{ instanceSize: 'db.t4g.medium' }] }
  }),
  nightlyReport: {
    type: 'function',
    properties: {
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } },
      connectTo: ['reportsDb']
    }
  },
  jump: { type: 'bastion', properties: {} }
};

const awakeHours = { timezone: 'Europe/Prague', from: '08:00', to: '19:00' };

const synthesize = async ({
  sleep,
  stage = 'staging',
  stackConfig = {},
  resources: configResources = stageResources
}: {
  sleep?: unknown;
  stage?: string;
  stackConfig?: Record<string, unknown>;
  resources?: Record<string, unknown>;
}) =>
  (await synthesizeFixture({
    compiledConfig: {
      config: { stackConfig: { ...stackConfig, ...(sleep ? { sleep } : {}) }, resources: configResources }
    } as never,
    workingDir: fixturesDir,
    identity: { stage }
  })) as CloudFormationTemplate & { Resources: Record<string, { Type: string; Properties?: Record<string, any> }> };

const failure = async (operation: () => Promise<unknown>) => {
  try {
    await operation();
  } catch (error) {
    return error as CliError;
  }
  throw new Error('Expected the synthesis to fail.');
};

const powerSettings = () => configManager.stageSettings!.features['stage-power'] as StagePowerSettings;
const statements = (template: Awaited<ReturnType<typeof synthesize>>, roleLogicalId: string) =>
  (template.Resources[roleLogicalId]!.Properties!.Policies as { PolicyDocument: { Statement: any[] } }[]).flatMap(
    ({ PolicyDocument }) => PolicyDocument.Statement
  );

describe('a stage with sleep', () => {
  test('gets the workflow and the check, and settings that name what stops and what keeps billing', async () => {
    const template = await synthesize({ sleep: { awakeHours, keepAwake: ['nightlyReport'] } });
    expect(template.Resources.StpStagePowerFunction!.Properties).toMatchObject({
      FunctionName: 'characterization-staging-stp_stagePower',
      Runtime: 'nodejs22.x',
      DurableConfig: { ExecutionTimeout: 3600, RetentionPeriodInDays: 14 }
    });
    expect(template.Resources.StpStageCheckFunction).toBeDefined();

    const settings = powerSettings();
    // Monday to Friday unless the config says otherwise.
    expect(settings.awakeHours).toEqual({
      ...awakeHours,
      days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday']
    });
    expect(settings.targets).toEqual([
      // What each service uses: a service that cannot be stopped at run time keeps these running.
      {
        kind: 'service',
        resourceName: 'api',
        logicalId: 'ApiService',
        needs: ['mainDb'],
        clusterLogicalId: 'ApiCluster'
      },
      {
        kind: 'service',
        resourceName: 'worker',
        logicalId: 'WorkerService',
        needs: [],
        clusterLogicalId: 'WorkerCluster'
      },
      { kind: 'instance', resourceName: 'mainDb', logicalId: 'MainDbDbInstance' },
      { kind: 'cluster', resourceName: 'neverPausing', logicalId: 'NeverPausingDbCluster' },
      { kind: 'group', use: 'bastion', resourceName: 'jump', logicalId: 'JumpAutoScalingGroup' }
    ]);
    for (const target of settings.targets) {
      expect(template.Resources[target.logicalId]).toBeDefined();
      if (target.kind === 'service')
        expect(template.Resources[target.clusterLogicalId!]?.Type).toBe('AWS::ECS::Cluster');
    }
    expect(Object.fromEntries(settings.stillBilling.map(({ resourceName, reason }) => [resourceName, reason]))).toEqual(
      {
        replicated: 'AWS cannot stop a database that has read replicas. It keeps running.',
        pausing: 'It pauses by itself after 5 minutes without connections. Its storage and backups keep billing.',
        // What a kept-awake function connects to keeps running too.
        reportsDb: '`nightlyReport`, which is kept awake, connects to it, so it keeps running.',
        'api.loadBalancer': 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.'
      }
    );
    expect(settings.stillBilling.every(({ monthlyUsd }) => monthlyUsd === null)).toBe(true);
  });

  test('the workflow may change only what the settings name, in this stack', async () => {
    const template = await synthesize({ sleep: { awakeHours } });
    const policy = statements(template, 'StpStagePowerRole');
    const allowing = (action: string) => policy.filter(({ Action }) => [Action].flat().includes(action));
    expect(allowing('ecs:UpdateService')).toEqual([
      {
        Effect: 'Allow',
        Action: ['ecs:DescribeServices', 'ecs:UpdateService'],
        Resource: [{ Ref: 'ApiService' }, { Ref: 'WorkerService' }]
      }
    ]);
    // A sleep waits for the containers of stopping tasks: it reads the tasks of the stack's own clusters only.
    expect(allowing('ecs:DescribeTasks')).toEqual([
      {
        Effect: 'Allow',
        Action: ['ecs:DescribeTasks'],
        Resource: [
          { 'Fn::Sub': 'arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/${ApiCluster}/*' },
          { 'Fn::Sub': 'arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/${WorkerCluster}/*' }
        ]
      }
    ]);
    expect(allowing('ecs:ListTasks')).toHaveLength(1);
    expect(allowing('rds:StopDBInstance')[0].Resource).toEqual([
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbDbInstance}' }
    ]);
    expect(allowing('rds:StopDBCluster')[0].Resource).toEqual([
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:cluster:${NeverPausingDbCluster}' },
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:cluster:${ReportsDbDbCluster}' }
    ]);
    // Reached through the stack's tag: the scaling target's ID and the NAT groups are not known to the config.
    for (const action of ['application-autoscaling:RegisterScalableTarget', 'autoscaling:UpdateAutoScalingGroup']) {
      expect(allowing(action)[0].Condition).toEqual({
        StringEquals: { 'aws:ResourceTag/stp:stack-name': 'characterization-staging' }
      });
    }
    expect(allowing('cloudformation:ListStackResources')[0].Resource).toEqual([{ Ref: 'AWS::StackId' }]);
    // Nothing that deletes, and nothing on every resource except reads and the cost metrics.
    const unbounded = policy.filter(({ Resource, Condition }) => [Resource].flat().includes('*') && !Condition);
    for (const { Action } of unbounded) {
      for (const action of [Action].flat()) expect(action).toMatch(/:(Describe|List|Get)/);
    }
    expect(
      policy.flatMap(({ Action }) => [Action].flat()).filter((action) => /Delete|Terminate|Modify/.test(action))
    ).toEqual([]);

    // The check reads the databases' status and writes one metric. It changes nothing.
    const check = statements(template, 'StpStageCheckRole').flatMap(({ Action }) => [Action].flat());
    expect(check).toContain('rds:DescribeDBInstances');
    expect(check).toContain('cloudwatch:PutMetricData');
    expect(
      check.filter((action) => /^(ecs|autoscaling|application-autoscaling):|rds:(Stop|Start)/.test(action))
    ).toEqual([]);
  });

  test('without awake hours it sleeps only when asked', async () => {
    await synthesize({ sleep: {} });
    expect(powerSettings().awakeHours).toBeUndefined();
    expect(powerSettings().targets.length).toBeGreaterThan(0);
  });

  test('the NAT instances stop too, unless something is kept awake', async () => {
    const privateResources = {
      worker: { type: 'worker-service', properties: { packaging, resources, usePrivateSubnetsWithNAT: true } },
      nightly: stageResources.nightlyReport,
      reportsDb: stageResources.reportsDb
    };
    const template = await synthesize({
      sleep: { awakeHours },
      stackConfig: { nat: 'ec2', vpc: { shared: false } },
      resources: privateResources
    });
    // A single-zone NAT has one group. A wake waits for the heartbeat its instance writes once it forwards traffic.
    expect(powerSettings().targets.filter(({ kind }) => kind === 'group')).toEqual([
      {
        kind: 'group',
        use: 'nat',
        resourceName: 'NAT instance',
        logicalId: 'StpNatInstanceAutoScalingGroup0',
        heartbeatParameter: expect.stringMatching(/\/nat-instance\/0\/heartbeat$/)
      }
    ]);
    expect(template.Resources.StpNatInstanceAutoScalingGroup0).toBeDefined();
    expect(powerSettings().targets.find(({ resourceName }) => resourceName === 'worker')).toMatchObject({
      needs: ['NAT instance']
    });
    const heartbeatRead = statements(template, 'StpStagePowerRole').find(({ Action }) =>
      [Action].flat().includes('ssm:GetParameter')
    );
    expect(heartbeatRead.Resource).toEqual([
      {
        'Fn::Sub':
          'arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:parameter${StpNatInstanceHeartbeatParameter0}'
      }
    ]);
    await synthesize({
      sleep: { awakeHours, keepAwake: ['nightly'] },
      stackConfig: { nat: 'ec2', vpc: { shared: false } },
      resources: privateResources
    });
    expect(powerSettings().targets.filter(({ kind }) => kind === 'group')).toEqual([]);
    expect(powerSettings().stillBilling.map(({ resourceName }) => resourceName)).toContain('NAT instance');
  });
});

describe('the line a deploy prints for sleep', () => {
  const privateResources = {
    web: {
      type: 'web-service',
      properties: {
        packaging,
        resources,
        usePrivateSubnetsWithNAT: true,
        loadBalancing: { type: 'application-load-balancer' },
        connectTo: ['mainDb']
      }
    },
    worker: { type: 'worker-service', properties: { packaging, resources, connectTo: ['jobs'] } },
    jobs: { type: 'sqs-queue', properties: {} },
    mainDb: stageResources.mainDb
  };
  const stackConfig = { nat: 'ec2', vpc: { shared: false } };

  test('names what stops, when, what wakes it, and that some resources keep billing', async () => {
    await synthesize({
      sleep: { awakeHours: { ...awakeHours, days: ['monday', 'wednesday'] }, whenIdle: { afterMinutes: 10 } },
      stackConfig,
      resources: privateResources
    });
    expect(describeSleepOnDeploy(powerSettings(), [{ resourceName: 'mainDb', monthlyUsd: 12.6 }])).toBe(
      "Sleep: Stacktape stops `web`, `worker`, `mainDb` and the NAT instance outside the awake hours (Monday, Wednesday, 08:00 to 19:00, Europe/Prague), once nobody has used the stage for 10 minutes. The wake starts about 12 minutes before 08:00, so the stage is up at 08:00. Opening the stage's address or a message in a worker's queue wakes it in about 5 minutes, because `mainDb` has to start. To keep `mainDb` running (about $13/mo), list it in `sleep.keepAwake`. Some resources keep billing while it sleeps: `stacktape stage status` lists them."
    );
    // Without a price estimate the line still names the way out.
    expect(describeSleepOnDeploy(powerSettings())).toContain('To keep `mainDb` running, list it in `sleep.keepAwake`.');
  });

  test('says when the stage sleeps with only a schedule, only whenIdle, or neither', async () => {
    const resources = { web: privateResources.web, mainDb: privateResources.mainDb };
    await synthesize({ sleep: { awakeHours }, stackConfig, resources });
    // Only `whenIdle` puts the waker in front of the stage: with awake hours alone a visit finds it asleep.
    expect(describeSleepOnDeploy(powerSettings())).toStartWith(
      'Sleep: Stacktape stops `web`, `mainDb` and the NAT instance outside the awake hours (Monday to Friday, 08:00 to 19:00, Europe/Prague). The wake starts about 12 minutes before 08:00, so the stage is up at 08:00. Outside those hours, opening its address does not wake it: use `stacktape stage wake` or the Console. Some'
    );
    await synthesize({ sleep: { whenIdle: true }, stackConfig, resources });
    expect(describeSleepOnDeploy(powerSettings())).toStartWith(
      "Sleep: Stacktape stops `web`, `mainDb` and the NAT instance once nobody has used the stage for 30 minutes. Opening the stage's address wakes it in about 5 minutes, because `mainDb` has to start. To keep `mainDb` running, list it in `sleep.keepAwake`. Some"
    );
    // Without a database to start, a visit waits for the containers only.
    const { connectTo: _db, ...webOnly } = privateResources.web.properties;
    await synthesize({
      sleep: { whenIdle: true },
      stackConfig,
      resources: { web: { type: 'web-service', properties: webOnly } }
    });
    expect(describeSleepOnDeploy(powerSettings())).toContain(
      "Opening the stage's address wakes it in about 2 minutes. Some"
    );
    // Without a database the awake hours start the wake 8 minutes early instead of 12.
    await synthesize({
      sleep: { awakeHours },
      stackConfig,
      resources: { web: { type: 'web-service', properties: webOnly } }
    });
    expect(describeSleepOnDeploy(powerSettings())).toContain(
      'The wake starts about 8 minutes before 08:00, so the stage is up at 08:00.'
    );
    await synthesize({ sleep: {}, stackConfig, resources });
    expect(describeSleepOnDeploy(powerSettings())).toStartWith(
      'Sleep: Stacktape stops `web`, `mainDb` and the NAT instance only when someone puts the stage to sleep (`stacktape stage sleep` or the Console).'
    );
  });
});

describe('what a deploy with sleep says about other Stacktape versions and autoResize', () => {
  const autoResize = { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' };
  const resizing = (name: string) => {
    const base = stageResources.mainDb as { type: string; properties: Record<string, unknown> };
    return { [name]: { ...base, properties: { ...base.properties, autoResize } } };
  };
  const notices = (deployedFeatures: StacktapeFeature[] = []) => {
    const features = configManager.stacktapeFeatures;
    const featureSettings = Object.fromEntries(
      features.map(({ definition, settings }) => [definition.feature, settings])
    );
    return features.flatMap(({ definition, settings }) =>
      (
        definition.deployNotice?.({
          settings,
          context: { config: configManager, stack: { stage: 'staging' } as never },
          template: {} as never,
          featureSettings,
          deployedFeatures
        }) ?? ''
      )
        .split('\n')
        .filter(Boolean)
    );
  };
  const versionLine =
    'From now on, every deploy, rollback and delete of staging needs Stacktape 4.1.0 or newer. Teammates update with `stacktape upgrade`. CI that installs a fixed version must install 4.1.0 or newer.';

  test('the deploy that turns sleep on says once that older Stacktape versions are refused from now on', async () => {
    await synthesize({ sleep: { awakeHours }, resources: { api: stageResources.api, mainDb: stageResources.mainDb } });
    expect(notices()).toContain(versionLine);
    expect(notices(['database-resize'])).toContain(versionLine);
    expect(notices(['stage-power'])).not.toContain(versionLine);
  });

  test('a database that sleeps on a schedule is never resized, and the deploy says so instead of promising sizes', async () => {
    await synthesize({
      sleep: { awakeHours, keepAwake: ['reportsDb'] },
      resources: { ...resizing('mainDb'), ...resizing('reportsDb') }
    });
    const lines = notices(['stage-power']);
    expect(lines).toContain(
      'autoResize will not resize `mainDb`: it stops while the stage sleeps, and autoResize needs metrics for 90% of the time to judge a size. Remove `autoResize` and set the size with `instanceSize`, or list it in `sleep.keepAwake`.'
    );
    // A database kept awake is judged as before.
    expect(lines).toContain(
      'autoResize keeps the size of reportsDb within its bounds; moves are listed by `stacktape database proposals`.'
    );
  });

  test('without awake hours the stage may sleep little, so autoResize may still resize the database', async () => {
    await synthesize({ sleep: { whenIdle: true }, resources: { api: stageResources.api, ...resizing('mainDb') } });
    expect(notices(['stage-power'])).toContain(
      'autoResize resizes `mainDb` only while the stage sleeps less than 10% of the time: it stops while the stage sleeps, and autoResize needs metrics for 90% of the time to judge a size. Remove `autoResize` and set the size with `instanceSize`, or list it in `sleep.keepAwake`.'
    );
  });
});

describe('which deploys suggest sleep under the price estimate', () => {
  const base = { sleep: undefined, preview: false, region: 'eu-west-1', stageName: 'staging' };
  test.each([
    ['a non-production stage without sleep', {}, true],
    ['a stage that says nothing about production', { stageName: 'shop' }, false],
    ['a production stage', { stageName: 'production' }, false],
    ['a stage the config marks production', { explicitStageType: 'production' }, false],
    ['a stage the config marks non-production', { stageName: 'shop', explicitStageType: 'non-production' }, true],
    ['a stage with sleep: false', { sleep: false }, false],
    ['a stage with its own sleep', { sleep: { whenIdle: true } }, false],
    ['a preview', { preview: true }, false],
    ['a region without durable functions', { region: 'me-south-1' }, false]
  ])('%s: %p', (_name, input, expected) => {
    expect(deploySuggestsSleep({ ...base, ...input })).toBe(expected as boolean);
  });
});

describe('what keeps running with a service that a sleep does not stop', () => {
  test('a service with gradual deployments keeps its database and the NAT instance running', async () => {
    const template = {
      gradual: {
        type: 'web-service',
        properties: {
          packaging,
          resources,
          loadBalancing: { type: 'application-load-balancer' },
          deployment: { strategy: 'AllAtOnce' },
          connectTo: ['mainDb'],
          usePrivateSubnetsWithNAT: true
        }
      },
      onFargate: { type: 'worker-service', properties: { packaging, resources, usePrivateSubnetsWithNAT: true } },
      mainDb: stageResources.mainDb
    };
    await synthesize({
      sleep: { awakeHours },
      stackConfig: { nat: 'ec2', vpc: { shared: false } },
      resources: template
    });
    expect(powerSettings().targets.map(({ resourceName }) => resourceName)).toEqual(['onFargate']);
    expect(
      Object.fromEntries(powerSettings().stillBilling.map(({ resourceName, reason }) => [resourceName, reason]))
    ).toMatchObject({
      gradual: 'It uses gradual deployments (`deployment`). Sleep does not stop such a service yet.',
      mainDb: '`gradual`, which is kept awake, connects to it, so it keeps running.',
      'NAT instance': 'Something is kept awake and may need the internet, so it keeps running.'
    });
  });
});

describe('queues that a sleeping service reads from', () => {
  const queued = {
    worker: { type: 'worker-service', properties: { packaging, resources, connectTo: ['jobs', 'mainDb'] } },
    jobs: { type: 'sqs-queue', properties: { messageRetentionPeriodSeconds: 86_400 } },
    unread: { type: 'sqs-queue', properties: {} },
    mainDb: stageResources.mainDb
  };

  test('are watched by the check, which may read their metrics and how many messages wait in them', async () => {
    const template = await synthesize({ sleep: { awakeHours }, resources: queued });
    expect(powerSettings().queues).toEqual([
      {
        resourceName: 'jobs',
        queueName: 'characterization-staging-jobs',
        queueUrl: 'https://sqs.eu-west-1.amazonaws.com/123456789999/characterization-staging-jobs',
        retentionSeconds: 86_400,
        consumers: ['worker']
      }
    ]);
    const check = statements(template, 'StpStageCheckRole');
    expect(check.flatMap(({ Action }) => [Action].flat())).toContain('cloudwatch:GetMetricData');
    // Only the watched queue, by its ARN.
    const queueReads = check.filter(({ Action }) => [Action].flat().includes('sqs:GetQueueAttributes'));
    expect(queueReads).toEqual([
      { Effect: 'Allow', Action: ['sqs:GetQueueAttributes'], Resource: [{ 'Fn::GetAtt': ['JobsQueue', 'Arn'] }] }
    ]);
    expect(template.Resources.JobsQueue?.Type).toBe('AWS::SQS::Queue');
  });

  test('a schedule that sleeps longer than a queue keeps a message is pointed out at deploy time', async () => {
    // Monday only: the stage sleeps six days, and `jobs` keeps a message for one.
    await synthesize({ sleep: { awakeHours: { ...awakeHours, days: ['monday'] } }, resources: queued });
    const [warning, ...others] = describeQueueRetentionRisks(powerSettings());
    expect(others).toEqual([]);
    expect(warning).toContain('Queue `jobs` keeps a message for 1 day');
    // Monday 19:00 to the next Monday 08:00.
    expect(warning).toContain('`worker` asleep for up to 157 hours');
    expect(warning).toContain('Stacktape wakes the stage before SQS deletes it');
    // Working days with a queue that keeps messages for 14 days: nothing to say.
    await synthesize({
      sleep: { awakeHours },
      resources: { ...queued, jobs: { type: 'sqs-queue', properties: { messageRetentionPeriodSeconds: 1_209_600 } } }
    });
    expect(describeQueueRetentionRisks(powerSettings())).toEqual([]);
  });

  test('a scheduled sleep refuses a queue whose message could expire between two checks, as idle sleep does (cross-feature review 2, P0 1)', async () => {
    // An overnight schedule and a queue that keeps a message for 120 seconds: a message that arrives just after a
    // check expires before the next one starts.
    const shortRetention = {
      ...queued,
      jobs: { type: 'sqs-queue', properties: { messageRetentionPeriodSeconds: 120 } }
    };
    const error = await failure(() => synthesize({ sleep: { awakeHours }, resources: shortRetention }));
    expect(error.code).toBe('CONFIG_SLEEP_QUEUE_RETENTION_TOO_SHORT');
    expect(error.message).toContain('`worker`');
    expect(error.message).toContain('queue `jobs`');
    expect(error.message).toContain('120 seconds');
    // `keepAwake` is offered first.
    expect(error.hints?.[0]).toContain('`sleep.keepAwake`');
    expect(error.hints?.[1]).toContain('at least 3600');
    // A sleep by hand only (no hours) is refused the same way: the checks that wake it are the same.
    expect((await failure(() => synthesize({ sleep: {}, resources: shortRetention }))).code).toBe(
      'CONFIG_SLEEP_QUEUE_RETENTION_TOO_SHORT'
    );
    // Kept awake, or with an hour of retention, it is fine.
    await synthesize({ sleep: { awakeHours, keepAwake: ['worker'] }, resources: shortRetention });
    expect(powerSettings().queues).toBeUndefined();
    await synthesize({
      sleep: { awakeHours },
      resources: { ...queued, jobs: { type: 'sqs-queue', properties: { messageRetentionPeriodSeconds: 3600 } } }
    });
    expect(powerSettings().queues?.[0]?.retentionSeconds).toBe(3600);
  });
});

describe('a rollback to a release with sleep', () => {
  test('is refused on a stage that counts as production now', () => {
    const refused = (() => {
      try {
        assertRollbackMaySleep({ targetVersion: 'v000004', stageName: 'staging', explicitStageType: 'production' });
      } catch (error) {
        return error as CliError;
      }
      return undefined;
    })();
    expect(refused?.code).toBe('ROLLBACK_SLEEP_ON_PRODUCTION_STAGE');
    expect(refused?.message).toContain('its config says `stageType: production`');
    // The Console's word counts when the config says nothing; a name that says nothing counts as production.
    expect(() =>
      assertRollbackMaySleep({ targetVersion: 'v4', stageName: 'staging', consoleStageType: 'production' })
    ).toThrow();
    expect(() => assertRollbackMaySleep({ targetVersion: 'v4', stageName: 'main' })).toThrow();
  });

  test('is refused while the state record marks the stage production, unless the config on disk says otherwise (final review, P1 2)', () => {
    const productionMark = { since: '2026-12-01T12:00:00.000Z', why: 'rolled back' };
    // Run without the project's config: `staging` says non-production by its name, and the release's stored stage type
    // is the one from before the failed deploy. Neither outweighs the mark.
    for (const explicitStageType of [undefined, 'non-production']) {
      expect(() =>
        assertRollbackMaySleep({ targetVersion: 'v000004', stageName: 'staging', explicitStageType, productionMark })
      ).toThrow('Stacktape has kept the stage awake as production since 2026-12-01T12:00:00.000Z');
    }
    // The config on disk is the one word that counts.
    expect(() =>
      assertRollbackMaySleep({
        targetVersion: 'v000004',
        stageName: 'staging',
        explicitStageType: 'non-production',
        configStageType: 'non-production',
        productionMark
      })
    ).not.toThrow();
  });

  test('`stacktape rollback` reads the mark from the state record', async () => {
    const release = await synthesize({ sleep: { awakeHours } });
    const getTemplate = spyOn(deploymentArtifactManager, 'getTemplate').mockImplementation(async () =>
      structuredClone(release)
    );
    Object.defineProperty(deploymentArtifactManager, 'availablePreviousVersions', {
      configurable: true,
      get: () => ['v000004']
    });
    const rollBack = (mark?: { since: string; why: string }) =>
      checkRollbackCapacity({ stageName: 'staging', deployedVersion: 'v000005', readProductionMark: async () => mark })(
        'v000004'
      );
    try {
      await expect(rollBack({ since: '2026-12-01T12:00:00.000Z', why: 'rolled back' })).rejects.toThrow(
        'kept the stage awake as production'
      );
      await expect(rollBack()).resolves.toBeUndefined();
    } finally {
      getTemplate.mockRestore();
      delete (deploymentArtifactManager as { availablePreviousVersions?: unknown }).availablePreviousVersions;
    }
  });

  test('goes ahead on a stage that is non-production now', () => {
    expect(() => assertRollbackMaySleep({ targetVersion: 'v4', stageName: 'staging' })).not.toThrow();
    expect(() =>
      assertRollbackMaySleep({ targetVersion: 'v4', stageName: 'main', explicitStageType: 'non-production' })
    ).not.toThrow();
  });
});

describe('one config with sleep, deployed to a stage that counts as production', () => {
  // Most teams deploy every stage from one config, and YAML cannot set `sleep` for some stages only. The production
  // stage leaves `sleep` out and says so; it never sleeps.
  test.each([
    [
      'production',
      undefined,
      "Sleep: off for stage `production`, which counts as production because of its name. Stacktape never puts production to sleep. If it isn't, set `stackConfig.stageType: non-production`."
    ],
    [
      'main',
      undefined,
      "Sleep: off for stage `main`, which counts as production because its name does not say otherwise. Stacktape never puts production to sleep. If it isn't, set `stackConfig.stageType: non-production`."
    ],
    [
      'staging',
      'production',
      'Sleep: off for stage `staging`, which counts as production because `stackConfig.stageType` says so. Stacktape never puts production to sleep.'
    ]
  ])('stage %s stays awake', async (stage, stageType, notice) => {
    const sleep = { awakeHours, whenIdle: true, keepAwake: ['nightlyReport'] };
    const template = await synthesize({ sleep, stage, stackConfig: stageType ? { stageType } : {} });
    expect(template.Resources.StpStagePowerFunction).toBeUndefined();
    expect(configManager.stageSettings?.features['stage-power']).toBeUndefined();
    // Without the feature, the deploy wakes a stage that slept and removes its sleep (`featuresOfConfig`).
    expect(configManager.stacktapeFeatures.map(({ definition }) => definition.feature)).not.toContain('stage-power');
    // The stored config has no `sleep` either, so `stacktape cost` and the Console do not price the stage as sleeping.
    expect(configManager.config.stackConfig?.sleep).toBeUndefined();
    expect((configManager.rawConfig as any).stackConfig.sleep).toBeUndefined();
    expect(planSleepOfConfig(configManager.rawConfig)).toBeUndefined();
    expect(describeSleepOffForProduction(configManager.sleepOffForProduction!)).toBe(notice);
  });

  test('a stage the Stacktape Console marks as production', () => {
    expect(describeSleepOffForProduction({ stage: 'staging', source: 'console' })).toBe(
      "Sleep: off for stage `staging`, which counts as production because the Stacktape Console marks it as production. Stacktape never puts production to sleep. If it isn't, set `stackConfig.stageType: non-production`."
    );
  });

  test('the same config sleeps on staging', async () => {
    await synthesize({ sleep: { awakeHours } });
    expect(configManager.sleepOffForProduction).toBeUndefined();
    expect(powerSettings().awakeHours).toBeDefined();
  });

  test('a stage whose name says nothing sleeps once the config says it is not production', async () => {
    await synthesize({ sleep: { awakeHours }, stage: 'main', stackConfig: { stageType: 'non-production' } });
    expect(configManager.sleepOffForProduction).toBeUndefined();
    expect(powerSettings().targets.length).toBeGreaterThan(0);
  });

  test('a sleep that cannot work fails where it would sleep, not on production', async () => {
    // Production checks only the shape of `sleep` (the schema); hours and names are checked where the stage sleeps.
    const broken = { ...awakeHours, timezone: 'Europe/Pragu' };
    await synthesize({ sleep: { awakeHours: broken }, stage: 'production' });
    expect(configManager.sleepOffForProduction?.stage).toBe('production');
    expect((await failure(() => synthesize({ sleep: { awakeHours: broken } }))).code).toBe(
      'CONFIG_SLEEP_TIMEZONE_INVALID'
    );
  });

  test('`sleep: false` says nothing', async () => {
    await synthesize({ stage: 'production', stackConfig: { sleep: false } });
    expect(configManager.sleepOffForProduction).toBeUndefined();
  });
});

describe('a config whose sleep cannot work is refused before anything is built', () => {
  test.each([
    [{ ...awakeHours, timezone: 'Europe/Pragu' }, 'CONFIG_SLEEP_TIMEZONE_INVALID'],
    [{ ...awakeHours, from: '8:00' }, 'CONFIG_SLEEP_HOURS_INVALID'],
    [{ ...awakeHours, from: '24:00' }, 'CONFIG_SLEEP_HOURS_INVALID'],
    [{ ...awakeHours, to: '08:00' }, 'CONFIG_SLEEP_HOURS_INVALID'],
    [{ ...awakeHours, days: [] }, 'CONFIG_SLEEP_DAYS_INVALID'],
    [{ ...awakeHours, days: ['monday', 'monday'] }, 'CONFIG_SLEEP_DAYS_INVALID'],
    // The check looks every five minutes: a window this short can pass unseen.
    [{ ...awakeHours, from: '08:01', to: '08:02' }, 'CONFIG_SLEEP_HOURS_INVALID'],
    [{ ...awakeHours, from: '23:55', to: '00:05' }, 'CONFIG_SLEEP_HOURS_INVALID']
  ])('awake hours %j', async (hours, code) => {
    expect((await failure(() => synthesize({ sleep: { awakeHours: hours } }))).code).toBe(code);
  });

  test('keepAwake must name resources of the config', async () => {
    const error = await failure(() => synthesize({ sleep: { awakeHours, keepAwake: ['nightlyRepor'] } }));
    expect(error.code).toBe('CONFIG_SLEEP_KEEP_AWAKE_UNKNOWN');
    expect(error.message).toContain('`nightlyRepor`');
  });
});

describe('alarms of a stage with sleep', () => {
  const withDatabaseAlarm = {
    ...stageResources,
    mainDb: {
      ...stageResources.mainDb,
      properties: {
        ...stageResources.mainDb.properties,
        alarms: [{ trigger: { type: 'database-cpu-utilization', properties: { thresholdPercent: 80 } } }]
      }
    }
  };
  const serviceLambda = (template: Awaited<ReturnType<typeof synthesize>>) => ({
    variables:
      template.Resources[cfLogicalNames.lambda('stacktapeServiceLambda', true)]!.Properties!.Environment.Variables,
    statements: statements(template, cfLogicalNames.lambdaRole('stacktapeServiceLambda'))
  });
  const readsStateRecord = (statement: { Action: string[]; Resource: unknown[] }) =>
    JSON.stringify(statement.Resource).includes('stacktape-feature-state.json');

  test('are sent only while the stage is awake: the service Lambda may read the state record, and nothing more of it', async () => {
    const { variables, statements: granted } = serviceLambda(
      await synthesize({ sleep: { awakeHours }, resources: withDatabaseAlarm })
    );
    expect(variables.STP_STAGE_SLEEPS).toBe('true');
    const reads = granted.filter(readsStateRecord);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ Action: ['s3:GetObject'] });
    expect(JSON.stringify(reads[0].Resource)).not.toContain('*');
  });

  test('keep breaching on missing data, so a database that stops reporting on an awake stage still alarms', async () => {
    const template = await synthesize({ sleep: { awakeHours }, resources: withDatabaseAlarm });
    const alarms = Object.values(template.Resources).filter(({ Type }) => Type === 'AWS::CloudWatch::Alarm');
    expect(alarms.map(({ Properties }) => Properties!.TreatMissingData)).toEqual(['breaching']);
  });

  test('of a stage without sleep read nothing of the state record', async () => {
    const { variables, statements: granted } = serviceLambda(await synthesize({ resources: withDatabaseAlarm }));
    expect(variables.STP_STAGE_SLEEPS).toBeUndefined();
    expect(granted.filter(readsStateRecord)).toEqual([]);
  });
});

describe('a stage without sleep', () => {
  test('gets nothing for it', async () => {
    const template = await synthesize({});
    expect(Object.keys(template.Resources).filter((logicalId) => /^StpStage(Power|Check)/.test(logicalId))).toEqual([]);
    expect(configManager.stageSettings).toBeUndefined();
  });
});

describe('the price estimate reads the plan the deploy writes', () => {
  // The deploy and `stacktape cost` price a sleeping stage from the config alone (`planSleepOfConfig`); the deploy
  // writes its plan from the resolved config. They must stop the same things.
  const function_ = (properties: Record<string, unknown>) => ({
    type: 'function',
    properties: { packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } }, ...properties }
  });
  const cases: Array<{ name: string; sleep: unknown; stackConfig?: Record<string, unknown>; resources?: object }> = [
    { name: 'every kind of resource, with keepAwake', sleep: { awakeHours, keepAwake: ['nightlyReport'] } },
    { name: 'sleep by hand only', sleep: {} },
    {
      name: 'a gradual service and NAT instances',
      sleep: { awakeHours },
      stackConfig: { nat: 'ec2', vpc: { shared: false } },
      resources: {
        gradual: {
          type: 'web-service',
          properties: {
            packaging,
            resources,
            loadBalancing: { type: 'application-load-balancer' },
            deployment: { strategy: 'AllAtOnce' },
            usePrivateSubnetsWithNAT: true
          }
        },
        onFargate: { type: 'worker-service', properties: { packaging, resources, usePrivateSubnetsWithNAT: true } },
        mainDb: stageResources.mainDb
      }
    },
    {
      name: 'whenIdle with a function in the VPC and one that uses the database',
      sleep: { awakeHours, whenIdle: true },
      stackConfig: { nat: 'ec2', vpc: { shared: false } },
      resources: {
        web: {
          type: 'web-service',
          properties: {
            packaging,
            resources,
            loadBalancing: { type: 'application-load-balancer' },
            connectTo: ['mainDb']
          }
        },
        fetcher: function_({ joinDefaultVpc: true }),
        orders: function_({ connectTo: ['mainDb'] }),
        mainDb: stageResources.mainDb
      }
    }
  ];
  for (const { name, sleep, stackConfig, resources: configResources } of cases) {
    test(name, async () => {
      await synthesize({ sleep, stackConfig, ...(configResources ? { resources: configResources as never } : {}) });
      expect(planSleepOfConfig(configManager.config)).toEqual(sleepPlanOf(configManager));
    });
  }
});
