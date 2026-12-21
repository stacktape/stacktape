import { describe, expect, test } from 'bun:test';
import { advanceAuroraResize, WRITER_SETTLE_MS } from './aurora';
import { createFakeRds, type FakeRds, Killed } from './fake-rds';
import { runResize } from './run';
import { temporaryInstanceId } from './shared';
import type { AuroraResizePlan } from './types';
import { RESIZE_TAG_KEY } from './types';

const CLUSTER = 'app-prod-db';
const ORIGINAL = `${CLUSTER}-0`;
const TEMPORARY = temporaryInstanceId(CLUSTER);

const toServerless: AuroraResizePlan = {
  kind: 'aurora',
  resourceName: 'db',
  clusterId: CLUSTER,
  instances: [{ instanceId: ORIGINAL, targetClass: 'db.serverless' }],
  serverlessV2Scaling: { minCapacity: 0.5, maxCapacity: 4 }
};
const toLarge: AuroraResizePlan = {
  kind: 'aurora',
  resourceName: 'db',
  clusterId: CLUSTER,
  instances: [{ instanceId: ORIGINAL, targetClass: 'db.t4g.large' }]
};

/** What must hold whenever anyone looks at the cluster, also in the middle of a resize. */
const watchInvariants = (fake: FakeRds, instancesAtStart: number) => {
  const violations: string[] = [];
  fake.onEveryCall(() => {
    const members = [...fake.instances.values()].filter(({ DBClusterIdentifier }) => DBClusterIdentifier === CLUSTER);
    const serving = members.filter(({ DBInstanceStatus }) => DBInstanceStatus !== 'deleting');
    if (serving.length < instancesAtStart) violations.push(`only ${serving.length} instances at ${fake.now()}`);
    const writers = fake.clusters.get(CLUSTER)!.DBClusterMembers!.filter(({ IsClusterWriter }) => IsClusterWriter);
    if (writers.length !== 1) violations.push(`${writers.length} writers`);
    const writer = fake.instances.get(writers[0]?.DBInstanceIdentifier ?? '');
    if (writer?.DBInstanceStatus === 'deleting') violations.push('the writer is being deleted');
    if (writer?.DBInstanceStatus === 'modifying') violations.push('the writer is being resized in place');
  });
  return violations;
};

const expectFinished = (fake: FakeRds, plan: AuroraResizePlan) => {
  expect(fake.writerOf(CLUSTER)).toBe(ORIGINAL);
  for (const { instanceId, targetClass } of plan.instances) {
    expect(fake.instances.get(instanceId)).toMatchObject({
      DBInstanceClass: targetClass,
      DBInstanceStatus: 'available'
    });
  }
  expect(fake.instances.has(TEMPORARY)).toBe(false);
  expect(fake.record()?.databases.db).toBeUndefined();
};

/** Runs the resize as a process that is killed at one point and started again, as often as it takes. */
const runWithRestarts = async (fake: FakeRds, plan: AuroraResizePlan) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await runResize({ plan, io: fake.io });
    } catch (error) {
      if (!(error instanceof Killed)) throw error;
      fake.behaviour.killBeforeChange = undefined;
      fake.behaviour.killAfterChange = undefined;
    }
  }
  throw new Error('killed too often');
};

describe('Aurora resize through a temporary instance', () => {
  test('fixed size to Serverless v2: capacity range first, then temporary instance, two switches, cleanup', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    const violations = watchInvariants(fake, 1);
    const steps: string[] = [];
    const outcome = await runResize({
      plan: toServerless,
      io: fake.io,
      onProgress: (progress) => progress.status === 'acted' && steps.push(progress.step)
    });

    expect(outcome).toEqual({ status: 'done', message: 'db runs on db.serverless.' });
    expect(steps).toEqual([
      'set-scaling',
      'create-temporary',
      'fail-over',
      'modify-original',
      'fail-back',
      'delete-temporary'
    ]);
    expect(fake.callNames()).toEqual([
      'ModifyDBCluster',
      'CreateDBInstance',
      'FailoverDBCluster',
      'ModifyDBInstance',
      'FailoverDBCluster',
      'DeleteDBInstance'
    ]);
    expect(fake.clusters.get(CLUSTER)!.ServerlessV2ScalingConfiguration).toEqual({ MinCapacity: 0.5, MaxCapacity: 4 });
    expect(violations).toEqual([]);
    expectFinished(fake, toServerless);
  });

  test('the temporary instance is reachable like the original, never preferred in a failover, and marked', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    await runResize({ plan: toLarge, io: fake.io });
    const create = fake.calls.find(({ name }) => name === 'CreateDBInstance')!.input;
    expect(create).toMatchObject({
      DBInstanceIdentifier: TEMPORARY,
      DBClusterIdentifier: CLUSTER,
      DBInstanceClass: 'db.t4g.large',
      Engine: 'aurora-postgresql',
      PubliclyAccessible: true,
      DBParameterGroupName: 'params',
      CACertificateIdentifier: 'rds-ca-rsa2048-g1',
      PromotionTier: 15
    });
    expect(create.Tags).toEqual([
      { Key: 'stp:stack-name', Value: 'app-prod' },
      { Key: RESIZE_TAG_KEY, Value: 'temporary-instance' }
    ]);
    // The original is resized only while it does not serve writes.
    const modify = fake.calls.find(({ name }) => name === 'ModifyDBInstance')!;
    expect(modify.input).toEqual({
      DBInstanceIdentifier: ORIGINAL,
      DBInstanceClass: 'db.t4g.large',
      ApplyImmediately: true
    });
  });

  test('Serverless v2 back to a fixed size keeps the capacity range and needs no cluster change', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster({ instanceClasses: ['db.serverless'], scaling: { MinCapacity: 0.5, MaxCapacity: 4 } });
    const plan: AuroraResizePlan = { ...toLarge, instances: [{ instanceId: ORIGINAL, targetClass: 'db.t4g.medium' }] };
    expect((await runResize({ plan, io: fake.io })).status).toBe('done');
    expect(fake.callNames()).not.toContain('ModifyDBCluster');
    expectFinished(fake, plan);
  });

  test('a cluster that already has the size does nothing', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster({ instanceClasses: ['db.t4g.large'] });
    expect(await runResize({ plan: toLarge, io: fake.io })).toEqual({
      status: 'done',
      message: 'db runs on db.t4g.large.'
    });
    expect(fake.callNames()).toEqual([]);
    expect(fake.recordWrites).toEqual([]);
  });

  test('two instances: both are resized one at a time while the temporary instance serves writes', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster({ instanceClasses: ['db.t4g.medium', 'db.t4g.medium'] });
    const violations = watchInvariants(fake, 2);
    const plan: AuroraResizePlan = {
      ...toLarge,
      instances: [
        { instanceId: ORIGINAL, targetClass: 'db.t4g.large' },
        { instanceId: `${CLUSTER}-1`, targetClass: 'db.t4g.large' }
      ]
    };
    let modifyingAtOnce = 0;
    fake.onEveryCall(() => {
      const modifying = [...fake.instances.values()].filter(({ DBInstanceStatus }) => DBInstanceStatus === 'modifying');
      modifyingAtOnce = Math.max(modifyingAtOnce, modifying.length);
    });
    expect((await runResize({ plan, io: fake.io })).status).toBe('done');
    expect(modifyingAtOnce).toBe(1);
    expect(violations).toEqual([]);
    expectFinished(fake, plan);
  });

  describe('killed and started again', () => {
    const cleanRun = async () => {
      const fake = createFakeRds();
      fake.seedAuroraCluster();
      await runResize({ plan: toServerless, io: fake.io });
      return fake.changeCount();
    };

    test('right after each API call: the next run continues from what AWS shows', async () => {
      const changes = await cleanRun();
      expect(changes).toBe(6);
      for (let killAt = 1; killAt <= changes; killAt += 1) {
        const fake = createFakeRds();
        fake.seedAuroraCluster();
        const violations = watchInvariants(fake, 1);
        fake.behaviour.killAfterChange = killAt;
        const outcome = await runWithRestarts(fake, toServerless);
        expect({ killAt, outcome }).toEqual({
          killAt,
          outcome: { status: 'done', message: 'db runs on db.serverless.' }
        });
        expect({ killAt, violations }).toEqual({ killAt, violations: [] });
        // No call is made twice: the second run saw the first one's effect.
        expect({ killAt, calls: fake.callNames() }).toEqual({
          killAt,
          calls: [
            'ModifyDBCluster',
            'CreateDBInstance',
            'FailoverDBCluster',
            'ModifyDBInstance',
            'FailoverDBCluster',
            'DeleteDBInstance'
          ]
        });
        expectFinished(fake, toServerless);
      }
    });

    test('right before each API call: the next run waits for the call to show, then makes it', async () => {
      const changes = await cleanRun();
      for (let killAt = 1; killAt <= changes; killAt += 1) {
        const fake = createFakeRds();
        fake.seedAuroraCluster();
        const violations = watchInvariants(fake, 1);
        fake.behaviour.killBeforeChange = killAt;
        const outcome = await runWithRestarts(fake, toServerless);
        expect({ killAt, status: outcome.status }).toEqual({ killAt, status: 'done' });
        expect({ killAt, violations }).toEqual({ killAt, violations: [] });
        expect({ killAt, failovers: fake.callNames().filter((name) => name === 'FailoverDBCluster').length }).toEqual({
          killAt,
          failovers: 2
        });
        expectFinished(fake, toServerless);
      }
    });

    test('with the record lost as well: the fail-back goes to the first original instance', async () => {
      const fake = createFakeRds();
      fake.seedAuroraCluster();
      fake.behaviour.killAfterChange = 4;
      await expect(runResize({ plan: toServerless, io: fake.io })).rejects.toBeInstanceOf(Killed);
      fake.behaviour.killAfterChange = undefined;
      fake.setRecord(undefined);
      expect(fake.writerOf(CLUSTER)).toBe(TEMPORARY);
      expect((await runResize({ plan: toServerless, io: fake.io })).status).toBe('done');
      expectFinished(fake, toServerless);
    });
  });

  test('the temporary instance stays until the original has been the writer for the settle time', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    let writerBackAt: number | undefined;
    fake.onEveryCall(() => {
      const original = fake.instances.get(ORIGINAL);
      if (original?.DBInstanceClass === 'db.t4g.large' && fake.writerOf(CLUSTER) === ORIGINAL)
        writerBackAt ??= fake.now();
    });
    await runResize({ plan: toLarge, io: fake.io });
    const deleted = fake.calls.find(({ name }) => name === 'DeleteDBInstance')!;
    expect(deleted.at - writerBackAt!).toBeGreaterThanOrEqual(WRITER_SETTLE_MS);
  });

  test('a writer that returns to the temporary instance is switched back again, and the instance is not deleted meanwhile', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    const violations = watchInvariants(fake, 1);
    fake.behaviour.bouncesAfterFailBack = 1;
    expect((await runResize({ plan: toLarge, io: fake.io })).status).toBe('done');
    expect(fake.callNames().filter((name) => name === 'FailoverDBCluster')).toHaveLength(3);
    expect(violations).toEqual([]);
    expectFinished(fake, toLarge);
  });

  test('a writer that keeps returning stops the resize with the temporary instance still serving', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    fake.behaviour.bouncesAfterFailBack = 10;
    const outcome = await runResize({ plan: toLarge, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'writer-does-not-stay' });
    expect(fake.writerOf(CLUSTER)).toBe(TEMPORARY);
    expect(fake.instances.get(TEMPORARY)?.DBInstanceStatus).toBe('available');
    expect(fake.instances.get(ORIGINAL)?.DBInstanceClass).toBe('db.t4g.large');
    expect(fake.callNames()).not.toContain('DeleteDBInstance');

    // Once the cause is gone, the person runs the resize again: it gets fresh attempts and finishes.
    fake.behaviour.bouncesAfterFailBack = 0;
    expect((await runResize({ plan: toLarge, io: fake.io })).status).toBe('done');
    expectFinished(fake, toLarge);
  });

  test('changing the config back in the middle undoes the resize the same careful way', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    const violations = watchInvariants(fake, 1);
    // Killed while the original is being resized as a reader.
    fake.behaviour.killAfterChange = 3;
    await expect(runResize({ plan: toLarge, io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    const back: AuroraResizePlan = { ...toLarge, instances: [{ instanceId: ORIGINAL, targetClass: 'db.t4g.medium' }] };
    expect((await runResize({ plan: back, io: fake.io })).status).toBe('done');
    expect(violations).toEqual([]);
    expectFinished(fake, back);
  });

  describe('stops before changing anything', () => {
    test('when the instance has changes waiting for its maintenance window', async () => {
      const fake = createFakeRds();
      fake.seedAuroraCluster();
      fake.instances.get(ORIGINAL)!.PendingModifiedValues = { CACertificateIdentifier: 'rds-ca-ecc384-g1' };
      const outcome = await runResize({ plan: toLarge, io: fake.io });
      expect(outcome).toMatchObject({ status: 'blocked', code: 'pending-modifications' });
      expect((outcome as { reason: string }).reason).toContain('CACertificateIdentifier');
      expect(fake.callNames()).toEqual([]);
    });

    test('when an instance of that name exists that Stacktape did not create', async () => {
      const fake = createFakeRds();
      fake.seedAuroraCluster({ instanceClasses: ['db.t4g.medium'] });
      await fake.api.createInstance({
        DBInstanceIdentifier: TEMPORARY,
        DBClusterIdentifier: CLUSTER,
        Engine: 'aurora-postgresql',
        DBInstanceClass: 'db.t4g.large'
      });
      fake.calls.length = 0;
      fake.advance(600_000);
      const outcome = await advanceAuroraResize({ plan: toLarge, io: fake.io });
      expect(outcome).toMatchObject({ status: 'blocked', code: 'temporary-instance-not-ours' });
      expect(fake.callNames()).toEqual([]);
    });

    test('when the cluster is stopped', async () => {
      const fake = createFakeRds();
      fake.seedAuroraCluster();
      fake.clusters.get(CLUSTER)!.Status = 'stopped';
      expect(await advanceAuroraResize({ plan: toLarge, io: fake.io })).toMatchObject({
        status: 'blocked',
        code: 'cluster-stopped'
      });
    });

    test('when an RDS Proxy points at the cluster', async () => {
      const fake = createFakeRds();
      fake.seedAuroraCluster();
      fake.behaviour.proxies = [{ name: 'app-proxy', targets: [CLUSTER] }];
      const outcome = await runResize({ plan: toLarge, io: fake.io });
      expect(outcome).toMatchObject({ status: 'blocked', code: 'rds-proxy' });
      expect(fake.callNames()).toEqual([]);
    });
  });

  test('a temporary instance that fails to start blocks, and changing the config back removes it', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    fake.behaviour.killAfterChange = 1;
    await expect(runResize({ plan: toLarge, io: fake.io })).rejects.toBeInstanceOf(Killed);
    fake.behaviour.killAfterChange = undefined;
    fake.instances.get(TEMPORARY)!.DBInstanceStatus = 'incompatible-parameters';
    fake.advance(600_000);
    fake.instances.get(TEMPORARY)!.DBInstanceStatus = 'incompatible-parameters';

    const outcome = await runResize({ plan: toLarge, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'temporary-instance-failed' });
    expect(fake.writerOf(CLUSTER)).toBe(ORIGINAL);

    const back: AuroraResizePlan = { ...toLarge, instances: [{ instanceId: ORIGINAL, targetClass: 'db.t4g.medium' }] };
    expect((await runResize({ plan: back, io: fake.io })).status).toBe('done');
    expectFinished(fake, back);
  });

  test('credentials that may not change RDS stop the resize before anything is created, with no record left', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    fake.behaviour.refuseOnce.set(
      'CreateDBInstance',
      Object.assign(new Error('User is not authorized to perform: rds:CreateDBInstance'), { name: 'AccessDenied' })
    );
    const outcome = await runResize({ plan: toLarge, io: fake.io });
    expect(outcome).toMatchObject({ status: 'blocked', code: 'not-allowed' });
    expect((outcome as { reason: string }).reason).toContain('rds:CreateDBInstance');
    expect(fake.callNames()).toEqual([]);
    expect(fake.record()?.databases.db).toBeUndefined();
  });

  test('AWS refusing a step because the cluster is busy is waited out, not reported as a failure', async () => {
    const fake = createFakeRds();
    fake.seedAuroraCluster();
    fake.behaviour.refuseOnce.set(
      'FailoverDBCluster',
      Object.assign(new Error('Cluster is not in available state'), { name: 'InvalidDBClusterStateFault' })
    );
    expect((await runResize({ plan: toLarge, io: fake.io })).status).toBe('done');
    expectFinished(fake, toLarge);
  });
});
