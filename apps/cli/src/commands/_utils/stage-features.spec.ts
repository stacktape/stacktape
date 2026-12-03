import { describe, expect, test } from 'bun:test';
import { CliError } from '@utils/errors';
import {
  refuseRunsLeftGoing,
  releaseLeftDeployed,
  RUN_START_DRAIN_MS,
  runStartDrainLeftMs,
  stopRunsUntilNoneRemain
} from './stage-features';

/** Runs in progress, as Lambda lists them a page at a time. */
const workflow = (count: number, pageSize = 50) => {
  const open = new Set(Array.from({ length: count }, (_value, index) => `run-${index}`));
  return {
    open,
    list: async () => [...open].slice(0, pageSize).map((DurableExecutionArn) => ({ DurableExecutionArn }))
  };
};

describe('ending the runs of an internal workflow before it is removed', () => {
  test('goes through every page, not only the first', async () => {
    const { open, list } = workflow(120);
    const remaining = await stopRunsUntilNoneRemain({
      list,
      stop: async (runArn) => {
        open.delete(runArn);
      }
    });
    expect(remaining).toBe(0);
    expect(open.size).toBe(0);
  });

  test('a throttled stop is tried again, and is not taken for a run that ended', async () => {
    const { open, list } = workflow(3);
    let throttled = 2;
    const waits: number[] = [];
    const remaining = await stopRunsUntilNoneRemain({
      list,
      stop: async (runArn) => {
        if (runArn === 'run-1' && throttled-- > 0)
          throw Object.assign(new Error('Rate exceeded'), { name: 'TooManyRequestsException' });
        open.delete(runArn);
      },
      wait: async (ms) => {
        waits.push(ms);
      }
    });
    expect(remaining).toBe(0);
    expect(waits).toEqual([500, 1000]);
  });

  test('a run that ended by itself counts as ended, although stopping it fails', async () => {
    const { open, list } = workflow(2);
    const remaining = await stopRunsUntilNoneRemain({
      list,
      stop: async (runArn) => {
        // It finished between the listing and the stop.
        open.delete(runArn);
        throw Object.assign(new Error('The run is not running'), { name: 'ResourceConflictException' });
      },
      wait: async () => {}
    });
    expect(remaining).toBe(0);
  });

  test('says how many runs are left when they cannot be stopped', async () => {
    const { list } = workflow(4);
    const remaining = await stopRunsUntilNoneRemain({
      list,
      stop: async () => {
        throw Object.assign(new Error('not allowed'), { name: 'AccessDeniedException' });
      },
      rounds: 3,
      wait: async () => {}
    });
    expect(remaining).toBe(4);
  });

  test('runs that cannot be stopped stop the command; STP_STAGE_FORCE lets it go on with a warning', () => {
    const warnings: string[] = [];
    const left = { remaining: 2, stpResourceName: 'stp_spendStop', stackName: 'shop-production' };
    let refused: unknown;
    try {
      refuseRunsLeftGoing({ ...left, force: false, warn: (message) => warnings.push(message) });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(CliError);
    expect((refused as CliError).code).toBe('STAGE_RUNS_NOT_STOPPED');
    expect((refused as CliError).hints).toEqual([
      'Run the command again in a minute.',
      'To go on anyway (an urgent fix), run the command again with STP_STAGE_FORCE=shop-production. A run left going changes nothing more, because the reconcile moved the stage on, and fails once its workflow is removed.'
    ]);
    refuseRunsLeftGoing({ ...left, force: true, warn: (message) => warnings.push(message) });
    expect(warnings).toEqual([
      '2 runs of stp_spendStop could not be stopped. A run left going changes nothing more, because the reconcile moved the stage on, and fails once its workflow is removed. STP_STAGE_FORCE is set, so the command goes on.'
    ]);
  });
});

describe('a run the stage check started just before the command took the lease', () => {
  test('is waited for before the runs are listed, and not longer than needed', () => {
    // The check looked at the lease, saw it free, and its start request is on the way.
    expect(runStartDrainLeftMs({ leaseHeldForMs: 0 })).toBe(RUN_START_DRAIN_MS);
    expect(runStartDrainLeftMs({ leaseHeldForMs: 5000 })).toBe(RUN_START_DRAIN_MS - 5000);
    // A reconcile that took a while has covered the wait already.
    expect(runStartDrainLeftMs({ leaseHeldForMs: 60_000 })).toBe(0);
  });
});

describe('which release a CloudFormation rollback left deployed', () => {
  test('the release the stage check names', async () => {
    expect(await releaseLeftDeployed(async () => ({ STP_STAGE_SETTINGS_REVISION: 'abc123', OTHER: 'x' }))).toEqual({
      kind: 'revision',
      settingsRevision: 'abc123'
    });
  });

  test('no feature, only when AWS says the stage check does not exist', async () => {
    expect(await releaseLeftDeployed(async () => null)).toEqual({ kind: 'none' });
  });

  test('a read that failed says nothing, so the guard of a live feature is not removed', async () => {
    for (const name of ['TooManyRequestsException', 'AccessDeniedException', 'TimeoutError']) {
      expect(
        await releaseLeftDeployed(async () => {
          throw Object.assign(new Error('failed'), { name });
        })
      ).toEqual({ kind: 'unknown', reason: name });
    }
    expect((await releaseLeftDeployed(async () => ({}))).kind).toBe('unknown');
  });
});
