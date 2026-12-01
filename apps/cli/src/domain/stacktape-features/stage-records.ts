import { STAGE_STATE_S3_KEY, stageSettingsS3Key } from '@helper-lambdas/stage-runtime/contracts';
import type { RecordStore } from '@helper-lambdas/stage-runtime/record-store';
import { type StageSettingsRecord, parseStageSettings } from '@helper-lambdas/stage-runtime/stage-settings';
import { emptyStageState } from '@helper-lambdas/stage-runtime/stage-state';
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

export const stageStateStore = (bucketName: string) => recordStore(bucketName, STAGE_STATE_S3_KEY);

/** Creates the state record of a stack that gets its first feature. An existing record is left as it is. */
export const ensureStageStateRecord = async (bucketName: string) => {
  await stageStateStore(bucketName).create(JSON.stringify(emptyStageState()));
};

/**
 * Writes the settings record of a revision. The record of a revision never changes, so writing it again is harmless,
 * and the records of earlier revisions stay: a rollback goes back to the template that names one of them.
 */
export const writeStageSettings = async ({
  bucketName,
  settings
}: {
  bucketName: string;
  settings: StageSettingsRecord;
}) => {
  await awsSdkManager.s3.putObject({
    bucketName,
    s3Key: stageSettingsS3Key(settings.revision),
    body: JSON.stringify(settings),
    contentType: 'application/json'
  });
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
