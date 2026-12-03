import { describe, expect, test } from 'bun:test';
import type { SpendPlan, SpendStopBefore, SpendSubject } from './contract';
import {
  applyStop,
  type ChangeGuard,
  createExpirySchedule,
  directMutate,
  LeverCallRefusedError,
  type LeverClients,
  LeverOutcomeUnknownError,
  LeverRefusedError,
  otherWaysIn,
  readBefore,
  restoreStop,
  retentionHeadroomHours,
  sleepingServices,
  stopStatus
} from './levers';
import type { FeatureState } from '../stage-runtime/stage-state';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 3_600_000;
/** An event that started ten minutes before `NOW`. */
const RECENT = NOW - 10 * 60_000;

type Handler = (input: Record<string, any>) => unknown;

/** A fake AWS that answers each command with its handler and records the calls, with whether `mutate` sent it. */
const fake = (handlers: Record<string, Handler>) => {
  const calls: { name: string; input: Record<string, any>; throughMutate: boolean; signal: unknown }[] = [];
  const mutations: string[] = [];
  let inMutate = false;
  const signal = new AbortController().signal;
  const sender = {
    send: async (
      command: { constructor: { name: string }; input: Record<string, any> },
      options?: { abortSignal?: AbortSignal }
    ) => {
      const name = command.constructor.name.replace(/Command$/, '');
      calls.push({ name, input: command.input, throughMutate: inMutate, signal: options?.abortSignal });
      const handler = handlers[name];
      if (!handler) return {};
      return handler(command.input);
    }
  };
  const clients: LeverClients = {
    lambda: sender,
    autoScaling: sender,
    ecs: sender,
    sqs: sender,
    cloudWatch: sender,
    scheduler: sender
  };
  // `writer.mutate` as the CLI's `directMutate` implements it, recording each description.
  const guard: ChangeGuard = {
    signal: () => signal,
    mutate: async (description, call) => {
      mutations.push(description);
      inMutate = true;
      try {
        return await directMutate(signal)(description, call);
      } finally {
        inMutate = false;
      }
    }
  };
  const changes = () => calls.filter(({ name }) => !/^(Get|Describe|List)/.test(name));
  return { calls, changes, clients, guard, signal, mutations };
};

const notFound = () => {
  throw Object.assign(new Error('missing'), { name: 'ResourceNotFoundException', $metadata: { httpStatusCode: 404 } });
};
/** AWS's answer to the only attempt: not applied. */
const refusal = (name: string) =>
  Object.assign(new Error(name), { name, $metadata: { httpStatusCode: 400, attempts: 1 } });

const capped = (overrides: Partial<Extract<SpendStopBefore, { lever: 'cap-tasks' }>> = {}): SpendStopBefore => ({
  lever: 'cap-tasks',
  resourceId: 'service/c/web',
  maxCapacity: 10,
  desiredCount: 6,
  serviceArn: 'arn:s',
  clusterArn: 'arn:c',
  cappedAt: 2,
  restored: { maxCapacity: false, desiredCount: false },
  ...overrides
});

describe('every call that changes a resource', () => {
  test('goes through mutate, one request each, with its signal and a description in plain words', async () => {
    const { changes, clients, guard, signal, mutations } = fake({
      GetEventSourceMapping: () => ({ State: 'Disabled' }),
      DescribeScalableTargets: () => ({ ScalableTargets: [{ MaxCapacity: 2 }] }),
      DescribeServices: () => ({ services: [{ desiredCount: 2 }] })
    });
    await applyStop(
      { lever: 'disable-trigger', mappings: [{ uuid: 'a', logicalId: 'A', state: 'Enabled', restored: false }] },
      clients,
      guard
    );
    await restoreStop(capped(), clients, guard);
    expect(changes().map(({ name }) => name)).toEqual([
      'UpdateEventSourceMapping',
      'RegisterScalableTarget',
      'UpdateService'
    ]);
    expect(changes().every(({ throughMutate, signal: given }) => throughMutate && given === signal)).toBe(true);
    expect(mutations).toEqual([
      'disable the queue trigger a',
      'restore the maximum number of tasks of service/c/web to 10',
      'restore the desired task count of service/c/web'
    ]);
  });

  test('a refusal carries AWS’s code; an unknown outcome stops before anything else is sent', async () => {
    const refused = fake({
      UpdateEventSourceMapping: () => {
        throw refusal('AccessDeniedException');
      }
    });
    const before: SpendStopBefore = {
      lever: 'disable-trigger',
      mappings: [
        { uuid: 'a', logicalId: 'A', state: 'Enabled', restored: false },
        { uuid: 'b', logicalId: 'B', state: 'Enabled', restored: false }
      ]
    };
    const refusedError = await applyStop(before, refused.clients, refused.guard).catch((error: unknown) => error);
    expect(refusedError).toBeInstanceOf(LeverCallRefusedError);
    expect((refusedError as Error).name).toBe('AccessDeniedException');
    // A timeout without an answer: AWS may still apply it. The second mapping is never sent.
    const unknown = fake({
      UpdateEventSourceMapping: () => {
        throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' });
      }
    });
    const unknownError = await applyStop(before, unknown.clients, unknown.guard).catch((error: unknown) => error);
    expect(unknownError).toBeInstanceOf(LeverOutcomeUnknownError);
    expect(unknown.changes().map(({ input }) => input.UUID)).toEqual(['a']);
    // A refusal after a retry is unknown too: the first attempt may still land.
    const retried = fake({
      UpdateEventSourceMapping: () => {
        throw Object.assign(new Error('throttled'), {
          name: 'ThrottlingException',
          $metadata: { httpStatusCode: 400, attempts: 2 }
        });
      }
    });
    expect(await applyStop(before, retried.clients, retried.guard).catch((error: unknown) => error)).toBeInstanceOf(
      LeverOutcomeUnknownError
    );
  });
});

describe('a container service’s undo (P1-2)', () => {
  test('leaves a maximum that an operator changed since the stop, and restores only the desired count the stop left', async () => {
    const { changes, clients, guard } = fake({
      DescribeScalableTargets: () => ({ ScalableTargets: [{ MinCapacity: 1, MaxCapacity: 4 }] }),
      DescribeServices: () => ({ services: [{ desiredCount: 2 }] })
    });
    const { done, before } = await restoreStop(capped(), clients, guard);
    expect(done).toBe(true);
    // The operator's maximum of 4 stays; the desired count goes back to 6, but never above the live maximum.
    expect(changes().map(({ name, input }) => [name, input.MaxCapacity ?? input.desiredCount])).toEqual([
      ['UpdateService', 4]
    ]);
    expect(before).toMatchObject({ restored: { maxCapacity: true, desiredCount: true } });
  });

  test('leaves a desired count the scaler or an operator changed since', async () => {
    const { changes, clients, guard } = fake({
      DescribeScalableTargets: () => ({ ScalableTargets: [{ MaxCapacity: 2 }] }),
      DescribeServices: () => ({ services: [{ desiredCount: 1 }] })
    });
    await restoreStop(capped(), clients, guard);
    expect(changes().map(({ name }) => name)).toEqual(['RegisterScalableTarget']);
  });

  test('a failed desired-count update is finished by the next attempt, without writing the maximum again', async () => {
    let failUpdate = true;
    const { changes, clients, guard } = fake({
      DescribeScalableTargets: () => ({
        ScalableTargets: [{ MaxCapacity: changes().some(({ name }) => name === 'RegisterScalableTarget') ? 10 : 2 }]
      }),
      DescribeServices: () => ({ services: [{ desiredCount: 2 }] }),
      UpdateService: () => {
        if (failUpdate) {
          failUpdate = false;
          throw refusal('ThrottlingException');
        }
        return {};
      }
    });
    let partial: SpendStopBefore | undefined;
    await restoreStop(capped(), clients, guard).catch((error: { before?: SpendStopBefore }) => {
      partial = error.before;
    });
    // The maximum was written back before the failure; the record says so.
    expect(partial).toMatchObject({ restored: { maxCapacity: true, desiredCount: false } });
    const retried = await restoreStop(partial!, clients, guard);
    expect(retried.done).toBe(true);
    expect(changes().map(({ name }) => name)).toEqual(['RegisterScalableTarget', 'UpdateService', 'UpdateService']);
  });

  test('is not started while a deployment of the service is in progress, and never goes below the live minimum', async () => {
    const subject: SpendSubject = {
      meter: 'fargate',
      resourceName: 'web',
      clusterLogicalId: 'WebCluster',
      serviceLogicalId: 'WebService',
      scaling: { scalableTargetLogicalId: 'WebTarget', minInstances: 1, maxInstances: 10 },
      vcpu: 1,
      memoryGb: 2,
      arm: false
    };
    const plan: SpendPlan = {
      planId: 'p',
      settingsRevision: 'r',
      generation: 1,
      lever: 'cap-tasks',
      targets: [
        { logicalId: 'WebTarget', physicalId: 'service/c/web|ecs:service:DesiredCount|ecs' },
        { logicalId: 'WebService', physicalId: 'arn:s' },
        { logicalId: 'WebCluster', physicalId: 'arn:c' }
      ],
      positivelyNonProduction: true,
      automatic: false,
      capTo: 2
    };
    const rolling = fake({
      DescribeScalableTargets: () => ({ ScalableTargets: [{ MinCapacity: 1, MaxCapacity: 10 }] }),
      DescribeServices: () => ({
        services: [{ desiredCount: 6, deployments: [{ rolloutState: 'IN_PROGRESS' }, { rolloutState: 'COMPLETED' }] }]
      })
    });
    await expect(readBefore({ plan, subject, clients: rolling.clients })).rejects.toBeInstanceOf(LeverRefusedError);
    const raisedMinimum = fake({
      DescribeScalableTargets: () => ({ ScalableTargets: [{ MinCapacity: 4, MaxCapacity: 10 }] }),
      DescribeServices: () => ({ services: [{ desiredCount: 6, deployments: [{ rolloutState: 'COMPLETED' }] }] })
    });
    expect(await readBefore({ plan, subject, clients: raisedMinimum.clients })).toMatchObject({
      cappedAt: 4,
      maxCapacity: 10
    });
  });
});

/**
 * Application Auto Scaling and ECS as one service sees them. Registering a target moves a count outside the new range
 * into it, but not within the call: on AWS (December 2026) the count moved half a second after the call returned, and
 * the next read still showed the old one. Here the first read after a registration shows the old count.
 */
const scalingService = (live: { minCapacity: number; maxCapacity: number; desiredCount: number }) => {
  let move: { to: number; staleReads: number } | undefined;
  return fake({
    DescribeScalableTargets: () => ({
      ScalableTargets: [{ MinCapacity: live.minCapacity, MaxCapacity: live.maxCapacity }]
    }),
    RegisterScalableTarget: (input) => {
      live.maxCapacity = input.MaxCapacity ?? live.maxCapacity;
      const to = Math.min(Math.max(live.desiredCount, live.minCapacity), live.maxCapacity);
      move = to === live.desiredCount ? undefined : { to, staleReads: 1 };
      return {};
    },
    DescribeServices: () => {
      if (move && move.staleReads-- <= 0) {
        live.desiredCount = move.to;
        move = undefined;
      }
      return { services: [{ desiredCount: live.desiredCount, deployments: [{ rolloutState: 'COMPLETED' }] }] };
    },
    UpdateService: (input) => {
      live.desiredCount = input.desiredCount;
      return {};
    }
  });
};

// PR "cross-feature interactions" P1 1, the reviewer's scenario: a service with eight desired tasks, minimum one and
// maximum twelve is capped, then the stage's sleep saves the capped count and sets the desired count to 0.
describe('undoing a cap on a service the stage’s sleep stopped', () => {
  const sleepingService = ({ cappedAt }: { cappedAt: number }) => {
    const live = { minCapacity: 1, maxCapacity: cappedAt, desiredCount: 0 };
    const aws = scalingService(live);
    let power: FeatureState = {
      phase: 'asleep',
      before: {
        services: [{ resourceName: 'web', cluster: 'c', service: 'arn:s', desiredCount: cappedAt }],
        clusters: [],
        instances: [],
        groups: []
      }
    };
    const sleeping = sleepingServices({
      read: () => ({ features: { 'stage-power': power } }),
      write: async (update) => {
        power = update(power) ?? power;
      }
    });
    const before = capped({ maxCapacity: 12, desiredCount: 8, cappedAt });
    const saved = () => (power.before as { services: { desiredCount: number }[] }).services[0]!.desiredCount;
    return { live, aws, sleeping, before, saved };
  };

  test.each([1, 2])('capped at %i: no task starts, and the wake brings back all eight', async (cappedAt) => {
    const { live, aws, sleeping, before, saved } = sleepingService({ cappedAt });
    const { done } = await restoreStop(before, aws.clients, aws.guard, sleeping);
    expect(done).toBe(true);
    expect(live).toEqual({ minCapacity: 1, maxCapacity: 12, desiredCount: 0 });
    // Sleep's record holds what the wake sets: the count from before the cap, not the capped one.
    expect(saved()).toBe(8);
    expect(aws.mutations).toEqual([
      'restore the maximum number of tasks of service/c/web to 12',
      'set the desired task count of service/c/web back to 0'
    ]);
  });

  test('a count that sleep saved and someone changed since the cap stays', async () => {
    const { aws, sleeping, before, saved } = sleepingService({ cappedAt: 2 });
    await sleeping.setSavedCount('arn:s', 5);
    await restoreStop(before, aws.clients, aws.guard, sleeping);
    expect(saved()).toBe(5);
  });

  test('an awake service gets its count back as before', async () => {
    const { live, aws, before } = sleepingService({ cappedAt: 1 });
    live.desiredCount = 1;
    const awake = sleepingServices({ read: () => ({ features: {} }), write: async () => {} });
    const { done } = await restoreStop(before, aws.clients, aws.guard, awake);
    expect(done).toBe(true);
    expect(live.desiredCount).toBe(8);
  });
});

// Cross-feature review 2, P1 2, the reviewer's scenario: a scaling service proposes a cap while awake, the stage goes
// to sleep, and a person approves the cap before the next spend check closes the proposal.
describe('approving a cap on a service the stage’s sleep stopped', () => {
  const subject: SpendSubject = {
    meter: 'fargate',
    resourceName: 'web',
    clusterLogicalId: 'WebCluster',
    serviceLogicalId: 'WebService',
    scaling: { scalableTargetLogicalId: 'WebTarget', minInstances: 1, maxInstances: 12 },
    vcpu: 1,
    memoryGb: 2,
    arm: false
  };
  const plan: SpendPlan = {
    planId: 'p',
    settingsRevision: 'r',
    generation: 1,
    lever: 'cap-tasks',
    targets: [
      { logicalId: 'WebTarget', physicalId: 'service/c/web|ecs:service:DesiredCount|ecs' },
      { logicalId: 'WebService', physicalId: 'arn:s' },
      { logicalId: 'WebCluster', physicalId: 'arn:c' }
    ],
    positivelyNonProduction: true,
    automatic: false,
    capTo: 2
  };
  /** Desired zero, minimum one, maximum twelve; sleep saved eight. */
  const asleep = () => {
    const live = { minCapacity: 1, maxCapacity: 12, desiredCount: 0 };
    const aws = scalingService(live);
    let power: FeatureState = {
      phase: 'asleep',
      before: {
        services: [{ resourceName: 'web', cluster: 'c', service: 'arn:s', desiredCount: 8 }],
        clusters: [],
        instances: [],
        groups: []
      }
    };
    const sleeping = sleepingServices({
      read: () => ({ features: { 'stage-power': power } }),
      write: async (update) => {
        power = update(power) ?? power;
      }
    });
    const saved = () => (power.before as { services: { desiredCount: number }[] }).services[0]!.desiredCount;
    return { live, aws, sleeping, saved };
  };

  test('starts no task: the cap goes into what the wake brings back, and undo puts the eight back there', async () => {
    const { live, aws, sleeping, saved } = asleep();
    const before = await readBefore({ plan, subject, clients: aws.clients, sleeping });
    expect(before).toMatchObject({ desiredCount: 8, cappedAt: 2, maxCapacity: 12 });
    await applyStop(before, aws.clients, aws.guard, sleeping);
    expect(live).toEqual({ minCapacity: 1, maxCapacity: 2, desiredCount: 0 });
    expect(saved()).toBe(2);
    expect(aws.mutations).toEqual([
      'lower the maximum number of tasks of service/c/web to 2',
      'set the desired task count of service/c/web back to 0'
    ]);

    // Undone while the stage still sleeps: nothing starts, and the wake brings back all eight.
    const { done } = await restoreStop(before, aws.clients, aws.guard, sleeping);
    expect(done).toBe(true);
    expect(live).toEqual({ minCapacity: 1, maxCapacity: 12, desiredCount: 0 });
    expect(saved()).toBe(8);
  });

  // What the approval says ("ECS stops the tasks above that"): an awake service running more tasks than the cap goes
  // down to the cap at once.
  test('an awake service running more tasks than the cap goes down to the cap', async () => {
    const { live, aws } = asleep();
    live.desiredCount = 8;
    const awake = sleepingServices({ read: () => ({ features: {} }), write: async () => {} });
    const before = await readBefore({ plan, subject, clients: aws.clients, sleeping: awake });
    await applyStop(before, aws.clients, aws.guard, awake);
    expect(live).toEqual({ minCapacity: 1, maxCapacity: 2, desiredCount: 2 });
    expect(aws.mutations).toEqual([
      'lower the maximum number of tasks of service/c/web to 2',
      'set the desired task count of service/c/web to 2'
    ]);
  });
});

describe('a queue trigger’s stop (P0-4, P0-7)', () => {
  const queue = (retentionSeconds: number, ageSeconds: number | null, ageAt = NOW - 60_000, waiting = 40) =>
    fake({
      GetQueueAttributes: () => ({
        Attributes: { MessageRetentionPeriod: String(retentionSeconds), ApproximateNumberOfMessages: String(waiting) }
      }),
      GetMetricData: () => ({
        MetricDataResults: [
          ageSeconds === null ? { Values: [], Timestamps: [] } : { Values: [ageSeconds], Timestamps: [new Date(ageAt)] }
        ]
      })
    });

  test('lasts until well before the oldest message would expire, and at most 24 hours', async () => {
    // Four days of retention, oldest message one hour old: capped at 24 hours.
    expect(
      (
        await retentionHeadroomHours({
          queueUrl: 'https://sqs/1/q',
          clients: queue(4 * 24 * 3600, 3600).clients,
          now: NOW,
          eventSince: RECENT
        })
      ).hours
    ).toBe(24);
    // Ten hours of retention, one hour waited, a quarter of the retention as margin: 6.5 hours.
    expect(
      (
        await retentionHeadroomHours({
          queueUrl: 'https://sqs/1/q',
          clients: queue(10 * 3600, 3600).clients,
          now: NOW,
          eventSince: RECENT
        })
      ).hours
    ).toBe(6.5);
    // An empty queue: messages that arrive during the stop are younger than the stop.
    expect(
      (
        await retentionHeadroomHours({
          queueUrl: 'https://sqs/1/q',
          clients: queue(4 * 3600, null, NOW, 0).clients,
          now: NOW,
          eventSince: RECENT
        })
      ).hours
    ).toBe(2);
  });

  // The final review's P0-1: retried messages are left out of the metric, which then shows only the newest arrivals.
  test('does not take the metric alone for the oldest message: a 12-hour queue paused at noon ends before 20:00', async () => {
    const at = (time: string) => Date.parse(`2026-12-01T${time}:00Z`);
    const { clients } = fake({
      GetQueueAttributes: () => ({
        Attributes: { MessageRetentionPeriod: String(12 * 3600), ApproximateNumberOfMessages: '600' }
      }),
      GetMetricData: () => ({
        // A minute before the event the oldest message was a minute old; at noon the metric shows 18 minutes.
        MetricDataResults: [{ Values: [60, 18 * 60], Timestamps: [new Date(at('07:59')), new Date(at('11:59'))] }]
      })
    });
    const { hours, oldestAgeSeconds } = await retentionHeadroomHours({
      queueUrl: 'https://sqs/1/jobs',
      clients,
      now: at('12:00'),
      eventSince: at('08:00')
    });
    // The first message of the event was sent at 08:00 and expires at 20:00.
    expect(oldestAgeSeconds).toBe(4 * 3600 + 60);
    expect(at('12:00') + hours * HOUR).toBeLessThan(at('20:00'));
  });

  test('a queue that is another queue’s dead-letter queue is not paused', async () => {
    const { clients } = fake({
      GetQueueAttributes: () => ({ Attributes: { MessageRetentionPeriod: String(4 * 24 * 3600) } }),
      ListDeadLetterSourceQueues: () => ({ queueUrls: ['https://sqs/1/orders'] })
    });
    const refused = await retentionHeadroomHours({
      queueUrl: 'https://sqs/1/dlq',
      clients,
      now: NOW,
      eventSince: RECENT
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LeverRefusedError);
    expect((refused as Error).message).toContain('dead-letter queue of another queue');
  });

  test('needs a fresh age of the oldest message when messages wait', async () => {
    for (const clients of [queue(10 * 3600, null).clients, queue(10 * 3600, 60, NOW - 10 * 60_000).clients]) {
      await expect(
        retentionHeadroomHours({ queueUrl: 'https://sqs/1/q', clients, now: NOW, eventSince: RECENT })
      ).rejects.toBeInstanceOf(LeverRefusedError);
    }
  });

  test('a mapping that is still changing its state is tried again, item by item', async () => {
    const states: Record<string, string> = { a: 'Disabled', b: 'Disabling' };
    const { clients, changes, guard } = fake({
      GetEventSourceMapping: ({ UUID }) => ({ State: states[UUID] }),
      UpdateEventSourceMapping: ({ UUID, Enabled }) => {
        states[UUID] = Enabled ? 'Enabled' : 'Disabled';
        return {};
      }
    });
    const before: SpendStopBefore = {
      lever: 'disable-trigger',
      mappings: [
        { uuid: 'a', logicalId: 'A', state: 'Enabled', restored: false },
        { uuid: 'b', logicalId: 'B', state: 'Enabled', restored: false }
      ]
    };
    const first = await restoreStop(before, clients, guard).catch((error: { before: SpendStopBefore }) => error.before);
    expect(first).toMatchObject({
      mappings: [
        { uuid: 'a', restored: true },
        { uuid: 'b', restored: false }
      ]
    });
    expect(await stopStatus(first as SpendStopBefore, clients)).toEqual(['changed', 'in-effect']);
    states.b = 'Disabled';
    const second = await restoreStop(first as SpendStopBefore, clients, guard);
    expect(second.done).toBe(true);
    expect(changes().map(({ input }) => input.UUID)).toEqual(['a', 'b']);
  });

  test('a schedule left behind by an earlier stop of the same resource is replaced', async () => {
    let existing = true;
    const { clients, calls, guard } = fake({
      CreateSchedule: () => {
        if (existing) throw refusal('ConflictException');
        return {};
      },
      DeleteSchedule: () => {
        existing = false;
        return {};
      }
    });
    await createExpirySchedule({
      clients,
      groupName: 'shop-staging-spend',
      name: 'spend-worker',
      at: NOW + HOUR,
      mappingUuid: 'uuid-worker',
      roleArn: 'arn:aws:iam::1:role/r',
      guard
    });
    expect(calls.map(({ name }) => name)).toEqual(['CreateSchedule', 'DeleteSchedule', 'CreateSchedule']);
    expect(calls[2]!.input).toMatchObject({
      ScheduleExpression: 'at(2026-12-01T13:00:00)',
      ActionAfterCompletion: 'DELETE'
    });
  });
});

describe('a reserved concurrency that cannot be set back (final review)', () => {
  test('is removed instead, so the function is unreserved rather than at 0, and the record says so', async () => {
    let concurrency: number | undefined = 0;
    const { clients, guard, changes } = fake({
      GetFunctionConcurrency: () => ({ ReservedConcurrentExecutions: concurrency }),
      PutFunctionConcurrency: () => {
        throw refusal('InvalidParameterValueException');
      },
      DeleteFunctionConcurrency: () => {
        concurrency = undefined;
        return {};
      }
    });
    const { before, done } = await restoreStop(
      { lever: 'zero-concurrency', functionName: 'shop-api', reservedConcurrency: 900, restored: false },
      clients,
      guard
    );
    expect(done).toBe(true);
    expect(concurrency).toBeUndefined();
    expect(changes().map(({ name }) => name)).toEqual(['PutFunctionConcurrency', 'DeleteFunctionConcurrency']);
    expect(before).toMatchObject({
      restored: true,
      fallback: expect.stringContaining('the function is unreserved now')
    });
  });
});

describe('what else invokes a function (P0-3)', () => {
  test('another trigger or any resource-policy statement, on the function or its alias, counts', async () => {
    const quiet = fake({
      ListEventSourceMappings: () => ({ EventSourceMappings: [{ UUID: 'uuid-worker' }] }),
      GetPolicy: notFound
    });
    expect(
      await otherWaysIn({ functionName: 'shop-worker', mappingUuids: ['uuid-worker'], clients: quiet.clients })
    ).toEqual([]);
    const busy = fake({
      ListEventSourceMappings: ({ FunctionName }) => ({
        EventSourceMappings: FunctionName.endsWith(':stp-live')
          ? [{ UUID: 'uuid-2', EventSourceArn: 'arn:aws:kinesis:s' }]
          : [{ UUID: 'uuid-worker' }]
      }),
      GetPolicy: ({ Qualifier }) =>
        Qualifier
          ? {
              Policy: JSON.stringify({ Statement: [{ Principal: { Service: 'elasticloadbalancing.amazonaws.com' } }] })
            }
          : notFound()
    });
    expect(
      await otherWaysIn({ functionName: 'shop-worker', mappingUuids: ['uuid-worker'], clients: busy.clients })
    ).toEqual(['another trigger (arn:aws:kinesis:s)', 'a permission for elasticloadbalancing.amazonaws.com']);
  });
});
