import { createHash } from 'node:crypto';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { StageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { canonicalJson } from '@stacktape/workflows/payload';
import { type StacktapeFeature, stageSettingsS3Key } from './contracts';

/**
 * The settings record: what a deploy decided for the features that act inside the stack. The stage check and the
 * internal workflows read it from the stack's deployment bucket, so they work with the Stacktape Console unreachable,
 * and they never take a resource to change from a run's input.
 *
 * A record is stored under its revision and never changed. The deployed template carries the revision (in the
 * functions' environment and in the stage check's schedule), so a CloudFormation rollback goes back to the settings of
 * the release it restores.
 */

export const STAGE_SETTINGS_FORMAT_VERSION = 1;

/** A channel that a failed or stuck operation is reported to. Only channels the Console delivers: no credentials. */
export type StageAlertChannel =
  | { type: 'console-channel'; properties: { channelName: string } }
  | { type: 'slack-app'; properties: Record<string, unknown> };

export type StageSettingsContent = {
  formatVersion: typeof STAGE_SETTINGS_FORMAT_VERSION;
  stack: { name: string; projectName: string; stage: string; region: string };
  /**
   * The stage type for automatic actions, as `stageTypeForAutomaticActions` decided it at deploy time, and what decided.
   * `positivelyNonProduction` is true only when the config, the Console or the stage's name says the stage is not
   * production: a name that says nothing counts as production. Everything that acts without asking requires it.
   */
  stageType: StageTypeForAutomaticActions & { positivelyNonProduction: boolean };
  alertChannels: StageAlertChannel[];
  /**
   * One entry per feature that is on. Each feature defines and validates its own entry: the options from the config
   * and the resources it may touch. A feature that is missing here is off, whatever a run's input says.
   */
  features: { [feature in StacktapeFeature]?: Record<string, unknown> };
};

export type StageSettingsRecord = StageSettingsContent & { revision: string };

/** The revision of a record: a hash of its content, so the same settings always give the same template. */
export const stageSettingsRevision = (content: StageSettingsContent): string =>
  createHash('sha256')
    .update(canonicalJson(JSON.stringify(content)) as string)
    .digest('hex')
    .slice(0, 20);

export const buildStageSettingsRecord = (content: StageSettingsContent): StageSettingsRecord => ({
  ...content,
  revision: stageSettingsRevision(content)
});

/** The settings record could not be used. The caller changes nothing. */
export class StageSettingsError extends Error {}

export const parseStageSettings = (body: string, expectedRevision: string): StageSettingsRecord => {
  let parsed: Partial<StageSettingsRecord> | null;
  try {
    parsed = JSON.parse(body) as Partial<StageSettingsRecord> | null;
  } catch {
    throw new StageSettingsError('The settings record is not valid JSON.');
  }
  if (parsed?.formatVersion !== STAGE_SETTINGS_FORMAT_VERSION) {
    throw new StageSettingsError(
      `The settings record has format version ${JSON.stringify(parsed?.formatVersion)}, which this version does not read.`
    );
  }
  if (parsed.revision !== expectedRevision) {
    throw new StageSettingsError(`The settings record is revision ${parsed.revision}, not ${expectedRevision}.`);
  }
  if (!parsed.stack || !parsed.stageType || !parsed.features) {
    throw new StageSettingsError('The settings record is incomplete.');
  }
  return parsed as StageSettingsRecord;
};

/** Reads the record of one revision in code that runs in the stack. `undefined` when the deploy did not write it. */
export const readStageSettings = async ({
  s3,
  bucketName,
  revision
}: {
  s3: S3Client;
  bucketName: string;
  revision: string;
}): Promise<StageSettingsRecord | undefined> => {
  try {
    const response = await s3.send(new GetObjectCommand({ Bucket: bucketName, Key: stageSettingsS3Key(revision) }));
    return parseStageSettings((await response.Body?.transformToString()) ?? '', revision);
  } catch (error) {
    const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (name === 'NoSuchKey' || $metadata?.httpStatusCode === 404) return undefined;
    throw error;
  }
};
