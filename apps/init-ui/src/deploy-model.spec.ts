import { describe, expect, it } from 'bun:test';
import { captured, modelOf } from './__fixtures__/captures';
import { buildDeployModel, clock, descendantsOf, spokenDuration, type DeployRecord } from './deploy-model';

const statuses = (name: Parameters<typeof modelOf>[0], count?: number) =>
  modelOf(name, count).phases.map((phase) => [phase.id, phase.status]);

/** The index just past the first record that matches. */
const after = (name: Parameters<typeof captured>[0], match: (record: DeployRecord) => boolean) =>
  captured(name).findIndex(match) + 1;

const deployLabel = (name: Parameters<typeof modelOf>[0]) =>
  modelOf(name).phases.find((phase) => phase.id === 'DEPLOY')?.label;

describe('the deploy phases', () => {
  it('lists every phase from the start and takes each state from its phase records', () => {
    expect(statuses('create', 1)).toEqual([
      ['INITIALIZE', 'running'],
      ['BUILD_AND_PACKAGE', 'pending'],
      ['UPLOAD', 'pending'],
      ['DEPLOY', 'pending'],
      ['POST_DEPLOY', 'pending']
    ]);
    expect(statuses('create').every(([, status]) => status === 'done')).toBe(true);
  });

  it('fails the phase CloudFormation failed in, and never ran the ones after it', () => {
    expect(statuses('failure')).toEqual([
      ['INITIALIZE', 'done'],
      ['BUILD_AND_PACKAGE', 'done'],
      ['UPLOAD', 'done'],
      ['DEPLOY', 'failed'],
      ['POST_DEPLOY', 'skipped']
    ]);
  });

  it('names the CloudFormation phase for what it does', () => {
    expect(deployLabel('create')).toBe('Creating AWS resources');
    expect(deployLabel('update')).toBe('Updating AWS resources');
    expect(deployLabel('failure')).toBe('Updating AWS resources');
  });

  it('stops a phase that was running when the deploy stopped', () => {
    const records: DeployRecord[] = [{ type: 'phase', phase: 'BUILD_AND_PACKAGE', status: 'running' }];
    const phase = (stopped: 'succeeded' | 'failed') =>
      buildDeployModel(records, { stopped }).phases.find((each) => each.id === 'BUILD_AND_PACKAGE')?.status;
    expect(phase('failed')).toBe('failed');
    expect(phase('succeeded')).toBe('done');
  });
});

describe('the activities of a deploy', () => {
  it('knows every build and upload from the plan, before any of them starts', () => {
    const planned = after('create', (record) => record.type === 'plan' && record.eventType === 'UPLOAD_IMAGE');
    const model = modelOf('create', planned);
    const subjects = [...model.activities.values()]
      .filter((activity) => activity.subject !== undefined)
      .map((activity) => [activity.eventType, activity.subject?.resource, activity.status]);
    expect(subjects).toEqual([
      ['PACKAGE_WORKLOAD', 'api', 'pending'],
      ['PACKAGE_WORKLOAD', 'worker', 'pending'],
      ['UPLOAD_PACKAGE', 'api', 'pending'],
      ['UPLOAD_IMAGE', 'worker', 'pending']
    ]);
  });

  it('nests steps by their parent, and keeps what each made', () => {
    const model = modelOf('create');
    const packaging = [...model.activities.values()].find((activity) => activity.eventType === 'PACKAGE_ARTIFACTS')!;
    expect(packaging.children.map((id) => model.activities.get(id)?.subject?.resource)).toEqual(['api', 'worker']);
    const worker = model.activities.get(packaging.children[1]!)!;
    expect(worker.status).toBe('success');
    const made = [worker, ...descendantsOf(model, worker.id)].find((activity) => activity.outcome !== undefined);
    expect(made?.outcome).toMatchObject({ kind: 'artifact', artifact: 'container-image' });
  });

  it('marks the hotswap steps of an update with the resource they update', () => {
    const model = modelOf('update');
    const updates = [...model.activities.values()]
      .filter((activity) => activity.phase === 'DEPLOY' && activity.subject !== undefined)
      .map((activity) => [activity.eventType, activity.subject?.resource, activity.status]);
    expect(updates).toEqual([
      ['UPDATE_FUNCTION_CODE', 'api', 'success'],
      ['REGISTER_ECS_TASK_DEFINITION', 'worker', 'success'],
      ['UPDATE_ECS_SERVICE', 'worker', 'success']
    ]);
    expect(model.stack).toBeUndefined();
  });

  it('takes the AWS resources from the stack operation, each with its owner and state', () => {
    const model = modelOf('create');
    expect(model.stack?.action).toBe('create');
    expect(model.resources).toHaveLength(19);
    expect(model.resources.every((resource) => resource.status === 'complete')).toBe(true);
    expect(new Set(model.resources.flatMap((resource) => resource.owner ?? []))).toEqual(new Set(['api', 'worker']));
    expect(model.resources.find((resource) => resource.id === 'WorkerService')?.expectedSeconds).toBe(300);
  });

  it('keeps the reason AWS gave for each resource that failed', () => {
    const failed = modelOf('failure').resources.filter((resource) => resource.status === 'failed');
    expect(failed.map((resource) => [resource.id, resource.owner])).toEqual([['MissingFunctionPermission', undefined]]);
    expect(failed[0]?.reason).toContain('Function not found');
  });

  it('keeps a resource AWS cancelled apart from the one that failed, and writes no error for it', () => {
    const model = modelOf('failure');
    const cancelled = model.resources.filter((resource) => resource.status === 'cancelled');
    expect(cancelled.map((resource) => [resource.id, resource.startedAt])).toEqual([['ApiFunction', undefined]]);
    expect(model.log.some((entry) => entry.level === 'error' && entry.text.includes('ApiFunction'))).toBe(false);
  });
});

describe('the deploy log', () => {
  it('starts a section per phase, in order, and ends with the failed resource and its reason', () => {
    const { log } = modelOf('failure');
    expect(log.filter((entry) => entry.kind === 'section').map((entry) => entry.phase)).toEqual([
      'INITIALIZE',
      'BUILD_AND_PACKAGE',
      'UPLOAD',
      'DEPLOY'
    ]);
    const errors = log.filter((entry) => entry.level === 'error').map((entry) => entry.text);
    expect(
      errors.some((text) => text.includes('MissingFunctionPermission') && text.includes('Function not found'))
    ).toBe(true);
  });

  it('puts the build output under the resource that printed it, and keeps its last line on the build', () => {
    const records: DeployRecord[] = [
      { type: 'phase', phase: 'BUILD_AND_PACKAGE', status: 'running' },
      {
        type: 'plan',
        id: 'web',
        phase: 'BUILD_AND_PACKAGE',
        eventType: 'PACKAGE_WORKLOAD',
        subject: { resource: 'web' },
        group: true,
        status: 'pending'
      },
      {
        type: 'event',
        id: 'web:1',
        parentId: 'web',
        phase: 'BUILD_AND_PACKAGE',
        eventType: 'BUILD_CODE',
        status: 'started'
      },
      { type: 'output', id: 'web:1', lines: ['Compiling…', '', 'Compiled in 4.2 s'] }
    ];
    const model = buildDeployModel(records);
    const output = model.log.filter((entry) => entry.level === 'output');
    expect(output.map((entry) => [entry.source, entry.text])).toEqual([
      ['web', 'Compiling…'],
      ['web', 'Compiled in 4.2 s']
    ]);
    expect(model.activities.get('web:1')?.lastOutput).toBe('Compiled in 4.2 s');
  });
});

describe('times', () => {
  it('says a duration aloud and runs a clock', () => {
    expect(spokenDuration(400)).toBe('<1 s');
    expect(spokenDuration(4200)).toBe('4 s');
    expect(spokenDuration(72_000)).toBe('1 min 12 s');
    expect(spokenDuration(180_000)).toBe('3 min');
    expect(clock(42_000)).toBe('0:42');
    expect(clock(3_725_000)).toBe('1:02:05');
  });
});
