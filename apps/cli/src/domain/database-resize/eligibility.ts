import type { DBInstance } from '@aws-sdk/client-rds';
import { observeAurora } from './aurora-observe';
import { isAccessDenied } from './rds-api';
import { clusterPendingModificationNames, instanceHealth, pendingModificationNames } from './shared';
import type { AuroraResizePlan, RdsResizePlan, ResizeIo, ResizePlan } from './types';

/**
 * Measured on real AWS in eu-west-1 with a probe that wrote one row every 200 ms (30 Nov – 1 Dec 2026, the resize
 * spike and the database resize canary). "Pause" is the longest gap between two acknowledged writes. Small databases
 * without load; the numbers vary.
 */
export const MEASURED_RESIZE = {
  aurora: {
    /** A plain resize of a one-instance cluster: the instance restarts on the new size. */
    plainPauseSeconds: 152,
    /** Both switches together: 7 to 8 s each in the canary, 20 s in total in the spike. */
    shortPauseSeconds: 20,
    extraMinutes: 40
  },
  rds: {
    /** 113 to 122 s on PostgreSQL and MySQL. */
    plainPauseSeconds: 120,
    /** 13 to 16 s on PostgreSQL (single-AZ and Multi-AZ) and MySQL. */
    shortPauseSeconds: 15,
    extraMinutes: 25
  }
} as const;

/** Facts about the database that decide whether and how it can be resized. Scalars only: nothing secret. */
export type ResizeFacts = {
  kind: 'aurora' | 'rds';
  engine: string;
  engineVersion: string;
  /** Current class of each instance in the plan. */
  classes: Record<string, string>;
  /** The classes asked for. */
  targets: Record<string, string>;
  /** Aurora: the instance that serves writes now. RDS: the primary. */
  writerInstanceId?: string;
  /** Aurora: instances in the cluster. RDS: the primary plus its read replicas. */
  instanceCount: number;
  multiAz: boolean;
  backupRetentionDays: number;
  deletionProtection: boolean;
  allocatedStorageGb?: number;
  /** Changes that wait for the maintenance window, by AWS's names. */
  pendingModifications: string[];
};

export type Eligibility =
  | {
      eligible: true;
      path: 'aurora-temporary-instance' | 'rds-blue-green';
      facts: ResizeFacts;
      /** The pause measured for this path, and the pause of a plain resize it replaces, in seconds. */
      shortPauseSeconds: number;
      plainPauseSeconds: number;
      extraMinutes: number;
    }
  | {
      eligible: false;
      /** Stable, for programs. `already-at-target` and `writer-not-resized` mean there is nothing to shorten. */
      code: string;
      /** A plain sentence for the person. */
      reason: string;
      facts?: ResizeFacts;
    };

const no = (code: string, reason: string, facts?: ResizeFacts): Eligibility => ({
  eligible: false,
  code,
  reason,
  ...(facts ? { facts } : {})
});

const versionParts = (version: string) => version.split('.').map((part) => Number.parseInt(part, 10) || 0);

/** The lowest minor version of each PostgreSQL major line for which AWS copies the database physically. */
const POSTGRES_PHYSICAL_REPLICATION_FROM: Record<number, number> = { 12: 16, 13: 12, 14: 9, 15: 4, 16: 1 };

/**
 * Whether AWS Blue/Green covers this engine version for a change of size. Oracle, SQL Server and Db2 have no
 * Blue/Green. Older PostgreSQL versions would be copied with logical replication, which has limits (no DDL, tables
 * need primary keys) that cannot be checked from outside the database.
 */
const blueGreenVersionProblem = (engine: string, engineVersion: string): string | undefined => {
  const [major, minor] = versionParts(engineVersion);
  if (engine === 'postgres') {
    if (major >= 17) return undefined;
    const from = POSTGRES_PHYSICAL_REPLICATION_FROM[major];
    if (from !== undefined && minor >= from) return undefined;
    return `PostgreSQL ${engineVersion} is too old for it: AWS copies the database physically only from 12.16, 13.12, 14.9, 15.4 and 16.1.`;
  }
  if (engine === 'mysql') {
    if (major > 5 || (major === 5 && minor >= 7)) return undefined;
    return `MySQL ${engineVersion} is too old for it (5.7 or newer is needed).`;
  }
  if (engine === 'mariadb') {
    if (major > 10 || (major === 10 && minor >= 2)) return undefined;
    return `MariaDB ${engineVersion} is too old for it (10.2 or newer is needed).`;
  }
  return `AWS has no Blue/Green deployments for ${engine}.`;
};

const proxyProblem = async (io: ResizeIo, target: { instanceId?: string; clusterId?: string }) => {
  try {
    const proxies = await io.rds.findProxiesTargeting(target);
    return proxies.length
      ? `An RDS Proxy (${proxies.join(', ')}) points at this database, and the short-pause resize is not tested behind a proxy.`
      : undefined;
  } catch (error) {
    if (!isAccessDenied(error)) throw error;
    return 'These credentials may not list RDS proxies, so it cannot be ruled out that one points at this database.';
  }
};

const notInSync = (instance: DBInstance) => [
  ...(instance.DBParameterGroups ?? [])
    .filter(({ ParameterApplyStatus }) => ParameterApplyStatus && ParameterApplyStatus !== 'in-sync')
    .map(({ DBParameterGroupName }) => `parameter group ${DBParameterGroupName}`),
  ...(instance.OptionGroupMemberships ?? [])
    .filter(({ Status }) => Status && Status !== 'in-sync')
    .map(({ OptionGroupName }) => `option group ${OptionGroupName}`)
];

const isOrderable = async (
  io: ResizeIo,
  {
    engine,
    engineVersion,
    instanceClass,
    like
  }: { engine: string; engineVersion: string; instanceClass: string; like: DBInstance }
) => {
  const options = await io.rds.listOrderableOptions({
    engine,
    engineVersion,
    instanceClass,
    licenseModel: like.LicenseModel
  });
  return options.some(
    ({ StorageType, MultiAZCapable }) =>
      (!like.StorageType || !StorageType || StorageType === like.StorageType) &&
      (!like.MultiAZ || MultiAZCapable !== false)
  );
};

/**
 * Whether an RDS instance can change size through an AWS Blue/Green deployment, and why not when it cannot. Read-only.
 */
export const checkRdsEligibility = async ({
  plan,
  io
}: {
  plan: RdsResizePlan;
  io: ResizeIo;
}): Promise<Eligibility> => {
  const instance = await io.rds.describeInstance(plan.instanceId);
  if (!instance) return no('instance-not-found', `The database instance ${plan.instanceId} does not exist.`);
  const engine = instance.Engine ?? '';
  const engineVersion = instance.EngineVersion ?? '';
  const replicaIds = instance.ReadReplicaDBInstanceIdentifiers ?? [];
  const facts: ResizeFacts = {
    kind: 'rds',
    engine,
    engineVersion,
    classes: { [plan.instanceId]: instance.DBInstanceClass ?? '' },
    targets: {
      [plan.instanceId]: plan.targetClass,
      ...Object.fromEntries(plan.replicas.map(({ instanceId, targetClass }) => [instanceId, targetClass]))
    },
    writerInstanceId: plan.instanceId,
    instanceCount: 1 + replicaIds.length,
    multiAz: !!instance.MultiAZ,
    backupRetentionDays: instance.BackupRetentionPeriod ?? 0,
    deletionProtection: !!instance.DeletionProtection,
    allocatedStorageGb: instance.AllocatedStorage,
    pendingModifications: pendingModificationNames(instance)
  };

  if (instance.DBInstanceClass === plan.targetClass && !instance.PendingModifiedValues?.DBInstanceClass) {
    return no(
      'already-at-target',
      plan.replicas.length
        ? 'The primary keeps its size. Only read replicas change, and the primary serves while AWS restarts them.'
        : `The database already runs on ${plan.targetClass}.`,
      facts
    );
  }
  const versionProblem = blueGreenVersionProblem(engine, engineVersion);
  if (versionProblem) return no('engine-not-supported', versionProblem, facts);
  if (instance.IAMDatabaseAuthenticationEnabled) {
    // Blue/Green puts the database on a new instance with a new resource ID, and IAM policies that let applications
    // sign in name that ID. They would be refused after the switch.
    return no(
      'iam-authentication',
      'IAM database authentication is on, and the switch would give the database a new resource ID that IAM policies of applications do not name yet.',
      facts
    );
  }
  if (instance.DBClusterIdentifier) {
    return no('multi-az-cluster', 'It is part of a Multi-AZ DB cluster, which AWS Blue/Green does not cover.', facts);
  }
  if (instance.ReadReplicaSourceDBInstanceIdentifier || instance.ReadReplicaSourceDBClusterIdentifier) {
    return no('is-a-replica', 'It is a read replica of another database.', facts);
  }
  if (instanceHealth(instance) !== 'available') {
    return no('not-available', `It is "${instance.DBInstanceStatus}" now, not "available".`, facts);
  }
  if ((instance.BackupRetentionPeriod ?? 0) < 1) {
    return no('backups-off', 'Automated backups are off, and AWS needs them to copy the database.', facts);
  }
  if (facts.pendingModifications.length) {
    return no(
      'pending-modifications',
      `Changes wait for its maintenance window (${facts.pendingModifications.join(', ')}), and the copy would start with them applied.`,
      facts
    );
  }
  const outOfSync = notInSync(instance);
  if (outOfSync.length) {
    return no(
      'parameters-not-applied',
      `Settings wait for a restart (${outOfSync.join(', ')}), and the copy would start with them applied.`,
      facts
    );
  }
  if (instance.ReadReplicaDBClusterIdentifiers?.length) {
    return no('unsupported-replica', 'An Aurora cluster replicates from it.', facts);
  }
  if (replicaIds.some((id) => id.startsWith('arn:'))) {
    return no('unsupported-replica', 'It has a read replica in another region.', facts);
  }
  const unknownReplica = plan.replicas.find(({ instanceId }) => !replicaIds.includes(instanceId));
  if (unknownReplica) {
    return no('replica-not-found', `${unknownReplica.instanceId} is not a read replica of ${plan.instanceId}.`, facts);
  }
  for (const replicaId of replicaIds) {
    const replica = await io.rds.describeInstance(replicaId);
    if (!replica) return no('replica-not-found', `Its read replica ${replicaId} cannot be read.`, facts);
    facts.classes[replicaId] = replica.DBInstanceClass ?? '';
    const replicaTarget =
      plan.replicas.find(({ instanceId }) => instanceId === replicaId)?.targetClass ?? replica.DBInstanceClass;
    if (replicaTarget !== plan.targetClass) {
      // Seen on real AWS: a replica's copy on a smaller size than the new primary is restarted during the switch
      // (PostgreSQL needs its max_connections raised), and AWS then leaves the old replica in place.
      return no(
        'replica-size-differs',
        `Its read replica ${replicaId} would stay on ${replicaTarget} while the primary moves to ${plan.targetClass}. AWS does not reliably switch a replica whose size differs from the new primary's.`,
        facts
      );
    }
    if (replica.ReadReplicaDBInstanceIdentifiers?.length) {
      return no('unsupported-replica', `Its read replica ${replicaId} has read replicas of its own.`, facts);
    }
    if (instanceHealth(replica) !== 'available') {
      return no('not-available', `Its read replica ${replicaId} is "${replica.DBInstanceStatus}" now.`, facts);
    }
    if (replica.StatusInfos?.some(({ Normal }) => Normal === false)) {
      return no('replica-not-replicating', `Its read replica ${replicaId} is not replicating.`, facts);
    }
    const pendingOnReplica = pendingModificationNames(replica);
    if (pendingOnReplica.length) {
      return no(
        'pending-modifications',
        `Changes wait for the maintenance window of its read replica ${replicaId} (${pendingOnReplica.join(', ')}).`,
        facts
      );
    }
  }
  const classesToOrder = [...new Set([plan.targetClass, ...plan.replicas.map(({ targetClass }) => targetClass)])];
  for (const instanceClass of classesToOrder) {
    if (!(await isOrderable(io, { engine, engineVersion, instanceClass, like: instance }))) {
      return no(
        'class-not-available',
        `AWS does not offer ${instanceClass} for ${engine} ${engineVersion} with this storage and availability setup in this region.`,
        facts
      );
    }
  }
  const proxy = await proxyProblem(io, { instanceId: plan.instanceId });
  if (proxy) return no('rds-proxy', proxy, facts);

  return {
    eligible: true,
    path: 'rds-blue-green',
    facts,
    shortPauseSeconds: MEASURED_RESIZE.rds.shortPauseSeconds,
    plainPauseSeconds: MEASURED_RESIZE.rds.plainPauseSeconds,
    extraMinutes: MEASURED_RESIZE.rds.extraMinutes
  };
};

/**
 * Whether an Aurora cluster can change size through a temporary instance and two switches of the writer, and why not
 * when it cannot. Read-only.
 */
export const checkAuroraEligibility = async ({
  plan,
  io
}: {
  plan: AuroraResizePlan;
  io: ResizeIo;
}): Promise<Eligibility> => {
  const { cluster, instances } = await observeAurora(plan, io);
  if (!cluster) return no('cluster-not-found', `The Aurora cluster ${plan.clusterId} does not exist.`);
  const live = (instanceId: string) =>
    instances.find(({ DBInstanceIdentifier }) => DBInstanceIdentifier === instanceId);
  const missing = plan.instances.find(({ instanceId }) => !live(instanceId));
  if (missing) return no('instance-not-found', `${missing.instanceId} is not in the cluster ${plan.clusterId}.`);
  const engine = cluster.Engine ?? '';
  const engineVersion = cluster.EngineVersion ?? '';
  const writerInstanceId = cluster.DBClusterMembers?.find(
    ({ IsClusterWriter }) => IsClusterWriter
  )?.DBInstanceIdentifier;
  const pendingModifications = [
    ...clusterPendingModificationNames(cluster),
    ...plan.instances.flatMap(({ instanceId }) =>
      pendingModificationNames(live(instanceId)!, { ignore: ['DBInstanceClass'] })
    )
  ];
  const facts: ResizeFacts = {
    kind: 'aurora',
    engine,
    engineVersion,
    classes: Object.fromEntries(
      plan.instances.map(({ instanceId }) => [instanceId, live(instanceId)!.DBInstanceClass ?? ''])
    ),
    targets: Object.fromEntries(plan.instances.map(({ instanceId, targetClass }) => [instanceId, targetClass])),
    writerInstanceId,
    instanceCount: instances.length,
    multiAz: !!cluster.MultiAZ,
    backupRetentionDays: cluster.BackupRetentionPeriod ?? 0,
    deletionProtection: !!cluster.DeletionProtection,
    pendingModifications: [...new Set(pendingModifications)]
  };

  const changing = plan.instances.filter(
    ({ instanceId, targetClass }) => live(instanceId)!.DBInstanceClass !== targetClass
  );
  if (!changing.length)
    return no('already-at-target', 'Every instance already has the size the config asks for.', facts);
  if (!changing.some(({ instanceId }) => instanceId === writerInstanceId)) {
    return no(
      'writer-not-resized',
      'Only reader instances change size, and the writer serves while AWS restarts them.',
      facts
    );
  }
  if (!['aurora-postgresql', 'aurora-mysql'].includes(engine)) {
    return no('engine-not-supported', `${engine} is not an Aurora engine this resize knows.`, facts);
  }
  if (cluster.EngineMode && cluster.EngineMode !== 'provisioned') {
    return no(
      'engine-not-supported',
      `The cluster runs in "${cluster.EngineMode}" mode (Aurora Serverless v1).`,
      facts
    );
  }
  if (cluster.ReplicationSourceIdentifier || cluster.GlobalClusterIdentifier) {
    return no(
      'unsupported-topology',
      'The cluster replicates from another database or is part of a global database.',
      facts
    );
  }
  if (cluster.IAMDatabaseAuthenticationEnabled) {
    // Not proven safe on real AWS: the writer moves between instances, and IAM sign-in was not tested through that.
    return no(
      'iam-authentication',
      'IAM database authentication is on, and the short pause was not tested with IAM sign-in.',
      facts
    );
  }
  if (cluster.Status !== 'available') return no('not-available', `The cluster is "${cluster.Status}" now.`, facts);
  const unavailable = instances.find((instance) => instanceHealth(instance) !== 'available');
  if (unavailable) {
    return no(
      'not-available',
      `${unavailable.DBInstanceIdentifier} is "${unavailable.DBInstanceStatus}" now, not "available".`,
      facts
    );
  }
  if (facts.pendingModifications.length) {
    return no(
      'pending-modifications',
      `Changes wait for the maintenance window (${facts.pendingModifications.join(', ')}), and changing the size now would apply them at the same moment.`,
      facts
    );
  }
  const outOfSync = [
    ...plan.instances.flatMap(({ instanceId }) => notInSync(live(instanceId)!)),
    ...(cluster.DBClusterMembers ?? [])
      .filter(
        ({ DBClusterParameterGroupStatus }) =>
          DBClusterParameterGroupStatus && DBClusterParameterGroupStatus !== 'in-sync'
      )
      .map(({ DBInstanceIdentifier }) => `cluster parameter group on ${DBInstanceIdentifier}`)
  ];
  if (outOfSync.length) {
    return no(
      'parameters-not-applied',
      `Settings wait for a restart (${[...new Set(outOfSync)].join(', ')}), and the resize would apply them.`,
      facts
    );
  }
  if (plan.instances.some(({ targetClass }) => targetClass === 'db.serverless')) {
    if (!cluster.ServerlessV2ScalingConfiguration && !plan.serverlessV2Scaling) {
      return no(
        'scaling-configuration-missing',
        'The cluster has no Serverless v2 capacity range, and none was given.',
        facts
      );
    }
  }
  const writer = live(writerInstanceId!)!;
  for (const instanceClass of new Set(changing.map(({ targetClass }) => targetClass))) {
    const options = await io.rds.listOrderableOptions({
      engine,
      engineVersion,
      instanceClass,
      licenseModel: writer.LicenseModel
    });
    if (!options.length) {
      return no(
        'class-not-available',
        `AWS does not offer ${instanceClass} for ${engine} ${engineVersion} in this region.`,
        facts
      );
    }
  }
  const proxy = await proxyProblem(io, { clusterId: plan.clusterId });
  if (proxy) return no('rds-proxy', proxy, facts);

  return {
    eligible: true,
    path: 'aurora-temporary-instance',
    facts,
    shortPauseSeconds: MEASURED_RESIZE.aurora.shortPauseSeconds,
    plainPauseSeconds: MEASURED_RESIZE.aurora.plainPauseSeconds,
    extraMinutes: MEASURED_RESIZE.aurora.extraMinutes
  };
};

export const checkResizeEligibility = ({ plan, io }: { plan: ResizePlan; io: ResizeIo }): Promise<Eligibility> =>
  plan.kind === 'aurora' ? checkAuroraEligibility({ plan, io }) : checkRdsEligibility({ plan, io });
