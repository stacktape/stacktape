import { describe, expect, it } from 'bun:test';
import type { ConfigResources } from '../../config-resources';
import { buildDeployModel, type DeployEvent } from '../../deploy-model';
import { isBuilt, partOfJob, phaseWork } from './phase-parts';

const resources: ConfigResources = {
  mainDatabase: { type: 'relational-database', properties: {} },
  worker: { type: 'worker-service', properties: { packaging: { type: 'stacktape-image-buildpack' } } },
  api: { type: 'web-service', properties: { packaging: { type: 'custom-dockerfile' } } },
  broker: { type: 'private-service', properties: { packaging: { type: 'prebuilt-image' } } },
  site: { type: 'hosting-bucket', properties: { build: { command: 'npm run build' } } }
};

const job = (
  phase: string,
  eventType: string,
  status: 'started' | 'completed',
  instanceId: string,
  message = eventType
): DeployEvent => ({
  type: 'event',
  phase,
  eventType,
  status,
  instanceId,
  message,
  parentEventType: phase === 'UPLOAD' ? 'UPLOAD_DEPLOYMENT_ARTIFACTS' : 'PACKAGE_ARTIFACTS'
});
const build = (...rest: [eventType: string, status: 'started' | 'completed', instanceId: string, message?: string]) =>
  job('BUILD_AND_PACKAGE', ...rest);
const upload = (...rest: [eventType: string, status: 'started' | 'completed', instanceId: string, message?: string]) =>
  job('UPLOAD', ...rest);
const line = (instanceId: string, text: string): DeployEvent => ({ type: 'output', instanceId, lines: [text] });
const step = (eventType: string, status: 'started' | 'completed' = 'completed'): DeployEvent => ({
  type: 'event',
  phase: 'BUILD_AND_PACKAGE',
  eventType,
  status,
  message: eventType
});

const workOf = (events: DeployEvent[], phaseId = 'BUILD_AND_PACKAGE', stopped?: 'succeeded' | 'failed') => {
  const model = buildDeployModel(events, [], stopped);
  return phaseWork(
    model.phases.find((phase) => phase.id === phaseId)!,
    model,
    resources
  );
};
const statuses = (work: ReturnType<typeof workOf>) => work.parts.map((part) => [part.name, part.status]);

describe('the parts a phase works on', () => {
  it('are what the project’s own code becomes, in the order of every other list', () => {
    expect(Object.keys(resources).filter((name) => isBuilt(resources[name]!))).toEqual(['worker', 'api', 'site']);
    expect(isBuilt({ type: 'hosting-bucket', properties: { uploadDirectoryPath: 'public' } })).toBe(false);
    expect(isBuilt({ type: 'nextjs-web', properties: {} })).toBe(true);
    expect(
      isBuilt({ type: 'batch-job', properties: { container: { packaging: { type: 'custom-dockerfile' } } } })
    ).toBe(true);
  });

  it('belong to the job the CLI names, whatever it adds to the name', () => {
    const names = ['api', 'apiWorker', 'api-jobs'];
    expect(partOfJob('api-service-container', names)).toBe('api');
    expect(partOfJob('apiworker-service-container', names)).toBe('apiWorker');
    expect(partOfJob('api-jobs-service-container', names)).toBe('api-jobs');
    expect(partOfJob('api.serverFunction', names)).toBe('api');
    expect(partOfJob('shared-layer', names)).toBeUndefined();
  });

  it('are all listed before the first one starts, and keep their places until all are done', () => {
    const order = ['site', 'api', 'worker'];
    const events = [
      step('INSTALL_DEPENDENCIES'),
      build('BUILD_IMAGE', 'started', 'worker-service-container'),
      build('BUILD_HOSTING_BUCKET', 'started', 'site'),
      build('BUILD_HOSTING_BUCKET', 'completed', 'site', 'Built 38 files · 1.9 MB'),
      build('BUILD_IMAGE', 'started', 'api-service-container'),
      build('BUILD_IMAGE', 'completed', 'worker-service-container', 'Container image · 90 MB'),
      build('BUILD_IMAGE', 'completed', 'api-service-container', 'Container image · 228 MB'),
      step('RESOLVE_CONFIG')
    ];
    for (let count = 1; count <= events.length; count += 1) {
      const work = workOf(events.slice(0, count));
      expect(work.parts.map((part) => part.name)).toEqual(order);
      expect(work.before.map((one) => one.label)).toEqual(['Dependencies']);
    }
    expect(statuses(workOf(events.slice(0, 1)))).toEqual(order.map((name) => [name, 'pending']));
    expect(statuses(workOf(events.slice(0, 4)))).toEqual([
      ['site', 'done'],
      ['api', 'pending'],
      ['worker', 'running']
    ]);
    const finished = workOf(events);
    expect(finished.parts.map((part) => part.made)).toEqual([
      'Built 38 files · 1.9 MB',
      'Container image · 228 MB',
      'Container image · 90 MB'
    ]);
    expect(finished.after.map((one) => one.label)).toEqual(['CloudFormation template']);
  });

  it('say the latest line of their own output while they run', () => {
    const work = workOf([
      build('BUILD_IMAGE', 'started', 'api-service-container'),
      build('BUILD_IMAGE', 'started', 'worker-service-container'),
      line('api-service-container', '#1 load'),
      line('worker-service-container', '#7 other'),
      line('api-service-container', '  #2 RUN npm ci')
    ]);
    expect(work.parts.map((part) => [part.name, part.output])).toEqual([
      ['site', undefined],
      ['api', '#2 RUN npm ci'],
      ['worker', '#7 other']
    ]);
  });

  it('leave out of the upload what is not uploaded in it', () => {
    const work = workOf(
      [
        build('CALCULATE_CHECKSUM', 'completed', 'worker-service-container', 'Unchanged (reused from previous deploy)'),
        build('BUILD_IMAGE', 'completed', 'api-service-container', 'Container image · 228 MB'),
        upload('UPLOAD_IMAGE', 'started', 'api-service-container')
      ],
      'UPLOAD'
    );
    // The static site's files go to its bucket after AWS made it, and the worker's image is already there.
    expect(statuses(work)).toEqual([['api', 'running']]);
  });

  it('are only what was reported once the phase is over', () => {
    const events = [build('BUILD_IMAGE', 'started', 'api-service-container')];
    expect(statuses(workOf(events, 'BUILD_AND_PACKAGE', 'failed'))).toEqual([['api', 'failed']]);
  });
});
