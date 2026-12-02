import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { STAGE_STATE_BACKUP_S3_KEY, STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import { buildStageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import {
  type StageStateRecord,
  isPositivelyNonProduction,
  withStageTypeInEffect
} from '@helper-lambdas/stage-runtime/stage-state';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import {
  ensureStageWriteGate,
  keepStateOfReleaseInEffect,
  markStageReconciledForDelete,
  prepareStageRecords,
  recordStageTypeAfterUpdate,
  removeStageRecordsBeforeDelete,
  removeStageWriteGate,
  STAGE_DELETE_RECONCILED_S3_KEY,
  STAGE_WRITE_GATE_SID,
  wasStageReconciledForDelete,
  writeStageSettings
} from './stage-records';

const BUCKET = 'stp-deployment-bucket-abc123';
const TLS_ONLY = {
  Action: 's3:*',
  Effect: 'Deny',
  Principal: '*',
  Resource: [`arn:aws:s3:::${BUCKET}/*`],
  Condition: { Bool: { 'aws:SecureTransport': false } }
};

/** The bucket as far as these functions use it: objects with conditional writes, and a policy. */
const objects = new Map<string, { etag: string; body: string }>();
let policy: { Version?: string; Statement?: Record<string, unknown>[] } | undefined;
let writes = 0;
const put = (s3Key: string, body: string) => {
  const etag = `etag-${++writes}`;
  objects.set(s3Key, { etag, body });
  return etag;
};
const spies: { mockRestore: () => void }[] = [];
const deletes: { keys: string[]; checkEachKey: boolean }[] = [];

beforeEach(() => {
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  objects.clear();
  deletes.length = 0;
  policy = { Version: '2012-10-17', Statement: [TLS_ONLY] };
  spies.push(
    spyOn(awsSdkManager.s3, 'putObjectConditionally').mockImplementation(async ({ s3Key, body, condition }) => {
      const current = objects.get(s3Key);
      if ('ifNoneMatch' in condition) return current ? undefined : put(s3Key, body);
      return current?.etag === condition.ifMatch ? put(s3Key, body) : undefined;
    }),
    spyOn(awsSdkManager.s3, 'getObjectIfExists').mockImplementation(async ({ s3Key }) => objects.get(s3Key)),
    spyOn(awsSdkManager.s3, 'putObject').mockImplementation((async ({
      s3Key,
      body
    }: {
      s3Key: string;
      body: string;
    }) => {
      put(s3Key, body);
    }) as never),
    spyOn(awsSdkManager.s3, 'deleteObjects').mockImplementation((async (
      _bucket: string,
      keys: { Key?: string }[],
      options?: { checkEachKey?: boolean }
    ) => {
      deletes.push({ keys: keys.map(({ Key }) => Key!), checkEachKey: options?.checkEachKey ?? false });
      for (const { Key } of keys) objects.delete(Key!);
    }) as never),
    spyOn(awsSdkManager.s3, 'getBucketPolicy').mockImplementation(async () => policy && structuredClone(policy)),
    spyOn(awsSdkManager.s3, 'putBucketPolicy').mockImplementation(async ({ policy: next }) => {
      policy = next.Statement?.length ? next : undefined;
    })
  );
});
afterEach(() => {
  spies.splice(0).forEach((spy) => spy.mockRestore());
});

const settings = buildStageSettingsRecord({
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'name', positivelyNonProduction: true },
  alertChannels: [],
  features: { example: { targetFunctionArn: 'arn:aws:lambda:eu-west-1:111111111111:function:shop-staging-api' } }
});
const settingsKey = `stage-settings-${settings.revision}.json`;

describe("the gate that stops an older Stacktape version at the stack's lock", () => {
  test('is added to the bucket policy beside what is already there, and once', async () => {
    expect(await ensureStageWriteGate({ bucketName: BUCKET, region: 'eu-west-1' })).toBe(true);
    expect(policy!.Statement).toEqual([
      TLS_ONLY,
      {
        Sid: STAGE_WRITE_GATE_SID,
        Effect: 'Deny',
        Principal: '*',
        Action: ['s3:PutObject', 's3:DeleteObject', 's3:DeleteObjectVersion'],
        // The lock every operation takes first, and the two records. Nothing else in the bucket.
        Resource: [
          `arn:aws:s3:::${BUCKET}/stack-operation-lock.json`,
          `arn:aws:s3:::${BUCKET}/${STAGE_STATE_S3_KEY}`,
          `arn:aws:s3:::${BUCKET}/${STAGE_STATE_BACKUP_S3_KEY}`
        ],
        Condition: { StringNotLike: { 'aws:UserAgent': '*stp-stage-protocol/1*' } }
      }
    ]);
    expect(await ensureStageWriteGate({ bucketName: BUCKET, region: 'eu-west-1' })).toBe(false);
    expect(policy!.Statement).toHaveLength(2);
  });

  test('is removed without touching the rest of the policy', async () => {
    await ensureStageWriteGate({ bucketName: BUCKET, region: 'eu-west-1' });
    expect(await removeStageWriteGate({ bucketName: BUCKET })).toBe(true);
    expect(policy!.Statement).toEqual([TLS_ONLY]);
    expect(await removeStageWriteGate({ bucketName: BUCKET })).toBe(false);
  });

  test('works on a bucket that has no policy', async () => {
    policy = undefined;
    await ensureStageWriteGate({ bucketName: BUCKET, region: 'eu-west-1' });
    expect(policy!.Statement).toHaveLength(1);
    await removeStageWriteGate({ bucketName: BUCKET });
    expect(policy).toBeUndefined();
  });
});

describe('the settings record of a release', () => {
  test('is written once and then left alone', async () => {
    expect(await writeStageSettings({ bucketName: BUCKET, settings })).toBe('written');
    const first = objects.get(settingsKey)!.etag;
    expect(await writeStageSettings({ bucketName: BUCKET, settings })).toBe('present');
    expect(objects.get(settingsKey)!.etag).toBe(first);
  });

  test('is put back when its content was changed under its name', async () => {
    // Someone made the stage "not production" in the bucket, and kept the key and the revision field.
    const tampered = { ...settings, stageType: { ...settings.stageType, type: 'production' } };
    put(settingsKey, JSON.stringify(tampered));
    expect(await writeStageSettings({ bucketName: BUCKET, settings })).toBe('repaired');
    expect(JSON.parse(objects.get(settingsKey)!.body)).toEqual(settings);
  });
});

describe('the records a deploy prepares before the update', () => {
  const state = () => JSON.parse(objects.get(STAGE_STATE_S3_KEY)!.body) as StageStateRecord;

  test('a stack that gets its first feature gets the state record, its copy and a lock object', async () => {
    await prepareStageRecords({ bucketName: BUCKET, settingsRevision: 'rev-1', firstFeature: true });
    expect(state()).toMatchObject({ formatVersion: 1, settingsRevision: 'rev-1', features: {} });
    // Not zero: a record that is created again must not repeat a generation an old run remembers.
    expect(state().generation).toBeGreaterThan(1_000_000);
    expect(objects.has(STAGE_STATE_BACKUP_S3_KEY)).toBe(true);
    // Code in the stack can only replace the lock, so one must exist even when no command ever held it.
    expect(JSON.parse(objects.get('stack-operation-lock.json')!.body)).toMatchObject({ released: true });
  });

  test('a stack that already has a feature keeps its record, and the new release is named in it', async () => {
    const existing = {
      formatVersion: 1,
      generation: 41,
      settingsRevision: 'rev-1',
      features: { example: { phase: 'idle' } }
    };
    put(STAGE_STATE_S3_KEY, JSON.stringify(existing));
    put(STAGE_STATE_BACKUP_S3_KEY, JSON.stringify(existing));
    await prepareStageRecords({ bucketName: BUCKET, settingsRevision: 'rev-2', firstFeature: false });
    expect(state()).toMatchObject({
      generation: 41,
      settingsRevision: 'rev-2',
      features: { example: { phase: 'idle' } }
    });
    expect(objects.get(STAGE_STATE_BACKUP_S3_KEY)!.body).toBe(objects.get(STAGE_STATE_S3_KEY)!.body);
  });

  test('a stack that has a feature and lost its record does not quietly get an empty one', async () => {
    await expect(
      prepareStageRecords({ bucketName: BUCKET, settingsRevision: 'rev-2', firstFeature: false })
    ).rejects.toThrow('no state record');
    expect(objects.has(STAGE_STATE_S3_KEY)).toBe(false);
  });
});

describe('the state of a feature a deploy removes', () => {
  const state = () => JSON.parse(objects.get(STAGE_STATE_S3_KEY)!.body) as StageStateRecord;
  const settingsWith = (features: string[]) =>
    buildStageSettingsRecord({
      formatVersion: 1,
      stack: { name: 'shop-prod', projectName: 'shop', stage: 'prod', region: 'eu-west-1' },
      stageType: { type: 'production', source: 'explicit', positivelyNonProduction: false },
      alertChannels: [],
      features: Object.fromEntries(features.map((feature) => [feature, {}]))
    });
  // autoResize watches a database after a move down; the deploy removes `autoResize` from the stage.
  const watching = {
    phase: 'watching',
    data: { formatVersion: 1, databases: { main: { watch: { proposalId: 'p0' } } }, proposals: [], history: [] }
  };
  const before = settingsWith(['database-resize', 'stage-power']);
  const after = settingsWith(['stage-power']);
  beforeEach(async () => {
    const record = {
      formatVersion: 1,
      generation: 41,
      settingsRevision: after.revision,
      features: { 'database-resize': watching, 'stage-power': { phase: 'awake' } },
      alerts: { 'database-resize': { failure: 'x' } }
    };
    put(STAGE_STATE_S3_KEY, JSON.stringify(record));
    put(STAGE_STATE_BACKUP_S3_KEY, JSON.stringify(record));
    await writeStageSettings({ bucketName: BUCKET, settings: before });
    await writeStageSettings({ bucketName: BUCKET, settings: after });
  });

  test('stays when the deploy rolled back, so the watch and its approval are found as they were', async () => {
    await keepStateOfReleaseInEffect({ bucketName: BUCKET, settingsRevision: before.revision });
    expect(state().features['database-resize']).toEqual(watching);
  });

  test('goes once the deploy that removed the feature succeeded, with its alerts', async () => {
    await keepStateOfReleaseInEffect({ bucketName: BUCKET, settingsRevision: after.revision });
    expect(Object.keys(state().features)).toEqual(['stage-power']);
    expect(state().alerts ?? {}).toEqual({});
  });

  test('stays when the settings of the release in effect cannot be read', async () => {
    await keepStateOfReleaseInEffect({ bucketName: BUCKET, settingsRevision: 'rev-unknown' });
    expect(state().features['database-resize']).toEqual(watching);
  });
});

// PR "cross-feature interactions" P0 1: production is a fact of the stage, which every feature reads.
describe("the stage's production mark", () => {
  const state = () => JSON.parse(objects.get(STAGE_STATE_S3_KEY)!.body) as StageStateRecord;
  // The release from before the promotion: sleep and spend protection on a stage that was not production then.
  const before = buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: { type: 'non-production', source: 'explicit', positivelyNonProduction: true },
    alertChannels: [],
    features: { 'stage-power': { targets: [] }, 'spend-stop': { stop: undefined } }
  });
  const startWith = (record: Partial<StageStateRecord> = {}) => {
    const body = JSON.stringify({
      formatVersion: 1,
      generation: 7,
      settingsRevision: before.revision,
      features: { 'stage-power': { phase: 'awake' }, 'spend-stop': { phase: 'watching' } },
      ...record
    });
    put(STAGE_STATE_S3_KEY, body);
    put(STAGE_STATE_BACKUP_S3_KEY, body);
    put(`stage-settings-${before.revision}.json`, JSON.stringify(before));
  };
  /** What the last `settle` returned: `false` tells the settle not to name the release. */
  let recorded: boolean | undefined;
  const settle = async (
    input: Pick<Parameters<typeof recordStageTypeAfterUpdate>[0], 'deployed' | 'countsAsProductionNow'>
  ) => {
    const warnings: string[] = [];
    recorded = await recordStageTypeAfterUpdate({
      bucketName: BUCKET,
      settingsRevision: before.revision,
      stageName: 'staging',
      warn: (message) => warnings.push(message),
      now: () => new Date('2026-12-02T10:00:00Z'),
      ...input
    });
    return warnings;
  };

  // The reviewer's scenario: the promotion to production removed sleep, and CloudFormation rolled it back.
  test('a failed promotion to production marks the stage, and the restored settings no longer count', async () => {
    startWith();
    const warnings = await settle({ deployed: false, countsAsProductionNow: true });
    expect(state().production).toEqual({
      since: '2026-12-02T10:00:00.000Z',
      why: 'The stage counted as production when an earlier release came back.'
    });
    expect(warnings[0]).toContain('says stage `staging` is not production, but the stage counts as production now');
    expect(objects.get(STAGE_STATE_BACKUP_S3_KEY)!.body).toBe(objects.get(STAGE_STATE_S3_KEY)!.body);
    // Every feature gets its settings through these: the stage check, the workflows, the CLI's reconcile.
    expect(isPositivelyNonProduction({ settings: before, record: state() })).toBe(false);
    expect(withStageTypeInEffect(before, state()).stageType).toMatchObject({
      type: 'non-production',
      positivelyNonProduction: false
    });
  });

  test('only a deploy that worked removes the mark; another rollback keeps it', async () => {
    startWith({ production: { since: '2026-12-01T09:00:00.000Z', why: 'A deploy said the stage is production.' } });
    // `stacktape rollback` or `cf:rollback` on a stage whose name or Console type says non-production now.
    expect(await settle({ deployed: false, countsAsProductionNow: false })).toEqual([]);
    expect(state().production?.since).toBe('2026-12-01T09:00:00.000Z');
    // A rollback on a stage that is production now keeps the first date.
    await settle({ deployed: false, countsAsProductionNow: true });
    expect(state().production?.since).toBe('2026-12-01T09:00:00.000Z');
    await settle({ deployed: true, countsAsProductionNow: false });
    expect(state().production).toBeUndefined();
    expect(isPositivelyNonProduction({ settings: before, record: state() })).toBe(true);
  });

  test('a deploy to production marks the stage, so a later rollback to older settings cannot unmark it', async () => {
    startWith();
    expect(await settle({ deployed: true, countsAsProductionNow: true })).toEqual([]);
    expect(state().production).toEqual({
      since: '2026-12-02T10:00:00.000Z',
      why: 'A deploy said the stage is production.'
    });
  });

  test('a record that cannot be written leaves a warning, and the command stands', async () => {
    const warnings = await settle({ deployed: false, countsAsProductionNow: true });
    expect(warnings[0]).toContain('Could not record whether stage `staging` counts as production');
    // The review's P2: the settle then leaves the release it brought back unnamed, so the stage stays paused.
    expect(recorded).toBe(false);
    startWith();
    await settle({ deployed: false, countsAsProductionNow: true });
    expect(recorded).toBe(true);
  });
});

// PR "cross-feature interactions" P1 6: the Costs page shows the Sleep row once the entry exists.
describe('the first deploy with sleep', () => {
  const state = () => JSON.parse(objects.get(STAGE_STATE_S3_KEY)!.body) as StageStateRecord;
  const withSleep = buildStageSettingsRecord({
    formatVersion: 1,
    stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
    stageType: { type: 'non-production', source: 'explicit', positivelyNonProduction: true },
    alertChannels: [],
    features: { 'stage-power': { targets: [] }, 'spend-stop': {} }
  });
  const deployed = () =>
    recordStageTypeAfterUpdate({
      bucketName: BUCKET,
      settingsRevision: withSleep.revision,
      deployed: true,
      countsAsProductionNow: false,
      stageName: 'staging',
      warn: (message) => {
        throw new Error(message);
      },
      now: () => new Date('2026-12-02T10:00:00Z')
    });

  test('writes an awake entry beside what spend protection already wrote', async () => {
    const body = JSON.stringify({
      formatVersion: 1,
      generation: 7,
      settingsRevision: withSleep.revision,
      features: { 'spend-stop': { phase: 'watching', data: { events: [] } } }
    });
    put(STAGE_STATE_S3_KEY, body);
    put(`stage-settings-${withSleep.revision}.json`, JSON.stringify(withSleep));
    await deployed();
    expect(state().features).toEqual({
      'spend-stop': { phase: 'watching', data: { events: [] } },
      'stage-power': { phase: 'awake', data: { since: '2026-12-02T10:00:00.000Z' } }
    });
  });

  test('leaves the entry of a stage that already sleeps as it is', async () => {
    const asleep = { phase: 'asleep', data: { since: '2026-12-01T18:00:00.000Z' } };
    put(
      STAGE_STATE_S3_KEY,
      JSON.stringify({
        formatVersion: 1,
        generation: 7,
        settingsRevision: withSleep.revision,
        features: { 'stage-power': asleep }
      })
    );
    put(`stage-settings-${withSleep.revision}.json`, JSON.stringify(withSleep));
    await deployed();
    expect(state().features['stage-power']).toEqual(asleep);
  });
});

describe('the records of a stack that is being deleted', () => {
  test('are removed with a check of every key, so one that S3 could not delete is not taken for gone', async () => {
    put(STAGE_STATE_S3_KEY, '{}');
    put(STAGE_STATE_BACKUP_S3_KEY, '{}');
    await removeStageRecordsBeforeDelete({ bucketName: BUCKET });
    expect(deletes).toEqual([{ keys: [STAGE_STATE_S3_KEY, STAGE_STATE_BACKUP_S3_KEY], checkEachKey: true }]);
  });

  test('the marker of a delete that reconciled speaks only for the stack it was left for', async () => {
    const stackId = 'arn:aws:cloudformation:eu-west-1:111111111111:stack/shop-staging/first';
    expect(await wasStageReconciledForDelete({ bucketName: BUCKET, stackId })).toBe(false);
    await markStageReconciledForDelete({ bucketName: BUCKET, stackId });
    expect(await wasStageReconciledForDelete({ bucketName: BUCKET, stackId })).toBe(true);
    // The stack was deleted by hand and made again under the same name: same bucket name, another stack.
    expect(
      await wasStageReconciledForDelete({
        bucketName: BUCKET,
        stackId: 'arn:aws:cloudformation:eu-west-1:111111111111:stack/shop-staging/second'
      })
    ).toBe(false);
    expect(await wasStageReconciledForDelete({ bucketName: BUCKET, stackId: undefined })).toBe(false);
    // A stack that gets its first feature starts a new record, and an old marker goes.
    await prepareStageRecords({ bucketName: BUCKET, settingsRevision: 'rev-1', firstFeature: true });
    expect(objects.has(STAGE_DELETE_RECONCILED_S3_KEY)).toBe(false);
  });
});
