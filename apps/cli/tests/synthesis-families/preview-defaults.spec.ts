/**
 * Preview defaults: a deploy marked as a preview (`--preview`, `STACKTAPE_PREVIEW`) gets `sleep.whenIdle` and Spot for
 * its container services, unless the config says otherwise, and never on a stage that counts as production.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { configManager } from '@domain-services/config-manager';
import { ec2Manager } from '@domain-services/ec2-manager';
import {
  describePreviewDefaults,
  type PreviewContext,
  readPreviewContext
} from '@domain-services/config-manager/utils/preview-defaults';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import type { SupportedAWSRegion } from '@stacktape/config/aws-regions';
import type { StageType } from '@stacktape/console-api/stages';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import type { CliError } from '@utils/errors';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const fixturesDir = join(import.meta.dir, 'fixtures');
const packaging = { type: 'js-bundle', properties: { entryfilePath: './src/web.ts' } };
const fargate = { cpu: 0.25, memory: 512 };

const previewResources = () => ({
  api: { type: 'web-service', properties: { packaging, resources: { ...fargate } } },
  worker: { type: 'worker-service', properties: { packaging, resources: { ...fargate }, connectTo: ['jobs'] } },
  jobs: { type: 'sqs-queue', properties: {} }
});

type Template = CloudFormationTemplate & {
  Resources: Record<string, { Type: string; Properties?: Record<string, unknown>; DependsOn?: string[] }>;
};

const FLAG: PreviewContext = { source: 'flag' };

const synthesize = async ({
  stackConfig = {},
  resources = previewResources(),
  stage = 'pr-12',
  region,
  preview = FLAG,
  consoleStageType
}: {
  stackConfig?: Record<string, unknown>;
  resources?: Record<string, unknown>;
  stage?: string;
  region?: SupportedAWSRegion;
  preview?: PreviewContext | null;
  consoleStageType?: StageType;
}) =>
  (await synthesizeFixture({
    compiledConfig: { config: { stackConfig, resources } } as never,
    workingDir: fixturesDir,
    identity: { stage, ...(region && { region }) },
    ...(preview && { preview }),
    ...(consoleStageType && { consoleStageType })
  })) as Template;

const strategy = (template: Template, name: string) =>
  template.Resources[cfLogicalNames.ecsService(name, false)]!.Properties!.CapacityProviderStrategy;
const powerSettings = () => configManager.stageSettings?.features['stage-power'] as StagePowerSettings | undefined;
const hasStagePowerResources = (template: Template) =>
  Object.keys(template.Resources).some((logicalId) => /StpStage(Power|Check|Waker)/.test(logicalId));

const failure = async (operation: () => Promise<unknown>) => {
  try {
    await operation();
  } catch (error) {
    return error as CliError;
  }
  throw new Error('Expected the synthesis to fail.');
};

describe('a preview deploy', () => {
  test('gets sleep when unused and Spot for every container service', async () => {
    const template = await synthesize({});
    expect(powerSettings()?.whenIdle?.afterMinutes).toBe(30);
    expect(hasStagePowerResources(template)).toBe(true);
    for (const name of ['api', 'worker']) {
      expect(strategy(template, name)).toEqual([{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }]);
    }
    expect(configManager.previewDefaults).toEqual({
      source: 'flag',
      sleep: { kind: 'applied', afterMinutes: 30, databases: [] },
      spot: { applied: ['api', 'worker'], config: [], notPossible: [] }
    });
    // The stored configuration and the price see what the template got.
    expect(configManager.rawConfig?.stackConfig?.sleep).toEqual({ whenIdle: true });
    expect(configManager.rawConfig?.resources.api).toMatchObject({
      properties: { resources: { useSpotInstances: true } }
    });
    expect(describePreviewDefaults(configManager.previewDefaults!)).toBe(
      "Preview deploy: Stacktape puts this stage to sleep after 30 minutes without use and runs `api` and `worker` on Spot. Opening the stage's address wakes it in about 2 minutes."
    );
  });

  test('says that a visit waits for a database the sleep stopped', async () => {
    const resources = {
      ...previewResources(),
      db: {
        type: 'relational-database',
        properties: {
          credentials: { masterUserPassword: 'not-a-real-password' },
          engine: { type: 'postgres', properties: { version: '16', primaryInstance: { instanceSize: 'db.t4g.micro' } } }
        }
      }
    };
    await synthesize({ resources });
    expect(describePreviewDefaults(configManager.previewDefaults!)).toContain(
      "Opening the stage's address wakes it in about 5 minutes, because `db` has to start."
    );
  });

  test('keeps what the config sets: sleep: false, useSpotInstances: false, its own whenIdle', async () => {
    const resources = previewResources();
    (resources.api.properties.resources as Record<string, unknown>).useSpotInstances = false;
    const off = await synthesize({ stackConfig: { sleep: false }, resources });
    expect(powerSettings()).toBeUndefined();
    expect(hasStagePowerResources(off)).toBe(false);
    expect(off.Resources[cfLogicalNames.ecsService('api', false)]!.Properties!.LaunchType).toBe('FARGATE');
    expect(strategy(off, 'api')).toBeUndefined();
    expect(strategy(off, 'worker')).toEqual([{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }]);
    expect(describePreviewDefaults(configManager.previewDefaults!)).toBe(
      'Preview deploy: Stacktape runs `worker` on Spot. The config sets `sleep` and `useSpotInstances` of `api` itself, and the config wins.'
    );

    await synthesize({ stackConfig: { sleep: { whenIdle: { afterMinutes: 15 } } } });
    expect(powerSettings()?.whenIdle?.afterMinutes).toBe(15);
    expect(configManager.previewDefaults?.sleep).toEqual({ kind: 'config' });

    await synthesize({ stackConfig: { sleep: { whenIdle: false } } });
    expect(powerSettings()?.whenIdle).toBeUndefined();
  });

  test('adds whenIdle to a sleep the config has without it', async () => {
    await synthesize({
      stackConfig: { sleep: { awakeHours: { timezone: 'Europe/Prague', from: '08:00', to: '19:00' } } }
    });
    expect(powerSettings()?.awakeHours?.from).toBe('08:00');
    expect(powerSettings()?.whenIdle?.afterMinutes).toBe(30);
    expect(configManager.rawConfig?.stackConfig?.sleep).toMatchObject({ whenIdle: true });
  });

  test('gets nothing on a stage that counts as production, whatever the flag says', async () => {
    const plain = await synthesize({ stage: 'main', preview: null });
    const cases: Parameters<typeof synthesize>[0][] = [
      // A name that says nothing counts as production, as for sleep itself.
      { stage: 'main' },
      { stage: 'production' },
      { stage: 'pr-12', stackConfig: { stageType: 'production' } },
      { stage: 'pr-12', consoleStageType: 'production' }
    ];
    for (const input of cases) {
      const template = await synthesize(input);
      expect(powerSettings()).toBeUndefined();
      expect(strategy(template, 'api')).toBeUndefined();
      expect(configManager.previewDefaults?.sleep).toEqual({ kind: 'production' });
      if (input.stage === 'main') expect(template).toEqual(plain);
    }
    await synthesize({ stage: 'main' });
    expect(describePreviewDefaults(configManager.previewDefaults!)).toBe(
      'Preview deploy without its defaults (sleep when unused, Spot): stage counts as production, because its name `main` does not say whether it is production, and then Stacktape takes it for production.'
    );
  });

  test('a stage with stageType: non-production gets them under any name', async () => {
    const template = await synthesize({ stage: 'acme', stackConfig: { stageType: 'non-production' } });
    expect(powerSettings()?.whenIdle?.afterMinutes).toBe(30);
    expect(strategy(template, 'api')).toEqual([{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }]);
  });

  test('skips what cannot work and says why, without failing the deploy', async () => {
    const init = spyOn(ec2Manager, 'init').mockImplementation(async () => {
      ec2Manager.ec2InstanceTypes = [
        {
          InstanceType: 't3.micro',
          MemoryInfo: { SizeInMiB: 1024 },
          ProcessorInfo: { SupportedArchitectures: ['x86_64'] }
        }
      ];
    });
    let nlb: Template;
    try {
      nlb = await synthesize({
        resources: {
          tcp: {
            type: 'web-service',
            properties: {
              packaging,
              resources: { ...fargate },
              loadBalancing: { type: 'network-load-balancer', properties: { ports: [{ port: 8080, protocol: 'TCP' }] } }
            }
          },
          onEc2: {
            type: 'worker-service',
            properties: { packaging, resources: { instanceTypes: ['t3.micro'] } }
          },
          gradual: {
            type: 'web-service',
            properties: {
              packaging,
              resources: { ...fargate },
              loadBalancing: { type: 'application-load-balancer' },
              deployment: { strategy: 'AllAtOnce' }
            }
          }
        }
      });
    } finally {
      init.mockRestore();
    }
    expect(powerSettings()).toBeUndefined();
    expect(hasStagePowerResources(nlb)).toBe(false);
    expect(strategy(nlb, 'tcp')).toEqual([{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }]);
    expect(configManager.previewDefaults?.sleep.kind).toBe('not-possible');
    expect(configManager.previewDefaults?.spot).toEqual({
      applied: ['tcp'],
      config: [],
      notPossible: [
        { name: 'onEc2', reason: 'it runs on EC2 instances (`instanceTypes`)' },
        { name: 'gradual', reason: 'it shifts traffic gradually (`deployment`)' }
      ]
    });
    expect(configManager.rawConfig?.stackConfig?.sleep).toBeUndefined();
    const line = describePreviewDefaults(configManager.previewDefaults!);
    expect(line).toStartWith('Preview deploy: Stacktape runs `tcp` on Spot. No sleep: ');
    expect(line).toEndWith(
      '; not on Spot: `onEc2`, because it runs on EC2 instances (`instanceTypes`); not on Spot: `gradual`, because it shifts traffic gradually (`deployment`).'
    );

    // Nothing to stop: sleep would only add its functions.
    await synthesize({
      resources: { handler: { type: 'function', properties: { packaging } } }
    });
    expect(powerSettings()).toBeUndefined();
    expect(configManager.previewDefaults?.sleep).toEqual({
      kind: 'not-possible',
      reason: 'nothing in this stage stops while it sleeps'
    });

    const meSouth = await synthesize({ region: 'me-south-1' });
    expect(powerSettings()).toBeUndefined();
    expect(strategy(meSouth, 'api')).toEqual([{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }]);
  });

  test('leaves sleep out when a sleeping worker could miss a message, and keeps Spot', async () => {
    const resources = previewResources();
    (resources.jobs.properties as Record<string, unknown>).messageRetentionPeriodSeconds = 600;
    const template = await synthesize({ resources });
    expect(powerSettings()).toBeUndefined();
    expect(configManager.previewDefaults?.sleep).toMatchObject({ kind: 'not-possible' });
    expect(describePreviewDefaults(configManager.previewDefaults!)).toContain(
      'No sleep: `sleep` lets `worker` sleep, and it reads queue `jobs`, which keeps a message for 600 seconds.'
    );
    expect(strategy(template, 'worker')).toEqual([{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }]);
  });

  test('a preview name alone does nothing: without the flag a pr- stage deploys as configured', async () => {
    const template = await synthesize({ preview: null });
    expect(configManager.previewDefaults).toBeUndefined();
    expect(powerSettings()).toBeUndefined();
    expect(hasStagePowerResources(template)).toBe(false);
    expect(template.Resources[cfLogicalNames.ecsService('api', false)]!.Properties!.LaunchType).toBe('FARGATE');
  });
});

describe('who marks a deploy as a preview', () => {
  test('the flag or STACKTAPE_PREVIEW, for deploy and diff only; the flag wins', () => {
    expect(readPreviewContext({ command: 'deploy', flag: true, env: undefined })).toEqual({ source: 'flag' });
    expect(readPreviewContext({ command: 'diff', flag: undefined, env: 'true' })).toEqual({ source: 'environment' });
    expect(readPreviewContext({ command: 'deploy', flag: undefined, env: '1' })).toEqual({ source: 'environment' });
    expect(readPreviewContext({ command: 'deploy', flag: false, env: 'true' })).toBeUndefined();
    expect(readPreviewContext({ command: 'deploy', flag: undefined, env: 'false' })).toBeUndefined();
    expect(readPreviewContext({ command: 'deploy', flag: undefined, env: '' })).toBeUndefined();
    expect(readPreviewContext({ command: 'deploy', flag: undefined, env: undefined })).toBeUndefined();
    for (const command of ['synth', 'validate', 'dev', 'delete', 'rollback']) {
      expect(readPreviewContext({ command, flag: true, env: 'true' })).toBeUndefined();
    }
  });

  test('a value of STACKTAPE_PREVIEW that is neither true nor false stops the deploy', async () => {
    const error = await failure(async () => readPreviewContext({ command: 'deploy', flag: undefined, env: 'pr-12' }));
    expect(error.code).toBe('CLI_PREVIEW_ENV_INVALID');
  });
});
