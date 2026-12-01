import { describe, expect, test } from 'bun:test';
import { applyStop, type LeverClients, restoreStop } from './levers';

/** Records each call with whether a confirm came right before it, and the signal it got. */
const recorder = () => {
  const calls: { name: string; confirmedJustBefore: boolean; signal: unknown }[] = [];
  let confirmed = false;
  const signal = new AbortController().signal;
  const sender = {
    send: async (command: { constructor: { name: string } }, options?: { abortSignal?: AbortSignal }) => {
      const name = command.constructor.name.replace(/Command$/, '');
      calls.push({ name, confirmedJustBefore: confirmed, signal: options?.abortSignal });
      confirmed = false;
      if (name === 'GetEventSourceMapping') return { State: 'Disabled' };
      if (name === 'DescribeScalableTargets') return { ScalableTargets: [{ MaxCapacity: 2 }] };
      return {};
    }
  };
  const clients: LeverClients = { lambda: sender, autoScaling: sender, ecs: sender, sqs: sender, cloudWatch: sender };
  const guard = {
    beforeChange: async () => {
      confirmed = true;
    },
    signal: () => signal
  };
  return { calls, clients, guard, signal };
};

describe('every call that changes a resource', () => {
  test('runs right after a confirm and is bounded by the lease', async () => {
    const { calls, clients, guard, signal } = recorder();
    await applyStop(
      {
        lever: 'disable-trigger',
        mappings: [
          { uuid: 'a', logicalId: 'A', state: 'Enabled' },
          { uuid: 'b', logicalId: 'B', state: 'Enabled' }
        ]
      },
      clients,
      guard
    );
    await restoreStop(
      {
        lever: 'cap-tasks',
        resourceId: 'service/c/s',
        minCapacity: 1,
        maxCapacity: 10,
        suspendedState: {},
        desiredCount: 6,
        serviceArn: 'arn:s',
        clusterArn: 'arn:c',
        cappedAt: 2
      },
      clients,
      guard
    );
    const changes = calls.filter(({ name }) => !/^(Get|Describe|List)/.test(name));
    expect(changes.map(({ name }) => name)).toEqual([
      'UpdateEventSourceMapping',
      'UpdateEventSourceMapping',
      'RegisterScalableTarget',
      'UpdateService'
    ]);
    expect(changes.every(({ confirmedJustBefore, signal: given }) => confirmedJustBefore && given === signal)).toBe(
      true
    );
  });
});
