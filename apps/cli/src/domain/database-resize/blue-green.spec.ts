import { describe, expect, test } from 'bun:test';
import { advanceKeptInstanceCleanup, advanceRdsResize } from './blue-green';
import { createFakeRds, type FakeRds, instanceArn, Killed } from './fake-rds';
import {
  dropResizeOfMissingDatabase,
  listPendingResizes,
  planFromEntry,
  purgeResizeLeftoversAfterStackDelete,
  runKeptInstanceCleanup,
  runResize,
  unfinishedResizes,
  withUntrackedLeftovers
} from './run';
import type { RdsResizePlan } from './types';
import { RESIZE_TAG_KEY } from './types';

const DB = 'app-prod-db';
const OLD = `${DB}-old1`;
const plan: RdsResizePlan = {
  kind: 'rds',
  resourceName: 'db',
  instanceId: DB,
  targetClass: 'db.t4g.small',
  replicas: []
};
const DAY = 24 * 60 * 60 * 1000;

const runWithRestarts = async (fake: FakeRds, resizePlan: RdsResizePlan = plan) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await runResize({ plan: resizePlan, io: fake.io });
    } catch (error) {
      if (!(error instanceof Killed)) throw error;
      fake.behaviour.killBeforeChange = undefined;
      fake.behaviour.killAfterChange = undefined;
    }
  }
  throw new Error('killed too often');
};

/** The state every finished switch must leave, however the run got there. */
const expectSwitched = (fake: FakeRds, previousResourceId: string) => {
  const current = fake.instances.get(DB)!;
  const previous = fake.instances.get(OLD)!;
  expect(current.DbiResourceId).not.toBe(previousResourceId);
  expect(current).toMatchObject({
    DBInstanceClass: 'db.t4g.small',
    DBInstanceStatus: 'available',
    DeletionProtection: true
  });
  // The previous instance stays, untouched except for its mark.
  expect(previous).toMatchObject({
    DbiResourceId: previousResourceId,
    DBInstanceClass: 'db.t4g.micro',
    DBInstanceStatus: 'available',
    DeletionProtection: true
  });
  expect(previous.TagList).toContainEqual({ Key: RESIZE_TAG_KEY, Value: 'previous-instance' });
  expect(fake.deployments.size).toBe(0);
  expect(fake.callNames().filter((name) => name === 'SwitchoverBlueGreenDeployment')).toHaveLength(1);
  expect(fake.callNames().filter((name) => name === 'CreateBlueGreenDeployment')).toHaveLength(1);
  expect(fake.callNames()).not.toContain('DeleteDBInstance');
  expect(fake.record()?.databases.db).toMatchObject({
    kind: 'rds',
    phase: 'watching',
    instanceId: DB,
    kept: {
      instances: [
        { instanceId: OLD, dbiResourceId: previousResourceId, role: 'primary', instanceClass: 'db.t4g.micro' }
      ]
    }
  });
};

describe('RDS resize through an AWS Blue/Green deployment', () => {
  test('creates the copy, waits for the new instance itself, switches once and keeps the previous instance', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
    const steps: string[] = [];
    const outcome = await runResize({
      plan,
      io: fake.io,
      onProgress: (progress) => progress.status === 'acted' && steps.push(progress.step)
    });

    expect(outcome.status).toBe('done');
    expect((outcome as { message: string }).message).toBe(
      'db runs on db.t4g.small. The previous instance app-prod-db-old1 is kept until 2026-12-02 10:14 UTC.'
    );
    expect(steps).toEqual(['create-blue-green', 'switch-over', 'keep-previous', 'delete-blue-green']);
    expect(fake.calls.find(({ name }) => name === 'CreateBlueGreenDeployment')!.input).toEqual({
      BlueGreenDeploymentName: 'stp-resize-app-prod-db',
      Source: 'arn:aws:rds:eu-west-1:123456789012:db:app-prod-db',
      TargetDBInstanceClass: 'db.t4g.small',
      Tags: [{ Key: RESIZE_TAG_KEY, Value: 'blue-green' }]
    });
    expect(fake.calls.find(({ name }) => name === 'DeleteBlueGreenDeployment')!.input).toMatchObject({
      deleteTarget: false
    });
    expectSwitched(fake, previousResourceId);
    const kept = fake.record()!.databases.db.kept!;
    expect(Date.parse(kept.deleteAfter) - Date.parse(fake.record()!.databases.db.switchedAt!)).toBe(DAY);
  });

  test('does not ask for the switch while the new instance still takes its first backup', async () => {
    const fake = createFakeRds({ durations: { newInstanceBackup: 300_000 } });
    fake.seedRdsInstance();
    let askedWhileBusy = false;
    fake.onEveryCall(() => {
      const copy = fake.instances.get(`${DB}-green-x0`);
      const switching = [...fake.deployments.values()].some(({ Status }) => Status === 'SWITCHOVER_IN_PROGRESS');
      if (switching && copy?.DBInstanceStatus === 'backing-up') askedWhileBusy = true;
    });
    expect((await runResize({ plan, io: fake.io })).status).toBe('done');
    expect(askedWhileBusy).toBe(false);
  });

  test('a switch that AWS refuses because something is not ready yet is asked for again', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
    fake.behaviour.refuseOnce.set(
      'SwitchoverBlueGreenDeployment',
      Object.assign(new Error('DB instance app-prod-db-green-x0 is not in available state'), {
        name: 'InvalidBlueGreenDeploymentStateFault'
      })
    );
    expect((await runResize({ plan, io: fake.io })).status).toBe('done');
    expectSwitched(fake, previousResourceId);
    expect(fake.record()!.databases.db.switchRequests).toBe(1);
  });

  test('waits while the new instance is behind', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    fake.behaviour.lagSeconds = 240;
    fake.behaviour.killAfterChange = 1;
    await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    fake.advance(20 * 60_000);
    const waiting = await advanceRdsResize({ plan, io: fake.io });
    expect(waiting).toMatchObject({ status: 'waiting', step: 'switch-over' });
    expect((waiting as { message: string }).message).toContain('240 s behind');
    fake.behaviour.lagSeconds = 1;
    expect((await runResize({ plan, io: fake.io })).status).toBe('done');
  });

  test('a switch that AWS undoes three times stops, with the current instance still serving', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
    fake.behaviour.switchTimeouts = 5;
    const outcome = await runResize({ plan, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'switch-not-completing' });
    expect(fake.callNames().filter((name) => name === 'SwitchoverBlueGreenDeployment')).toHaveLength(3);
    expect(fake.instances.get(DB)).toMatchObject({
      DbiResourceId: previousResourceId,
      DBInstanceClass: 'db.t4g.micro'
    });
  });

  describe('killed and started again', () => {
    const cleanRun = async () => {
      const fake = createFakeRds();
      fake.seedRdsInstance();
      await runResize({ plan, io: fake.io });
      return fake.changeCount();
    };

    test('right after each API call', async () => {
      const changes = await cleanRun();
      // Create, switch, mark the previous instance, delete the deployment object.
      expect(changes).toBe(4);
      for (let killAt = 1; killAt <= changes; killAt += 1) {
        const fake = createFakeRds();
        fake.seedRdsInstance();
        const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
        fake.behaviour.killAfterChange = killAt;
        const outcome = await runWithRestarts(fake);
        expect({ killAt, status: outcome.status }).toEqual({ killAt, status: 'done' });
        expectSwitched(fake, previousResourceId);
      }
    });

    test('right before each API call', async () => {
      const changes = await cleanRun();
      for (let killAt = 1; killAt <= changes; killAt += 1) {
        const fake = createFakeRds();
        fake.seedRdsInstance();
        const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
        fake.behaviour.killBeforeChange = killAt;
        const outcome = await runWithRestarts(fake);
        expect({ killAt, status: outcome.status }).toEqual({ killAt, status: 'done' });
        expectSwitched(fake, previousResourceId);
      }
    });

    test('in the middle of the switch: the next run waits for it and never asks twice', async () => {
      const fake = createFakeRds({ durations: { switchover: 120_000 } });
      fake.seedRdsInstance();
      const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
      fake.behaviour.killAfterChange = 2;
      await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
      fake.behaviour.killAfterChange = undefined;
      expect([...fake.deployments.values()][0].Status).toBe('SWITCHOVER_IN_PROGRESS');
      expect(await advanceRdsResize({ plan, io: fake.io })).toMatchObject({ status: 'waiting', step: 'switch-over' });
      expect((await runResize({ plan, io: fake.io })).status).toBe('done');
      expectSwitched(fake, previousResourceId);
    });

    test('after the switch with the record lost: both instances are told apart from the deployment', async () => {
      const fake = createFakeRds();
      fake.seedRdsInstance();
      const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
      fake.behaviour.killAfterChange = 2;
      await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
      fake.behaviour.killAfterChange = undefined;
      fake.advance(120_000);
      fake.setRecord(undefined);
      expect((await runResize({ plan, io: fake.io })).status).toBe('done');
      expectSwitched(fake, previousResourceId);
    });
  });

  test('turns deletion protection on and copies the tags when the new instance came without them', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    fake.behaviour.newInstanceLosesProtectionAndTags = true;
    const steps: string[] = [];
    await runResize({
      plan,
      io: fake.io,
      onProgress: (progress) => progress.status === 'acted' && steps.push(progress.step)
    });
    expect(steps).toEqual([
      'create-blue-green',
      'switch-over',
      'restore-deletion-protection',
      'copy-tags',
      'keep-previous',
      'delete-blue-green'
    ]);
    const current = fake.instances.get(DB)!;
    expect(current.DeletionProtection).toBe(true);
    expect(current.TagList).toContainEqual({ Key: 'stp:stack-name', Value: 'app-prod' });
    // Deletion protection needs no ApplyImmediately, which would apply other waiting changes too.
    expect(
      fake.calls.find(({ name, input }) => name === 'ModifyDBInstance' && input.DeletionProtection === true)!.input
    ).toEqual({
      DBInstanceIdentifier: DB,
      DeletionProtection: true
    });
    // `aws:` tags cannot be written; only the others are copied.
    expect(fake.calls.find(({ name }) => name === 'AddTagsToResource')!.input.tags).toEqual([
      { Key: 'stp:stack-name', Value: 'app-prod' }
    ]);
  });

  test('a replica whose switch AWS cancelled: stops with both names, deletes nothing, and finishes after the rename', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ replicaClasses: ['db.t4g.micro'] });
    const both: RdsResizePlan = { ...plan, replicas: [{ instanceId: `${DB}-rep0`, targetClass: 'db.t4g.small' }] };
    const oldReplica = fake.instances.get(`${DB}-rep0`)!.DbiResourceId!;
    fake.behaviour.replicaSwitchCancelled = true;
    const outcome = await runResize({ plan: both, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'replica-not-switched' });
    expect((outcome as { reason: string }).reason).toBe(
      'AWS switched db to its new instance but not the read replica app-prod-db-rep0: it cancelled that part of the switch. app-prod-db-rep0 still follows the previous primary and receives no new data. Its replacement runs as app-prod-db-rep0-green-x1.'
    );
    // The primary is switched; the old replica still has its name; nothing is deleted or marked.
    expect(fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.small');
    expect(fake.instances.get(`${DB}-rep0`)).toMatchObject({
      DbiResourceId: oldReplica,
      ReadReplicaSourceDBInstanceIdentifier: OLD
    });
    expect(fake.callNames()).not.toContain('DeleteDBInstance');
    expect(fake.callNames()).not.toContain('DeleteBlueGreenDeployment');
    expect(fake.record()!.databases.db).toMatchObject({ phase: 'in-progress' });
    expect(fake.record()!.databases.db.kept).toBeUndefined();

    // The person renames both, as the message says. The next run records the previous instances and finishes.
    const replacement = fake.instances.get(`${DB}-rep0-green-x1`)!;
    const stale = fake.instances.get(`${DB}-rep0`)!;
    fake.instances.delete(`${DB}-rep0`);
    fake.instances.delete(`${DB}-rep0-green-x1`);
    Object.assign(stale, { DBInstanceIdentifier: `${DB}-rep0-old1`, DBInstanceArn: instanceArn(`${DB}-rep0-old1`) });
    Object.assign(replacement, { DBInstanceIdentifier: `${DB}-rep0`, DBInstanceArn: instanceArn(`${DB}-rep0`) });
    fake.instances.set(`${DB}-rep0-old1`, stale);
    fake.instances.set(`${DB}-rep0`, replacement);
    // A renamed replica that does not replicate is not a finished resize: reads from it would be old.
    replacement.StatusInfos = [
      { StatusType: 'read replication', Normal: false, Status: 'error', Message: 'Replication has stopped.' }
    ];
    expect(await runResize({ plan: both, io: fake.io })).toMatchObject({
      status: 'blocked',
      code: 'replica-not-replicating'
    });
    expect(fake.record()!.databases.db).toMatchObject({ phase: 'in-progress' });
    replacement.StatusInfos = [{ StatusType: 'read replication', Normal: true, Status: 'replicating' }];
    expect((await runResize({ plan: both, io: fake.io })).status).toBe('done');
    expect(fake.record()!.databases.db.kept!.instances.map(({ instanceId }) => instanceId)).toEqual([
      OLD,
      `${DB}-rep0-old1`
    ]);
  });

  test('a replica that changes size with the primary: its copy is changed before the switch', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ replicaClasses: ['db.t4g.micro'] });
    const both: RdsResizePlan = { ...plan, replicas: [{ instanceId: `${DB}-rep0`, targetClass: 'db.t4g.small' }] };
    expect((await runResize({ plan: both, io: fake.io })).status).toBe('done');
    const modifyCopy = fake.calls.find(({ name, input }) => name === 'ModifyDBInstance' && input.DBInstanceClass);
    expect(modifyCopy!.input).toEqual({
      DBInstanceIdentifier: `${DB}-rep0-green-x1`,
      DBInstanceClass: 'db.t4g.small',
      ApplyImmediately: true
    });
    // The copy is changed while it serves nobody, and the switch waits for it.
    expect(modifyCopy!.at).toBeLessThan(fake.calls.find(({ name }) => name === 'SwitchoverBlueGreenDeployment')!.at);
    expect(fake.instances.get(`${DB}-rep0`)).toMatchObject({
      DBInstanceClass: 'db.t4g.small',
      DBInstanceStatus: 'available'
    });
    // The replica that served until the switch was never touched.
    expect(fake.instances.get(`${DB}-rep0-old1`)!.DBInstanceClass).toBe('db.t4g.micro');
  });

  test('changing the config back before the switch removes the copy and leaves the instance as it was', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    const previousResourceId = fake.instances.get(DB)!.DbiResourceId!;
    fake.behaviour.killAfterChange = 1;
    await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    fake.advance(20 * 60_000);
    expect(fake.instances.has(`${DB}-green-x0`)).toBe(true);

    const back: RdsResizePlan = { ...plan, targetClass: 'db.t4g.micro' };
    expect(await runResize({ plan: back, io: fake.io })).toEqual({
      status: 'done',
      message: 'db runs on db.t4g.micro.'
    });
    expect(fake.calls.at(-1)).toMatchObject({ name: 'DeleteBlueGreenDeployment', input: { deleteTarget: true } });
    expect(fake.instances.get(DB)).toMatchObject({
      DbiResourceId: previousResourceId,
      DBInstanceClass: 'db.t4g.micro'
    });
    expect(fake.instances.has(`${DB}-green-x0`)).toBe(false);
    expect(fake.record()?.databases.db).toBeUndefined();
    expect(fake.callNames()).not.toContain('SwitchoverBlueGreenDeployment');
  });

  test('a copy that AWS could not create is removed and reported with what AWS said', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    fake.behaviour.killAfterChange = 1;
    await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    const deployment = [...fake.deployments.values()][0];
    deployment.Status = 'PROVISIONING_FAILED';
    deployment.StatusDetails = 'Insufficient capacity for db.t4g.small.';

    const outcome = await runResize({ plan, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'blue-green-failed' });
    expect((outcome as { reason: string }).reason).toContain('Insufficient capacity for db.t4g.small.');
    expect(fake.calls.at(-1)).toMatchObject({ name: 'DeleteBlueGreenDeployment', input: { deleteTarget: true } });
    expect(fake.record()?.databases.db).toBeUndefined();
    expect(fake.instances.get(DB)!.DBInstanceClass).toBe('db.t4g.micro');
  });

  test('a Blue/Green deployment of that name that Stacktape did not create is left alone', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    await fake.api.createBlueGreenDeployment({
      BlueGreenDeploymentName: 'stp-resize-app-prod-db',
      Source: 'arn:aws:rds:eu-west-1:123456789012:db:app-prod-db',
      TargetDBInstanceClass: 'db.t4g.large'
    });
    fake.calls.length = 0;
    expect(await advanceRdsResize({ plan, io: fake.io })).toMatchObject({
      status: 'blocked',
      code: 'blue-green-not-ours'
    });
    expect(fake.callNames()).toEqual([]);
  });

  test('a switched Blue/Green deployment of that name that Stacktape did not create is not taken over', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    const deployment = await fake.api.createBlueGreenDeployment({
      BlueGreenDeploymentName: 'stp-resize-app-prod-db',
      Source: 'arn:aws:rds:eu-west-1:123456789012:db:app-prod-db',
      TargetDBInstanceClass: 'db.t4g.large'
    });
    fake.advance(60 * 60_000);
    await fake.api.switchoverBlueGreenDeployment({
      deploymentId: deployment.BlueGreenDeploymentIdentifier!,
      timeoutSeconds: 300
    });
    fake.advance(60 * 60_000);
    expect(fake.deployments.get(deployment.BlueGreenDeploymentIdentifier!)?.Status).toBe('SWITCHOVER_COMPLETED');
    fake.calls.length = 0;
    expect(await runResize({ plan: { ...plan, targetClass: 'db.t4g.medium' }, io: fake.io })).toMatchObject({
      status: 'blocked',
      code: 'blue-green-not-ours'
    });
    expect(fake.callNames()).toEqual([]);
    expect(fake.record()?.databases.db).toBeUndefined();
  });

  test('AWS refusing to create the copy changes nothing and is reported with its reason', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    fake.behaviour.refuseOnce.set(
      'CreateBlueGreenDeployment',
      Object.assign(new Error('The source database has an unsupported configuration.'), {
        name: 'SourceDatabaseNotSupportedFault'
      })
    );
    const outcome = await runResize({ plan, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'aws-refused' });
    expect((outcome as { reason: string }).reason).toContain('unsupported configuration');
    expect(fake.record()?.databases.db).toBeUndefined();
  });

  test('credentials that may not create a Blue/Green deployment stop the resize with nothing changed', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    fake.behaviour.refuseOnce.set(
      'CreateBlueGreenDeployment',
      Object.assign(new Error('User is not authorized to perform: rds:CreateBlueGreenDeployment'), {
        name: 'AccessDeniedException'
      })
    );
    const outcome = await runResize({ plan, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'not-allowed' });
    expect(fake.callNames()).toEqual([]);
    expect(fake.record()?.databases.db).toBeUndefined();
  });

  test('a second resize while the previous instance is still kept is refused', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    await runResize({ plan, io: fake.io });
    const again = await runResize({ plan: { ...plan, targetClass: 'db.t4g.medium' }, io: fake.io });
    expect(again).toMatchObject({ status: 'blocked', code: 'previous-instance-kept' });
    expect(fake.callNames().filter((name) => name === 'CreateBlueGreenDeployment')).toHaveLength(1);
  });
});

describe('the kept previous instance', () => {
  const switched = async (options: Parameters<FakeRds['seedRdsInstance']>[0] = {}) => {
    const fake = createFakeRds();
    fake.seedRdsInstance(options);
    // A replica changes size with its primary; one that kept its size would not get the short pause.
    const replicas = (options.replicaClasses ?? []).map((_, index) => ({
      instanceId: `${DB}-rep${index}`,
      targetClass: plan.targetClass
    }));
    expect((await runResize({ plan: { ...plan, replicas }, io: fake.io })).status).toBe('done');
    fake.calls.length = 0;
    return fake;
  };

  test('is listed as pending with the time it may be deleted', async () => {
    const fake = await switched();
    expect(listPendingResizes(fake.record(), fake.now())).toEqual([
      {
        resourceName: 'db',
        kind: 'rds',
        phase: 'watching',
        startedAt: '2026-12-01T10:00:00.000Z',
        targets: { [DB]: 'db.t4g.small' },
        classesBefore: { [DB]: 'db.t4g.micro' },
        keptInstances: [OLD],
        deleteAfter: fake.record()!.databases.db.kept!.deleteAfter,
        cleanupDue: false
      }
    ]);
    fake.advance(DAY);
    expect(listPendingResizes(fake.record(), fake.now())[0].cleanupDue).toBe(true);
  });

  test('stays during the watch window', async () => {
    const fake = await switched();
    const outcome = await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io });
    expect(outcome).toMatchObject({ status: 'kept', deleteAfter: fake.record()!.databases.db.kept!.deleteAfter });
    expect(fake.callNames()).toEqual([]);
    expect(fake.instances.has(OLD)).toBe(true);
  });

  test('is deleted after the window, with deletion protection turned off only on it and its backups kept', async () => {
    const fake = await switched();
    fake.advance(DAY);
    expect(await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).toEqual({
      status: 'done',
      message: 'The previous instance of db is deleted.'
    });
    expect(fake.calls.map(({ name, input }) => ({ name, input }))).toEqual([
      { name: 'ModifyDBInstance', input: { DBInstanceIdentifier: OLD, DeletionProtection: false } },
      { name: 'DeleteDBInstance', input: { instanceId: OLD, skipFinalSnapshot: true, deleteAutomatedBackups: false } }
    ]);
    expect(fake.instances.has(OLD)).toBe(false);
    expect(fake.instances.get(DB)).toMatchObject({ DBInstanceStatus: 'available', DeletionProtection: true });
    expect(fake.record()?.databases.db).toBeUndefined();
  });

  test('its log groups and those of the copy go with it; the database’s own and other databases’ stay', async () => {
    const fake = await switched({ replicaClasses: ['db.t4g.micro'] });
    // RDS sends logs under each name an instance had: the copy's before the switch, the previous instance's after it.
    const own = [`/aws/rds/instance/${DB}/postgresql`, `/aws/rds/instance/${DB}-rep0/postgresql`];
    const removed = [
      `/aws/rds/instance/${DB}-green-x0/postgresql`,
      `/aws/rds/instance/${DB}-green-x0/upgrade`,
      `/aws/rds/instance/${DB}-rep0-green-x1/postgresql`,
      `/aws/rds/instance/${OLD}/postgresql`,
      `/aws/rds/instance/${DB}-rep0-old1/postgresql`
    ];
    const others = [
      // Another database whose name starts like this one's, and one named like a copy that still exists.
      `/aws/rds/instance/${DB}-green-x0-reports/postgresql`,
      `/aws/rds/instance/${DB}-old10/postgresql`,
      '/aws/rds/instance/other-db-old1/postgresql'
    ];
    for (const name of [...own, ...removed, ...others]) fake.logGroups.add(name);
    fake.instances.set(`${DB}-green-x0-reports`, { DBInstanceIdentifier: `${DB}-green-x0-reports` });
    fake.advance(DAY);
    expect(await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).toEqual({
      status: 'done',
      message:
        'The previous instance of db is deleted. So are the 5 log groups RDS created for it and for the copy the resize made.'
    });
    expect(fake.calls.filter(({ name }) => name === 'DeleteLogGroup').map(({ input }) => input.logGroupName)).toEqual(
      removed.toSorted()
    );
    // The instances went first: a log group of an instance that still runs would come back.
    const lastInstanceDelete = fake.callNames().lastIndexOf('DeleteDBInstance');
    expect(fake.callNames().indexOf('DeleteLogGroup')).toBeGreaterThan(lastInstanceDelete);
    expect([...fake.logGroups].toSorted()).toEqual([...own, ...others].toSorted());
  });

  test('log groups that cannot be deleted stay, and the cleanup still finishes and says so', async () => {
    const fake = await switched();
    fake.logGroups.add(`/aws/rds/instance/${OLD}/postgresql`);
    fake.behaviour.logGroupDeleteDenied = true;
    fake.advance(DAY);
    const outcome = await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io });
    expect(outcome).toEqual({
      status: 'done',
      message: `The previous instance of db is deleted. The log groups RDS created for it stay (AccessDeniedException: not authorized to perform: logs:DeleteLogGroup); delete the ones under /aws/rds/instance/${OLD}/ in the CloudWatch console.`
    });
    expect(fake.instances.has(OLD)).toBe(false);
    expect(fake.record()?.databases.db).toBeUndefined();
  });

  test('a caller without CloudWatch Logs leaves the log groups', async () => {
    const fake = await switched();
    fake.logGroups.add(`/aws/rds/instance/${OLD}/postgresql`);
    fake.advance(DAY);
    const { logGroups: _logGroups, ...io } = fake.io;
    expect(await runKeptInstanceCleanup({ resourceName: 'db', io })).toEqual({
      status: 'done',
      message: 'The previous instance of db is deleted.'
    });
    expect(fake.logGroups.size).toBe(1);
  });

  test('the backups that stay are noted, and a stack delete removes them once CloudFormation has deleted the database', async () => {
    const fake = await switched({ engine: 'mysql', engineVersion: '8.4.3' });
    const previous = fake.record()!.databases.db.kept!.instances[0].dbiResourceId;
    fake.advance(DAY);
    await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io });
    expect([...fake.retainedBackups]).toEqual([previous]);
    expect(fake.record()!.retainedBackups).toMatchObject([
      { resourceName: 'db', instanceId: OLD, dbiResourceId: previous, retentionDays: 7 }
    ]);
    // Other entries of the record are written without losing the note.
    await runResize({ plan: { ...plan, targetClass: 'db.t4g.small' }, io: fake.io });
    expect(fake.record()!.retainedBackups).toHaveLength(1);

    const record = fake.record()!;
    const messages: string[] = [];
    const startedAt = fake.now();
    expect(
      await purgeResizeLeftoversAfterStackDelete({
        record,
        io: fake.io,
        waitFor: [fake.instances.get(DB)!.DbiResourceId!],
        onProgress: (message) => messages.push(message)
      })
    ).toEqual([]);
    // With `waitFor` (after CloudFormation failed on the option group) it returns once AWS has deleted them.
    expect([...fake.retainedBackups]).toEqual([]);
    expect(fake.now() - startedAt).toBeGreaterThanOrEqual(300_000);
    expect(messages).toEqual([
      'Deleting the automated backups that were kept of app-prod-db-old1, a previous instance of the database.',
      'Waiting for AWS to delete the automated backups and snapshots of the deleted database instances.'
    ]);
    // Run again (a second delete after a failed one): nothing is left to delete or wait for.
    fake.calls.length = 0;
    expect(await purgeResizeLeftoversAfterStackDelete({ record, io: fake.io, waitFor: [previous] })).toEqual([]);
    expect(fake.callNames()).toEqual([]);
  });

  test('a stack delete that waited too long for the backups says so', async () => {
    const fake = await switched({ engine: 'mysql', engineVersion: '8.4.3' });
    fake.advance(DAY);
    await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io });
    const previous = fake.record()!.retainedBackups![0].dbiResourceId;
    fake.behaviour.retainedBackupsNeverGo = true;
    const notRemoved = await purgeResizeLeftoversAfterStackDelete({
      record: fake.record()!,
      io: fake.io,
      waitFor: [previous]
    });
    expect(notRemoved).toEqual([
      `AWS has not finished deleting the automated backups of ${previous} after 20 minutes.`
    ]);
  });

  test('can be deleted early on request', async () => {
    const fake = await switched({ deletionProtection: false });
    expect((await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io, evenIfEarly: true })).status).toBe('done');
    expect(fake.instances.has(OLD)).toBe(false);
  });

  test('replicas of the previous instance go before it', async () => {
    const fake = await switched({ replicaClasses: ['db.t4g.micro'], deletionProtection: false });
    fake.advance(DAY);
    expect((await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).status).toBe('done');
    expect(fake.calls.filter(({ name }) => name === 'DeleteDBInstance').map(({ input }) => input.instanceId)).toEqual([
      `${DB}-rep0-old1`,
      OLD
    ]);
    expect(fake.instances.has(`${DB}-rep0`)).toBe(true);
  });

  // Cross-feature review 2, P1 4: the stage slept past the deadline of the previous instance, so the current one is
  // stopped. `--finish` and the automatic cleanup both come here.
  test("the review's case: is deleted while the current instance is stopped by sleep", async () => {
    const fake = await switched({ deletionProtection: false });
    fake.advance(DAY);
    fake.instances.get(DB)!.DBInstanceStatus = 'stopped';
    expect((await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).status).toBe('done');
    expect(fake.instances.has(OLD)).toBe(false);
    expect(fake.instances.get(DB)!.DBInstanceStatus).toBe('stopped');
  });

  test('stays when the current instance is not healthy', async () => {
    const fake = await switched();
    fake.advance(DAY);
    fake.instances.get(DB)!.DBInstanceStatus = 'storage-full';
    expect(await advanceKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).toMatchObject({
      status: 'blocked',
      code: 'current-instance-not-healthy'
    });
    expect(fake.callNames()).toEqual([]);
  });

  test('is never deleted without its mark, or when it has the database name', async () => {
    const fake = await switched();
    fake.advance(DAY);
    fake.instances.get(OLD)!.TagList = [];
    expect(await advanceKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).toMatchObject({
      status: 'blocked',
      code: 'not-a-previous-instance'
    });
    expect(fake.callNames()).toEqual([]);
  });

  test('killed between turning protection off and deleting: the next run deletes', async () => {
    const fake = await switched();
    fake.advance(DAY);
    fake.behaviour.killAfterChange = fake.changeCount() + 1;
    await expect(runKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    expect((await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).status).toBe('done');
    expect(fake.instances.has(OLD)).toBe(false);
  });
});

describe('after a stack delete', () => {
  test('a kept previous instance is deleted with its backups and log groups, whatever the watch window says', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    await runResize({ plan, io: fake.io });
    fake.logGroups.add(`/aws/rds/instance/${OLD}/postgresql`);
    fake.logGroups.add(`/aws/rds/instance/${DB}-green-x0/postgresql`);
    const record = fake.record()!;
    const messages: string[] = [];
    expect(
      await purgeResizeLeftoversAfterStackDelete({
        record,
        io: fake.io,
        onProgress: (message) => messages.push(message)
      })
    ).toEqual([]);
    expect(fake.calls.findLast(({ name }) => name === 'DeleteDBInstance')).toMatchObject({
      input: { instanceId: OLD, skipFinalSnapshot: true, deleteAutomatedBackups: true }
    });
    expect(fake.instances.has(OLD)).toBe(false);
    expect(fake.logGroups.size).toBe(0);
    expect(messages.at(-1)).toBe('Deleting the previous instance app-prod-db-old1.');
    // The record it was given stays as it was: the deployment bucket that held it is gone.
    expect(record.databases.db.phase).toBe('watching');
  });

  test('deletes nothing when CloudFormation has not deleted the stack, and says what stays', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ engine: 'mysql', engineVersion: '8.4.3' });
    await runResize({ plan, io: fake.io });
    fake.calls.length = 0;
    fake.behaviour.leaseLost = true;
    const notRemoved = await purgeResizeLeftoversAfterStackDelete({ record: fake.record()!, io: fake.io });
    expect(notRemoved).toEqual([
      'The previous instance app-prod-db-old1 of db was not deleted (Another operation took over this stack.).'
    ]);
    expect(fake.callNames()).toEqual([]);
    expect(fake.instances.get(OLD)!.DBInstanceStatus).toBe('available');
  });

  test('a resize that is not finished is listed, so the delete is refused', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    fake.behaviour.killAfterChange = 1;
    await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
    expect(unfinishedResizes(fake.record())).toEqual([
      { resourceName: 'db', startedAt: '2026-12-01T10:00:00.000Z', targets: { [DB]: 'db.t4g.small' } }
    ]);
    fake.behaviour.killAfterChange = undefined;
    await runResize({ plan, io: fake.io });
    expect(unfinishedResizes(fake.record())).toEqual([]);
  });
});

describe('what a lost record does not list', () => {
  const STACK_TAGS = [
    { Key: 'stp:stack-name', Value: 'app-prod' },
    { Key: 'stp:globally-unique-stack-hash', Value: 'a0e0b1e' }
  ];
  const lookup = [
    { Key: RESIZE_TAG_KEY, Value: 'previous-instance' },
    { Key: 'stp:globally-unique-stack-hash', Value: 'a0e0b1e' }
  ];
  const lost = async (fake: FakeRds) =>
    withUntrackedLeftovers({
      record: undefined,
      instances: await fake.api.findInstancesTagged(lookup),
      backups: await fake.api.findRetainedBackupsTagged(lookup),
      now: fake.now()
    });

  test("a previous instance is found by the resize's mark and the stack's tags, and deleted after the stack", async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ tags: STACK_TAGS });
    // A previous instance of another stack, and an instance of this stack without the mark, are left alone.
    fake.seedRdsInstance({
      instanceId: 'other-db-old1',
      tags: [
        { Key: RESIZE_TAG_KEY, Value: 'previous-instance' },
        { Key: 'stp:globally-unique-stack-hash', Value: 'f00f00f' }
      ]
    });
    await runResize({ plan, io: fake.io });
    const record = (await lost(fake))!;
    expect(Object.values(record.databases)).toMatchObject([
      { phase: 'watching', instanceId: DB, kept: { instances: [{ instanceId: OLD, role: 'primary' }] } }
    ]);
    fake.calls.length = 0;
    expect(await purgeResizeLeftoversAfterStackDelete({ record, io: fake.io })).toEqual([]);
    expect(fake.calls.filter(({ name }) => name === 'DeleteDBInstance').map(({ input }) => input.instanceId)).toEqual([
      OLD
    ]);
    expect(fake.instances.has(DB)).toBe(true);
    expect(fake.instances.has('other-db-old1')).toBe(true);
  });

  test('the backups AWS retained of a deleted previous instance are found by its tags', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ tags: STACK_TAGS, engine: 'mysql', engineVersion: '8.4.3' });
    await runResize({ plan, io: fake.io });
    const previous = fake.record()!.databases.db.kept!.instances[0].dbiResourceId;
    fake.advance(DAY);
    await runKeptInstanceCleanup({ resourceName: 'db', io: fake.io });
    expect(await fake.api.findRetainedBackupsTagged(lookup)).toEqual([{ instanceId: OLD, dbiResourceId: previous }]);
    const record = (await lost(fake))!;
    expect(record.retainedBackups).toMatchObject([{ instanceId: OLD, dbiResourceId: previous }]);
    expect(await purgeResizeLeftoversAfterStackDelete({ record, io: fake.io, waitFor: [previous] })).toEqual([]);
    expect(fake.retainedBackups.size).toBe(0);
  });

  test('nothing is added for what the record already lists', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ tags: STACK_TAGS });
    await runResize({ plan, io: fake.io });
    const record = fake.record();
    expect(
      withUntrackedLeftovers({
        record,
        instances: await fake.api.findInstancesTagged(lookup),
        backups: [],
        now: fake.now()
      })
    ).toBe(record);
  });
});

describe('a started resize whose database was deleted outside Stacktape', () => {
  test('keeps its record while the database or its Blue/Green deployment exists, and loses it once both are gone', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ deletionProtection: false });
    fake.behaviour.killAfterChange = 1;
    await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    expect(await dropResizeOfMissingDatabase({ resourceName: 'db', io: fake.io })).toBe(false);
    fake.instances.delete(DB);
    expect(await dropResizeOfMissingDatabase({ resourceName: 'db', io: fake.io })).toBe(false);
    fake.deployments.clear();
    expect(await dropResizeOfMissingDatabase({ resourceName: 'db', io: fake.io })).toBe(true);
    expect(fake.record()!.databases.db).toBeUndefined();
    // The resize itself says how to get out.
    expect(
      await advanceRdsResize({ plan, io: fake.io }).then((outcome) => (outcome as { whatToDo?: string[] }).whatToDo)
    ).toEqual([
      'If the database was deleted outside Stacktape, `stacktape database resize --finish` removes the record of its resize.'
    ]);
  });

  test('an Aurora cluster that is gone loses its record', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    fake.behaviour.killAfterChange = 1;
    await expect(
      runResize({
        plan: {
          kind: 'aurora',
          resourceName: 'db',
          clusterId: DB,
          instances: [{ instanceId: `${DB}-0`, targetClass: 'db.t4g.large' }]
        },
        io: fake.io
      })
    ).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    expect(await dropResizeOfMissingDatabase({ resourceName: 'db', io: fake.io })).toBe(false);
    fake.clusters.delete(DB);
    expect(await dropResizeOfMissingDatabase({ resourceName: 'db', io: fake.io })).toBe(true);
  });
});

describe('a run that lost the stack lock', () => {
  test('changes nothing in a resize it would start or continue', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance();
    fake.behaviour.leaseLost = true;
    await expect(runResize({ plan, io: fake.io })).rejects.toThrow('Another operation took over this stack.');
    expect(fake.callNames()).toEqual([]);
    expect(fake.record()).toBeUndefined();

    // Killed after the switch, then resumed by a run whose lock is gone: the switch is not finished by it.
    fake.behaviour.leaseLost = false;
    fake.behaviour.killAfterChange = fake.changeCount() + 2;
    await expect(runResize({ plan, io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    const before = structuredClone(fake.record());
    fake.calls.length = 0;
    fake.behaviour.leaseLost = true;
    await expect(runResize({ plan, io: fake.io })).rejects.toThrow('Another operation took over this stack.');
    expect(fake.callNames()).toEqual([]);
    expect(fake.record()).toEqual(before);
  });

  test('a lock lost while the record is written sends no request to AWS', async () => {
    const losesLockOnWrite = (fake: FakeRds) => ({
      ...fake.io,
      record: {
        ...fake.io.record,
        write: async (record: Parameters<FakeRds['io']['record']['write']>[0]) => {
          await fake.io.record.write(record);
          // The process paused inside the write, and another operation took the stack over meanwhile.
          fake.behaviour.leaseLost = true;
        }
      }
    });
    const rds = createFakeRds();
    rds.seedRdsInstance();
    await expect(runResize({ plan, io: losesLockOnWrite(rds) })).rejects.toThrow(
      'Another operation took over this stack.'
    );
    expect(rds.callNames()).toEqual([]);

    const aurora = createFakeRds();
    aurora.seedAuroraCluster();
    await expect(
      runResize({
        plan: {
          kind: 'aurora',
          resourceName: 'db',
          clusterId: DB,
          instances: [{ instanceId: `${DB}-0`, targetClass: 'db.t4g.large' }]
        },
        io: losesLockOnWrite(aurora)
      })
    ).rejects.toThrow('Another operation took over this stack.');
    expect(aurora.callNames()).toEqual([]);

    // The same for the previous instance: noted with its backups, then not deleted.
    const kept = createFakeRds();
    kept.seedRdsInstance({ deletionProtection: false });
    await runResize({ plan, io: kept.io });
    kept.advance(DAY);
    kept.calls.length = 0;
    await expect(runKeptInstanceCleanup({ resourceName: 'db', io: losesLockOnWrite(kept) })).rejects.toThrow(
      'Another operation took over this stack.'
    );
    expect(kept.callNames()).toEqual([]);
    expect(kept.instances.has(OLD)).toBe(true);
  });

  test('never deletes the kept previous instance', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ deletionProtection: false });
    await runResize({ plan, io: fake.io });
    fake.advance(DAY);
    fake.calls.length = 0;
    fake.behaviour.leaseLost = true;
    await expect(runKeptInstanceCleanup({ resourceName: 'db', io: fake.io })).rejects.toThrow(
      'Another operation took over this stack.'
    );
    expect(fake.callNames()).toEqual([]);
    expect(fake.instances.has(OLD)).toBe(true);
  });

  test('never fails over or deletes the temporary instance of an Aurora resize', async () => {
    const aurora = {
      kind: 'aurora' as const,
      resourceName: 'db',
      clusterId: DB,
      instances: [{ instanceId: `${DB}-0`, targetClass: 'db.t4g.large' }]
    };
    // Killed after each of its first calls (the temporary instance is created, then made the writer), then resumed by a
    // run without the lock.
    for (let calls = 2; calls <= 5; calls += 1) {
      const resumed = createFakeRds();
      resumed.seedAuroraCluster();
      resumed.behaviour.killAfterChange = calls;
      await expect(runResize({ plan: aurora, io: resumed.io })).rejects.toBeInstanceOf(Killed);
      resumed.behaviour.killAfterChange = undefined;
      resumed.calls.length = 0;
      resumed.behaviour.leaseLost = true;
      await runResize({ plan: aurora, io: resumed.io }).catch(() => undefined);
      expect(resumed.callNames()).toEqual([]);
    }
  });
});

describe('the plan of a resize from its record', () => {
  test('has the instances and sizes the resize was started for', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({ replicaClasses: ['db.t4g.micro'] });
    const both: RdsResizePlan = { ...plan, replicas: [{ instanceId: `${DB}-rep0`, targetClass: 'db.t4g.small' }] };
    fake.behaviour.killAfterChange = 1;
    await expect(runResize({ plan: both, io: fake.io })).rejects.toBeInstanceOf(Killed);
    expect(planFromEntry('db', fake.record()!.databases.db)).toEqual(both);
  });
});
