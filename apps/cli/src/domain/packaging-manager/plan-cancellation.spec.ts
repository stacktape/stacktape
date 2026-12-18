import { afterEach, expect, test } from 'bun:test';
import { pendingOperations } from '@application-services/command-lifecycle/pending-operations';
import { operationProgress } from '@application-services/operation-manager';
import { configManager } from '@domain-services/config-manager';
import { packagingManager } from '@domain-services/packaging-manager';

/**
 * A deploy declares its packaging before anything is built and runs it later (`planAllWorkloads`). When an unhandled
 * error cancels the command's pending operations, the deploy that awaits the packaging must stop, as it did when it
 * awaited `packageAllWorkloads` itself.
 */

const overridden: string[] = [];
const configure = (values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(configManager, key, { configurable: true, value });
    overridden.push(key);
  }
};

afterEach(() => {
  for (const key of overridden.splice(0)) delete (configManager as unknown as Record<string, unknown>)[key];
});

test('a cancelled command rejects the planned packaging while a build still runs', async () => {
  configure({
    deploymentContext: { command: 'deploy' },
    instrumentedLambdaFunctions: [],
    allUserCodeLambdas: [],
    containersToPackage: [],
    agentCoreRuntimesRequiringPackaging: [],
    nextjsWebs: [],
    astroWebs: [],
    nuxtWebs: [],
    sveltekitWebs: [],
    solidstartWebs: [],
    tanstackWebs: [],
    remixWebs: [],
    // The only packaging job: a frontend build that takes a while.
    hostingBuckets: [{ name: 'web', build: { command: 'sleep 1' } }]
  });
  const plan = packagingManager.planAllWorkloads(
    operationProgress.declare({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging workloads' }),
    { commandCanUseCache: false }
  );
  const packaging = plan.run();
  const settled = packaging.then(
    () => 'fulfilled',
    () => 'rejected'
  );
  await Bun.sleep(50);

  const failure = new Error('Unhandled rejection elsewhere in the command');
  pendingOperations.cancelAll(failure);

  expect(await Promise.race([settled, Bun.sleep(500).then(() => 'still running')])).toBe('rejected');
  await expect(packaging).rejects.toBe(failure);
});
