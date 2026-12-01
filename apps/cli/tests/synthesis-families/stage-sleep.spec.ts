/**
 * `stackConfig.sleep`: what a deploy writes for the stage-power workflow, what the workflow and the check may touch,
 * and which configs are refused.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { configManager } from '@domain-services/config-manager';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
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
      { kind: 'service', resourceName: 'api', logicalId: 'ApiService' },
      { kind: 'service', resourceName: 'worker', logicalId: 'WorkerService' },
      { kind: 'instance', resourceName: 'mainDb', logicalId: 'MainDbDbInstance' },
      { kind: 'cluster', resourceName: 'neverPausing', logicalId: 'NeverPausingDbCluster' },
      { kind: 'group', use: 'bastion', resourceName: 'jump', logicalId: 'JumpAutoScalingGroup' }
    ]);
    for (const { logicalId } of settings.targets) expect(template.Resources[logicalId]).toBeDefined();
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
    expect(powerSettings().targets.filter(({ kind }) => kind === 'group')).toEqual([
      { kind: 'group', use: 'nat', resourceName: 'NAT instance', logicalId: 'StpNatInstanceAutoScalingGroup0' },
      { kind: 'group', use: 'nat', resourceName: 'NAT instance', logicalId: 'StpNatInstanceAutoScalingGroup1' },
      { kind: 'group', use: 'nat', resourceName: 'NAT instance', logicalId: 'StpNatInstanceAutoScalingGroup2' }
    ]);
    // A single-zone NAT has only the first group. The workflow finds out in the stack; naming all three is harmless.
    expect(template.Resources.StpNatInstanceAutoScalingGroup0).toBeDefined();
    expect(template.Resources.StpNatInstanceAutoScalingGroup1).toBeUndefined();
    await synthesize({
      sleep: { awakeHours, keepAwake: ['nightly'] },
      stackConfig: { nat: 'ec2', vpc: { shared: false } },
      resources: privateResources
    });
    expect(powerSettings().targets.filter(({ kind }) => kind === 'group')).toEqual([]);
    expect(powerSettings().stillBilling.map(({ resourceName }) => resourceName)).toContain('NAT instance');
  });
});

describe('a config whose sleep cannot work is refused before anything is built', () => {
  test.each([
    ['main', undefined, 'its name `main` does not say whether it is production'],
    ['production', undefined, 'its name `production` says production'],
    ['staging', 'production', 'its config says `stageType: production`']
  ])('on stage %s', async (stage, stageType, why) => {
    const error = await failure(() =>
      synthesize({ sleep: { awakeHours }, stage, stackConfig: stageType ? { stageType } : {} })
    );
    expect(error.code).toBe('CONFIG_SLEEP_NOT_ALLOWED_IN_PRODUCTION');
    expect(error.message).toContain(why);
  });

  test('a stage whose name says nothing is allowed once the config says it is not production', async () => {
    await synthesize({ sleep: { awakeHours }, stage: 'main', stackConfig: { stageType: 'non-production' } });
    expect(powerSettings().targets.length).toBeGreaterThan(0);
  });

  test.each([
    [{ ...awakeHours, timezone: 'Europe/Pragu' }, 'CONFIG_SLEEP_TIMEZONE_INVALID'],
    [{ ...awakeHours, from: '8:00' }, 'CONFIG_SLEEP_HOURS_INVALID'],
    [{ ...awakeHours, from: '24:00' }, 'CONFIG_SLEEP_HOURS_INVALID'],
    [{ ...awakeHours, to: '08:00' }, 'CONFIG_SLEEP_HOURS_INVALID'],
    [{ ...awakeHours, days: [] }, 'CONFIG_SLEEP_DAYS_INVALID'],
    [{ ...awakeHours, days: ['monday', 'monday'] }, 'CONFIG_SLEEP_DAYS_INVALID']
  ])('awake hours %j', async (hours, code) => {
    expect((await failure(() => synthesize({ sleep: { awakeHours: hours } }))).code).toBe(code);
  });

  test('keepAwake must name resources of the config', async () => {
    const error = await failure(() => synthesize({ sleep: { awakeHours, keepAwake: ['nightlyRepor'] } }));
    expect(error.code).toBe('CONFIG_SLEEP_KEEP_AWAKE_UNKNOWN');
    expect(error.message).toContain('`nightlyRepor`');
  });
});

describe('a stage without sleep', () => {
  test('gets nothing for it', async () => {
    const template = await synthesize({});
    expect(Object.keys(template.Resources).filter((logicalId) => /^StpStage(Power|Check)/.test(logicalId))).toEqual([]);
    expect(configManager.stageSettings).toBeUndefined();
  });
});
