import { describe, expect, test } from 'bun:test';
import { stopRunsUntilNoneRemain } from './stage-features';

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
});
