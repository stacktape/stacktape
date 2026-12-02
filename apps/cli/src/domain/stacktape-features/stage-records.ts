import {
  STAGE_PROTOCOL_USER_AGENT,
  STAGE_STATE_BACKUP_S3_KEY,
  STAGE_STATE_S3_KEY,
  stageSettingsS3Key
} from '@helper-lambdas/stage-runtime/contracts';
import type { RecordStore } from '@helper-lambdas/stage-runtime/record-store';
import { type StageSettingsRecord, parseStageSettings } from '@helper-lambdas/stage-runtime/stage-settings';
import { emptyStageState, updateStageState } from '@helper-lambdas/stage-runtime/stage-state';
import { STACK_LOCK_S3_KEY } from '@domain-services/stack-operation-lock/lock';
import { getAwsPartition } from '@domain-services/config-manager/utils/lambdas';
import { awsSdkManager } from '@utils/aws-sdk-manager';

/**
 * The stage's records in the deployment bucket, as the CLI reads and writes them. Code that runs in the stack uses the
 * stores in `helper-lambdas/stage-runtime` instead, which never create an object.
 */

const recordStore = (bucketName: string, s3Key: string): RecordStore => ({
  create: async (body) => {
    const etag = await awsSdkManager.s3.putObjectConditionally({
      bucketName,
      s3Key,
      body,
      condition: { ifNoneMatch: '*' }
    });
    return etag === undefined ? 'conflict' : { etag };
  },
  read: () => awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key }),
  replace: async (body, currentEtag) => {
    const etag = await awsSdkManager.s3.putObjectConditionally({
      bucketName,
      s3Key,
      body,
      condition: { ifMatch: currentEtag }
    });
    return etag === undefined ? 'conflict' : { etag };
  }
});

/**
 * Left by a delete right before it removes the state record and its copy, and gone with the bucket. A delete that
 * stops after that, with the stack still there, would otherwise leave a stack that has a feature and no record of it,
 * which every later command refuses to touch. With the marker, the next command knows why the records are gone: the
 * delete had brought everything back, and nothing acts without a record.
 */
export const STAGE_DELETE_RECONCILED_S3_KEY = 'stacktape-feature-delete-reconciled.json';

export const stageStateStore = (bucketName: string) => recordStore(bucketName, STAGE_STATE_S3_KEY);
/** The copy that every write of the state record is followed by. The reconcile restores the record from it. */
export const stageStateBackupStore = (bucketName: string) => recordStore(bucketName, STAGE_STATE_BACKUP_S3_KEY);

/**
 * Before the update of a stack with a feature: the objects the functions in the stack need and cannot create
 * themselves, and the release that is in effect from now on.
 *
 * - The state record and its copy are created only for a stack that had no feature until now (`firstFeature`). For a
 *   stack that has one, the reconcile has already found the record, or stopped the command because it is lost: a missing
 *   record is never quietly replaced by an empty one, which would forget what the stage needs to be brought back.
 * - The lock normally exists, because the command holds it. A `dev` session and the first deploy of a new bucket are
 *   covered here: code in the stack can only replace the lock object.
 * - `settingsRevision` in the state record names the release in effect. It is set here, under the lease, before
 *   CloudFormation gets the template: from now on, code of the previous release changes nothing.
 */
export const prepareStageRecords = async ({
  bucketName,
  settingsRevision,
  firstFeature
}: {
  bucketName: string;
  settingsRevision: string;
  firstFeature: boolean;
}) => {
  const state = stageStateStore(bucketName);
  const backup = stageStateBackupStore(bucketName);
  if (firstFeature) {
    const empty = JSON.stringify({ ...emptyStageState(), settingsRevision });
    await state.create(empty);
    await backup.create(empty);
    // A marker of an earlier life of this bucket says nothing about the record that starts now.
    await forgetStageDeleteMarker({ bucketName });
  }
  await recordStore(bucketName, STACK_LOCK_S3_KEY).create(JSON.stringify({ released: true, releasedAtMs: Date.now() }));
  await activateStageSettings({ bucketName, settingsRevision });
};

/** Names the release in effect in the state record. The caller holds the stack's lease. */
export const activateStageSettings = async ({
  bucketName,
  settingsRevision
}: {
  bucketName: string;
  settingsRevision: string | undefined;
}) => {
  await updateStageState({
    store: stageStateStore(bucketName),
    backupStore: stageStateBackupStore(bucketName),
    update: (record) => {
      if (record.settingsRevision === settingsRevision) return undefined;
      const { settingsRevision: _previous, ...rest } = record;
      return { ...rest, ...(settingsRevision ? { settingsRevision } : {}) };
    }
  });
};

/**
 * After an operation: the state record keeps only the features of the release in effect. A feature a deploy removes
 * keeps its state until that deploy succeeded, so a deploy that fails and rolls back finds it as it was (an
 * `autoResize` watch after a move, an approval). When the settings of the release cannot be read, the state stays as
 * it is: the next operation's settle tries again, and a feature without settings acts on nothing.
 */
export const keepStateOfReleaseInEffect = async ({
  bucketName,
  settingsRevision
}: {
  bucketName: string;
  settingsRevision: string | undefined;
}) => {
  const settings = settingsRevision
    ? await readStageSettingsRecord({ bucketName, revision: settingsRevision })
    : undefined;
  if (settingsRevision && !settings) return;
  const inEffect = Object.keys(settings?.features ?? {});
  await updateStageState({
    store: stageStateStore(bucketName),
    backupStore: stageStateBackupStore(bucketName),
    update: (record) => {
      const removed = Object.keys(record.features ?? {}).filter((feature) => !inEffect.includes(feature));
      if (!removed.length) return undefined;
      const kept = <Value>(entries: Record<string, Value> | undefined) =>
        Object.fromEntries(Object.entries(entries ?? {}).filter(([feature]) => !removed.includes(feature)));
      return { ...record, features: kept(record.features), alerts: kept(record.alerts) };
    }
  });
};

/**
 * Writes the settings record of a revision. The record of a revision never changes, so one that is already there is
 * left alone when it is intact. One whose content no longer matches its revision was changed by someone: the deploy
 * puts the right content back. The records of earlier revisions stay: a rollback goes back to the template that names
 * one of them.
 */
export const writeStageSettings = async ({
  bucketName,
  settings
}: {
  bucketName: string;
  settings: StageSettingsRecord;
}): Promise<'written' | 'present' | 'repaired'> => {
  const store = recordStore(bucketName, stageSettingsS3Key(settings.revision));
  const body = JSON.stringify(settings);
  if ((await store.create(body)) !== 'conflict') return 'written';
  const existing = await store.read();
  try {
    if (existing) parseStageSettings(existing.body, settings.revision);
    if (existing) return 'present';
  } catch {
    // Falls through to the repair.
  }
  await awsSdkManager.s3.putObject({
    bucketName,
    s3Key: stageSettingsS3Key(settings.revision),
    body,
    contentType: 'application/json'
  });
  return 'repaired';
};

/** The settings record of a revision, or `undefined` when it does not exist or cannot be read by this version. */
export const readStageSettingsRecord = async ({
  bucketName,
  revision
}: {
  bucketName: string;
  revision: string;
}): Promise<StageSettingsRecord | undefined> => {
  const stored = await awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key: stageSettingsS3Key(revision) });
  if (!stored) return undefined;
  try {
    return parseStageSettings(stored.body, revision);
  } catch {
    return undefined;
  }
};

/**
 * The statement in the deployment bucket's policy that stops a Stacktape version from before these features.
 *
 * Such a version would deploy, roll back or delete the stack without bringing back what a feature changed: a stage
 * that sleeps would get a CloudFormation update with its database stopped, and the functions that could wake it would
 * be removed. It cannot be taught to check first, but it must write the stack's lock before it does anything, and this
 * statement refuses that write. Every version that knows the features marks its S3 requests
 * (`STAGE_PROTOCOL_USER_AGENT`) and is let through.
 *
 * This is a guard against old software, not against people: a user agent can be set by anyone.
 */
export const STAGE_WRITE_GATE_SID = 'StacktapeStageFeaturesNeedANewerStacktape';

const stageWriteGateStatement = ({ bucketName, region }: { bucketName: string; region: string }) => ({
  Sid: STAGE_WRITE_GATE_SID,
  Effect: 'Deny',
  Principal: '*',
  Action: ['s3:PutObject', 's3:DeleteObject', 's3:DeleteObjectVersion'],
  Resource: [STACK_LOCK_S3_KEY, STAGE_STATE_S3_KEY, STAGE_STATE_BACKUP_S3_KEY].map(
    (key) => `arn:${getAwsPartition(region)}:s3:::${bucketName}/${key}`
  ),
  Condition: { StringNotLike: { 'aws:UserAgent': `*${STAGE_PROTOCOL_USER_AGENT}*` } }
});

/** Adds the statement to the bucket's policy, keeping every other statement. Returns whether it changed anything. */
export const ensureStageWriteGate = async ({ bucketName, region }: { bucketName: string; region: string }) => {
  const policy = (await awsSdkManager.s3.getBucketPolicy({ bucketName })) ?? { Version: '2012-10-17' };
  const statement = stageWriteGateStatement({ bucketName, region });
  const others = (policy.Statement ?? []).filter(({ Sid }) => Sid !== STAGE_WRITE_GATE_SID);
  const current = (policy.Statement ?? []).find(({ Sid }) => Sid === STAGE_WRITE_GATE_SID);
  if (current && JSON.stringify(current) === JSON.stringify(statement)) return false;
  await awsSdkManager.s3.putBucketPolicy({ bucketName, policy: { ...policy, Statement: [...others, statement] } });
  return true;
};

/** Removes the statement, for a stack that no longer has a feature or is being deleted. */
export const removeStageWriteGate = async ({ bucketName }: { bucketName: string }) => {
  const policy = await awsSdkManager.s3.getBucketPolicy({ bucketName });
  if (!policy?.Statement?.some(({ Sid }) => Sid === STAGE_WRITE_GATE_SID)) return false;
  await awsSdkManager.s3.putBucketPolicy({
    bucketName,
    policy: { ...policy, Statement: policy.Statement.filter(({ Sid }) => Sid !== STAGE_WRITE_GATE_SID) }
  });
  return true;
};

/**
 * Before a stack delete empties the bucket: removes the state record and its copy, so nothing in the stack can write
 * them again. A plain delete, without a version: in a bucket that keeps versions it leaves a delete marker, and a
 * conditional write then fails. Listing the versions afterwards finds every version there will ever be. Removing the
 * versions first would let a function write a new one between the listing and the delete.
 */
export const removeStageRecordsBeforeDelete = async ({ bucketName }: { bucketName: string }) => {
  await awsSdkManager.s3.deleteObjects(bucketName, [{ Key: STAGE_STATE_S3_KEY }, { Key: STAGE_STATE_BACKUP_S3_KEY }], {
    checkEachKey: true
  });
};

/** Says, for one stack, that a delete reconciled it. The stack's ID keeps the marker from speaking for a later stack. */
export const markStageReconciledForDelete = async ({
  bucketName,
  stackId
}: {
  bucketName: string;
  stackId: string;
}) => {
  await awsSdkManager.s3.putObject({
    bucketName,
    s3Key: STAGE_DELETE_RECONCILED_S3_KEY,
    body: JSON.stringify({ stackId, reconciledAt: new Date().toISOString() }),
    contentType: 'application/json'
  });
};

export const wasStageReconciledForDelete = async ({
  bucketName,
  stackId
}: {
  bucketName: string;
  stackId: string | undefined;
}): Promise<boolean> => {
  if (!stackId) return false;
  const stored = await awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key: STAGE_DELETE_RECONCILED_S3_KEY });
  if (!stored) return false;
  try {
    return (JSON.parse(stored.body) as { stackId?: unknown }).stackId === stackId;
  } catch {
    return false;
  }
};

export const forgetStageDeleteMarker = async ({ bucketName }: { bucketName: string }) => {
  await awsSdkManager.s3.deleteObjects(bucketName, [{ Key: STAGE_DELETE_RECONCILED_S3_KEY }]);
};
