import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import { beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { createFakeRds, type FakeRds } from '@domain-services/database-resize/fake-rds';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
// The real modules, loaded before the mocks below replace them, so a mock keeps every export it does not replace: a
// test file that runs later in the same process still finds them.
import * as realTui from '@application-services/tui-manager';
import * as realGlobalState from '@application-services/global-state-manager';
import * as realStackManager from '@domain-services/cloudformation-stack-manager';
import * as realConfigManager from '@domain-services/config-manager';
import * as realStackLock from '@domain-services/stack-operation-lock';
import * as realAgentMode from '../_utils/agent-mode';
import * as realIo from './io';
import * as realSdk from '@utils/aws-sdk-manager';

/**
 * The deploy's side of the database resize: who decides, what is said, and that nothing changes without that decision.
 * The steps themselves run against the in-memory RDS of the step library's own tests.
 */
const said: { level: string; message: string }[] = [];
const prompts: { message: string; defaultValue?: boolean }[] = [];
const world = {
  args: {} as Record<string, unknown>,
  stage: 'main',
  stageType: undefined as string | undefined,
  canAsk: false,
  answer: true,
  action: 'update',
  /** The body of the stage's state record, which may mark the stage as production. */
  stateRecord: undefined as string | undefined,
  databases: [] as StpRelationalDatabase[],
  stackResources: [] as { LogicalResourceId: string; PhysicalResourceId: string }[],
  fake: undefined as unknown as FakeRds,
  /** The stack as CloudFormation describes it, for the stack delete. */
  cloudFormation: {
    status: 'UPDATE_COMPLETE' as string | undefined,
    resources: [] as {
      ResourceType: string;
      LogicalResourceId: string;
      ResourceStatus: string;
      PhysicalResourceId: string;
    }[]
  }
};

const say = (level: string) => (message: string) => {
  said.push({ level, message });
};
mock.module('@application-services/tui-manager', () => ({
  ...realTui,
  tuiManager: {
    info: say('info'),
    warn: say('warn'),
    success: say('success'),
    debug: say('debug'),
    prettyCommand: (command: string) => `stacktape ${command.replace(':', ' ')}`,
    prettyOption: () => '--database-resize',
    promptConfirm: async (prompt: { message: string; defaultValue?: boolean }) => {
      prompts.push(prompt);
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
      return { stage: world.stage, globallyUniqueStackHash: 'a0e0b1e' };
    }
  }
}));
mock.module('@domain-services/cloudformation-stack-manager', () => ({
  ...realStackManager,
  stackManager: {
    get stackActionType() {
      return world.action;
    },
    get existingStackResources() {
      return world.stackResources;
    }
  }
}));
mock.module('@domain-services/config-manager', () => ({
  ...realConfigManager,
  configManager: {
    get databases() {
      return world.databases;
    },
    get stackConfig() {
      return { stageType: world.stageType };
    },
    consoleStageType: undefined
  }
}));
mock.module('@domain-services/stack-operation-lock', () => ({
  ...realStackLock,
  holdStackLock: async () => ({ confirm: async () => {} })
}));
mock.module('../_utils/agent-mode', () => ({ ...realAgentMode, canAskForConfirmation: () => world.canAsk }));
mock.module('./io', () => ({ ...realIo, createCliResizeIo: () => world.fake.io }));
mock.module('@utils/aws-sdk-manager', () => ({
  ...realSdk,
  awsSdkManager: {
    rds: {
      getInstance: ({ identifier }: { identifier: string }) => world.fake.api.describeInstance(identifier)
    },
    s3: {
      bucketExists: async () => true,
      getObjectIfExists: async () => world.stateRecord && { body: world.stateRecord, etag: '"1"' }
    },
    cloudFormation: {
      getDetails: async () => (world.cloudFormation.status ? { StackStatus: world.cloudFormation.status } : undefined),
      getResources: async () => world.cloudFormation.resources
    }
  }
}));

let hook: typeof import('./deploy-hook');
beforeAll(async () => {
  hook = await import('./deploy-hook');
});

const DB = 'app-prod-db';
const instanceLogicalId = cfLogicalNames.dbInstance('db');
const template = (instanceClass: string, more: Record<string, unknown> = {}): CloudFormationTemplate =>
  ({
    Resources: {
      [instanceLogicalId]: {
        Type: 'AWS::RDS::DBInstance',
        Properties: { DBInstanceClass: instanceClass, AllocatedStorage: '20', ...more }
      }
    }
  }) as unknown as CloudFormationTemplate;

const postgres = (instanceSize: string): StpRelationalDatabase => ({
  name: 'db',
  type: 'relational-database',
  configParentResourceType: 'relational-database',
  nameChain: ['db'],
  credentials: { masterUserPassword: 'x' },
  engine: { type: 'postgres', properties: { version: '18.3', primaryInstance: { instanceSize } } }
});

const run = (newTemplate = template('db.t4g.small'), { rollsBackOnFailure = false } = {}) =>
  hook.resizeDatabasesBeforeCloudFormation({
    oldTemplate: template('db.t4g.micro'),
    newTemplate,
    bucketName: 'bucket',
    rollsBackOnFailure
  });

const messages = (level = 'info') => said.filter((entry) => entry.level === level).map(({ message }) => message);

beforeEach(() => {
  said.length = 0;
  prompts.length = 0;
  Object.assign(world, {
    args: {},
    stage: 'main',
    stageType: undefined,
    canAsk: false,
    answer: true,
    action: 'update',
    stateRecord: undefined
  });
  world.fake = createFakeRds();
  world.fake.seedRdsInstance();
  world.cloudFormation = { status: 'UPDATE_COMPLETE', resources: [] };
  world.databases = [postgres('db.t4g.small')];
  world.stackResources = [{ LogicalResourceId: instanceLogicalId, PhysicalResourceId: DB }];
});

describe('a deploy that changes only the size of a database', () => {
  test('with the flag: resizes with a short pause before CloudFormation, and reports the kept instance', async () => {
    world.args = { databaseResize: 'short-pause' };
    const reports = await run();
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
    expect(reports).toMatchObject([
      {
        resourceName: 'db',
        mode: 'short-pause',
        sizeChange: 'db.t4g.micro → db.t4g.small',
        keptInstances: [`${DB}-old1`]
      }
    ]);
    expect(prompts).toEqual([]);
    expect(messages()[0]).toBe(
      'Database db changes size (db.t4g.micro → db.t4g.small) with a short pause, before CloudFormation records the new size. AWS builds a copy on the new size and switches to it. Writes pause for about 15 seconds when we measured it; it varies with load. It takes about 25 minutes. The previous instance is kept, at its normal price, until `stacktape database resize --finish` or the first deploy after 24 hours deletes it; its backups are kept.'
    );
    expect(messages('success')).toEqual([
      'db runs on db.t4g.small. The previous instance app-prod-db-old1 is kept until 2026-12-02 10:14 UTC.'
    ]);
    expect(messages().at(-1)).toBe(
      'The previous instance keeps billing until it is deleted: by stacktape database resize --finish --stage main, or by the first deploy after 2026-12-02 10:14 UTC.'
    );
  });

  test('deciding changes nothing: the resize starts only when the deploy runs it, after its last confirmation', async () => {
    world.args = { databaseResize: 'short-pause' };
    const decided = await hook.planDatabaseResizes({
      oldTemplate: template('db.t4g.micro'),
      newTemplate: template('db.t4g.small'),
      bucketName: 'bucket',
      rollsBackOnFailure: false
    });
    expect(world.fake.callNames()).toEqual([]);
    expect(world.fake.recordWrites).toEqual([]);
    expect(said).toEqual([]);
    expect(await decided.run()).toMatchObject([{ mode: 'short-pause' }]);
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
  });

  test('without the flag and without a terminal: resizes the plain way, as before, and names the flag', async () => {
    const reports = await run();
    expect(world.fake.callNames()).toEqual([]);
    expect(reports).toMatchObject([{ resourceName: 'db', mode: 'plain' }]);
    expect(messages()).toEqual([
      'Database db changes size (db.t4g.micro → db.t4g.small). AWS restarts it on the new size: about 2 minutes without connections. To pause writes for about 15 seconds instead, pass --database-resize short-pause; the deploy then takes about 25 minutes longer.'
    ]);
  });

  test('--yes never starts the short pause, in CI or on a stage that may be production', async () => {
    world.args = { autoConfirmOperation: true };
    expect(await run()).toMatchObject([{ mode: 'plain' }]);
    expect(world.fake.callNames()).toEqual([]);
    expect(prompts).toEqual([]);

    // In a terminal on a stage whose type is unknown, the question is still asked.
    world.canAsk = true;
    world.answer = false;
    expect(await run()).toMatchObject([{ mode: 'plain' }]);
    expect(prompts).toHaveLength(1);
    expect(world.fake.callNames()).toEqual([]);
  });

  test('in a terminal it shows both ways and asks; Enter means "no" unless the stage is known non-production', async () => {
    world.canAsk = true;
    world.answer = false;
    await run();
    expect(prompts).toEqual([
      { message: 'Resize db with a short pause? "No" resizes it the plain way.', defaultValue: false }
    ]);
    expect(messages()[0]).toBe(
      [
        'Database db changes size (db.t4g.micro → db.t4g.small).',
        '  Plain: AWS restarts it on the new size: about 2 minutes without connections.',
        '  Short pause: AWS builds a copy on the new size and switches to it. Writes pause for about 15 seconds when we measured it; it varies with load. It takes about 25 minutes. The previous instance is kept, at its normal price, until `stacktape database resize --finish` or the first deploy after 24 hours deletes it; its backups are kept.'
      ].join('\n')
    );
    expect(world.fake.callNames()).toEqual([]);

    prompts.length = 0;
    world.stage = 'staging';
    await run();
    expect(prompts[0].defaultValue).toBe(true);
    prompts.length = 0;
    world.stage = 'staging';
    world.stageType = 'production';
    await run();
    expect(prompts[0].defaultValue).toBe(false);
  });

  test('answering yes runs the resize', async () => {
    world.canAsk = true;
    expect(await run()).toMatchObject([{ mode: 'short-pause' }]);
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
  });

  test('on a known non-production stage, --yes in a terminal resizes the plain way without asking', async () => {
    world.canAsk = true;
    world.stage = 'dev';
    world.args = { autoConfirmOperation: true };
    expect(await run()).toMatchObject([{ mode: 'plain' }]);
    expect(prompts).toEqual([]);
  });

  test('a stage marked production after a failed promotion asks, though the config and the name say non-production', async () => {
    world.canAsk = true;
    world.answer = false;
    world.stage = 'dev';
    world.stageType = 'non-production';
    world.args = { autoConfirmOperation: true };
    world.stateRecord = JSON.stringify({
      formatVersion: 1,
      generation: 1,
      features: {},
      production: {
        since: '2026-12-02T10:00:00.000Z',
        why: 'The stage counted as production when an earlier release came back.'
      }
    });
    expect(await run()).toMatchObject([{ mode: 'plain' }]);
    expect(prompts).toEqual([
      { message: 'Resize db with a short pause? "No" resizes it the plain way.', defaultValue: false }
    ]);
    expect(world.fake.callNames()).toEqual([]);
  });

  test('says that a rollback would undo the resize the plain way when the deploy rolls back on failure', async () => {
    world.args = { databaseResize: 'short-pause' };
    await run(undefined, { rollsBackOnFailure: true });
    expect(messages()[0]).toEndWith(
      'If this deploy fails afterwards, CloudFormation rolls back and returns the database to its previous size the plain way.'
    );
  });
});

describe('the size a deploy resizes to', () => {
  test("is the template's, after overrides and transforms, when it differs from the config", async () => {
    world.args = { databaseResize: 'short-pause' };
    world.databases = [postgres('db.t4g.small')];
    expect(await run(template('db.t4g.medium'))).toMatchObject([{ mode: 'short-pause' }]);
    expect(world.fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.medium');
  });
});

describe('a deploy where the short pause is not used', () => {
  test('more of the database changes than its size: plain, with what else changes', async () => {
    const reports = await run(template('db.t4g.small', { AllocatedStorage: '50' }));
    expect(world.fake.callNames()).toEqual([]);
    expect(reports).toMatchObject([{ mode: 'plain' }]);
    expect(messages()[0]).toBe(
      `Database db changes size (db.t4g.micro → db.t4g.small). AWS restarts it on the new size: about 2 minutes without connections. A resize with a short pause is not offered because this deploy changes more of the database than its size (${instanceLogicalId}.AllocatedStorage). Deploy the size change on its own to use the short pause.`
    );
  });

  test('an engine without Blue/Green: plain, with the reason', async () => {
    world.fake = createFakeRds();
    world.fake.seedRdsInstance({ engine: 'sqlserver-ex', engineVersion: '15.00.4073.23.v1' });
    expect(await run()).toMatchObject([{ mode: 'plain' }]);
    expect(messages()[0]).toContain(
      'A resize with a short pause is not possible here: AWS has no Blue/Green deployments for sqlserver-ex.'
    );
    expect(world.fake.callNames()).toEqual([]);
  });

  test('a short pause asked for by flag that is not possible stops the deploy: a plain restart needs its own flag', async () => {
    world.fake = createFakeRds();
    world.fake.seedRdsInstance({ engine: 'sqlserver-ex', engineVersion: '15.00.4073.23.v1' });
    world.args = { databaseResize: 'short-pause', autoConfirmOperation: true };
    const error = await run().catch((caught: unknown) => caught as { code: string; message: string; hints: string[] });
    expect(error).toMatchObject({
      code: 'DATABASE_RESIZE_SHORT_PAUSE_UNAVAILABLE',
      message: 'Database db cannot be resized with a short pause: AWS has no Blue/Green deployments for sqlserver-ex.',
      hints: [
        'Pass --database-resize plain to resize it the plain way. AWS restarts it on the new size: about 2 minutes without connections.'
      ]
    });
    world.args = { databaseResize: 'short-pause' };
    await expect(run(template('db.t4g.small', { AllocatedStorage: '50' }))).rejects.toMatchObject({
      code: 'DATABASE_RESIZE_SHORT_PAUSE_UNAVAILABLE'
    });
    expect(world.fake.callNames()).toEqual([]);
    world.args = { databaseResize: 'plain', autoConfirmOperation: true };
    expect(await run()).toMatchObject([{ mode: 'plain' }]);
    expect(world.fake.callNames()).toEqual([]);
  });

  test('IAM database authentication: plain, with the reason in one line', async () => {
    world.fake.instances.get(DB)!.IAMDatabaseAuthenticationEnabled = true;
    expect(await run()).toMatchObject([{ mode: 'plain' }]);
    expect(messages()[0]).toContain(
      'A resize with a short pause is not possible here: IAM database authentication is on, and the switch would give the database a new resource ID that IAM policies of applications do not name yet.'
    );
  });

  test('a database that already has the size (a deploy run again after the resize): nothing is said or done', async () => {
    world.fake = createFakeRds();
    world.fake.seedRdsInstance({ instanceClass: 'db.t4g.small' });
    world.args = { databaseResize: 'short-pause' };
    expect(await run()).toMatchObject([{ mode: 'none' }]);
    expect(said).toEqual([]);
    expect(world.fake.callNames()).toEqual([]);
  });

  test('a first deploy, a stack without databases, or a deploy that leaves the database alone reads nothing', async () => {
    world.action = 'create';
    expect(await run()).toEqual([]);
    world.action = 'update';
    world.databases = [];
    expect(await run()).toEqual([]);
    world.databases = [postgres('db.t4g.micro')];
    expect(await run(template('db.t4g.micro'))).toEqual([]);
    expect(said).toEqual([]);
  });
});

describe('a deploy that finds an unfinished resize', () => {
  const interrupt = async () => {
    world.args = { databaseResize: 'short-pause' };
    world.fake.behaviour.killAfterChange = 1;
    await expect(run()).rejects.toThrow('killed');
    world.fake.behaviour.killAfterChange = undefined;
    world.args = {};
    said.length = 0;
  };

  test('cannot ask and has no flag: stops before CloudFormation and says how to continue or undo', async () => {
    await interrupt();
    const error = await run().catch((caught: unknown) => caught as { code: string; message: string; hints: string[] });
    expect(error).toMatchObject({ code: 'DATABASE_RESIZE_UNFINISHED' });
    expect((error as { message: string }).message).toBe(
      'A resize of database db with a short pause was started at 2026-12-01 10:00 UTC and is not finished. CloudFormation must not change the database in the middle of it.'
    );
    expect((error as { hints: string[] }).hints).toEqual([
      'Pass --database-resize short-pause to finish it in this deploy, or run stacktape database resize first.',
      'To undo it instead, set db back to its previous size in the config and do the same.'
    ]);
  });

  test('with the flag: continues it, also when the deploy itself no longer changes the size', async () => {
    await interrupt();
    world.args = { databaseResize: 'short-pause' };
    // The config was set back: the deploy changes nothing of the database, and the copy is removed.
    world.databases = [postgres('db.t4g.micro')];
    const reports = await run(template('db.t4g.micro'));
    expect(reports).toMatchObject([{ mode: 'short-pause', detail: 'db runs on db.t4g.micro.' }]);
    expect(world.fake.calls.at(-1)).toMatchObject({ name: 'DeleteBlueGreenDeployment', input: { deleteTarget: true } });
    expect(messages()[0]).toBe('Continuing the resize of database db that was started at 2026-12-01 10:00 UTC.');
  });

  test('a resize that ends on other sizes than the template holds stops the deploy with the sizes', async () => {
    // Killed after the switch, then the config is set back to the old size.
    world.args = { databaseResize: 'short-pause' };
    world.fake.behaviour.killAfterChange = world.fake.changeCount() + 2;
    await expect(run()).rejects.toThrow('killed');
    world.fake.behaviour.killAfterChange = undefined;
    world.databases = [postgres('db.t4g.micro')];
    const error = await run(template('db.t4g.micro')).catch(
      (caught: unknown) => caught as { code: string; message: string }
    );
    expect(error).toMatchObject({
      code: 'DATABASE_RESIZE_SIZE_DIFFERS',
      message:
        "The resize of database db finished, but on other sizes than this deploy's template holds: app-prod-db runs on db.t4g.small, not db.t4g.micro. CloudFormation would not change them, so the deploy stopped before it changed anything else."
    });
  });

  test('in a terminal: asks, and "no" stops the deploy', async () => {
    await interrupt();
    world.canAsk = true;
    world.answer = false;
    await expect(run()).rejects.toMatchObject({ code: 'DATABASE_RESIZE_UNFINISHED' });
    expect(prompts[0]).toMatchObject({ defaultValue: false });
    world.answer = true;
    expect(await run()).toMatchObject([{ mode: 'short-pause' }]);
  });

  test('a resize that cannot go on stops the deploy with the reason and what to do', async () => {
    world.args = { databaseResize: 'short-pause' };
    world.fake.behaviour.switchTimeouts = 5;
    const error = await run().catch((caught: unknown) => caught as { code: string; hints: string[] });
    expect(error).toMatchObject({ code: 'DATABASE_RESIZE_STOPPED' });
    expect((error as { hints: string[] }).hints.slice(-2)).toEqual([
      'CloudFormation was not started, so nothing else of this deploy was applied.',
      'stacktape database resize --status shows what is in progress.'
    ]);
  });
});

describe('a deploy after a resize, while the previous instance is kept', () => {
  const resized = async () => {
    world.args = { databaseResize: 'short-pause' };
    await run();
    world.args = {};
    said.length = 0;
    world.fake.calls.length = 0;
  };
  const sameSize = () =>
    hook.resizeDatabasesBeforeCloudFormation({
      oldTemplate: template('db.t4g.small'),
      newTemplate: template('db.t4g.small'),
      bucketName: 'bucket',
      rollsBackOnFailure: false
    });

  test('reminds of it and what it costs, and leaves it', async () => {
    await resized();
    expect(await sameSize()).toEqual([]);
    expect(messages()).toEqual([
      'Database db: the instance from before its last resize (app-prod-db-old1) is kept until 2026-12-02 10:14 UTC and bills until it is deleted. stacktape database resize --finish deletes it earlier.'
    ]);
    expect(world.fake.callNames()).toEqual([]);
  });

  test('deletes it once the 24 hours have passed, keeping its backups', async () => {
    await resized();
    world.fake.advance(25 * 60 * 60 * 1000);
    await sameSize();
    expect(world.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(world.fake.calls.at(-1)).toMatchObject({
      name: 'DeleteDBInstance',
      input: { deleteAutomatedBackups: false }
    });
    expect(messages()[0]).toBe(
      'Database db: the instance from before its last resize (app-prod-db-old1) was kept until 2026-12-02 10:14 UTC. Deleting it now; its automated backups stay.'
    );
  });

  test('another size change meanwhile is resized the plain way, with the reason', async () => {
    await resized();
    world.databases = [postgres('db.t4g.medium')];
    const toMedium = () =>
      hook.resizeDatabasesBeforeCloudFormation({
        oldTemplate: template('db.t4g.small'),
        newTemplate: template('db.t4g.medium'),
        bucketName: 'bucket',
        rollsBackOnFailure: false
      });
    expect(await toMedium()).toMatchObject([{ mode: 'plain' }]);
    expect(messages().at(-1)).toContain(
      'A resize with a short pause is not possible now: the instance from before the last resize is still kept until 2026-12-02 10:14 UTC.'
    );
    // Asked for by flag, it stops the deploy instead.
    world.args = { databaseResize: 'short-pause' };
    await expect(toMedium()).rejects.toMatchObject({ code: 'DATABASE_RESIZE_SHORT_PAUSE_UNAVAILABLE' });
    expect(world.fake.callNames()).toEqual([]);
  });
});

describe('after a deploy failed past the resize', () => {
  test('says on which size the database runs now', async () => {
    world.args = { databaseResize: 'short-pause' };
    const reports = await run();
    said.length = 0;
    await hook.describeDatabaseSizesAfterFailedDeploy(reports);
    expect(messages('warn')).toEqual([
      "Database db was resized before this deploy failed and runs on db.t4g.small. The stack's template still names the old size; the next successful deploy records the new one without touching the database."
    ]);
    // CloudFormation's rollback put the old size back.
    world.fake.instances.get(DB)!.DBInstanceClass = 'db.t4g.micro';
    said.length = 0;
    await hook.describeDatabaseSizesAfterFailedDeploy(reports);
    expect(messages('warn')[0]).toContain("it runs on db.t4g.micro now: CloudFormation's rollback returned it");
  });
});

describe('a stack delete after a resize', () => {
  const prepare = () =>
    hook.prepareDatabaseResizesForDelete({
      bucketName: 'bucket',
      stackId: 'stack-id',
      stackResources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          PhysicalResourceId: DB,
          rdsInstanceDetail: { DbiResourceId: 'db-current' }
        }
      ]
    });
  const resized = async (seed: Parameters<FakeRds['seedRdsInstance']>[0] = {}) => {
    world.fake = createFakeRds();
    world.fake.seedRdsInstance(seed);
    world.args = { databaseResize: 'short-pause' };
    await run();
    world.fake.calls.length = 0;
    said.length = 0;
  };

  test('is refused while a resize is not finished, with nothing changed', async () => {
    world.args = { databaseResize: 'short-pause' };
    world.fake.behaviour.killAfterChange = 1;
    await expect(run()).rejects.toThrow('killed');
    world.fake.behaviour.killAfterChange = undefined;
    world.fake.calls.length = 0;
    const error = (await prepare().catch((caught: unknown) => caught)) as {
      code: string;
      message: string;
      hints: string[];
    };
    expect(error.hints.at(-1)).toBe(
      'If the database was deleted outside Stacktape, stacktape database resize --finish removes the record of its resize.'
    );
    expect(error).toMatchObject({
      code: 'DATABASE_RESIZE_UNFINISHED',
      message:
        'A resize of database db is not finished. Deleting the stack now would leave what the resize created outside CloudFormation, so the delete stopped before it changed anything.'
    });
    expect(world.fake.callNames()).toEqual([]);
  });

  test('deletes the kept previous instance only once CloudFormation has deleted the database', async () => {
    await resized();
    const hooks = (await prepare())!;
    // CloudFormation refused the delete, or has not started it: the previous instance is a recovery copy and stays.
    await hooks.afterDelete();
    expect(world.fake.callNames()).toEqual([]);
    expect(messages('warn')[0]).toContain('UPDATE_COMPLETE, not being deleted');
    // Deleting, but the database is still there.
    said.length = 0;
    world.cloudFormation = {
      status: 'DELETE_IN_PROGRESS',
      resources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          ResourceStatus: 'DELETE_IN_PROGRESS',
          PhysicalResourceId: DB
        }
      ]
    };
    await hooks.afterDelete();
    expect(world.fake.callNames()).toEqual([]);
    expect(messages('warn')[0]).toContain(`CloudFormation has not deleted ${DB} yet`);
    // RDS has deleted it, but CloudFormation has not recorded it as deleted yet: still nothing.
    said.length = 0;
    world.fake.instances.delete(DB);
    await hooks.afterDelete();
    expect(world.fake.callNames()).toEqual([]);
    expect(messages('warn')[0]).toContain(`CloudFormation has not deleted ${DB} yet`);
    // CloudFormation has deleted it.
    world.cloudFormation.resources[0].ResourceStatus = 'DELETE_COMPLETE';
    await hooks.afterDelete();
    expect(world.fake.callNames()).toContain('DeleteDBInstance');
    expect(world.fake.instances.has(`${DB}-old1`)).toBe(false);
  });

  test('copies of a database the stack retains stay', async () => {
    await resized();
    const hooks = (await prepare())!;
    world.cloudFormation = {
      status: 'DELETE_COMPLETE',
      resources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          ResourceStatus: 'DELETE_SKIPPED',
          PhysicalResourceId: DB
        }
      ]
    };
    await hooks.afterDelete();
    expect(world.fake.callNames()).toEqual([]);
    expect(world.fake.instances.has(`${DB}-old1`)).toBe(true);
  });

  test('a delete that failed on another resource deletes what was kept once the database is gone, and does not run again', async () => {
    await resized();
    const hooks = (await prepare())!;
    world.cloudFormation = {
      status: 'DELETE_FAILED',
      resources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          ResourceStatus: 'DELETE_COMPLETE',
          PhysicalResourceId: DB
        },
        {
          ResourceType: 'AWS::CloudFormation::CustomResource',
          LogicalResourceId: 'SomeCustomResource',
          ResourceStatus: 'DELETE_FAILED',
          PhysicalResourceId: 'custom-1'
        }
      ]
    };
    world.fake.instances.delete(DB);
    expect(await hooks.afterFailedDelete()).toBe(false);
    expect(world.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(messages()).toContain(
      'CloudFormation did not finish the delete, but it deleted the databases. Deleting what database resizes kept now.'
    );
  });

  test('a delete that failed on the groups a kept instance holds deletes it, waits until it is gone, and runs again', async () => {
    await resized();
    const hooks = (await prepare())!;
    expect(hooks.keepsInstances).toBe(true);
    const group = (ResourceType: string, LogicalResourceId: string) => ({
      ResourceType,
      LogicalResourceId,
      ResourceStatus: 'DELETE_FAILED',
      PhysicalResourceId: LogicalResourceId
    });
    world.cloudFormation = {
      status: 'DELETE_FAILED',
      resources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          ResourceStatus: 'DELETE_COMPLETE',
          PhysicalResourceId: DB
        },
        group('AWS::RDS::DBSubnetGroup', 'DbDbSubnetGroup'),
        group('AWS::RDS::DBParameterGroup', 'DbDbParameterGroup'),
        group('AWS::EC2::SecurityGroup', 'DbSecurityGroup')
      ]
    };
    world.fake.instances.delete(DB);
    expect(await hooks.afterFailedDelete()).toBe(true);
    // Deleted and gone, not just asked for: the groups are free for the second request.
    expect(world.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(messages()).toContain(
      "The database's groups are still in use by the previous instance a resize kept. Deleting it, then deleting the stack again."
    );
  });

  test('a delete that failed before the database was deleted keeps what was kept and says so', async () => {
    await resized();
    const hooks = (await prepare())!;
    world.cloudFormation = {
      status: 'DELETE_FAILED',
      resources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          ResourceStatus: 'DELETE_FAILED',
          PhysicalResourceId: DB
        }
      ]
    };
    expect(await hooks.afterFailedDelete()).toBe(false);
    expect(world.fake.callNames()).toEqual([]);
    expect(messages('warn')).toEqual([
      `CloudFormation did not delete ${DB}, so what database resizes kept stays: ${DB}-old1. The next stacktape delete deletes it once CloudFormation has deleted the database.`
    ]);
  });

  test('a stack without RDS resources or a resize record is deleted without any RDS call', async () => {
    world.fake = createFakeRds();
    const rds = world.fake.io.rds;
    const searches = [spyOn(rds, 'findInstancesTagged'), spyOn(rds, 'findRetainedBackupsTagged')];
    const hooks = await hook.prepareDatabaseResizesForDelete({
      bucketName: 'bucket',
      stackId: 'stack-id',
      stackResources: [{ ResourceType: 'AWS::Lambda::Function', LogicalResourceId: 'Api', PhysicalResourceId: 'api' }]
    });
    expect(hooks).toBeUndefined();
    for (const search of searches) expect(search).not.toHaveBeenCalled();
  });

  test('a record that an earlier, unfinished delete lost: the previous instance is found by its tags', async () => {
    await resized({
      tags: [
        { Key: 'stp:stack-name', Value: 'app-prod' },
        { Key: 'stp:globally-unique-stack-hash', Value: 'a0e0b1e' }
      ]
    });
    world.fake.setRecord(undefined);
    const hooks = (await prepare())!;
    world.cloudFormation = {
      status: 'DELETE_COMPLETE',
      resources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          ResourceStatus: 'DELETE_COMPLETE',
          PhysicalResourceId: DB
        }
      ]
    };
    world.fake.instances.delete(DB);
    await hooks.afterDelete();
    expect(world.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(messages('warn')).toEqual([]);
  });

  test('a delete that failed on the option group alone deletes the kept backups, waits for AWS and runs again', async () => {
    await resized({ engine: 'mysql', engineVersion: '8.4.3' });
    const hooks = (await prepare())!;
    world.cloudFormation = {
      status: 'DELETE_FAILED',
      resources: [
        {
          ResourceType: 'AWS::RDS::DBInstance',
          LogicalResourceId: instanceLogicalId,
          ResourceStatus: 'DELETE_COMPLETE',
          PhysicalResourceId: DB
        },
        {
          ResourceType: 'AWS::RDS::OptionGroup',
          LogicalResourceId: 'DbOptionGroup',
          ResourceStatus: 'DELETE_FAILED',
          PhysicalResourceId: 'og'
        }
      ]
    };
    world.fake.instances.delete(DB);
    expect(await hooks.afterFailedDelete()).toBe(true);
    expect(world.fake.instances.has(`${DB}-old1`)).toBe(false);
    expect(world.fake.retainedBackups.size).toBe(0);
    // Another failure, or a database CloudFormation did not delete, is not retried.
    world.cloudFormation.resources[0].ResourceStatus = 'DELETE_FAILED';
    expect(await hooks.afterFailedDelete()).toBe(false);
  });
});
