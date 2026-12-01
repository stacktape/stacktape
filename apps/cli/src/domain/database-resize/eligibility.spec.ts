import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkAuroraEligibility, checkRdsEligibility } from './eligibility';
import { createFakeRds, type FakeRds } from './fake-rds';
import { blueGreenDeploymentName, parseDatabaseResizeRecord, temporaryInstanceId } from './shared';
import type { AuroraResizePlan, RdsResizePlan } from './types';

const DB = 'app-prod-db';
const rdsPlan: RdsResizePlan = {
  kind: 'rds',
  resourceName: 'db',
  instanceId: DB,
  targetClass: 'db.t4g.small',
  replicas: []
};
const auroraPlan: AuroraResizePlan = {
  kind: 'aurora',
  resourceName: 'db',
  clusterId: DB,
  instances: [{ instanceId: `${DB}-0`, targetClass: 'db.t4g.large' }]
};

const rds = async (
  seed: Parameters<FakeRds['seedRdsInstance']>[0] = {},
  arrange: (fake: FakeRds) => void = () => {},
  plan: RdsResizePlan = rdsPlan
) => {
  const fake = createFakeRds();
  fake.seedRdsInstance(seed);
  arrange(fake);
  const result = await checkRdsEligibility({ plan, io: fake.io });
  // The check never changes anything.
  expect(fake.callNames()).toEqual([]);
  return result;
};

describe('whether an RDS instance can be resized with a short pause', () => {
  test('PostgreSQL, MySQL and MariaDB can, with the measured pauses and the facts a cost rule needs', async () => {
    expect(await rds()).toEqual({
      eligible: true,
      path: 'rds-blue-green',
      shortPauseSeconds: 15,
      plainPauseSeconds: 120,
      extraMinutes: 25,
      facts: {
        kind: 'rds',
        engine: 'postgres',
        engineVersion: '18.3',
        classes: { [DB]: 'db.t4g.micro' },
        targets: { [DB]: 'db.t4g.small' },
        writerInstanceId: DB,
        instanceCount: 1,
        multiAz: false,
        backupRetentionDays: 7,
        deletionProtection: true,
        allocatedStorageGb: 20,
        pendingModifications: []
      }
    });
    expect((await rds({ engine: 'mysql', engineVersion: '8.4.3' })).eligible).toBe(true);
    expect((await rds({ engine: 'mariadb', engineVersion: '11.4.4' })).eligible).toBe(true);
    expect((await rds({ multiAz: true })).eligible).toBe(true);
    expect(
      await rds({ replicaClasses: ['db.t4g.micro'] }, () => {}, {
        ...rdsPlan,
        replicas: [{ instanceId: `${DB}-rep0`, targetClass: 'db.t4g.small' }]
      })
    ).toMatchObject({
      eligible: true,
      facts: { instanceCount: 2, classes: { [DB]: 'db.t4g.micro', [`${DB}-rep0`]: 'db.t4g.micro' } }
    });
  });

  test('cannot with IAM database authentication: the switch gives the database a new resource ID', async () => {
    expect(
      await rds({}, (fake) => {
        fake.instances.get(DB)!.IAMDatabaseAuthenticationEnabled = true;
      })
    ).toMatchObject({
      eligible: false,
      code: 'iam-authentication',
      reason:
        'IAM database authentication is on, and the switch would give the database a new resource ID that IAM policies of applications do not name yet.'
    });
  });

  test('cannot when a read replica would keep a different size than the primary gets', async () => {
    expect(await rds({ replicaClasses: ['db.t4g.micro'] })).toMatchObject({
      eligible: false,
      code: 'replica-size-differs',
      reason:
        "Its read replica app-prod-db-rep0 would stay on db.t4g.micro while the primary moves to db.t4g.small. AWS does not reliably switch a replica whose size differs from the new primary's."
    });
  });

  test.each([
    ['oracle-se2', '19.0.0.0.ru-2021-01.rur-2021-01.r2', 'AWS has no Blue/Green deployments for oracle-se2.'],
    ['sqlserver-ex', '15.00.4073.23.v1', 'AWS has no Blue/Green deployments for sqlserver-ex.'],
    [
      'postgres',
      '14.5',
      'PostgreSQL 14.5 is too old for it: AWS copies the database physically only from 12.16, 13.12, 14.9, 15.4 and 16.1.'
    ],
    [
      'postgres',
      '11.22',
      'PostgreSQL 11.22 is too old for it: AWS copies the database physically only from 12.16, 13.12, 14.9, 15.4 and 16.1.'
    ],
    ['mysql', '5.6.51', 'MySQL 5.6.51 is too old for it (5.7 or newer is needed).'],
    ['mariadb', '10.1.48', 'MariaDB 10.1.48 is too old for it (10.2 or newer is needed).']
  ])('%s %s cannot: the engine or version has no Blue/Green', async (engine, engineVersion, reason) => {
    expect(await rds({ engine, engineVersion })).toMatchObject({
      eligible: false,
      code: 'engine-not-supported',
      reason
    });
  });

  test.each(['12.16', '13.12', '14.9', '15.4', '16.1', '17.2', '18.3'])('PostgreSQL %s can', async (engineVersion) => {
    expect((await rds({ engineVersion })).eligible).toBe(true);
  });

  test.each<[string, (fake: FakeRds) => void, string, string]>([
    [
      'backups are off',
      (fake) => (fake.instances.get(DB)!.BackupRetentionPeriod = 0),
      'backups-off',
      'Automated backups are off, and AWS needs them to copy the database.'
    ],
    [
      'it belongs to a Multi-AZ DB cluster',
      (fake) => (fake.instances.get(DB)!.DBClusterIdentifier = 'multi-az-cluster'),
      'multi-az-cluster',
      'It is part of a Multi-AZ DB cluster, which AWS Blue/Green does not cover.'
    ],
    [
      'it is itself a replica',
      (fake) => (fake.instances.get(DB)!.ReadReplicaSourceDBInstanceIdentifier = 'other'),
      'is-a-replica',
      'It is a read replica of another database.'
    ],
    [
      'it has a replica in another region',
      (fake) =>
        (fake.instances.get(DB)!.ReadReplicaDBInstanceIdentifiers = [
          'arn:aws:rds:us-east-1:123456789012:db:app-prod-db-us'
        ]),
      'unsupported-replica',
      'It has a read replica in another region.'
    ],
    [
      'an Aurora cluster replicates from it',
      (fake) =>
        (fake.instances.get(DB)!.ReadReplicaDBClusterIdentifiers = ['arn:aws:rds:eu-west-1:123456789012:cluster:x']),
      'unsupported-replica',
      'An Aurora cluster replicates from it.'
    ],
    [
      'changes wait for the maintenance window',
      (fake) => (fake.instances.get(DB)!.PendingModifiedValues = { AllocatedStorage: 100, EngineVersion: '18.4' }),
      'pending-modifications',
      'Changes wait for its maintenance window (AllocatedStorage, EngineVersion), and the copy would start with them applied.'
    ],
    [
      'parameter changes wait for a restart',
      (fake) =>
        (fake.instances.get(DB)!.DBParameterGroups = [
          { DBParameterGroupName: 'params', ParameterApplyStatus: 'pending-reboot' }
        ]),
      'parameters-not-applied',
      'Settings wait for a restart (parameter group params), and the copy would start with them applied.'
    ],
    [
      'the instance is busy',
      (fake) => (fake.instances.get(DB)!.DBInstanceStatus = 'modifying'),
      'not-available',
      'It is "modifying" now, not "available".'
    ],
    [
      'AWS does not sell the class for this engine version here',
      (fake) => (fake.behaviour.orderableClasses = ['db.t4g.micro']),
      'class-not-available',
      'AWS does not offer db.t4g.small for postgres 18.3 with this storage and availability setup in this region.'
    ],
    [
      'an RDS Proxy points at it',
      (fake) => (fake.behaviour.proxies = [{ name: 'app-proxy', targets: [DB] }]),
      'rds-proxy',
      'An RDS Proxy (app-proxy) points at this database, and the short-pause resize is not tested behind a proxy.'
    ],
    [
      'proxies cannot be listed with these credentials',
      (fake) => (fake.behaviour.proxyListingDenied = true),
      'rds-proxy',
      'These credentials may not list RDS proxies, so it cannot be ruled out that one points at this database.'
    ]
  ])('cannot when %s', async (_case, arrange, code, reason) => {
    expect(await rds({}, arrange)).toMatchObject({ eligible: false, code, reason });
  });

  test('a change of exported log types that AWS is applying by itself is not a waiting change', async () => {
    const result = await rds({}, (fake) => {
      fake.instances.get(DB)!.PendingModifiedValues = {
        PendingCloudwatchLogsExports: { LogTypesToEnable: ['postgresql'] }
      };
    });
    expect(result).toMatchObject({ eligible: true, facts: { pendingModifications: [] } });
  });

  test('cannot when a replica has replicas of its own, or does not replicate', async () => {
    const withReplica = { ...rdsPlan, replicas: [{ instanceId: `${DB}-rep0`, targetClass: 'db.t4g.small' }] };
    const cascading = (fake: FakeRds) => {
      fake.instances.get(`${DB}-rep0`)!.ReadReplicaDBInstanceIdentifiers = ['app-prod-db-rep0-rep0'];
    };
    const broken = (fake: FakeRds) => {
      fake.instances.get(`${DB}-rep0`)!.StatusInfos = [
        { StatusType: 'read replication', Normal: false, Status: 'error' }
      ];
    };
    expect(await rds({ replicaClasses: ['db.t4g.micro'] }, cascading, withReplica)).toMatchObject({
      eligible: false,
      code: 'unsupported-replica'
    });
    expect(await rds({ replicaClasses: ['db.t4g.micro'] }, broken, withReplica)).toMatchObject({
      eligible: false,
      code: 'replica-not-replicating'
    });
  });

  test('says there is nothing to shorten when only a replica changes size', async () => {
    const result = await rds({ replicaClasses: ['db.t4g.micro'], instanceClass: 'db.t4g.small' }, () => {}, {
      ...rdsPlan,
      replicas: [{ instanceId: `${DB}-rep0`, targetClass: 'db.t4g.small' }]
    });
    expect(result).toMatchObject({
      eligible: false,
      code: 'already-at-target',
      reason: 'The primary keeps its size. Only read replicas change, and the primary serves while AWS restarts them.'
    });
  });
});

describe('whether an Aurora cluster can be resized with a short pause', () => {
  const aurora = async (
    seed: Parameters<FakeRds['seedAuroraCluster']>[0] = {},
    arrange: (fake: FakeRds) => void = () => {},
    plan: AuroraResizePlan = auroraPlan
  ) => {
    const fake = createFakeRds();
    fake.seedAuroraCluster(seed);
    arrange(fake);
    const result = await checkAuroraEligibility({ plan, io: fake.io });
    expect(fake.callNames()).toEqual([]);
    return result;
  };

  test('a one-instance cluster can', async () => {
    expect(await aurora()).toEqual({
      eligible: true,
      path: 'aurora-temporary-instance',
      shortPauseSeconds: 20,
      plainPauseSeconds: 152,
      extraMinutes: 40,
      facts: {
        kind: 'aurora',
        engine: 'aurora-postgresql',
        engineVersion: '17.9',
        classes: { [`${DB}-0`]: 'db.t4g.medium' },
        targets: { [`${DB}-0`]: 'db.t4g.large' },
        writerInstanceId: `${DB}-0`,
        instanceCount: 1,
        multiAz: false,
        backupRetentionDays: 1,
        deletionProtection: false,
        pendingModifications: []
      }
    });
    expect((await aurora({ engine: 'aurora-mysql' })).eligible).toBe(true);
  });

  test('cannot with IAM database authentication', async () => {
    expect(
      await aurora({}, (fake) => {
        fake.clusters.get(DB)!.IAMDatabaseAuthenticationEnabled = true;
      })
    ).toMatchObject({ eligible: false, code: 'iam-authentication' });
  });

  test('a move to Serverless v2 needs a capacity range from the cluster or the plan', async () => {
    const toServerless = { ...auroraPlan, instances: [{ instanceId: `${DB}-0`, targetClass: 'db.serverless' }] };
    expect(await aurora({}, () => {}, toServerless)).toMatchObject({
      eligible: false,
      code: 'scaling-configuration-missing'
    });
    expect((await aurora({ scaling: { MinCapacity: 0.5, MaxCapacity: 2 } }, () => {}, toServerless)).eligible).toBe(
      true
    );
    expect(
      (await aurora({}, () => {}, { ...toServerless, serverlessV2Scaling: { minCapacity: 0, maxCapacity: 4 } }))
        .eligible
    ).toBe(true);
  });

  test.each<[string, (fake: FakeRds) => void, string]>([
    ['the cluster is busy', (fake) => (fake.clusters.get(DB)!.Status = 'backing-up'), 'not-available'],
    [
      'it is Aurora Serverless v1',
      (fake) => (fake.clusters.get(DB)!.EngineMode = 'serverless'),
      'engine-not-supported'
    ],
    [
      'it is part of a global database',
      (fake) => (fake.clusters.get(DB)!.GlobalClusterIdentifier = 'global'),
      'unsupported-topology'
    ],
    [
      'the cluster has changes waiting',
      (fake) => (fake.clusters.get(DB)!.PendingModifiedValues = { EngineVersion: '17.10' }),
      'pending-modifications'
    ],
    [
      'cluster parameters wait for a restart',
      (fake) => (fake.clusters.get(DB)!.DBClusterMembers![0].DBClusterParameterGroupStatus = 'pending-reboot'),
      'parameters-not-applied'
    ],
    ['the class is not sold here', (fake) => (fake.behaviour.orderableClasses = []), 'class-not-available'],
    ['an RDS Proxy points at it', (fake) => (fake.behaviour.proxies = [{ name: 'p', targets: [DB] }]), 'rds-proxy']
  ])('cannot when %s', async (_case, arrange, code) => {
    expect(await aurora({}, arrange)).toMatchObject({ eligible: false, code });
  });

  test('says there is nothing to shorten when only a reader changes size', async () => {
    const result = await aurora({ instanceClasses: ['db.t4g.medium', 'db.t4g.medium'] }, () => {}, {
      ...auroraPlan,
      instances: [{ instanceId: `${DB}-1`, targetClass: 'db.t4g.large' }]
    });
    expect(result).toMatchObject({
      eligible: false,
      code: 'writer-not-resized',
      reason: 'Only reader instances change size, and the writer serves while AWS restarts them.'
    });
  });
});

describe('names of what a resize creates', () => {
  test('stay within the limits AWS sets, also for the longest stack and resource names', () => {
    expect(temporaryInstanceId('app-prod-db')).toBe('app-prod-db-resize');
    expect(blueGreenDeploymentName('app-prod-db')).toBe('stp-resize-app-prod-db');
    const longest = `${'a'.repeat(30)}-${'b'.repeat(30)}-0`;
    for (const name of [temporaryInstanceId(longest), blueGreenDeploymentName(longest)]) {
      expect(name).toMatch(/^[a-z][a-z0-9-]*[a-z0-9]$/);
      expect(name).not.toContain('--');
    }
    expect(temporaryInstanceId(longest).length).toBeLessThanOrEqual(63);
    expect(blueGreenDeploymentName(longest).length).toBeLessThanOrEqual(60);
    // Two long names that differ only at the end stay different.
    expect(temporaryInstanceId(`${'a'.repeat(62)}1`)).not.toBe(temporaryInstanceId(`${'a'.repeat(62)}2`));
  });
});

describe('the state record', () => {
  test('a missing record is empty, and a newer format is refused instead of read as empty', () => {
    expect(parseDatabaseResizeRecord(undefined)).toEqual({ version: 1, databases: {} });
    expect(() => parseDatabaseResizeRecord(JSON.stringify({ version: 2, databases: {} }))).toThrow(
      'The database resize record has a format this version does not know (version 2).'
    );
  });
});

describe('the step library', () => {
  test('imports nothing from the CLI, so a workflow in Lambda can bundle it', () => {
    const allowed = /^(?:\.\/|node:|@aws-sdk\/client-rds$|bun:test$)/;
    const offenders = readdirSync(import.meta.dirname)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
      .flatMap((file) =>
        [...readFileSync(join(import.meta.dirname, file), 'utf8').matchAll(/from '([^']+)'/g)]
          .map(([, specifier]) => specifier)
          .filter((specifier) => !allowed.test(specifier))
          .map((specifier) => `${file}: ${specifier}`)
      );
    expect(offenders).toEqual([]);
  });
});
