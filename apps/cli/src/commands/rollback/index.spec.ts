import { describe, expect, test } from 'bun:test';

import { executeRollbackOperation } from './index';

describe('rollback capacity check', () => {
  // Verifying a release can copy a missing image into the repository, so a refused release must stop before it.
  test('a refused release stops before any artifact is verified, copied or deployed', async () => {
    const calls: string[] = [];
    const refusal = Object.assign(new Error('refused'), { code: 'ROLLBACK_SPOT_ON_PRODUCTION_STAGE' });
    const record =
      (name: string) =>
      async (..._args: unknown[]): Promise<unknown> => {
        calls.push(name);
        return {};
      };
    await expect(
      executeRollbackOperation({
        holdLock: async () => {
          calls.push('holdLock');
          return { confirm: async () => {}, release: async () => {} } as never;
        },
        checkSpotCapacity: async (targetVersion) => {
          calls.push(`check:${targetVersion}`);
          throw refusal;
        },
        confirmWorkflowRuns: async () => {
          calls.push('confirmWorkflowRuns');
          return { abort: false };
        },
        args: { targetVersion: 'v000001' },
        deployedStackOverview: { getStackMetadata: () => undefined } as never,
        deploymentArtifacts: {
          availablePreviousVersions: ['v000001'],
          ensureNoReleaseSinceStart: record('ensureNoReleaseSinceStart'),
          prepareRollbackTemplate: record('prepareRollbackTemplate'),
          restoreBucketSyncFromManifest: record('restoreBucketSyncFromManifest'),
          tagRestoredFunctions: record('tagRestoredFunctions'),
          verifyArtifactsForVersion: record('verifyArtifactsForVersion')
        } as never,
        progress: { setPhase: () => {} } as never,
        stack: {
          deployStackForRollback: record('deployStackForRollback'),
          lastVersion: 'v000002',
          nextVersion: 'v000003'
        },
        stackName: 'project-main',
        tui: {
          createSpinner: () => ({ error: () => {}, success: () => {} }),
          info: () => {},
          prettyStackName: (name: string) => name,
          warn: () => {}
        }
      })
    ).rejects.toBe(refusal);
    expect(calls).toEqual(['holdLock', 'ensureNoReleaseSinceStart', 'check:v000001']);
  });

  // Where Stacktape's access is limited, a failed rollback must return to a template whose roles have the boundary.
  test('the deployed roles get the boundary in their own step before the rollback deploys', async () => {
    const calls: string[] = [];
    const stop = new Error('stop after the boundary step');
    const record =
      (name: string, result: unknown = {}) =>
      async (..._args: unknown[]): Promise<unknown> => {
        calls.push(name);
        return result;
      };
    await expect(
      executeRollbackOperation({
        holdLock: async () => ({ confirm: record('confirmLock'), release: async () => {} }) as never,
        checkSpotCapacity: async () => {
          calls.push('checkSpotCapacity');
        },
        confirmWorkflowRuns: async () => ({ abort: false }),
        addBoundaryToDeployedRoles: async () => {
          calls.push('addBoundary');
          throw stop;
        },
        args: { targetVersion: 'v000001' },
        deployedStackOverview: { getStackMetadata: () => undefined } as never,
        deploymentArtifacts: {
          availablePreviousVersions: ['v000001'],
          ensureNoReleaseSinceStart: record('ensureNoReleaseSinceStart'),
          prepareRollbackTemplate: record('prepareRollbackTemplate', {
            templateUrl: 'https://template',
            template: { Resources: {} }
          }),
          restoreBucketSyncFromManifest: record('restoreBucketSyncFromManifest'),
          tagRestoredFunctions: record('tagRestoredFunctions'),
          verifyArtifactsForVersion: record('verifyArtifactsForVersion')
        } as never,
        progress: { setPhase: () => {} } as never,
        stack: {
          deployStackForRollback: record('deployStackForRollback'),
          lastVersion: 'v000002',
          nextVersion: 'v000003'
        },
        stackName: 'project-main',
        tui: {
          createSpinner: () => ({ error: () => {}, success: () => {} }),
          info: () => {},
          prettyStackName: (name: string) => name,
          warn: () => {}
        }
      })
    ).rejects.toBe(stop);
    expect(calls.slice(calls.indexOf('prepareRollbackTemplate'))).toEqual([
      'prepareRollbackTemplate',
      'confirmLock',
      'addBoundary'
    ]);
  });
});
