/**
 * An in-memory RDS for the resize tests. It keeps clusters, instances and Blue/Green deployments, moves them through the
 * states real AWS showed in the recorded runs (`recorded/`), and takes its time on a virtual clock. Every call that
 * changes something is logged, and a test can stop the process right before or right after any of them.
 */
import type { BlueGreenDeployment, DBCluster, DBInstance, Tag } from '@aws-sdk/client-rds';
import type { DatabaseResizeRecord, ResizeIo, ResizeRdsApi } from './types';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';
export const instanceArn = (id: string) => `arn:aws:rds:${REGION}:${ACCOUNT}:db:${id}`;

const awsError = (name: string, message: string) => Object.assign(new Error(message), { name });

/** Thrown where a test stops the process. */
export class Killed extends Error {
  constructor() {
    super('killed');
  }
}

export type FakeDurations = {
  createInstance: number;
  failover: number;
  modifyInstance: number;
  deleteInstance: number;
  blueGreenProvision: number;
  /** After the deployment reports AVAILABLE, the new instance still takes its first backup. */
  newInstanceBackup: number;
  switchover: number;
  blueGreenDelete: number;
  retainedBackupDelete: number;
};

const DEFAULT_DURATIONS: FakeDurations = {
  createInstance: 300_000,
  failover: 25_000,
  modifyInstance: 600_000,
  deleteInstance: 300_000,
  blueGreenProvision: 700_000,
  newInstanceBackup: 120_000,
  switchover: 45_000,
  blueGreenDelete: 20_000,
  retainedBackupDelete: 300_000
};

export type FakeRds = ReturnType<typeof createFakeRds>;

export const createFakeRds = ({ durations = {} }: { durations?: Partial<FakeDurations> } = {}) => {
  const timing = { ...DEFAULT_DURATIONS, ...durations };
  let nowMs = Date.parse('2026-12-01T10:00:00.000Z');
  let resourceCounter = 0;
  const clusters = new Map<string, DBCluster>();
  const instances = new Map<string, DBInstance>();
  const deployments = new Map<string, BlueGreenDeployment>();
  /** Resource IDs of deleted instances whose automated backups AWS still has. */
  const retainedBackups = new Set<string>();
  /** The name and tags a deleted instance had when AWS retained its backups, by resource ID. */
  const retainedBackupOwners = new Map<string, { instanceId: string; tags: Tag[] }>();
  const taggedWith = (tagList: Tag[] | undefined, tags: Tag[]) =>
    tags.every(({ Key, Value }) => tagList?.some((tag) => tag.Key === Key && tag.Value === Value));
  let record: DatabaseResizeRecord | undefined;
  const recordWrites: DatabaseResizeRecord[] = [];
  const scheduled: { at: number; run: () => void }[] = [];
  const calls: { name: string; input: Record<string, unknown>; at: number }[] = [];
  /** Seen at every call: instances that exist and are not being deleted, per cluster. */
  const observers: (() => void)[] = [];

  /** A test's switches. */
  const behaviour = {
    /** Stop the process before the nth changing call takes effect (1-based), or right after it. */
    killBeforeChange: undefined as number | undefined,
    killAfterChange: undefined as number | undefined,
    /** Calls AWS refuses once with the given error, by call name. */
    refuseOnce: new Map<string, Error>(),
    /** After a fail-back, the writer returns to the temporary instance this many times. */
    bouncesAfterFailBack: 0,
    /** A switch that AWS undoes after its time limit, this many times. */
    switchTimeouts: 0,
    /** AWS cancels the switch of the read replicas and still reports the deployment as switched. */
    replicaSwitchCancelled: false,
    /** The caller lost the stack's lease: every confirmation before a change throws. */
    leaseLost: false,
    /** AWS accepts the delete of kept backups but never finishes it. */
    retainedBackupsNeverGo: false,
    orderableClasses: undefined as string[] | undefined,
    proxies: [] as { name: string; targets: string[] }[],
    proxyListingDenied: false,
    newInstanceLosesProtectionAndTags: false,
    lagSeconds: undefined as number | undefined,
    /** The caller may not delete CloudWatch log groups. */
    logGroupDeleteDenied: false
  };
  /** CloudWatch log groups by name. RDS makes one per instance name it sends logs under; tests add them. */
  const logGroups = new Set<string>();
  let changes = 0;

  /** While a scheduled transition runs: the time it was due, so what it schedules follows from that time. */
  let runningAt: number | undefined;
  const after = (ms: number, run: () => void) => scheduled.push({ at: (runningAt ?? nowMs) + ms, run });
  const settle = () => {
    for (;;) {
      const due = scheduled.filter(({ at }) => at <= nowMs).toSorted((a, b) => a.at - b.at)[0];
      if (!due) break;
      scheduled.splice(scheduled.indexOf(due), 1);
      runningAt = due.at;
      due.run();
      runningAt = undefined;
    }
    for (const observe of observers) observe();
  };
  const read = <T>(value: T): T => structuredClone(value);
  const change = <T>(name: string, input: object, apply: () => T): T => {
    settle();
    const refusal = behaviour.refuseOnce.get(name);
    if (refusal) {
      behaviour.refuseOnce.delete(name);
      throw refusal;
    }
    changes += 1;
    if (behaviour.killBeforeChange === changes) throw new Killed();
    const result = apply();
    calls.push({ name, input: { ...input } as Record<string, unknown>, at: nowMs });
    if (behaviour.killAfterChange === changes) throw new Killed();
    return result;
  };

  const newResourceId = () => `db-FAKE${String((resourceCounter += 1)).padStart(4, '0')}`;

  const addCluster = (cluster: DBCluster) => clusters.set(cluster.DBClusterIdentifier!, cluster);
  const addInstance = (instance: DBInstance) => {
    const id = instance.DBInstanceIdentifier!;
    instances.set(id, {
      DBInstanceStatus: 'available',
      DbiResourceId: newResourceId(),
      DBInstanceArn: instanceArn(id),
      PendingModifiedValues: {},
      TagList: [],
      DBParameterGroups: [{ DBParameterGroupName: 'params', ParameterApplyStatus: 'in-sync' }],
      Endpoint: { Address: `${id}.abc.${REGION}.rds.amazonaws.com`, Port: 5432 },
      ...instance
    });
    return instances.get(id)!;
  };

  const membersOf = (clusterId: string) => clusters.get(clusterId)!.DBClusterMembers!;
  const setWriter = (clusterId: string, writerId: string) => {
    for (const member of membersOf(clusterId)) member.IsClusterWriter = member.DBInstanceIdentifier === writerId;
  };
  const writerOf = (clusterId: string) =>
    membersOf(clusterId).find(({ IsClusterWriter }) => IsClusterWriter)?.DBInstanceIdentifier;

  /** A one-instance Aurora cluster the way Stacktape creates it. */
  const seedAuroraCluster = ({
    clusterId = 'app-prod-db',
    instanceClasses = ['db.t4g.medium'],
    engine = 'aurora-postgresql',
    scaling,
    tags = [{ Key: 'stp:stack-name', Value: 'app-prod' }]
  }: {
    clusterId?: string;
    instanceClasses?: string[];
    engine?: string;
    scaling?: { MinCapacity: number; MaxCapacity: number };
    tags?: Tag[];
  } = {}) => {
    addCluster({
      DBClusterIdentifier: clusterId,
      Status: 'available',
      Engine: engine,
      EngineVersion: '17.9',
      EngineMode: 'provisioned',
      BackupRetentionPeriod: 1,
      DBClusterMembers: [],
      ...(scaling ? { ServerlessV2ScalingConfiguration: scaling } : {})
    });
    instanceClasses.forEach((DBInstanceClass, index) => {
      const id = `${clusterId}-${index}`;
      addInstance({
        DBInstanceIdentifier: id,
        DBClusterIdentifier: clusterId,
        DBInstanceClass,
        Engine: engine,
        PubliclyAccessible: true,
        AutoMinorVersionUpgrade: true,
        CACertificateIdentifier: 'rds-ca-rsa2048-g1',
        PromotionTier: 1,
        TagList: [...tags]
      });
      membersOf(clusterId).push({
        DBInstanceIdentifier: id,
        IsClusterWriter: index === 0,
        DBClusterParameterGroupStatus: 'in-sync',
        PromotionTier: 1
      });
    });
    return clusterId;
  };

  /** An RDS instance the way Stacktape creates it, with optional read replicas. */
  const seedRdsInstance = ({
    instanceId = 'app-prod-db',
    instanceClass = 'db.t4g.micro',
    engine = 'postgres',
    engineVersion = '18.3',
    multiAz = false,
    replicaClasses = [],
    deletionProtection = true,
    tags = [
      { Key: 'stp:stack-name', Value: 'app-prod' },
      { Key: 'aws:cloudformation:stack-name', Value: 'app-prod' }
    ]
  }: {
    instanceId?: string;
    instanceClass?: string;
    engine?: string;
    engineVersion?: string;
    multiAz?: boolean;
    replicaClasses?: string[];
    deletionProtection?: boolean;
    tags?: Tag[];
  } = {}) => {
    const replicaIds = replicaClasses.map((_, index) => `${instanceId}-rep${index}`);
    addInstance({
      DBInstanceIdentifier: instanceId,
      DBInstanceClass: instanceClass,
      Engine: engine,
      EngineVersion: engineVersion,
      MultiAZ: multiAz,
      StorageType: 'gp3',
      AllocatedStorage: 20,
      BackupRetentionPeriod: 7,
      DeletionProtection: deletionProtection,
      ReadReplicaDBInstanceIdentifiers: replicaIds,
      TagList: [...tags]
    });
    replicaClasses.forEach((DBInstanceClass, index) =>
      addInstance({
        DBInstanceIdentifier: replicaIds[index],
        DBInstanceClass,
        Engine: engine,
        EngineVersion: engineVersion,
        StorageType: 'gp3',
        BackupRetentionPeriod: 0,
        ReadReplicaSourceDBInstanceIdentifier: instanceId,
        ReadReplicaDBInstanceIdentifiers: [],
        StatusInfos: [{ StatusType: 'read replication', Normal: true, Status: 'replicating' }],
        TagList: [...tags]
      })
    );
    return instanceId;
  };

  const rename = (from: string, to: string) => {
    const instance = instances.get(from)!;
    instances.delete(from);
    instance.DBInstanceIdentifier = to;
    instance.DBInstanceArn = instanceArn(to);
    instance.Endpoint = { ...instance.Endpoint, Address: `${to}.abc.${REGION}.rds.amazonaws.com` };
    instances.set(to, instance);
  };

  const completeSwitch = (deployment: BlueGreenDeployment) => {
    const details = deployment.SwitchoverDetails ?? [];
    const primaryName = deployment.Source!.split(':db:')[1];
    const pairs = details.map(({ SourceMember, TargetMember }) => ({
      source: SourceMember!.split(':db:')[1],
      target: TargetMember!.split(':db:')[1]
    }));
    const switched = pairs.filter(({ source }) => source === primaryName || !behaviour.replicaSwitchCancelled);
    const leftOut = pairs.filter((pair) => !switched.includes(pair));
    for (const { source } of switched) rename(source, `${source}-old1`);
    for (const { source, target } of switched) rename(target, source);
    // Each side keeps its own replication topology under whatever names its instances have now.
    const newSide = pairs.map((pair) => (switched.includes(pair) ? pair.source : pair.target));
    const oldSide = pairs.map((pair) => (switched.includes(pair) ? `${pair.source}-old1` : pair.source));
    instances.get(newSide[0])!.ReadReplicaDBInstanceIdentifiers = newSide.slice(1);
    instances.get(oldSide[0])!.ReadReplicaDBInstanceIdentifiers = oldSide.slice(1);
    for (const name of newSide.slice(1)) instances.get(name)!.ReadReplicaSourceDBInstanceIdentifier = newSide[0];
    for (const name of oldSide.slice(1)) instances.get(name)!.ReadReplicaSourceDBInstanceIdentifier = oldSide[0];
    // AWS reports the pairs under their names after the switch.
    deployment.Source = instanceArn(`${primaryName}-old1`);
    deployment.Target = instanceArn(primaryName);
    deployment.SwitchoverDetails = [
      ...switched.map(({ source }) => ({
        SourceMember: instanceArn(`${source}-old1`),
        TargetMember: instanceArn(source),
        Status: 'SWITCHOVER_COMPLETED'
      })),
      ...leftOut.map(({ source, target }) => ({
        SourceMember: instanceArn(source),
        TargetMember: instanceArn(target),
        Status: 'SWITCHOVER_FAILED'
      }))
    ];
    deployment.Status = 'SWITCHOVER_COMPLETED';
  };

  const api: ResizeRdsApi = {
    describeCluster: async (clusterId) => {
      settle();
      const cluster = clusters.get(clusterId);
      return cluster && read(cluster);
    },
    listClusterInstances: async (clusterId) => {
      settle();
      return [...instances.values()].filter(({ DBClusterIdentifier }) => DBClusterIdentifier === clusterId).map(read);
    },
    describeInstance: async (identifier) => {
      settle();
      const instance = instances.get(identifier.includes(':db:') ? identifier.split(':db:')[1] : identifier);
      return instance && read(instance);
    },
    findInstanceByResourceId: async (dbiResourceId) => {
      settle();
      const instance = [...instances.values()].find(({ DbiResourceId }) => DbiResourceId === dbiResourceId);
      return instance && read(instance);
    },
    createInstance: async (input) =>
      change('CreateDBInstance', input, () => {
        const id = input.DBInstanceIdentifier!;
        if (instances.has(id)) return;
        addInstance({
          DBInstanceIdentifier: id,
          DBClusterIdentifier: input.DBClusterIdentifier,
          DBInstanceClass: input.DBInstanceClass,
          Engine: input.Engine,
          PubliclyAccessible: input.PubliclyAccessible,
          PromotionTier: input.PromotionTier,
          DBInstanceStatus: 'creating',
          TagList: input.Tags ?? []
        });
        membersOf(input.DBClusterIdentifier!).push({
          DBInstanceIdentifier: id,
          IsClusterWriter: false,
          DBClusterParameterGroupStatus: 'in-sync',
          PromotionTier: input.PromotionTier
        });
        after(timing.createInstance, () => {
          const instance = instances.get(id);
          if (instance?.DBInstanceStatus === 'creating') instance.DBInstanceStatus = 'available';
        });
      }),
    modifyInstance: async (input) =>
      change('ModifyDBInstance', input, () => {
        const id = input.DBInstanceIdentifier!;
        const instance = instances.get(id);
        if (!instance) throw awsError('DBInstanceNotFound', `DBInstance ${id} not found.`);
        if (instance.DBInstanceStatus !== 'available') {
          throw awsError('InvalidDBInstanceState', `Database instance is not in available state.`);
        }
        if (input.DeletionProtection !== undefined) instance.DeletionProtection = input.DeletionProtection;
        if (input.DBInstanceClass && input.DBInstanceClass !== instance.DBInstanceClass) {
          const targetClass = input.DBInstanceClass;
          instance.PendingModifiedValues = { ...instance.PendingModifiedValues, DBInstanceClass: targetClass };
          // AWS shows the instance as available with the change pending for a moment before it starts.
          after(10_000, () => {
            if (instances.get(id) === instance) instance.DBInstanceStatus = 'modifying';
          });
          after(timing.modifyInstance, () => {
            if (instances.get(id) !== instance) return;
            instance.DBInstanceClass = targetClass;
            instance.PendingModifiedValues = {};
            instance.DBInstanceStatus = 'available';
          });
        }
      }),
    modifyCluster: async (input) =>
      change('ModifyDBCluster', input, () => {
        const cluster = clusters.get(input.DBClusterIdentifier!)!;
        if (input.ServerlessV2ScalingConfiguration) {
          cluster.ServerlessV2ScalingConfiguration = { ...input.ServerlessV2ScalingConfiguration };
        }
      }),
    failoverCluster: async ({ clusterId, targetInstanceId }) =>
      change('FailoverDBCluster', { clusterId, targetInstanceId }, () => {
        const cluster = clusters.get(clusterId)!;
        if (cluster.Status !== 'available') {
          throw awsError('InvalidDBClusterStateFault', `Cluster ${clusterId} is not in available state.`);
        }
        const previousWriter = writerOf(clusterId)!;
        cluster.Status = 'failing-over';
        after(timing.failover, () => {
          setWriter(clusterId, targetInstanceId);
          cluster.Status = 'available';
          const goingBack = previousWriter.endsWith('-resize');
          if (goingBack && behaviour.bouncesAfterFailBack > 0) {
            behaviour.bouncesAfterFailBack -= 1;
            after(30_000, () => setWriter(clusterId, previousWriter));
          }
        });
      }),
    deleteInstance: async (input) =>
      change('DeleteDBInstance', input, () => {
        const instance = instances.get(input.instanceId);
        if (!instance) return;
        if (instance.DeletionProtection) {
          throw awsError('InvalidParameterCombination', 'Cannot delete protected DB Instance.');
        }
        instance.DBInstanceStatus = 'deleting';
        if (input.deleteAutomatedBackups === false && (instance.BackupRetentionPeriod ?? 0) > 0) {
          retainedBackups.add(instance.DbiResourceId!);
          retainedBackupOwners.set(instance.DbiResourceId!, {
            instanceId: input.instanceId,
            tags: structuredClone(instance.TagList ?? [])
          });
        }
        after(timing.deleteInstance, () => {
          instances.delete(input.instanceId);
          const clusterId = instance.DBClusterIdentifier;
          if (clusterId) {
            const members = membersOf(clusterId);
            const index = members.findIndex(({ DBInstanceIdentifier }) => DBInstanceIdentifier === input.instanceId);
            const wasWriter = members[index]?.IsClusterWriter;
            members.splice(index, 1);
            if (wasWriter && members[0]) members[0].IsClusterWriter = true;
          }
        });
      }),
    addTags: async ({ arn, tags }) =>
      change('AddTagsToResource', { arn, tags }, () => {
        const instance = instances.get(arn.split(':db:')[1]);
        if (!instance) throw awsError('DBInstanceNotFound', `${arn} not found.`);
        instance.TagList = [
          ...(instance.TagList ?? []).filter(({ Key }) => !tags.some((tag) => tag.Key === Key)),
          ...tags
        ];
      }),
    findBlueGreenDeployments: async ({ name }) => {
      settle();
      return [...deployments.values()]
        .filter(({ BlueGreenDeploymentName }) => BlueGreenDeploymentName === name)
        .map(read);
    },
    createBlueGreenDeployment: async (input) =>
      change('CreateBlueGreenDeployment', input, () => {
        const sourceId = input.Source!.split(':db:')[1];
        const source = instances.get(sourceId)!;
        const id = `bgd-${String(deployments.size + 1).padStart(4, '0')}`;
        const deployment: BlueGreenDeployment = {
          BlueGreenDeploymentIdentifier: id,
          BlueGreenDeploymentName: input.BlueGreenDeploymentName,
          Source: input.Source,
          Status: 'PROVISIONING',
          CreateTime: new Date(nowMs),
          TagList: input.Tags ?? [],
          SwitchoverDetails: []
        };
        deployments.set(id, deployment);
        after(timing.blueGreenProvision, () => {
          if (deployment.Status !== 'PROVISIONING') return;
          const copies = [sourceId, ...(source.ReadReplicaDBInstanceIdentifiers ?? [])].map((name, index) => {
            const original = instances.get(name)!;
            const copyId = `${name}-green-x${index}`;
            addInstance({
              ...read(original),
              DBInstanceIdentifier: copyId,
              DBInstanceArn: instanceArn(copyId),
              DbiResourceId: newResourceId(),
              // Seen on real AWS: the class given at creation applies to the primary's copy only. A replica's copy
              // gets the replica's own class.
              DBInstanceClass: index === 0 ? input.TargetDBInstanceClass : original.DBInstanceClass,
              DBInstanceStatus: 'backing-up',
              Endpoint: { Address: `${copyId}.abc.${REGION}.rds.amazonaws.com`, Port: 5432 },
              ...(behaviour.newInstanceLosesProtectionAndTags
                ? {
                    DeletionProtection: false,
                    TagList: (original.TagList ?? []).filter(({ Key }) => Key?.startsWith('aws:'))
                  }
                : {})
            });
            after(timing.newInstanceBackup, () => {
              const copy = instances.get(copyId);
              if (copy?.DBInstanceStatus === 'backing-up') copy.DBInstanceStatus = 'available';
            });
            return { SourceMember: instanceArn(name), TargetMember: instanceArn(copyId), Status: 'AVAILABLE' };
          });
          deployment.Target = copies[0].TargetMember;
          deployment.SwitchoverDetails = copies;
          deployment.Status = 'AVAILABLE';
        });
        return read(deployment);
      }),
    switchoverBlueGreenDeployment: async ({ deploymentId, timeoutSeconds }) =>
      change('SwitchoverBlueGreenDeployment', { deploymentId, timeoutSeconds }, () => {
        const deployment = deployments.get(deploymentId)!;
        const members = (deployment.SwitchoverDetails ?? []).flatMap(({ SourceMember, TargetMember }) => [
          instances.get(SourceMember!.split(':db:')[1])!,
          instances.get(TargetMember!.split(':db:')[1])!
        ]);
        const notReady = members.find(({ DBInstanceStatus }) => DBInstanceStatus !== 'available');
        if (deployment.Status !== 'AVAILABLE' || notReady) {
          throw awsError(
            'InvalidBlueGreenDeploymentStateFault',
            `DB instance ${notReady?.DBInstanceIdentifier ?? deploymentId} is not in available state.`
          );
        }
        deployment.Status = 'SWITCHOVER_IN_PROGRESS';
        if (behaviour.switchTimeouts > 0) {
          behaviour.switchTimeouts -= 1;
          after(timeoutSeconds * 1000, () => {
            deployment.Status = 'AVAILABLE';
          });
          return;
        }
        after(timing.switchover, () => completeSwitch(deployment));
      }),
    deleteBlueGreenDeployment: async ({ deploymentId, deleteTarget }) =>
      change('DeleteBlueGreenDeployment', { deploymentId, deleteTarget }, () => {
        const deployment = deployments.get(deploymentId);
        if (!deployment) return;
        if (deleteTarget && deployment.Status === 'SWITCHOVER_COMPLETED') {
          throw awsError('InvalidBlueGreenDeploymentStateFault', 'DeleteTarget is not allowed after the switchover.');
        }
        const copies = deleteTarget
          ? (deployment.SwitchoverDetails ?? []).map(({ TargetMember }) => TargetMember!.split(':db:')[1])
          : [];
        deployment.Status = 'DELETING';
        for (const copy of copies) {
          const instance = instances.get(copy);
          if (instance) instance.DBInstanceStatus = 'deleting';
        }
        after(timing.blueGreenDelete, () => {
          deployments.delete(deploymentId);
          for (const copy of copies) instances.delete(copy);
        });
      }),
    listOrderableOptions: async ({ instanceClass }) => {
      settle();
      if (behaviour.orderableClasses && !behaviour.orderableClasses.includes(instanceClass)) return [];
      return [{ DBInstanceClass: instanceClass, StorageType: 'gp3', MultiAZCapable: true }];
    },
    findProxiesTargeting: async ({ instanceId, clusterId }) => {
      settle();
      if (behaviour.proxyListingDenied)
        throw awsError('AccessDeniedException', 'not authorized to rds:DescribeDBProxies');
      return behaviour.proxies
        .filter(({ targets }) => targets.includes(instanceId ?? '') || targets.includes(clusterId ?? ''))
        .map(({ name }) => name);
    },
    deleteRetainedBackups: async (dbiResourceId) =>
      change('DeleteDBInstanceAutomatedBackup', { dbiResourceId }, () => {
        // Seen on real AWS: the backups keep the option group in use for minutes after the delete was accepted.
        if (!behaviour.retainedBackupsNeverGo) {
          after(timing.retainedBackupDelete, () => retainedBackups.delete(dbiResourceId));
        }
      }),
    hasRetainedBackups: async (dbiResourceId) => {
      settle();
      return retainedBackups.has(dbiResourceId);
    },
    findInstancesTagged: async (tags) => {
      settle();
      return [...instances.values()].filter(({ TagList }) => taggedWith(TagList, tags)).map((item) => read(item));
    },
    findRetainedBackupsTagged: async (tags) => {
      settle();
      return [...retainedBackups].flatMap((dbiResourceId) => {
        const owner = retainedBackupOwners.get(dbiResourceId);
        return owner && taggedWith(owner.tags, tags) ? [{ instanceId: owner.instanceId, dbiResourceId }] : [];
      });
    }
  };

  const io: ResizeIo = {
    rds: api,
    record: {
      read: async () => record && read(record),
      write: async (next) => {
        record = read(next);
        recordWrites.push(read(next));
      }
    },
    now: () => nowMs,
    sleep: async (ms) => {
      nowMs += ms;
      settle();
    },
    replicaLagSeconds: async () => behaviour.lagSeconds,
    logGroups: {
      list: async (prefix) => [...logGroups].filter((name) => name.startsWith(prefix)).toSorted(),
      delete: async (logGroupName) => {
        if (behaviour.logGroupDeleteDenied) {
          throw Object.assign(new Error('not authorized to perform: logs:DeleteLogGroup'), {
            name: 'AccessDeniedException'
          });
        }
        logGroups.delete(logGroupName);
        calls.push({ name: 'DeleteLogGroup', input: { logGroupName }, at: nowMs });
      }
    },
    confirmLock: async () => {
      if (behaviour.leaseLost) throw new Error('Another operation took over this stack.');
    }
  };

  return {
    io,
    api,
    behaviour,
    calls,
    recordWrites,
    instances,
    clusters,
    deployments,
    retainedBackups,
    logGroups,
    seedAuroraCluster,
    seedRdsInstance,
    writerOf,
    onEveryCall: (observe: () => void) => observers.push(observe),
    record: () => record,
    setRecord: (next: DatabaseResizeRecord | undefined) => {
      record = next;
    },
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
      settle();
    },
    changeCount: () => changes,
    callNames: () => calls.map(({ name }) => name)
  };
};
