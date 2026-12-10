import type { DBCluster, DBInstance, Tag } from '@aws-sdk/client-rds';
import { createHash } from 'node:crypto';
import type { Blocked, DatabaseResizeEntry, DatabaseResizeRecord, ResizeIo, StepName } from './types';

/** States in which an instance works and takes changes. */
const AVAILABLE = 'available';

/** States an instance does not leave by itself. Everything else that is not `available` is AWS still working. */
const STUCK_INSTANCE_STATUSES = new Set([
  'failed',
  'inaccessible-encryption-credentials',
  'inaccessible-encryption-credentials-recoverable',
  'incompatible-network',
  'incompatible-option-group',
  'incompatible-parameters',
  'incompatible-restore',
  'insufficient-capacity',
  'restore-error',
  'storage-full',
  'stopped',
  'stopping'
]);

export type InstanceHealth = 'available' | 'busy' | 'stuck' | 'deleting';

export const instanceHealth = ({ DBInstanceStatus }: DBInstance): InstanceHealth => {
  if (DBInstanceStatus === AVAILABLE) return 'available';
  if (DBInstanceStatus === 'deleting' || DBInstanceStatus === 'delete-precheck') return 'deleting';
  return STUCK_INSTANCE_STATUSES.has(DBInstanceStatus ?? '') ? 'stuck' : 'busy';
};

const isSet = (value: unknown): boolean => {
  if (value === undefined || value === null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.values(value).some(isSet);
  return true;
};

/**
 * AWS lists a change of the exported log types here while it applies it, which it does at once and by itself: a new
 * copy of an instance shows it for its first minutes. It never waits for a maintenance window.
 */
const APPLIED_BY_AWS_AT_ONCE = ['PendingCloudwatchLogsExports'];

/**
 * Changes that wait on the instance for its maintenance window. A change with `ApplyImmediately` applies all of them
 * too, so the steps stop when there is one they did not ask for.
 */
export const pendingModificationNames = (instance: DBInstance, { ignore = [] }: { ignore?: string[] } = {}) =>
  Object.entries(instance.PendingModifiedValues ?? {})
    .filter(([name, value]) => !ignore.includes(name) && !APPLIED_BY_AWS_AT_ONCE.includes(name) && isSet(value))
    .map(([name]) => name)
    .toSorted();

export const clusterPendingModificationNames = (cluster: DBCluster) =>
  Object.entries(cluster.PendingModifiedValues ?? {})
    .filter(([, value]) => isSet(value))
    .map(([name]) => name)
    .toSorted();

const shortened = (name: string, suffix: string, maxLength: number) => {
  if (name.length + suffix.length <= maxLength) return `${name}${suffix}`;
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);
  const head = name.slice(0, maxLength - suffix.length - hash.length - 1).replace(/-+$/, '');
  return `${head}-${hash}${suffix}`;
};

/** The extra instance an Aurora resize adds and removes again. At most 63 characters, like every instance name. */
export const temporaryInstanceId = (clusterId: string) => shortened(clusterId, '-resize', 63);

/** The name of the Blue/Green deployment of one RDS instance. At most 60 characters. */
export const blueGreenDeploymentName = (instanceId: string) => shortened(`stp-resize-${instanceId}`, '', 60);

/** Tags a person or CloudFormation put on the instance. `aws:` tags are set by AWS and cannot be written. */
export const copyableTags = (tags: Tag[] | undefined, { except = [] }: { except?: string[] } = {}): Tag[] =>
  (tags ?? []).filter(({ Key }) => !!Key && !Key.startsWith('aws:') && !except.includes(Key));

export const blocked = (code: string, reason: string, whatToDo: string[] = []): Blocked => ({
  status: 'blocked',
  code,
  reason,
  whatToDo
});

const emptyRecord = (): DatabaseResizeRecord => ({ version: 1, databases: {} });

export const parseDatabaseResizeRecord = (body: string | undefined): DatabaseResizeRecord => {
  if (!body) return emptyRecord();
  const parsed = JSON.parse(body) as Partial<DatabaseResizeRecord>;
  if (parsed.version !== 1 || typeof parsed.databases !== 'object' || parsed.databases === null) {
    // A newer format. Reading it as empty could start a second resize over one in progress.
    throw new Error(
      `The database resize record has a format this version does not know (version ${String(parsed.version)}).`
    );
  }
  return {
    version: 1,
    databases: parsed.databases,
    ...(Array.isArray(parsed.retainedBackups) ? { retainedBackups: parsed.retainedBackups } : {})
  };
};

export const readEntry = async (io: ResizeIo, resourceName: string): Promise<DatabaseResizeEntry | undefined> =>
  (await io.record.read())?.databases[resourceName];

/**
 * Reads the record again before writing, so entries of the stack's other databases are kept. A process that lost the
 * stack's lock writes nothing: another run owns the record now.
 */
export const writeEntry = async (io: ResizeIo, resourceName: string, entry: DatabaseResizeEntry | undefined) => {
  await io.confirmLock();
  const record = (await io.record.read()) ?? emptyRecord();
  const databases = { ...record.databases };
  if (entry) databases[resourceName] = { ...entry, updatedAt: new Date(io.now()).toISOString() };
  else delete databases[resourceName];
  await io.record.write({ ...record, version: 1, databases });
};

/** AWS keeps automated backups for at most 35 days; an older note describes nothing that still exists. */
const RETAINED_BACKUP_NOTE_MS = 36 * 24 * 60 * 60 * 1000;

export const noteRetainedBackup = async (
  io: ResizeIo,
  backup: { resourceName: string; instanceId: string; dbiResourceId: string; retentionDays?: number }
) => {
  await io.confirmLock();
  const record = (await io.record.read()) ?? emptyRecord();
  const now = io.now();
  const kept = (record.retainedBackups ?? []).filter(
    ({ dbiResourceId, deletedAt }) =>
      dbiResourceId !== backup.dbiResourceId && now - Date.parse(deletedAt) < RETAINED_BACKUP_NOTE_MS
  );
  await io.record.write({
    ...record,
    retainedBackups: [...kept, { ...backup, deletedAt: new Date(now).toISOString() }]
  });
};

/** Whether this step was requested for this target less than `withinMs` ago. */
export const requestedRecently = (
  entry: DatabaseResizeEntry | undefined,
  { step, target, now, withinMs }: { step: StepName; target?: string; now: number; withinMs: number }
) => {
  const last = entry?.lastRequest;
  if (!last || last.step !== step || (target !== undefined && last.target !== target)) return false;
  return now - Date.parse(last.at) < withinMs;
};

export const isoTime = (ms: number) => new Date(ms).toISOString();
