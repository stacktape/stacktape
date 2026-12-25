import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import {
  operationProgress,
  operationSession,
  runDeclared,
  type Activity
} from '@application-services/operation-manager';
import { normalizeCliError } from '@application-services/application-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { configManager } from '@domain-services/config-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { getLambdaFunctionHotswapInformation } from '../../../commands/_utils/fn-deployment';
import { performFastDeploy } from '../../../commands/deploy/fast-deploy';
import { runPartActivity } from '@stacktape/packaging/runtime-contracts';
import { logCollectorStream } from '@utils/log-collector';
import type { JsonlEvent, JsonlEventEvent, JsonlPlanEvent } from './jsonl-types';

/**
 * Plays a deploy through the operation journal, the way the deploy command reports it, and reads the `--agent` JSONL
 * it produces: the wire's promises to its readers, checked on one whole stream.
 */

let written: string[] = [];
let restore = () => {};

beforeEach(() => {
  const write = process.stdout.write;
  written = [];
  process.stdout.write = ((chunk: string | Uint8Array) => {
    written.push(...String(chunk).split('\n').filter(Boolean));
    return true;
  }) as typeof process.stdout.write;
  const previousMode = tuiManager.mode;
  tuiManager.setOutputFormat('jsonl');
  tuiManager.init();
  operationProgress.setSilentMode(false);
  restore = () => {
    tuiManager.setOutputFormat(previousMode);
    process.stdout.write = write;
  };
});

afterEach(() => restore());

let parsed: { count: number; records: JsonlEvent[] } = { count: -1, records: [] };
/** The stream so far, parsed once, so its records can be compared by identity. */
const records = () => {
  if (parsed.count !== written.length) {
    parsed = { count: written.length, records: written.map((line) => JSON.parse(line) as JsonlEvent) };
  }
  return parsed.records;
};
const events = () => records().filter((record): record is JsonlEventEvent => record.type === 'event');
const plans = () => records().filter((record): record is JsonlPlanEvent => record.type === 'plan');

const WORKLOADS = [
  { name: 'api', upload: 'UPLOAD_PACKAGE', artifact: 'api-lambda' },
  { name: 'web', upload: 'UPLOAD_IMAGE', artifact: 'web-container' }
] as const;

/** Resources of the stack, with the configuration resource each belongs to (none: the stack's own). */
const STACK_RESOURCES = [
  { logicalId: 'ApiFunction', type: 'AWS::Lambda::Function', owner: 'api' },
  { logicalId: 'ApiFunctionRole', type: 'AWS::IAM::Role', owner: 'api' },
  { logicalId: 'WebService', type: 'AWS::ECS::Service', owner: 'web' },
  { logicalId: 'StackOutputs', type: 'AWS::SSM::Parameter', owner: undefined }
];

const playDeploy = async ({ failingBuild }: { failingBuild?: string } = {}) => {
  tuiManager.start({ phases: 'deploy' });
  try {
    operationProgress.setPhase('INITIALIZE');
    await operationProgress.run({ kind: 'LOAD_CONFIG_FILE', title: 'Loading configuration' }, (load) =>
      load.succeed({ message: 'Configuration loaded' })
    );

    // Declared once the configuration is resolved, before anything is built (`declareDeployWork`).
    const packaging = operationProgress.declare({
      kind: 'PACKAGE_ARTIFACTS',
      title: 'Packaging workloads',
      phase: 'BUILD_AND_PACKAGE'
    });
    // A web resource builds its server function as a part: a group of its own, inside the resource's group.
    const site = packaging.declare({
      kind: 'PACKAGE_WORKLOAD',
      title: 'site',
      instance: 'site',
      label: 'site',
      subject: { resource: 'site' },
      group: true
    });
    const builds = WORKLOADS.map(({ name }) =>
      packaging.declare({
        kind: 'PACKAGE_WORKLOAD',
        title: name,
        instance: name,
        label: name,
        subject: { resource: name },
        group: true
      })
    );
    const upload = operationProgress.declare({
      kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS',
      title: 'Uploading deployment artifacts',
      phase: 'UPLOAD'
    });
    const uploads = WORKLOADS.map(({ name, upload: kind, artifact }) =>
      upload.declare({ kind, title: `Uploading ${name}`, instance: artifact, subject: { resource: name } })
    );
    const releaseCommand = operationProgress.declare({
      kind: 'RUN_RELEASE_COMMAND',
      title: 'Running the release command',
      phase: 'DEPLOY'
    });

    operationProgress.setPhase('BUILD_AND_PACKAGE');
    await runDeclared(packaging, async () => {
      await runDeclared(site, async () => {
        await runPartActivity(site, 'serverFunction', (part) =>
          part.run({ kind: 'BUILD_CODE', title: 'Building site server function' }, (build) => {
            build.succeed({ message: 'Built' });
            return { outcome: 'bundled' };
          })
        );
        site.succeed();
      });
      for (const [index, group] of builds.entries()) {
        const { name } = WORKLOADS[index]!;
        await runDeclared(group, async () => {
          await operationProgress.run(
            { kind: 'BUILD_CODE', title: `Building ${name}` },
            (build) => {
              build.output([`bundling ${name}`]);
              if (name === failingBuild) throw new Error(`Could not resolve "./missing" from ${name}/index.ts`);
              build.succeed({ message: 'Built', outcome: { kind: 'artifact', artifact: 'lambda-zip', bytes: 1024 } });
            },
            group
          );
          group.succeed();
        });
      }
      packaging.succeed({ message: 'Workloads packaged' });
    });

    operationProgress.setPhase('UPLOAD');
    await runDeclared(upload, async () => {
      for (const artifact of uploads) {
        await runDeclared(artifact, (step) => {
          step.update({ note: '50%', progress: { done: 50, total: 100, unit: 'percent' } });
          step.succeed({ message: 'Uploaded' });
        });
      }
      upload.succeed();
    });

    operationProgress.setPhase('DEPLOY');
    releaseCommand.skip({ message: 'No release command due', outcome: { kind: 'unchanged' } });
    await operationProgress.run({ kind: 'UPDATE_STACK', title: 'Updating stack' }, (stack: Activity) => {
      operationProgress.stackOperation(
        stack,
        'update',
        STACK_RESOURCES.map(({ logicalId, type, owner }) => ({
          logicalId,
          type,
          action: 'UPDATE' as const,
          ...(owner && { owner })
        }))
      );
      for (const { logicalId } of STACK_RESOURCES) {
        // CloudFormation's events name neither the type nor the owner: the plan does.
        operationProgress.stackResource(stack, { logicalId, action: 'UPDATE', status: 'in-progress' });
        operationProgress.stackResource(stack, { logicalId, action: 'UPDATE', status: 'complete' });
        stack.update({ note: `${logicalId} updated` });
      }
      stack.succeed({ message: 'Stack updated' });
    });
    operationProgress.finishPhase();
    tuiManager.setPendingCompletion({ success: true, message: 'DEPLOYED', links: [] });
    tuiManager.commitPendingCompletion();
    tuiManager.emitJsonlResult({ ok: true, code: 'OK', message: 'Deployed' });
  } catch (error) {
    // `applicationManager.handleError`
    tuiManager.setFatalError(normalizeCliError(error));
    tuiManager.emitJsonlResult({ ok: false, code: 'BUILD_ERROR', message: (error as Error).message });
  } finally {
    await tuiManager.stop();
  }
};

/** The wire's promises that hold for every stream. */
const expectWellFormedStream = () => {
  const all = records();

  // Every begun activity has exactly one end, after its start.
  const started = events().filter((event) => event.status === 'started');
  for (const start of started) {
    const ends = events().filter((event) => event.id === start.id && event.status === 'completed');
    expect(ends).toHaveLength(1);
    expect(all.indexOf(ends[0]!)).toBeGreaterThan(all.indexOf(start));
  }
  for (const end of events().filter((event) => event.status === 'completed')) {
    expect(started.some((start) => start.id === end.id)).toBe(true);
  }

  // Every `parentId` names a record the stream sent before.
  for (const record of all) {
    if (!('parentId' in record) || record.parentId === undefined) continue;
    const parent = all.findIndex(
      (other) => (other.type === 'event' || other.type === 'plan') && other.id === record.parentId
    );
    expect({ record, parentSent: parent !== -1 && parent < all.indexOf(record) }).toMatchObject({ parentSent: true });
  }

  // Every planned activity has exactly one end in the plan.
  const pending = plans().filter((plan) => plan.status === 'pending');
  for (const plan of pending) {
    expect(plans().filter((other) => other.id === plan.id && other.status !== 'pending')).toHaveLength(1);
  }

  // The old fields are on every event.
  for (const event of events()) {
    expect(typeof event.ts).toBe('string');
    expect(typeof event.phase).toBe('string');
    expect(typeof event.eventType).toBe('string');
    expect(['started', 'running', 'completed']).toContain(event.status);
    expect(typeof event.message).toBe('string');
    expect(typeof event.id).toBe('string');
  }

  // Every activity of a resource names it.
  const resourceWork = new Set([
    'PACKAGE_WORKLOAD',
    'BUILD_CODE',
    'UPLOAD_PACKAGE',
    'UPLOAD_IMAGE',
    'UPLOAD_BUCKET_CONTENT',
    'UPDATE_FUNCTION_CODE',
    'REGISTER_ECS_TASK_DEFINITION',
    'UPDATE_ECS_SERVICE'
  ]);
  for (const record of [...events(), ...plans()].filter((candidate) => resourceWork.has(candidate.eventType))) {
    expect(record.subject?.resource).toBeDefined();
  }

  // Every phase that begins ends.
  const phases = all.filter((record) => record.type === 'phase');
  for (const begun of phases.filter((phase) => phase.status === 'running')) {
    expect(phases.filter((phase) => phase.phase === begun.phase && phase.status !== 'running')).toHaveLength(1);
  }

  // The stream ends with exactly one result.
  expect(all.filter((record) => record.type === 'result')).toHaveLength(1);
  expect(all.at(-1)?.type).toBe('result');
};

describe('a deploy on the --agent wire', () => {
  test('plans all its work before the first build, and reports it whole', async () => {
    await playDeploy();
    expectWellFormedStream();
    const all = records();

    // The plan: one build and one upload per packaged resource, all before the first build starts.
    const firstBuild = all.findIndex(
      (record) => record.type === 'event' && record.eventType === 'BUILD_CODE' && record.status === 'started'
    );
    const planned = plans().filter((plan) => plan.status === 'pending');
    for (const plan of planned) expect(all.indexOf(plan)).toBeLessThan(firstBuild);
    for (const { name, upload } of WORKLOADS) {
      expect(
        planned.filter((plan) => plan.eventType === 'PACKAGE_WORKLOAD' && plan.subject?.resource === name)
      ).toEqual([expect.objectContaining({ group: true, phase: 'BUILD_AND_PACKAGE' })]);
      expect(planned.filter((plan) => plan.eventType === upload && plan.subject?.resource === name)).toHaveLength(1);
    }

    // A build is a step of its resource's group: the old fields still name PACKAGE_ARTIFACTS, `parentId` the group.
    const apiGroup = planned.find((plan) => plan.eventType === 'PACKAGE_WORKLOAD' && plan.instanceId === 'api')!;
    const apiBuild = events().find((event) => event.eventType === 'BUILD_CODE' && event.instanceId === 'api')!;
    expect(apiBuild).toMatchObject({
      parentEventType: 'PACKAGE_ARTIFACTS',
      parentId: apiGroup.id,
      subject: { resource: 'api' }
    });
    expect(events().some((event) => event.eventType === 'PACKAGE_WORKLOAD')).toBe(false);
    expect(records().find((record) => record.type === 'output' && record.lines.includes('bundling api'))).toMatchObject(
      { id: apiBuild.id, eventType: 'BUILD_CODE', instanceId: 'api' }
    );
    expect(events().find((event) => event.id === apiBuild.id && event.status === 'completed')).toMatchObject({
      result: 'success',
      outcome: { kind: 'artifact', artifact: 'lambda-zip', bytes: 1024 }
    });

    // Uploads count their progress.
    expect(events().find((event) => event.eventType === 'UPLOAD_PACKAGE' && event.status === 'running')).toMatchObject({
      progress: { done: 50, total: 100, unit: 'percent' }
    });

    // Declared work with nothing to do ends in the plan alone.
    expect(events().some((event) => event.eventType === 'RUN_RELEASE_COMMAND')).toBe(false);
    expect(plans().find((plan) => plan.eventType === 'RUN_RELEASE_COMMAND' && plan.status !== 'pending')).toMatchObject(
      { status: 'skipped', message: 'No release command due', outcome: { kind: 'unchanged' } }
    );

    // The stack: its resources with their owners, CloudFormation's events completed from the plan.
    const stackActivity = events().find((event) => event.eventType === 'UPDATE_STACK')!;
    expect(all.find((record) => record.type === 'stack')).toMatchObject({
      id: stackActivity.id,
      action: 'update',
      status: 'started',
      resources: STACK_RESOURCES.map(({ logicalId, type, owner }) => ({
        logicalId,
        resourceType: type,
        action: 'UPDATE',
        ...(owner && { owner })
      }))
    });
    const resourceRecords = all.filter((record) => record.type === 'resource');
    expect(resourceRecords).toHaveLength(STACK_RESOURCES.length * 2);
    for (const record of resourceRecords) {
      const expected = STACK_RESOURCES.find(({ logicalId }) => logicalId === record.logicalId)!;
      expect(record.resourceType).toBe(expected.type);
      expect(record.owner).toBe(expected.owner);
    }
    // The old structured progress stays on the stack's running events.
    expect(
      events().filter((event) => event.eventType === 'UPDATE_STACK' && event.detail?.kind === 'cloudformation-progress')
        .length
    ).toBeGreaterThan(0);

    // Every phase ends with its result.
    expect(all.filter((record) => record.type === 'phase' && record.status !== 'running')).toEqual(
      ['INITIALIZE', 'BUILD_AND_PACKAGE', 'UPLOAD', 'DEPLOY'].map((phase) =>
        expect.objectContaining({ phase, status: 'success' })
      )
    );
  });

  test('keeps the new record types out of the stack operation log the Console reads', async () => {
    const collected: string[] = [];
    const collect = spyOn(logCollectorStream, 'write').mockImplementation((line: string) => {
      collected.push(line);
      return true;
    });
    try {
      await playDeploy();
    } finally {
      collect.mockRestore();
    }
    const types = new Set(collected.map((line) => (JSON.parse(line) as JsonlEvent).type));
    expect([...types].toSorted()).toEqual(['event', 'output', 'result']);
    expect(new Set(records().map((record) => record.type))).toContain('plan');
  });

  test('a failing build marks only itself and what contains it as failed', async () => {
    await playDeploy({ failingBuild: 'web' });
    expectWellFormedStream();

    const failedBuild = events().find((event) => event.eventType === 'BUILD_CODE' && event.instanceId === 'web')!;
    const failedBuildId = failedBuild.id;
    if (!failedBuildId) throw new Error('The failed build was reported without an activity ID.');
    const name = (record: { eventType: string; instanceId?: string }) =>
      `${record.eventType}:${record.instanceId ?? ''}`;
    expect(
      events()
        .filter((event) => event.result === 'error')
        .map(name)
        .toSorted()
    ).toEqual(['BUILD_CODE:web', 'PACKAGE_ARTIFACTS:']);
    expect(
      plans()
        .filter((plan) => plan.status === 'error')
        .map(name)
        .toSorted()
    ).toEqual(['PACKAGE_ARTIFACTS:', 'PACKAGE_WORKLOAD:web']);
    expect(events().find((event) => event.id === failedBuild.id && event.status === 'completed')).toMatchObject({
      result: 'error',
      message: 'Building web',
      error: 'Could not resolve "./missing" from web/index.ts'
    });
    // Its group fails in the plan; the other build stays a success; the work after it never ran.
    expect(plans().find((plan) => plan.id === failedBuild.parentId && plan.status !== 'pending')?.status).toBe('error');
    expect(
      events().find(
        (event) => event.eventType === 'BUILD_CODE' && event.instanceId === 'api' && event.status === 'completed'
      )?.result
    ).toBe('success');
    for (const eventType of ['UPLOAD_DEPLOYMENT_ARTIFACTS', 'UPLOAD_PACKAGE', 'UPLOAD_IMAGE', 'RUN_RELEASE_COMMAND']) {
      expect(plans().find((plan) => plan.eventType === eventType && plan.status !== 'pending')?.status).toBe('skipped');
      expect(events().some((event) => event.eventType === eventType)).toBe(false);
    }
    expect(records().filter((record) => record.type === 'phase' && record.status !== 'running')).toEqual([
      expect.objectContaining({ phase: 'INITIALIZE', status: 'success' }),
      expect.objectContaining({ phase: 'BUILD_AND_PACKAGE', status: 'error' })
    ]);
    expect(operationSession.store.getSnapshot().activities[failedBuildId]?.status).toBe('error');
  });
});

describe('stack progress with --agent', () => {
  /** Plays one stack operation the way `monitorStack` reports it, with `--agent`. */
  const playStackOperation = async (
    action: 'create' | 'update',
    play: (stack: Activity) => void,
    planned: { logicalId: string; type: string; action: 'CREATE' | 'UPDATE' }[]
  ) => {
    tuiManager.setAgentMode(true);
    tuiManager.start({ phases: 'deploy' });
    try {
      operationProgress.setPhase('DEPLOY');
      await operationProgress.run({ kind: 'UPDATE_STACK', title: 'Deploying infrastructure resources' }, (stack) => {
        operationProgress.stackOperation(stack, action, planned);
        play(stack);
        stack.succeed({ message: 'Deployment successful.' });
      });
      tuiManager.commitPendingCompletion();
      tuiManager.emitJsonlResult({ ok: true, code: 'OK', message: 'Deployed' });
    } finally {
      tuiManager.setAgentMode(false);
      await tuiManager.stop();
    }
  };
  const progressEvents = () =>
    events().filter((event) => event.eventType === 'UPDATE_STACK' && event.detail?.kind === 'cloudformation-progress');

  test('says how far a create is in the compact words agents read', async () => {
    const planned = ['ApiRole', 'ApiFunction'].map((logicalId) => ({
      logicalId,
      type: 'AWS::IAM::Role',
      action: 'CREATE' as const
    }));
    await playStackOperation(
      'create',
      (stack) => {
        stack.update({ note: 'Status: Starting create. Progress: 0/2.' });
        operationProgress.stackResource(stack, { logicalId: 'ApiRole', action: 'CREATE', status: 'in-progress' });
        stack.update({ note: 'Status: Creating resources. Progress: 0/2.' });
        operationProgress.stackResource(stack, { logicalId: 'ApiRole', action: 'CREATE', status: 'complete' });
        stack.update({ note: 'Status: Finalizing stack operation. Progress: 1/2.' });
      },
      planned
    );
    expect(progressEvents().map(({ message }) => message)).toEqual([
      '0/2 resources (0%) | changes: +2 ~0 -0',
      '0/2 resources (0%) | updating: ApiRole | changes: +2 ~0 -0',
      '1/2 resources (50%) | changes: +2 ~0 -0'
    ]);
    expect(progressEvents()[1]!.detail).toEqual({
      kind: 'cloudformation-progress',
      stackAction: 'create',
      completedCount: 0,
      totalPlanned: 2,
      percent: 0,
      inProgressResources: ['ApiRole'],
      inProgressDetails: [
        { name: 'ApiRole', action: 'CREATE', resourceType: 'AWS::IAM::Role', since: expect.any(Number) }
      ],
      changeCounts: { created: 2, updated: 0, deleted: 0 },
      recentlyCompleted: []
    });
  });

  test('a replaced resource stays one update while the cleanup removes its old copy', async () => {
    await playStackOperation(
      'update',
      (stack) => {
        operationProgress.stackResource(stack, {
          logicalId: 'WorkerTaskDefinition',
          action: 'UPDATE',
          status: 'in-progress'
        });
        operationProgress.stackResource(stack, {
          logicalId: 'WorkerTaskDefinition',
          action: 'UPDATE',
          status: 'complete'
        });
        // One polling batch: the update's end, the cleanup's start, and the old revision's removal.
        operationProgress.stackCleanupStarted(stack);
        operationProgress.stackResource(stack, {
          logicalId: 'WorkerTaskDefinition',
          action: 'DELETE',
          status: 'in-progress'
        });
        stack.update({ note: 'Status: Cleaning up.' });
        operationProgress.stackResource(stack, {
          logicalId: 'WorkerTaskDefinition',
          action: 'DELETE',
          status: 'complete'
        });
        stack.update({ note: 'Status: Cleaning up.' });
      },
      [
        { logicalId: 'WorkerTaskDefinition', type: 'AWS::ECS::TaskDefinition', action: 'UPDATE' },
        { logicalId: 'WorkerService', type: 'AWS::ECS::Service', action: 'UPDATE' }
      ]
    );
    const resource = operationSession.store.getSnapshot().stack!.resources.WorkerTaskDefinition!;
    expect(resource).toMatchObject({ action: 'UPDATE', status: 'complete', cleanup: { status: 'complete' } });
    expect(progressEvents().map(({ message, detail }) => [message, detail])).toEqual([
      [
        '1/2 resources (50%) | updating: WorkerTaskDefinition | changes: +0 ~2 -0',
        expect.objectContaining({ totalPlanned: 2, percent: 50, inProgressResources: ['WorkerTaskDefinition'] })
      ],
      [
        '1/2 resources (50%) | changes: +0 ~2 -0',
        expect.objectContaining({ totalPlanned: 2, percent: 50, inProgressResources: [] })
      ]
    ]);
    expect(
      records()
        .filter((record) => record.type === 'resource' && record.action === 'DELETE')
        .map((record) => (record as { cleanup?: true }).cleanup)
    ).toEqual([true, true]);
  });
});

describe('a fast deploy of a web resource on the --agent wire', () => {
  /** Instance properties that shadow the managers' getters for one test, removed after it. */
  const overrides: [object, string][] = [];
  const override = (target: object, values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(target, key, { configurable: true, value });
      overrides.push([target, key]);
    }
  };
  afterEach(() => {
    for (const [target, key] of overrides.splice(0)) delete (target as Record<string, unknown>)[key];
    mock.restore();
  });

  test('names the web resource on its code update and its bucket sync', async () => {
    override(globalStateManager, {
      region: 'eu-west-1',
      targetAwsAccount: { awsAccountId: '123456789012' },
      targetStack: { globallyUniqueStackHash: 'a0e0b1e', stackName: 'shop-dev' }
    });
    // The web resource's bucket, as the configuration resolves it.
    override(configManager, {
      allBuckets: [
        { name: 'siteBucket', nameChain: ['site', 'bucket'], directoryUpload: { directoryPath: '/tmp/site/static' } }
      ],
      stackContext: { stackName: 'shop-dev', workingDir: '/tmp/site' },
      globallyUniqueStackHash: 'a0e0b1e'
    });
    // The Lambda client of an initialized SDK manager: the calls a code update makes.
    override(awsSdkManager, {
      lambda: {
        tagFunction: async () => {},
        updateFunctionCode: async () => ({
          FunctionArn: 'arn:aws:lambda:eu-west-1:123456789012:function:server',
          LastUpdateStatus: 'Successful'
        })
      }
    });
    spyOn(deploymentArtifactManager, 'getLambdaS3UploadInfo').mockReturnValue({
      s3Key: 'site-server.zip',
      digest: 'new-digest'
    } as never);
    // The web resource's server function, as a fast deploy plans its update.
    const serverFunction = getLambdaFunctionHotswapInformation({
      lambdaProps: {
        name: 'siteServerFunction',
        nameChain: ['site', 'serverFunction'],
        resourceName: 'shop-dev-site-server',
        cfLogicalName: 'SiteServerFunction',
        artifactName: 'siteServerFunction-default',
        packaging: { type: 'custom-artifact', properties: { packagePath: '/tmp/site/server.zip' } }
      } as unknown as StpLambdaFunction,
      sharedLayers: []
    });

    tuiManager.start({ phases: 'deploy' });
    try {
      operationProgress.setPhase('UPLOAD');
      const sync = operationProgress.declare({ kind: 'SYNC_BUCKET', title: 'Syncing directories into buckets' });
      const bucketUploads = deploymentArtifactManager.declareBucketSyncs(sync);
      await runDeclared(sync, async () => {
        for (const upload of bucketUploads.values()) await runDeclared(upload, (step) => step.succeed());
        sync.succeed();
      });
      operationProgress.setPhase('DEPLOY');
      await performFastDeploy({
        plan: { functions: [serverFunction], services: [], releaseTasks: new Map(), layers: [] },
        recordRelease: false,
        progress: operationProgress,
        deploymentArtifacts: deploymentArtifactManager
      });
      operationProgress.finishPhase();
      tuiManager.emitJsonlResult({ ok: true, code: 'OK', message: 'Deployed' });
    } finally {
      await tuiManager.stop();
    }

    expectWellFormedStream();
    expect(events().find((event) => event.eventType === 'UPDATE_FUNCTION_CODE')?.subject).toEqual({
      resource: 'site',
      part: 'serverFunction'
    });
    expect(plans().find((plan) => plan.eventType === 'UPLOAD_BUCKET_CONTENT')?.subject).toEqual({
      resource: 'site',
      part: 'bucket'
    });
  });
});
