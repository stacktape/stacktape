import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// The real modules, loaded before the mocks below replace them, so a mock keeps every export it does not replace.
import * as realBundler from '@stacktape/packaging/split-bundler/bundler';
import * as realArchive from './timed-archive';
import { operationProgress, operationSession } from '@application-services/operation-manager';
import { configManager } from '@domain-services/config-manager';
import { packagingManager } from '@domain-services/packaging-manager';
import { fsPaths } from 'src/config/runtime-paths';

/**
 * Functions packaged in one split build each end their own group. When one of them fails at its own step, after the
 * shared build, the others that finished stay successful.
 */

const FUNCTIONS = ['orders', 'payments'] as const;
const FAILING = 'payments';

// Module mocks last for the whole process, which other spec files can share: outside this test they are the real
// functions.
let active = false;

// The shared build: each function's bundle as the bundler leaves it, with nothing shared.
mock.module('@stacktape/packaging/split-bundler/bundler', () => ({
  ...realBundler,
  buildSplitBundle: async (options: Parameters<typeof realBundler.buildSplitBundle>[0]) => {
    if (!active) return realBundler.buildSplitBundle(options);
    const { entrypoints } = options;
    for (const { distFolderPath } of entrypoints) {
      await mkdir(distFolderPath, { recursive: true });
      await writeFile(join(distFolderPath, 'index.mjs'), 'export const handler = async () => ({ ok: true });\n');
    }
    return {
      lambdaOutputs: new Map(
        entrypoints.map(({ name }) => [
          name,
          { externalDependencies: [], productionDependencies: [], resolvedModules: [] }
        ])
      ),
      chunkAnalysis: [],
      layerAssignment: { layeredChunks: [], unLayeredChunks: [], layers: [], totalBytesSaved: 0 },
      chunks: new Map(),
      sharedChunkCount: 0,
      timings: {}
    };
  }
}));
// One function's archive fails.
mock.module('./timed-archive', () => ({
  ...realArchive,
  archiveItem: async (input: Parameters<typeof realArchive.archiveItem>[0]) => {
    if (!active) return realArchive.archiveItem(input);
    const { absoluteSourcePath } = input;
    if (absoluteSourcePath.includes(FAILING)) throw new Error(`ENOSPC: no space left on device, write`);
    await writeFile(`${absoluteSourcePath}.zip`, 'zip');
    return `${absoluteSourcePath}.zip`;
  }
}));

let buildFolder = '';
const overridden: string[] = [];
const configure = (values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(configManager, key, { configurable: true, value });
    overridden.push(key);
  }
};

beforeEach(async () => {
  active = true;
  operationProgress.setSilentMode(false);
  operationSession.reset({ preset: 'deploy', showPhaseHeaders: false });
  buildFolder = await mkdtemp(join(tmpdir(), 'stp-split-failure-'));
  spyOn(fsPaths, 'absoluteBuildFolderPath').mockReturnValue(buildFolder);
});

afterEach(async () => {
  active = false;
  mock.restore();
  for (const key of overridden.splice(0)) delete (configManager as unknown as Record<string, unknown>)[key];
  await rm(buildFolder, { recursive: true, force: true });
});

test('a function that fails at its own step fails alone; the one that finished stays successful', async () => {
  configure({
    deploymentContext: { command: 'deploy' },
    instrumentedLambdaFunctions: [],
    allUserCodeLambdas: FUNCTIONS.map((name) => ({
      name,
      type: 'function',
      packaging: { type: 'js-bundle', properties: { entryfilePath: `src/${name}.ts` } }
    })),
    containersToPackage: [],
    agentCoreRuntimesRequiringPackaging: [],
    nextjsWebs: [],
    astroWebs: [],
    nuxtWebs: [],
    sveltekitWebs: [],
    solidstartWebs: [],
    tanstackWebs: [],
    remixWebs: [],
    hostingBuckets: []
  });
  const plan = packagingManager.planAllWorkloads(
    operationProgress.declare({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging workloads' }),
    { commandCanUseCache: false }
  );
  await expect(plan.run()).rejects.toThrow('ENOSPC');

  const activities = Object.values(operationSession.store.getSnapshot().activities);
  const groupOf = (name: string) =>
    activities.find((activity) => activity.eventType === 'PACKAGE_WORKLOAD' && activity.subject?.resource === name)!;
  const stepOf = (name: string) =>
    activities.find(
      (activity) => activity.eventType === 'BUILD_CODE' && activity.parentActivityId === groupOf(name).id
    )!;

  expect(groupOf('orders').status).toBe('success');
  expect(stepOf('orders').status).toBe('success');
  expect(groupOf(FAILING)).toMatchObject({ status: 'error', error: 'ENOSPC: no space left on device, write' });
  expect(stepOf(FAILING)).toMatchObject({ status: 'error', error: 'ENOSPC: no space left on device, write' });
});
