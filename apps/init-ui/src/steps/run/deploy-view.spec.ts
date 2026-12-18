import { describe, expect, it } from 'bun:test';
import { CAPTURE_RESOURCES, captured, modelOf, type Capture } from '../../__fixtures__/captures';
import { buildDeployModel, type DeployRecord } from '../../deploy-model';
import { awsReason, deploySteps, midSentence, stepNote, stepShare } from './deploy-view';
import { partStatuses } from './run-state';

const stepsOf = (name: Capture, count?: number) =>
  deploySteps(modelOf(name, count), {
    resources: CAPTURE_RESOURCES,
    update: name !== 'create',
    ...(count === undefined ? { stopped: name === 'failure' ? ('failed' as const) : ('succeeded' as const) } : {})
  });

const step = (name: Capture, id: string, count?: number) => stepsOf(name, count).find((each) => each.phase.id === id)!;

const rows = (name: Capture, id: string, count?: number) =>
  step(name, id, count).parts.map((row) => [row.name, row.status]);

const stackAt = (name: Capture) => captured(name).findIndex((record) => record.type === 'stack') + 1;

describe('the steps of a first deploy', () => {
  it('lists every resource of the app in the CloudFormation step before it starts', () => {
    expect(rows('create', 'DEPLOY', 1)).toEqual([
      ['api', 'waiting'],
      ['worker', 'waiting']
    ]);
  });

  it('keeps the rows of the running step in the same order from start to end', () => {
    const records = captured('create');
    for (let count = stackAt('create'); count <= records.length; count += 1) {
      expect(step('create', 'DEPLOY', count).parts.map((row) => row.name)).toEqual(['api', 'worker']);
    }
  });

  it('counts the AWS resources of the stack operation, and gives each resource its own', () => {
    const start = step('create', 'DEPLOY', stackAt('create'));
    expect(start.count).toEqual({ done: 0, total: 19 });
    expect(start.parts.map((row) => [row.name, row.count])).toEqual([
      ['api', { done: 0, total: 3 }],
      ['worker', { done: 0, total: 7 }]
    ]);
    expect(start.stackOwn).toHaveLength(9);
    expect(stepShare(start)).toBe(0);
    const end = step('create', 'DEPLOY');
    expect(end.count).toEqual({ done: 19, total: 19 });
    expect(stepShare(end)).toBe(1);
  });

  it('a step that waits for a slow AWS resource is no further than that wait', () => {
    const base = step('create', 'DEPLOY', stackAt('create'));
    const started = 1_000_000;
    const running = {
      ...base,
      phase: { ...base.phase, status: 'running' as const, startedAt: started },
      count: { done: 18, total: 19 }
    };
    const database = { expectedSeconds: 600 } as Parameters<typeof stepShare>[1];
    // One minute into a ten-minute database, with all but one resource made.
    expect(stepShare(running, database, started + 60_000)).toBeCloseTo(0.1);
    // Few resources made yet: the count is the smaller share.
    expect(stepShare({ ...running, count: { done: 1, total: 19 } }, database, started + 300_000)).toBeCloseTo(1 / 19);
    // Later than usual is not done.
    expect(stepShare(running, database, started + 3_600_000)).toBeCloseTo(18 / 19);
    expect(stepShare({ ...running, count: { done: 19, total: 20 } }, database, started + 3_600_000)).toBe(0.95);
    // Nothing slow left: the count alone.
    expect(stepShare(running, undefined, started + 60_000)).toBeCloseTo(18 / 19);
  });

  it('says what each build made, from its outcome', () => {
    expect(step('create', 'BUILD_AND_PACKAGE').parts.map((row) => [row.name, row.status, row.made?.kind])).toEqual([
      ['api', 'done', 'artifact'],
      ['worker', 'done', 'artifact']
    ]);
  });

  it('waits for the slowest AWS resource and says how long AWS usually takes with it', () => {
    const records = captured('create');
    const running = records.findIndex(
      (record) =>
        record.type === 'resource' &&
        (record as { logicalId?: string }).logicalId === 'WorkerService' &&
        record.status === 'in-progress'
    );
    const model = modelOf('create', running + 1);
    const deploy = deploySteps(model, { resources: CAPTURE_RESOURCES, update: false }).find(
      (each) => each.phase.id === 'DEPLOY'
    )!;
    const worker = deploy.parts.find((row) => row.name === 'worker')!;
    expect(worker.status).toBe('running');
    expect(worker.waitsFor?.id).toBe('WorkerService');
    expect(stepNote(deploy, model, Date.parse(records[running]!.ts!)).detail).toBe(
      'AWS usually needs about 5 min for the containers.'
    );
  });

  it('keeps a name written in capitals as it is inside the sentence', () => {
    expect(midSentence('Database server')).toBe('database server');
    expect(midSentence('CDN')).toBe('CDN');
    expect(midSentence('TLS certificate')).toBe('TLS certificate');
    expect(midSentence('CloudFront distribution')).toBe('CloudFront distribution');
    expect(midSentence('Redis')).toBe('Redis');
  });

  it('turns the rows of the stack step into the states of the picture', () => {
    const model = modelOf('create');
    const steps = stepsOf('create');
    expect(partStatuses(steps, CAPTURE_RESOURCES, 'succeeded', false, model)).toEqual({
      api: 'ready',
      worker: 'ready'
    });
  });
});

describe('the steps of an update that only changes code', () => {
  it('lists each resource with the code it updated, without a stack operation', () => {
    const deploy = step('update', 'DEPLOY');
    expect(deploy.parts.map((row) => [row.name, row.status, row.aws.length])).toEqual([
      ['api', 'done', 0],
      ['worker', 'done', 0]
    ]);
    expect(deploy.count).toEqual({ done: 3, total: 3 });
  });
});

describe('the steps of an update that failed', () => {
  it('fails only the resource AWS failed, and stops the ones AWS cancelled or never finished', () => {
    const deploy = step('failure', 'DEPLOY');
    expect(deploy.phase.status).toBe('failed');
    expect(deploy.parts.map((row) => [row.name, row.status, row.failure])).toEqual([
      ['api', 'stopped', undefined],
      ['worker', 'stopped', undefined]
    ]);
    expect(deploy.stackOwn.map((resource) => [resource.id, resource.status])).toEqual([
      ['MissingFunctionPermission', 'failed']
    ]);
  });

  it('shows nothing about the rollback, which the CLI does not watch', () => {
    expect(step('failure', 'POST_DEPLOY').phase.status).toBe('skipped');
    expect(modelOf('failure').stack?.action).toBe('update');
  });
});

const at = (second: number) => new Date(Date.UTC(2026, 11, 18, 10, 0, second)).toISOString();

/** A web app's build, the way the CLI reports one: its group, and a group per function with that function's build. */
const webAppBuild = (): DeployRecord[] => {
  const build = { phase: 'BUILD_AND_PACKAGE', eventType: 'PACKAGE_WORKLOAD', group: true };
  const records: DeployRecord[] = [
    { type: 'phase', ts: at(0), phase: 'BUILD_AND_PACKAGE', status: 'running' },
    { type: 'plan', ts: at(0), id: 'p', phase: 'BUILD_AND_PACKAGE', eventType: 'PACKAGE_ARTIFACTS', status: 'pending' },
    { type: 'plan', ts: at(0), id: 'web', parentId: 'p', ...build, subject: { resource: 'web' }, status: 'pending' }
  ];
  for (const part of ['serverFunction', 'imageFunction']) {
    const subject = { resource: 'web', part };
    const code = { id: `web.${part}:code`, parentId: `web.${part}`, phase: 'BUILD_AND_PACKAGE', subject };
    records.push(
      { type: 'plan', ts: at(1), id: `web.${part}`, parentId: 'web', ...build, subject, status: 'pending' },
      { type: 'event', ts: at(1), ...code, eventType: 'BUILD_CODE', status: 'started' }
    );
    if (part !== 'serverFunction') continue;
    records.push(
      {
        type: 'event',
        ts: at(2),
        ...code,
        eventType: 'BUILD_CODE',
        status: 'completed',
        result: 'success',
        outcome: { kind: 'artifact', artifact: 'lambda-zip', bytes: 9_800_000 }
      },
      { type: 'plan', ts: at(2), id: `web.${part}`, parentId: 'web', ...build, subject, status: 'success' }
    );
  }
  return records;
};

describe('the parts of a web app', () => {
  it('lists each function built on its own one level down, once', () => {
    const steps = deploySteps(buildDeployModel(webAppBuild()), {
      resources: { web: { type: 'nextjs-web', properties: {} } },
      update: false
    });
    const [web] = steps.find((each) => each.phase.id === 'BUILD_AND_PACKAGE')!.parts;
    expect(web?.status).toBe('running');
    expect(web?.parts.map((part) => [part.name, part.status, part.parts.length])).toEqual([
      ['serverFunction', 'done', 0],
      ['imageFunction', 'running', 0]
    ]);
  });
});

describe("AWS's reasons", () => {
  it('drop the handler wrapper and the codes', () => {
    expect(
      awsReason(
        'Resource handler returned message: "Error occurred during operation \'ECS Deployment Circuit Breaker was triggered\'." (HandlerErrorCode: GeneralServiceException)'
      )
    ).toBe("Error occurred during operation 'ECS Deployment Circuit Breaker was triggered'.");
    expect(awsReason('Resource update cancelled')).toBe('Resource update cancelled');
  });
});
