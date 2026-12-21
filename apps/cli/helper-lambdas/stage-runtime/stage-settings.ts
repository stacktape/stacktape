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

/** How an alert names a Slack channel: `#` and the channel's name, which its properties may give with or without `#`. */
export const slackChannelLabel = (properties: Record<string, unknown>): string =>
  `#${typeof properties.channel === 'string' ? properties.channel.replace(/^#/u, '') : ''}`;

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ALERT_CHANNEL_TYPES = ['console-channel', 'slack-app'];

const hasShape = (parsed: Record<string, unknown>): boolean => {
  const { stack, stageType, alertChannels, features } = parsed;
  return (
    isRecord(stack) &&
    ['name', 'projectName', 'stage', 'region'].every((key) => typeof stack[key] === 'string' && stack[key]) &&
    isRecord(stageType) &&
    typeof stageType.type === 'string' &&
    typeof stageType.source === 'string' &&
    typeof stageType.positivelyNonProduction === 'boolean' &&
    Array.isArray(alertChannels) &&
    alertChannels.every(
      (channel) =>
        isRecord(channel) && ALERT_CHANNEL_TYPES.includes(channel.type as string) && isRecord(channel.properties)
    ) &&
    isRecord(features) &&
    Object.values(features).every(isRecord)
  );
};

/**
 * Reads a record and checks it: the format, the shape, and that its content is the one its revision is the hash of. The
 * key and the `revision` field alone prove nothing: anyone who can write the bucket can change the content under them,
 * including whether the stage counts as production.
 */
export const parseStageSettings = (body: string, expectedRevision: string): StageSettingsRecord => {
  let parsed: (Partial<StageSettingsRecord> & Record<string, unknown>) | null;
  try {
    parsed = JSON.parse(body) as typeof parsed;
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
  if (!hasShape(parsed)) throw new StageSettingsError('The settings record is incomplete or has a wrong shape.');
  const { revision: _revision, ...content } = parsed;
  if (stageSettingsRevision(content as StageSettingsContent) !== expectedRevision) {
    throw new StageSettingsError(
      `The content of the settings record does not match its revision ${expectedRevision}: it was changed after the deploy wrote it.`
    );
  }
  return parsed as StageSettingsRecord;
};

const MAX_SETTINGS_DEPTH = 6;
const CREDENTIAL_KEY = /password|passwd|secret|token|credential|api[-_]?key|private[-_]?key/iu;
const DIRECTIVE = /^\$[A-Za-z]+\(|\{\{resolve:/u;

/**
 * Refuses a feature's settings entry that is not safe to keep. A settings record stays in the bucket for as long as
 * the stack exists, so it must hold only what the feature chose to put there:
 *
 * - only the top-level fields the feature declared (`settingsFields` in its definition), so a config object spread
 *   into the entry by mistake does not get stored;
 * - plain JSON values: no CloudFormation reference (the record is read as text), no unresolved directive;
 * - no field whose name says it holds a credential.
 */
export const assertPersistableSettings = (
  feature: string,
  settings: Record<string, unknown>,
  allowedFields: readonly string[]
) => {
  const fail = (reason: string): never => {
    throw new Error(`The ${feature} feature cannot store its settings: ${reason}`);
  };
  const undeclared = Object.keys(settings).find((field) => !allowedFields.includes(field));
  if (undeclared) fail(`"${undeclared}" is not one of the fields it declared (${allowedFields.join(', ')}).`);
  const visit = (value: unknown, path: string, depth: number): void => {
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return;
    if (typeof value === 'string') {
      if (DIRECTIVE.test(value)) fail(`"${path}" holds a directive that was not resolved.`);
      return;
    }
    if (depth >= MAX_SETTINGS_DEPTH) fail(`"${path}" is nested too deep.`);
    if (Array.isArray(value)) return value.forEach((item, index) => visit(item, `${path}[${index}]`, depth + 1));
    if (!isRecord(value)) return fail(`"${path}" is not a plain JSON value.`);
    for (const [key, nested] of Object.entries(value)) {
      if (key === 'Ref' || key.startsWith('Fn::'))
        fail(`"${path}" holds a CloudFormation reference. The record is plain JSON.`);
      if (CREDENTIAL_KEY.test(key))
        fail(`"${path}.${key}" looks like a credential. A settings record never holds one.`);
      visit(nested, `${path}.${key}`, depth + 1);
    }
  };
  for (const [field, value] of Object.entries(settings)) {
    if (CREDENTIAL_KEY.test(field)) fail(`"${field}" looks like a credential. A settings record never holds one.`);
    visit(value, field, 1);
  }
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
    // 403: the function's role may not list the bucket, and S3 then answers a read of a missing key with "access denied".
    if (name === 'NoSuchKey' || name === 'AccessDenied' || [403, 404].includes($metadata?.httpStatusCode ?? 0)) {
      return undefined;
    }
    throw error;
  }
};
