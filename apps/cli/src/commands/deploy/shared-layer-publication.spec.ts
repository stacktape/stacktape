import { afterEach, beforeEach, expect, test } from 'bun:test';
import { operationProgress, operationSession, type OperationActivity } from '@application-services/operation-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { createSharedLayerPublication, type FastDeployPlan } from './fast-deploy';

/**
 * A fast deploy publishes a changed shared layer as soon as its upload is done, while the other uploads go on. The
 * uploads finish without waiting for it; its activity must still end with its own result.
 */

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

const plan = {
  functions: [{ changedLayers: [{ layerNumber: 1 }] }],
  layers: [
    { layerNumber: 1, cfLogicalName: 'SharedLayer1', layerName: 'shared-1', identity: 'abc', s3Key: 'layer-1.zip' }
  ]
} as unknown as FastDeployPlan;

let lookup = deferred<{ arn: string; description?: string }[]>();
let publication = deferred<{ LayerVersionArn: string }>();

beforeEach(() => {
  operationProgress.setSilentMode(false);
  operationSession.reset({ preset: 'deploy', showPhaseHeaders: true });
  lookup = deferred();
  publication = deferred();
  // The Lambda client of an initialized SDK manager: only the two calls a publication makes.
  Object.defineProperty(awsSdkManager, 'lambda', {
    configurable: true,
    value: { listLayerVersions: () => lookup.promise, publishLayerVersion: () => publication.promise }
  });
});

afterEach(() => {
  delete (awsSdkManager as unknown as Record<string, unknown>).lambda;
});

const publishActivities = (): OperationActivity[] =>
  Object.values(operationSession.store.getSnapshot().activities).filter(
    ({ eventType }) => eventType === 'PUBLISH_LAYER_VERSION'
  );

test('a publication still running when the uploads finish ends with its own error', async () => {
  const uploads = operationProgress.start({ kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS', title: 'Uploading' });
  const publications = createSharedLayerPublication(plan);
  publications.onLayerUploaded(1, uploads);
  lookup.resolve([]);
  await Bun.sleep(0);
  expect(publishActivities().map(({ status }) => status)).toEqual(['running']);

  uploads.succeed({ message: 'Deployment artifacts uploaded' });
  expect(publishActivities().map(({ status }) => status)).toEqual(['running']);

  publication.reject(new Error('Layer object not found'));
  await expect(publications.wait()).rejects.toThrow('Layer object not found');
  expect(publishActivities()).toMatchObject([
    { status: 'error', error: 'Layer object not found', parentActivityId: uploads.id }
  ]);
});

test('a publication that begins after the uploads finished is still reported', async () => {
  const uploads = operationProgress.start({ kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS', title: 'Uploading' });
  const publications = createSharedLayerPublication(plan);
  publications.onLayerUploaded(1, uploads);
  uploads.succeed();

  lookup.resolve([]);
  publication.resolve({ LayerVersionArn: 'arn:aws:lambda:eu-west-1:123456789012:layer:shared-1:7' });
  expect(await publications.wait()).toEqual(new Map([[1, 'arn:aws:lambda:eu-west-1:123456789012:layer:shared-1:7']]));
  expect(publishActivities()).toMatchObject([{ status: 'success', parentActivityId: uploads.id }]);
});
