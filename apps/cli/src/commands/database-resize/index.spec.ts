import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { createFakeRds, type FakeRds } from '@domain-services/database-resize/fake-rds';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
// The real modules, loaded before the mocks below replace them, so a mock keeps every export it does not replace.
import * as realTui from '@application-services/tui-manager';
import * as realGlobalState from '@application-services/global-state-manager';
import * as realStackManager from '@domain-services/cloudformation-stack-manager';
import * as realConfigManager from '@domain-services/config-manager';
import * as realOverview from '@domain-services/deployed-stack-overview-manager';
import * as realStackLock from '@domain-services/stack-operation-lock';
import * as realPowerReconciler from '@domain-services/stacktape-features/stage-power-reconciler';
import * as realAgentMode from '../_utils/agent-mode';
import * as realInitialization from '../_utils/initialization';
import * as realIo from './io';
import * as realSdk from '@utils/aws-sdk-manager';

/**
 * `stacktape database resize` asks before it resizes a stage that may be production. The stage's production mark (in
 * its state record) decides before the config, the Console and the name: a failed promotion of `staging` leaves the
 * mark while the restored config still says non-production, and sleep, spend protection and automatic resizing all
 * treat the stage as production then.
 */
const prompts: string[] = [];
const world = {
  args: {} as Record<string, unknown>,
  stage: 'staging',
  stageType: 'non-production' as string | undefined,
  canAsk: false,
  answer: true,
  /** The state record's body, or a failure to read it. */
  stateRecord: undefined as string | undefined | Error,
  databases: [] as StpRelationalDatabase[],
  fake: undefined as unknown as FakeRds
};

mock.module('@application-services/tui-manager', () => ({
  ...realTui,
  tuiManager: {
    info: () => {},
    warn: () => {},
    success: () => {},
    debug: () => {},
    prettyCommand: (command: string) => `stacktape ${command.replace(':', ' ')}`,
    promptConfirm: async ({ message }: { message: string }) => {
      prompts.push(message);
      return world.answer;
    }
  }
}));
mock.module('@application-services/global-state-manager', () => ({
  ...realGlobalState,
  globalStateManager: {
    get args() {
      return world.args;
    },
    get targetStack() {
      return { stage: world.stage, globallyUniqueStackHash: 'a0e0b1e', stackName: `shop-${world.stage}` };
    },
    projects: []
  }
}));
mock.module('@domain-services/cloudformation-stack-manager', () => ({
  ...realStackManager,
  stackManager: {
    get existingStackResources() {
      return [{ LogicalResourceId: cfLogicalNames.dbInstance('db'), PhysicalResourceId: DB }];
    }
  }
}));
mock.module('@domain-services/config-manager', () => ({
  ...realConfigManager,
  configManager: {
    get databases() {
      return world.databases;
    },
    get config() {
      return { stackConfig: { stageType: world.stageType } };
    },
    finalTransform: undefined
  }
}));
mock.module('@domain-services/deployed-stack-overview-manager', () => ({
  ...realOverview,
  deployedStackOverviewManager: { stackInfoMap: {} }
}));
mock.module('@domain-services/stack-operation-lock', () => ({
  ...realStackLock,
  holdStackLock: async () => ({ confirm: async () => {}, release: async () => {} })
}));
mock.module('@domain-services/stacktape-features/stage-power-reconciler', () => ({
  ...realPowerReconciler,
  wakeStageBeforeDatabaseResize: async () => {}
}));
mock.module('../_utils/initialization', () => ({
  ...realInitialization,
  initializeStackServicesForWorkingWithDeployedStack: async () => ({
    args: world.args,
    stackContext: { stage: world.stage, projectName: 'shop', region: 'eu-west-1' }
  })
}));
mock.module('../_utils/agent-mode', () => ({
  ...realAgentMode,
  canAskForConfirmation: () => world.canAsk,
  isAgentMode: () => false
}));
mock.module('./io', () => ({ ...realIo, createCliResizeIo: () => world.fake.io }));
mock.module('@utils/aws-sdk-manager', () => ({
  ...realSdk,
  awsSdkManager: {
    rds: { getInstance: ({ identifier }: { identifier: string }) => world.fake.api.describeInstance(identifier) },
    s3: {
      getObjectIfExists: async () => {
        if (world.stateRecord instanceof Error) throw world.stateRecord;
        return world.stateRecord === undefined ? undefined : { body: world.stateRecord, etag: '"1"' };
      }
    }
  }
}));

let command: typeof import('./index');
beforeAll(async () => {
  command = await import('./index');
});

const DB = 'app-staging-db';
const postgres = (instanceSize: string): StpRelationalDatabase =>
  ({
    name: 'db',
    type: 'relational-database',
    configParentResourceType: 'relational-database',
    nameChain: ['db'],
    credentials: { masterUserPassword: 'x' },
    engine: { type: 'postgres', properties: { version: '18.3', primaryInstance: { instanceSize } } }
  }) as StpRelationalDatabase;

const stateRecord = (production?: { since: string; why: string }) =>
  JSON.stringify({ formatVersion: 1, generation: 1, features: {}, ...(production && { production }) });
const marked = stateRecord({
  since: '2026-12-02T10:00:00.000Z',
  why: 'The stage counted as production when an earlier release came back.'
});

beforeEach(() => {
  prompts.length = 0;
  Object.assign(world, {
    args: {},
    stage: 'staging',
    stageType: 'non-production',
    canAsk: false,
    answer: true,
    stateRecord: undefined
  });
  world.fake = createFakeRds();
  world.fake.seedRdsInstance({ instanceId: DB });
  world.databases = [postgres('db.t4g.small')];
});

describe('database resize after a failed promotion of staging', () => {
  test('the production mark outweighs the restored config: without --yes nothing is resized', async () => {
    world.stateRecord = marked;
    await expect(command.commandDatabaseResize()).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
    expect(world.fake.recordWrites).toEqual([]);
  });

  test('in a terminal it asks, and "no" leaves the database as it is', async () => {
    world.stateRecord = marked;
    world.canAsk = true;
    world.answer = false;
    await expect(command.commandDatabaseResize()).rejects.toMatchObject({ code: 'DATABASE_RESIZE_CANCELLED' });
    expect(prompts).toEqual(['Resize db on staging now? Writes pause for a few seconds.']);
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
  });

  test('a state record that cannot be read counts as production too', async () => {
    world.stateRecord = new Error('AccessDenied');
    await expect(command.commandDatabaseResize()).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
  });

  test('without a mark, a stage the config says is non-production is resized without asking', async () => {
    world.stateRecord = stateRecord();
    const result = await command.commandDatabaseResize();
    expect(result.databases).toMatchObject([{ resourceName: 'db', outcome: 'resized' }]);
    expect(prompts).toEqual([]);
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
  });
});
