/**
 * What `sleep` stops and what it leaves running. One description for the deploy that writes the sleep settings
 * (`apps/cli` stage-power feature), the workflow that checks each database again before it stops it
 * (`helper-lambdas/stagePower`), and `stacktape cost`, which prices a sleep before it exists.
 */

/** For an Aurora Serverless v2 database with minimum capacity 0, which Stacktape does not stop. */
export const PAUSING_DATABASE_REASON =
  'It pauses by itself after 5 minutes without connections. Its storage and backups keep billing.';
export const READ_REPLICAS_REASON = 'AWS cannot stop a database that has read replicas. It keeps running.';
export const NAT_KEPT_AWAKE_REASON = 'Something is kept awake and may need the internet, so it keeps running.';

export type SleepPlanInput = {
  /** Every resource of the config, with its `connectTo` names (an empty list without any). */
  connectTo: Record<string, readonly string[]>;
  /** `sleep.keepAwake`. Every name must be a resource; the deploy refuses an unknown one before it plans. */
  keepAwake: readonly string[];
  /** Container workloads by their owner resource. `unstoppable`: why sleep cannot stop it, if it cannot. */
  services: Array<{ resourceName: string; unstoppable?: string | undefined }>;
  databases: Array<{
    resourceName: string;
    aurora: boolean;
    /** Aurora Serverless v2 with a minimum capacity of 0. */
    pausing: boolean;
    /** The database has read replicas, in the config or in AWS. */
    readReplicas: boolean;
  }>;
  bastions: string[];
  /** The stack's own NAT: instances sleep can stop, gateways it cannot, or none. */
  nat: 'instances' | 'gateways' | 'none';
};

export type SleepPlan = {
  services: string[];
  databases: Array<{ resourceName: string; kind: 'instance' | 'cluster' }>;
  bastions: string[];
  /** The NAT instances stop only when nothing is kept awake. */
  natInstancesStop: boolean;
  /** What keeps running, in this order: services, databases, bastions, NAT. */
  stillBilling: Array<{ resourceName: string; reason: string }>;
};

/** Services a sleep cannot stop, as the config says: on EC2 instances, or with gradual deployments. */
export const unstoppableServiceReason = ({ onEc2, gradual }: { onEc2: boolean; gradual: boolean }) =>
  onEc2
    ? 'It runs on EC2 instances (`instanceTypes`). Sleep stops only containers on Fargate.'
    : gradual
      ? 'It uses gradual deployments (`deployment`). Sleep does not stop such a service yet.'
      : undefined;

/**
 * `keepAwake`, the services a sleep cannot stop, and everything those resources connect to, directly or through
 * another resource. A service that keeps running needs its database.
 */
const keptAwake = (input: SleepPlanInput) => {
  const reason = new Map<string, string>();
  const visit = (name: string, why: string) => {
    if (reason.has(name)) return;
    reason.set(name, why);
    for (const target of input.connectTo[name] ?? []) {
      if (Object.hasOwn(input.connectTo, target)) {
        visit(target, `\`${name}\`, which is kept awake, connects to it, so it keeps running.`);
      }
    }
  };
  for (const name of input.keepAwake) visit(name, 'It is listed in `keepAwake`, so it keeps running.');
  for (const { resourceName, unstoppable } of input.services) if (unstoppable) visit(resourceName, unstoppable);
  return reason;
};

export const planSleep = (input: SleepPlanInput): SleepPlan => {
  const kept = keptAwake(input);
  const plan: SleepPlan = { services: [], databases: [], bastions: [], natInstancesStop: false, stillBilling: [] };
  const billing = (resourceName: string, reason: string) => plan.stillBilling.push({ resourceName, reason });

  for (const { resourceName } of input.services) {
    const why = kept.get(resourceName);
    if (why) billing(resourceName, why);
    else plan.services.push(resourceName);
  }
  for (const database of input.databases) {
    const why = kept.get(database.resourceName);
    if (why) billing(database.resourceName, why);
    else if (database.pausing) billing(database.resourceName, PAUSING_DATABASE_REASON);
    else if (database.readReplicas) billing(database.resourceName, READ_REPLICAS_REASON);
    else plan.databases.push({ resourceName: database.resourceName, kind: database.aurora ? 'cluster' : 'instance' });
  }
  for (const name of input.bastions) {
    const why = kept.get(name);
    if (why) billing(name, why);
    else plan.bastions.push(name);
  }
  if (input.nat === 'instances') {
    if (kept.size) billing('NAT instance', NAT_KEPT_AWAKE_REASON);
    else plan.natInstancesStop = true;
  } else if (input.nat === 'gateways') {
    billing('NAT gateway', 'AWS bills a NAT gateway by the hour, used or not. It cannot be stopped.');
  }
  return plan;
};

/**
 * Why AWS cannot stop this Aurora cluster, from `DescribeDBClusters`. The workflow checks it before each stop; a
 * scan reads the same fields, so a replica in another stack keeps the database awake in both.
 */
export const clusterCannotStop = (cluster: {
  ReplicationSourceIdentifier?: string;
  ReadReplicaIdentifiers?: string[];
  EngineMode?: string;
}) =>
  cluster.ReplicationSourceIdentifier
    ? 'it replicates from another database'
    : cluster.ReadReplicaIdentifiers?.length
      ? 'another database replicates from it'
      : cluster.EngineMode && cluster.EngineMode !== 'provisioned'
        ? `AWS cannot stop a cluster in ${cluster.EngineMode} mode`
        : undefined;

/** Why AWS cannot stop this RDS instance, from `DescribeDBInstances`. */
export const instanceCannotStop = (instance: {
  ReadReplicaSourceDBInstanceIdentifier?: string;
  ReadReplicaDBInstanceIdentifiers?: string[];
  ReadReplicaDBClusterIdentifiers?: string[];
  DBClusterIdentifier?: string;
  MultiAZ?: boolean;
  Engine?: string;
}) =>
  instance.ReadReplicaSourceDBInstanceIdentifier
    ? 'it is a read replica'
    : instance.ReadReplicaDBInstanceIdentifiers?.length || instance.ReadReplicaDBClusterIdentifiers?.length
      ? 'it has read replicas'
      : instance.DBClusterIdentifier
        ? 'it belongs to a database cluster'
        : instance.MultiAZ && instance.Engine?.startsWith('sqlserver')
          ? 'AWS cannot stop SQL Server with a standby in a second zone'
          : undefined;

/** What the workflow says about a database AWS cannot stop. */
export const cannotStopReason = (cannotStop: string) =>
  `AWS cannot stop this database: ${cannotStop}. It keeps running.`;
