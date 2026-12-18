import { beforeEach, describe, expect, test } from 'bun:test';
import {
  legacyActivityFields,
  operationProgress,
  operationSession,
  runDeclared,
  runDeclaredTogether,
  selectStackProgress,
  type OperationRecord
} from './index';

beforeEach(() => {
  operationProgress.setSilentMode(false);
  operationSession.reset({ preset: 'deploy', showPhaseHeaders: true });
});

const records = () => operationSession.journal.replay();
const ends = (id: string) =>
  records().filter(
    (record): record is Extract<OperationRecord, { type: 'activity-finished' }> =>
      record.type === 'activity-finished' && record.activityId === id
  );
const activity = (id: string) => operationSession.store.getSnapshot().activities[id]!;

describe('an activity ends exactly once', () => {
  test('a second end throws in tests and records nothing', () => {
    const fetch = operationProgress.start({ kind: 'FETCH_STACK_DATA', title: 'Fetching stack data' });
    fetch.succeed({ message: 'Stack data fetched' });
    expect(() => fetch.fail(new Error('late'))).toThrow('ended twice');
    expect(ends(fetch.id)).toHaveLength(1);
    expect(activity(fetch.id)).toMatchObject({ status: 'success', finalMessage: 'Stack data fetched' });
  });

  test('a second end is ignored in production', () => {
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const fetch = operationProgress.start({ kind: 'FETCH_STACK_DATA', title: 'Fetching stack data' });
      fetch.succeed();
      fetch.warn({ message: 'ignored' });
      expect(ends(fetch.id)).toHaveLength(1);
      expect(activity(fetch.id).status).toBe('success');
    } finally {
      process.env.NODE_ENV = nodeEnv;
    }
  });

  test('updates and output after the end are ignored', () => {
    const build = operationProgress.start({ kind: 'BUILD_CODE', title: 'Building' });
    build.succeed();
    build.update({ note: 'late note' });
    expect(build.output(['late line'])).toBe(false);
    expect(activity(build.id)).toMatchObject({ outputLines: [] });
    expect(activity(build.id).additionalMessage).toBeUndefined();
  });
});

describe('children', () => {
  test('parallel children each end once, and the parent after them', async () => {
    const uploads = operationProgress.start({ kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS', title: 'Uploading' });
    const results = await Promise.all(
      ['api', 'worker', 'web'].map((name, index) =>
        uploads.run(
          { kind: 'UPLOAD_PACKAGE', title: `Uploading ${name}`, instance: name, subject: { resource: name } },
          async (upload) => {
            await new Promise((resolve) => setTimeout(resolve, 3 - index));
            upload.output([`${name} line`]);
            return name;
          }
        )
      )
    );
    uploads.succeed();
    expect(results).toEqual(['api', 'worker', 'web']);
    const state = operationSession.store.getSnapshot();
    const children = state.activityOrder.map((id) => state.activities[id]!).filter((a) => a.parentActivityId);
    expect(children.map((child) => [child.instanceId, child.status, child.outputLines])).toEqual([
      ['api', 'success', ['api line']],
      ['worker', 'success', ['worker line']],
      ['web', 'success', ['web line']]
    ]);
    for (const child of children) expect(ends(child.id)).toHaveLength(1);
    const finishedOrder = records()
      .filter((record) => record.type === 'activity-finished')
      .map((record) => (record as { activityId: string }).activityId);
    expect(finishedOrder.at(-1)).toBe(uploads.id);
  });

  test('a throw in run ends that activity as an error with a short plain message and rethrows', async () => {
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging' });
    const failure = new Error(
      '\u001B[31mBuild failed\u001B[39m: cannot resolve ./db\n    at build (/home/user/src/x.ts:1:1)'
    );
    let buildId = '';
    await expect(
      packaging.run({ kind: 'BUILD_CODE', title: 'Building api' }, (build) => {
        buildId = build.id;
        throw failure;
      })
    ).rejects.toBe(failure);
    expect(activity(buildId)).toMatchObject({ status: 'error', error: 'Build failed: cannot resolve ./db' });
    expect(activity(packaging.id).status).toBe('running');
    packaging.fail(failure);
    expect(ends(packaging.id)).toHaveLength(1);
    expect(JSON.stringify(records())).not.toContain('/home/user/src');
  });

  test('a parent that ends closes its open children: running ones with its status, pending ones as skipped', () => {
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging' });
    const running = packaging.child({ kind: 'BUILD_CODE', title: 'Building api' });
    const pending = packaging.declare({ kind: 'BUILD_CODE', title: 'Building worker' });
    packaging.fail(new Error('Docker is not running'));
    expect(activity(running.id).status).toBe('error');
    expect(activity(pending.id)).toMatchObject({ status: 'skipped', begun: false });
    expect(running.ended && pending.ended).toBe(true);
    const finishedOrder = records()
      .filter((record) => record.type === 'activity-finished')
      .map((record) => (record as { activityId: string }).activityId);
    expect(finishedOrder.indexOf(packaging.id)).toBeGreaterThan(finishedOrder.indexOf(running.id));
    // The child's handle is closed too: ending it again is the double end of a programming error.
    expect(() => running.succeed()).toThrow('ended twice');
  });

  test('a child of a group inherits its instance and subject, and the old fields skip the group', () => {
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging' });
    const group = packaging.declare({
      kind: 'PACKAGE_WORKLOAD',
      title: 'Packaging api',
      instance: 'api-default',
      subject: { resource: 'api' },
      group: true
    });
    const build = group.child({ kind: 'BUILD_CODE', title: 'Building' });
    expect(activity(group.id)).toMatchObject({ status: 'running', begun: true });
    expect(activity(build.id)).toMatchObject({ instanceId: 'api-default', subject: { resource: 'api' } });
    expect(legacyActivityFields(operationSession.store.getSnapshot(), activity(build.id))).toEqual({
      instanceId: 'api-default',
      parentEventType: 'PACKAGE_ARTIFACTS'
    });
  });
});

describe('declared work', () => {
  test('work declared but never run ends as skipped when its phase ends, and never began', () => {
    operationSession.setPhase('UPLOAD');
    const uploads = operationProgress.declare({ kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS', title: 'Uploading' });
    const declaredAt = records().find((record) => record.type === 'activity-declared');
    expect(declaredAt).toBeDefined();
    expect(records().some((record) => record.type === 'activity-started')).toBe(false);
    operationSession.finishPhase();
    expect(activity(uploads.id)).toMatchObject({ status: 'skipped', begun: false });
    expect(uploads.ended).toBe(false);
    // The handle learns of it when used: beginning it later records nothing.
    uploads.begin();
    expect(activity(uploads.id).status).toBe('skipped');
  });

  test('runDeclared begins declared work and ends it with the work', async () => {
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging' });
    const first = packaging.declare({ kind: 'BUILD_CODE', title: 'Building api' });
    const second = packaging.declare({ kind: 'BUILD_CODE', title: 'Building worker' });
    expect(activity(first.id).status).toBe('pending');
    await runDeclared(first, async () => {
      expect(activity(first.id)).toMatchObject({ status: 'running', begun: true });
    });
    await expect(runDeclaredTogether([second], async () => Promise.reject(new Error('bundle broke')))).rejects.toThrow(
      'bundle broke'
    );
    expect(activity(first.id).status).toBe('success');
    expect(activity(second.id)).toMatchObject({ status: 'error', error: 'bundle broke' });
  });

  test('the session sweep ends what a crash left open and records each end', () => {
    const stack = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Updating stack' });
    const later = operationProgress.declare({
      kind: 'DELETE_OBSOLETE_ARTIFACTS',
      title: 'Deleting obsolete artifacts'
    });
    operationSession.markRunningAsErrored();
    expect(activity(stack.id).status).toBe('error');
    expect(activity(later.id).status).toBe('skipped');
    // A handle ended by the sweep does not record a second end.
    stack.fail(new Error('late'));
    expect(ends(stack.id)).toHaveLength(1);
  });
});

describe('sessions and silence', () => {
  test('a reset detaches handles from the earlier session', () => {
    const old = operationProgress.start({ kind: 'FETCH_STACK_DATA', title: 'Fetching' });
    operationSession.reset({ preset: 'deploy', showPhaseHeaders: true });
    old.succeed();
    old.update({ note: 'late' });
    expect(records().filter((record) => record.type !== 'session-configured')).toEqual([]);
  });

  test('silent mode hands out handles that record nothing', async () => {
    operationProgress.setSilentMode(true);
    try {
      const result = await operationProgress.run({ kind: 'BUILD_CODE', title: 'Building' }, async (build) => {
        build.child({ kind: 'ZIP_PACKAGE', title: 'Zipping' }).succeed();
        return 'built';
      });
      expect(result).toBe('built');
      expect(records().filter((record) => record.type !== 'session-configured')).toEqual([]);
    } finally {
      operationProgress.setSilentMode(false);
    }
  });
});

describe('stack records', () => {
  test('counts come from the resources, and a rollback keeps the list with a new action', () => {
    const stack = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Updating stack' });
    operationProgress.stackOperation(stack, 'update', [
      { logicalId: 'ApiFunction', type: 'AWS::Lambda::Function', action: 'UPDATE', owner: 'api' },
      { logicalId: 'ApiQueue', type: 'AWS::SQS::Queue', action: 'CREATE', owner: 'api' },
      { logicalId: 'StackBucket', type: 'AWS::S3::Bucket', action: 'UPDATE' }
    ]);
    operationProgress.stackResource(stack, { logicalId: 'ApiFunction', action: 'UPDATE', status: 'complete' });
    operationProgress.stackResource(stack, {
      logicalId: 'ApiQueue',
      action: 'CREATE',
      status: 'failed',
      reason: 'Queue name already exists'
    });
    expect(selectStackProgress(operationSession.store.getSnapshot())).toMatchObject({
      stackAction: 'update',
      completedCount: 1,
      totalPlanned: 3,
      percent: 33,
      changeCounts: { created: 1, updated: 2, deleted: 0 }
    });
    operationProgress.stackOperation(stack, 'rollback');
    operationProgress.stackResource(stack, { logicalId: 'ApiQueue', action: 'DELETE', status: 'in-progress' });
    const state = operationSession.store.getSnapshot();
    expect(state.stack?.action).toBe('rollback');
    expect(state.stack?.resourceOrder).toEqual(['ApiFunction', 'ApiQueue', 'StackBucket']);
    expect(state.stack?.resources.ApiQueue).toMatchObject({
      action: 'DELETE',
      status: 'in-progress',
      type: 'AWS::SQS::Queue',
      owner: 'api'
    });
    expect(state.stack?.resources.StackBucket?.owner).toBeUndefined();
  });
});

describe('failure text in the journal', () => {
  const credentialedUrl = 'postgres://admin:hunter2-secret@db.example.com:5432/app';

  test('an error message is bounded and masked, and a message-less error names no stack frame', () => {
    const script = operationProgress.start({ kind: 'RUN_DEPLOYMENT_SCRIPT', title: 'Running script' });
    script.fail(new Error(`Could not connect to ${credentialedUrl}: ${'x'.repeat(2000)}`));
    const error = activity(script.id).error!;
    expect(error).toStartWith('Could not connect to postgres://');
    expect(error).not.toContain('hunter2-secret');
    expect(error.length).toBeLessThanOrEqual(300);

    const crash = operationProgress.start({ kind: 'BUILD_CODE', title: 'Building' });
    crash.fail(new Error());
    expect(activity(crash.id).error).toBe('Error without a message');
    expect(JSON.stringify(records())).not.toContain('progress.spec.ts');
  });

  test('a resource failure reason is bounded and masked, without stack frames', () => {
    const stack = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Updating stack' });
    operationProgress.stackOperation(stack, 'update', [
      { logicalId: 'MigrateScript', type: 'Custom::DeploymentScript', action: 'CREATE', owner: 'migrate' }
    ]);
    operationProgress.stackResource(stack, {
      logicalId: 'MigrateScript',
      action: 'CREATE',
      status: 'failed',
      reason: `Script failed: connect ${credentialedUrl} refused\n    at connect (/var/task/index.js:12:3)\n${'y'.repeat(1500)}`
    });
    const reason = operationSession.store.getSnapshot().stack?.resources.MigrateScript?.reason ?? '';
    expect(reason).toStartWith('Script failed: connect postgres://');
    expect(reason).not.toContain('hunter2-secret');
    expect(reason).not.toContain('/var/task/index.js');
    expect(reason.length).toBeLessThanOrEqual(500);
  });
});

describe('an interruption', () => {
  test('ends running work as interrupted, unbegun work as skipped and the phase as an error, once each', () => {
    operationSession.setPhase('DEPLOY');
    const stack = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Updating stack' });
    const sync = operationProgress.declare({ kind: 'SYNC_BUCKET', title: 'Syncing', phase: 'POST_DEPLOY' });
    operationSession.markInterrupted();
    expect(activity(stack.id)).toMatchObject({ status: 'error', error: 'Interrupted' });
    expect(activity(sync.id)).toMatchObject({ status: 'skipped', begun: false });
    expect(operationSession.store.getSnapshot().phases.find(({ id }) => id === 'DEPLOY')?.status).toBe('error');
    // The interrupted work goes on until the process ends; its own end records nothing more.
    stack.succeed();
    expect(ends(stack.id)).toHaveLength(1);
    expect(ends(sync.id)).toHaveLength(1);
  });

  test('a requested stop ends the work in flight as a success', () => {
    const watch = operationProgress.start({ kind: 'BUILD_CODE', title: 'Watching' });
    operationSession.markInterrupted({ stopped: true });
    expect(activity(watch.id)).toMatchObject({ status: 'success' });
    expect(activity(watch.id).error).toBeUndefined();
  });
});

describe('a command that ends without a summary', () => {
  test('still ends its phase when it completes', () => {
    operationSession.setPhase('DEPLOY');
    const release = operationProgress.declare({ kind: 'SYNC_BUCKET', title: 'Syncing' });
    operationSession.commitPendingCompletion();
    expect(operationSession.store.getSnapshot().phases.find(({ id }) => id === 'DEPLOY')?.status).toBe('success');
    expect(activity(release.id).status).toBe('skipped');
  });
});
