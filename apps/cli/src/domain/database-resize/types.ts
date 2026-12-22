/**
 * Database resize with a pause of seconds.
 *
 * This folder is a step library over the RDS API. The CLI runs it during a deploy and from `stacktape database resize`.
 * It imports nothing from the rest of the CLI: only the AWS SDK, Node built-ins and its own files.
 *
 * Every step reads the real state first and decides from it, so a run that was killed after any API call continues
 * from what AWS shows. The state record only adds what AWS cannot show: which instance was the writer at the start,
 * when a step was requested, and which previous instance waits to be deleted.
 */
import type {
  BlueGreenDeployment,
  CreateBlueGreenDeploymentCommandInput,
  CreateDBInstanceCommandInput,
  DBCluster,
  DBInstance,
  ModifyDBClusterCommandInput,
  ModifyDBInstanceCommandInput,
  OrderableDBInstanceOption,
  Tag
} from '@aws-sdk/client-rds';

/** A decision to stop: what is in the way and what the person can do. */
export const stop = (
  code: string,
  reason: string,
  whatToDo: string[] = []
): { type: 'blocked' } & Omit<Blocked, 'status'> => ({
  type: 'blocked',
  code,
  reason,
  whatToDo
});

/** A decision to wait for AWS to finish a step. */
export const wait = (step: StepName, message: string): { type: 'wait'; step: StepName; message: string } => ({
  type: 'wait',
  step,
  message
});

/** The RDS calls the steps make. `rds-api.ts` implements it over an `RDSClient`; the tests implement it in memory. */
export type ResizeRdsApi = {
  describeCluster: (clusterId: string) => Promise<DBCluster | undefined>;
  listClusterInstances: (clusterId: string) => Promise<DBInstance[]>;
  /** By identifier or ARN. */
  describeInstance: (identifier: string) => Promise<DBInstance | undefined>;
  /** By `DbiResourceId`, which an instance keeps when AWS renames it. */
  findInstanceByResourceId: (dbiResourceId: string) => Promise<DBInstance | undefined>;
  createInstance: (input: CreateDBInstanceCommandInput) => Promise<void>;
  modifyInstance: (input: ModifyDBInstanceCommandInput) => Promise<void>;
  modifyCluster: (input: ModifyDBClusterCommandInput) => Promise<void>;
  failoverCluster: (input: { clusterId: string; targetInstanceId: string }) => Promise<void>;
  deleteInstance: (input: {
    instanceId: string;
    /** Left out for an Aurora cluster member, which has no snapshot of its own. */
    skipFinalSnapshot?: boolean;
    deleteAutomatedBackups?: boolean;
  }) => Promise<void>;
  addTags: (input: { arn: string; tags: Tag[] }) => Promise<void>;
  findBlueGreenDeployments: (input: { name: string }) => Promise<BlueGreenDeployment[]>;
  createBlueGreenDeployment: (input: CreateBlueGreenDeploymentCommandInput) => Promise<BlueGreenDeployment>;
  switchoverBlueGreenDeployment: (input: { deploymentId: string; timeoutSeconds: number }) => Promise<void>;
  deleteBlueGreenDeployment: (input: { deploymentId: string; deleteTarget: boolean }) => Promise<void>;
  listOrderableOptions: (input: {
    engine: string;
    engineVersion: string;
    instanceClass: string;
    licenseModel?: string;
  }) => Promise<OrderableDBInstanceOption[]>;
  /** Names of the RDS proxies that have this instance or cluster as a target. */
  findProxiesTargeting: (input: { instanceId?: string; clusterId?: string }) => Promise<string[]>;
  /** Deletes the automated backups AWS retained of a deleted instance. Nothing happens when there are none. */
  deleteRetainedBackups: (dbiResourceId: string) => Promise<void>;
  /**
   * Whether AWS still has automated backups or automated snapshots of a deleted instance. Deleting them takes AWS
   * minutes, and until they are gone they keep the database's option group in use.
   */
  hasRetainedBackups: (dbiResourceId: string) => Promise<boolean>;
  /** Every instance that has all these tags. For finding what a resize left when its record is gone. */
  findInstancesTagged: (tags: Tag[]) => Promise<DBInstance[]>;
  /** Automated backups AWS retained of deleted instances that had all these tags. */
  findRetainedBackupsTagged: (tags: Tag[]) => Promise<{ instanceId: string; dbiResourceId: string }[]>;
};

/** What the caller wants an Aurora cluster to end at. Instances of the cluster that are not listed are left alone. */
export type AuroraResizePlan = {
  kind: 'aurora';
  /** The Stacktape resource name: the key of this database in the state record and in messages. */
  resourceName: string;
  clusterId: string;
  instances: { instanceId: string; targetClass: string }[];
  /** Required when a target class is `db.serverless` and the cluster has no scaling configuration yet. */
  serverlessV2Scaling?: { minCapacity: number; maxCapacity: number };
};

/** What the caller wants an RDS instance and its read replicas to end at. */
export type RdsResizePlan = {
  kind: 'rds';
  resourceName: string;
  instanceId: string;
  targetClass: string;
  /** Read replicas that change size together with the primary. Replicas that are not listed keep their class. */
  replicas: { instanceId: string; targetClass: string }[];
};

export type ResizePlan = AuroraResizePlan | RdsResizePlan;

export type StepName =
  | 'check'
  | 'set-scaling'
  | 'create-temporary'
  | 'fail-over'
  | 'modify-original'
  | 'fail-back'
  | 'delete-temporary'
  | 'create-blue-green'
  | 'modify-new-instance'
  | 'switch-over'
  | 'restore-deletion-protection'
  | 'copy-tags'
  | 'keep-previous'
  | 'delete-blue-green'
  | 'cancel-blue-green'
  | 'delete-previous';

/** A previous instance that stays after a Blue/Green switch until its watch window ends. */
export type KeptInstance = {
  /** The name AWS gave it at the switch (`<name>-old1`). Identity is always checked by `dbiResourceId`. */
  instanceId: string;
  dbiResourceId: string;
  arn: string;
  role: 'primary' | 'replica';
  instanceClass: string;
};

export type DatabaseResizeEntry = {
  kind: 'aurora' | 'rds';
  /**
   * `in-progress`: steps remain, and nothing but this library may change the database.
   * `watching`: the resize is finished; a previous RDS instance is kept until `kept.deleteAfter`.
   */
  phase: 'in-progress' | 'watching';
  startedAt: string;
  updatedAt: string;
  /** The classes asked for, by instance identifier. */
  targets: Record<string, string>;
  /** The classes found when the resize started. Running the resize with these as targets undoes it. */
  classesBefore: Record<string, string>;
  /** The step requested last and when, so a resumed run waits for it to show instead of asking AWS twice. */
  lastRequest?: { step: StepName; target?: string; at: string };

  // Aurora
  clusterId?: string;
  /** The writer when the resize started; the fail-back returns to it. */
  originalWriterId?: string;
  temporaryInstanceId?: string;
  /** Since when the original has been the writer again without interruption. */
  writerBackSince?: string;
  /** How many times the fail-back was requested. A cluster that keeps returning to the temporary instance stops. */
  failBackRequests?: number;

  // RDS
  instanceId?: string;
  blueGreenDeploymentId?: string;
  /**
   * Written before the switch is requested: which new instance takes which name. After the switch the new instance
   * has the name and AWS renames the previous one, so both are told apart by `DbiResourceId`, which never changes.
   */
  members?: SwitchMember[];
  /** How many times the switch was requested. AWS undoes a switch that does not finish within its time limit. */
  switchRequests?: number;
  switchedAt?: string;
  kept?: { instances: KeptInstance[]; deleteAfter: string };
};

export type SwitchMember = {
  role: 'primary' | 'replica';
  /** The name the applications use, before and after the switch. */
  instanceId: string;
  previousDbiResourceId: string;
  newDbiResourceId: string;
};

/**
 * One object per stack, in the stack's deployment bucket at `DATABASE_RESIZE_RECORD_S3_KEY`. It is written while the
 * caller holds the stack's operation lock.
 */
export type DatabaseResizeRecord = {
  version: 1;
  /** By Stacktape resource name. */
  databases: Record<string, DatabaseResizeEntry>;
  /**
   * Automated backups that were kept when a previous instance was deleted. AWS removes them when their retention ends.
   * Until then they use the database's option group, so a stack delete has to remove them first.
   */
  retainedBackups?: RetainedBackup[];
};

export type RetainedBackup = {
  resourceName: string;
  /** The name the deleted instance had last. */
  instanceId: string;
  dbiResourceId: string;
  deletedAt: string;
  /** The instance's backup retention when it was deleted: AWS keeps the backups that many days. */
  retentionDays?: number;
};

export const DATABASE_RESIZE_RECORD_S3_KEY = 'database-resize-state.json';

export type ResizeIo = {
  rds: ResizeRdsApi;
  record: {
    read: () => Promise<DatabaseResizeRecord | undefined>;
    write: (record: DatabaseResizeRecord) => Promise<void>;
  };
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /**
   * Seconds a replica is behind its source, from CloudWatch `ReplicaLag`. Undefined when there is no recent value. A
   * caller without CloudWatch access leaves it out; AWS's own checks at the switch still apply.
   */
  replicaLagSeconds?: (instanceId: string) => Promise<number | undefined>;
  /**
   * Throws when the caller may no longer change the stack's databases: it lost the stack's operation lock, or (after a
   * stack delete) CloudFormation has not deleted the databases yet. Called before the record is written and again right
   * before each call that changes or deletes something. A process that lost its lease before that check changes
   * nothing; one that is paused between the check and the request it sends can still send that one request, which the
   * next run sees in AWS.
   */
  confirmLock: () => Promise<void>;
  /** How long a previous RDS instance is kept after the switch. */
  watchWindowMs?: number;
  /**
   * CloudWatch log groups, for the ones RDS created for the instances a resize removed. A caller without CloudWatch Logs
   * access leaves it out, and those log groups stay.
   */
  logGroups?: {
    /** Names of the log groups whose name starts with `prefix`. */
    list: (prefix: string) => Promise<string[]>;
    /** Deletes one. Nothing happens when it is gone already. */
    delete: (name: string) => Promise<void>;
  };
};

export const DEFAULT_WATCH_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Why the steps stopped. Nothing is changed after a block until the cause is gone. */
export type Blocked = {
  status: 'blocked';
  code: string;
  /** One or two plain sentences: what is in the way. */
  reason: string;
  /** What the person can do, each a full sentence. */
  whatToDo: string[];
};

export type StepResult =
  | { status: 'done'; message: string }
  /** An API call was made. Call again. */
  | { status: 'acted'; step: StepName; message: string }
  /** AWS is working. Call again after `retryInSeconds`. */
  | { status: 'waiting'; step: StepName; message: string; retryInSeconds: number }
  | Blocked;

/** Tag on every instance and Blue/Green deployment this library creates or retires. Nothing without it is deleted. */
export const RESIZE_TAG_KEY = 'stp:database-resize';
export const RESIZE_TAG_TEMPORARY = 'temporary-instance';
export const RESIZE_TAG_PREVIOUS = 'previous-instance';
export const RESIZE_TAG_BLUE_GREEN = 'blue-green';

export const hasResizeTag = (tags: Tag[] | undefined, value: string) =>
  !!tags?.some(({ Key, Value }) => Key === RESIZE_TAG_KEY && Value === value);
