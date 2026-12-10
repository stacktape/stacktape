import { afterEach, beforeEach, expect, test } from 'bun:test';
import { globalStateManager } from '@application-services/global-state-manager';
import { operationReporter, operationSession } from '@application-services/operation-manager';
import { configManager } from '@domain-services/config-manager';
import type { ResolvedReleaseCommand } from '@domain-services/config-manager/utils/release-commands';
import { packagingManager } from '@domain-services/packaging-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { resetAwsClockSync } from '@utils/time';
import { planReleaseCommands, startReleaseCommandLogs } from '.';

const release = {
  workload: {
    name: 'api',
    nameChain: ['api'],
    configParentResourceType: 'web-service',
    containers: [{ name: 'service-container', essential: true, packaging: { type: 'buildpack', properties: {} } }]
  },
  command: 'npx prisma migrate deploy',
  runWhenChanged: [],
  timeoutSeconds: 60,
  containerName: 'service-container'
} as unknown as ResolvedReleaseCommand;

const stubbed: [object, string][] = [];
const stub = (target: object, key: string, value: unknown) => {
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  stubbed.push([target, key]);
};
const originalFetch = globalThis.fetch;
let logEvents: { eventId: string; message: string }[] = [];

beforeEach(() => {
  operationSession.reset({ preset: 'deploy', showPhaseHeaders: true });
  // The AWS clock check fails closed, so the logs are read from the local time.
  globalThis.fetch = (async () => {
    throw new Error('no network in tests');
  }) as unknown as typeof fetch;
  resetAwsClockSync();
  stub(globalStateManager, 'targetStack', { projectName: 'my-app', stage: 'dev', stackName: 'my-app-dev' });
  stub(configManager, 'releaseCommands', [release]);
  stub(packagingManager, 'getPackagingOutputForJob', () => ({ digest: 'sha256:c04be7d9' }));
  stub(awsSdkManager, 's3', { getObjectIfExists: async () => undefined });
  stub(awsSdkManager, 'observability', { filterLogEventsPage: async () => ({ events: logEvents }) });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAwsClockSync();
  for (const [target, key] of stubbed.splice(0)) Reflect.deleteProperty(target, key);
  logEvents = [];
});

// The log lines were messages, which the deploy dashboard does not show, so they appeared only after the deploy ended.
test('prints release command log lines as output of the running activity, and as messages once it ended', async () => {
  await planReleaseCommands({ skip: false, stackExists: false, bucketName: 'my-app-dev-deployment-bucket' });
  operationReporter.startEvent({ eventType: 'RUN_RELEASE_COMMAND', description: 'Running release command' });
  logEvents = [{ eventId: '1', message: 'Applying migration `20261208094512_invoice_status_required`\n' }];
  const logs = await startReleaseCommandLogs({ eventType: 'RUN_RELEASE_COMMAND' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  operationReporter.finishEvent({ eventType: 'RUN_RELEASE_COMMAND', status: 'error' });
  logEvents = [...logEvents, { eventId: '2', message: 'Error: P3018' }];
  await logs.stop();

  const records = operationSession.journal.replay();
  const output = records.filter((record) => record.type === 'activity-output');
  expect(output.map((record) => (record.type === 'activity-output' ? record.lines : []))).toEqual([
    ['[release api] Applying migration `20261208094512_invoice_status_required`']
  ]);
  const messages = records.flatMap((record) => (record.type === 'message' ? [record.message] : []));
  expect(messages).toContain('[release api] Error: P3018');
  expect(messages.some((message) => message.includes('Applying migration'))).toBe(false);
}, 20_000);
