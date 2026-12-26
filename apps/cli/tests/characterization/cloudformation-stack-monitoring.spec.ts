import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { diffTemplate } from '@aws-cdk/cloudformation-diff';
import type { MonitoredStackEvent } from '../../src/aws/cloudformation-stacks';
import type { StackDetails } from '../../src/domain/cloudformation-stack-manager/types';
import type { PendingDelete } from '../../src/domain/cloudformation-stack-manager/background-delete';
import {
  countResourcesDeletedDuringCleanup,
  findFailedCleanupDeletions,
  REPORTED_CLEANUP_FAILURES_S3_KEY,
  stackManager,
  takeUnreportedCleanupFailures
} from '../../src/domain/cloudformation-stack-manager';
import { templateManager } from '../../src/domain/template-manager';
import { configManager } from '../../src/domain/config-manager';
import { deployedStackOverviewManager } from '../../src/domain/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '../../src/domain/deployment-artifact-manager';
import { globalStateManager } from '../../src/app/global-state-manager';
import { operationProgress, operationSession, selectStackProgress } from '../../src/app/operation-manager';
import { awsSdkManager } from '../../src/utils/aws-sdk-manager';
import { EcsServiceDeploymentStatusPoller } from '../../src/aws/ecs-deployment-monitoring';
import { calculatedStackOverviewManager } from '../../src/domain/calculated-stack-overview-manager';
import { resetDomainServiceInitialization } from '../../src/utils/decorators';
import * as time from '../../src/utils/time';
import * as misc from '../../src/utils/misc';
import { withCredentiallessSynthesisBoundary } from './synthesis-fixture';
import { compareCodeUnits } from '@utils/misc';

const stackName = 'monitor-test';
const started = new Date('2026-10-10T10:00:00Z');

const resourceEvent = (logicalId: string, status: string, seconds: number): MonitoredStackEvent => ({
  StackId: stackName,
  StackName: stackName,
  LogicalResourceId: logicalId,
  ResourceType: 'AWS::CloudFront::Distribution',
  ResourceStatus: status as MonitoredStackEvent['ResourceStatus'],
  ResourceStatusReason: status === 'DELETE_FAILED' ? 'Resource is in use' : undefined,
  Timestamp: new Date(started.getTime() + seconds * 1000),
  EventId: `${logicalId}-${status}-${seconds}`
});

const stackEvent = (status: string, seconds = 0): MonitoredStackEvent => ({
  StackId: stackName,
  StackName: stackName,
  LogicalResourceId: stackName,
  ResourceType: 'AWS::CloudFormation::Stack',
  ResourceStatus: status as MonitoredStackEvent['ResourceStatus'],
  Timestamp: new Date(started.getTime() + seconds * 1000),
  EventId: `${status}-${seconds}`
});

const stackDetails = (status: StackDetails['StackStatus']): StackDetails => ({
  StackName: stackName,
  CreationTime: new Date('2026-10-01'),
  StackStatus: status,
  stackOutput: {}
});

/** Runs `monitorStack` with fake AWS responses; `poll` runs one iteration of its polling interval. */
const withMonitor = async (
  run: (fixture: {
    monitoring: Promise<unknown>;
    settled: () => 'pending' | 'resolved' | 'rejected';
    poll: (count?: number) => Promise<void>;
    pollingIntervalMs: number | undefined;
    events: ReturnType<typeof spyOn<typeof awsSdkManager.cloudFormation, 'getEvents'>>;
    getDetails: ReturnType<typeof spyOn<typeof awsSdkManager.cloudFormation, 'getDetails'>>;
  }) => Promise<void>,
  {
    action = 'update',
    finishWhenCleanupStarts = false,
    removedResources = [] as string[],
    operationId,
    startedAfter,
    onResourceDeletesStarted,
    canFinishDeleteInBackground,
    stackResources = [],
    recordProgress = false,
    deployedTemplate,
    updatedTemplate
  }: {
    startedAfter?: Date;
    action?: 'create' | 'update' | 'delete' | 'rollback';
    finishWhenCleanupStarts?: boolean;
    removedResources?: string[];
    operationId?: string;
    onResourceDeletesStarted?: () => void;
    canFinishDeleteInBackground?: (pending: PendingDelete[]) => Promise<PendingDelete[] | undefined>;
    /** The stack's resources before a delete: logical ID and type. */
    stackResources?: [string, string][];
    /** Records the progress in the session's journal; otherwise the monitor runs silent. */
    recordProgress?: boolean;
    /** The stack's deployed template, instead of one holding the removed resources. */
    deployedTemplate?: typeof templateManager.oldTemplate;
    /** The template the update applies when it is not the configuration's (a release rollback's). */
    updatedTemplate?: typeof templateManager.template;
  } = {}
) => {
  await withCredentiallessSynthesisBoundary(async () => {
    operationProgress.setSilentMode(!recordProgress);
    if (recordProgress) operationSession.reset({ preset: 'deploy', showPhaseHeaders: false });
    templateManager.template = { Resources: {} };
    templateManager.oldTemplate = deployedTemplate ?? {
      Resources: Object.fromEntries(
        removedResources.map((logicalId) => [logicalId, { Type: 'AWS::CloudFront::Distribution', Properties: {} }])
      )
    };
    globalStateManager.rawCommands = ['deploy'];
    globalStateManager.rawArgs = { region: 'eu-west-1' };
    let pollOnce: (() => Promise<void>) | undefined;
    let pollingIntervalMs: number | undefined;
    const interval = spyOn(globalThis, 'setInterval').mockImplementation(((
      callback: () => Promise<void>,
      ms?: number
    ) => {
      pollOnce = callback;
      pollingIntervalMs = ms;
      return 0 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    const clear = spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
    const now = spyOn(time, 'getAwsSynchronizedTime').mockResolvedValue(new Date(started));
    // The monitor waits a second between its last reads of the events when a failure has no cause yet.
    const waited = spyOn(misc, 'wait').mockResolvedValue(undefined);
    const events = spyOn(awsSdkManager.cloudFormation, 'getEvents').mockResolvedValue([]);
    const getDetails = spyOn(awsSdkManager.cloudFormation, 'getDetails').mockResolvedValue(
      stackDetails('UPDATE_IN_PROGRESS')
    );
    let state: 'pending' | 'resolved' | 'rejected' = 'pending';
    stackManager.existingStackResources = stackResources.map(([LogicalResourceId, ResourceType]) => ({
      LogicalResourceId,
      ResourceType,
      PhysicalResourceId: `${LogicalResourceId}-id`
    })) as typeof stackManager.existingStackResources;
    try {
      const activity = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Updating stack' });
      const monitoring = stackManager.monitorStack(action, stackName, activity, {
        ...(action === 'create' && { createdTemplate: updatedTemplate ?? { Resources: {} } }),
        ...(updatedTemplate && { updatedTemplate }),
        finishWhenCleanupStarts,
        operationId,
        startedAfter,
        onResourceDeletesStarted,
        canFinishDeleteInBackground
      });
      monitoring.then(
        () => (state = 'resolved'),
        () => (state = 'rejected')
      );
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      if (!pollOnce) throw new Error('The stack monitor did not start polling.');
      await run({
        monitoring,
        settled: () => state,
        pollingIntervalMs,
        poll: async (count = 1) => {
          for (let index = 0; index < count; index++) {
            await pollOnce!();
            // Let the background status request settle before the next poll.
            for (let turn = 0; turn < 10; turn++) await Promise.resolve();
          }
        },
        events,
        getDetails
      });
    } finally {
      for (const spy of [interval, clear, now, waited, events, getDetails]) spy.mockRestore();
      stackManager.existingStackResources = [];
    }
  });
};

test('each resource in progress is recorded with its type and since when, and each finished one with its type', async () => {
  const progress = () => selectStackProgress(operationSession.store.getSnapshot());
  await withMonitor(
    async ({ poll, events }) => {
      events.mockResolvedValue([
        resourceEvent('AppCdnDistribution0', 'UPDATE_IN_PROGRESS', 5),
        stackEvent('UPDATE_IN_PROGRESS', 1)
      ]);
      await poll();
      expect(progress()).toMatchObject({
        kind: 'cloudformation-progress',
        inProgressResources: ['AppCdnDistribution0'],
        inProgressDetails: [
          {
            name: 'AppCdnDistribution0',
            action: 'UPDATE',
            resourceType: 'AWS::CloudFront::Distribution',
            since: started.getTime() + 5000
          }
        ]
      });
      events.mockResolvedValue([
        resourceEvent('AppCdnDistribution0', 'UPDATE_COMPLETE', 9),
        resourceEvent('AppCdnDistribution0', 'UPDATE_IN_PROGRESS', 5),
        stackEvent('UPDATE_IN_PROGRESS', 1)
      ]);
      await poll();
      expect(progress()).toMatchObject({
        inProgressResources: [],
        inProgressDetails: [],
        recentlyCompleted: [
          { name: 'AppCdnDistribution0', action: 'UPDATE', resourceType: 'AWS::CloudFront::Distribution' }
        ]
      });
      expect(operationSession.store.getSnapshot().stack?.resources.AppCdnDistribution0).toMatchObject({
        type: 'AWS::CloudFront::Distribution',
        action: 'UPDATE',
        status: 'complete'
      });
    },
    { recordProgress: true }
  );
});

test('a release rollback plans only what differs between the deployed template and the release', async () => {
  const database = { Type: 'AWS::RDS::DBInstance', Properties: { DBInstanceClass: 'db.t4g.micro' } };
  await withMonitor(
    async ({ poll, events }) => {
      events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS', 1)]);
      await poll();
      const stack = operationSession.store.getSnapshot().stack!;
      expect(
        stack.resourceOrder
          .toSorted(compareCodeUnits)
          .map((logicalId) => [logicalId, stack.resources[logicalId]?.action])
      ).toEqual([
        ['ApiFunction', 'UPDATE'],
        ['NewWorkerFunction', 'DELETE'],
        ['OldWorkerFunction', 'CREATE']
      ]);
    },
    {
      recordProgress: true,
      // A release rollback loads no configuration: the configuration's template stays empty.
      deployedTemplate: {
        Resources: {
          MainDatabase: database,
          ApiFunction: { Type: 'AWS::Lambda::Function', Properties: { MemorySize: 1024 } },
          NewWorkerFunction: { Type: 'AWS::Lambda::Function', Properties: {} }
        }
      },
      updatedTemplate: {
        Resources: {
          MainDatabase: database,
          ApiFunction: { Type: 'AWS::Lambda::Function', Properties: { MemorySize: 512 } },
          OldWorkerFunction: { Type: 'AWS::Lambda::Function', Properties: {} }
        }
      }
    }
  );
});

test('a slow stack status request does not hold up the completion event', async () => {
  await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
    events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
    await poll();
    getDetails.mockReturnValue(new Promise(() => {}));
    events.mockResolvedValue([]);
    await poll();
    events.mockResolvedValue([stackEvent('UPDATE_COMPLETE', 3), stackEvent('UPDATE_IN_PROGRESS')]);
    await poll();
    await expect(monitoring).resolves.toEqual({});
  });
});

test("the previous update's final status cannot complete this update", async () => {
  await withMonitor(async ({ settled, poll, events, getDetails }) => {
    // Before this update's start event is visible, DescribeStacks still reports the previous update.
    getDetails.mockResolvedValue(stackDetails('UPDATE_COMPLETE'));
    await poll(2);
    events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
    await poll();
    expect(settled()).toBe('pending');
    expect(getDetails).not.toHaveBeenCalled();
  });
});

test("a second update in a row does not take the first one's events for its own", async () => {
  const ofOperation = (event: MonitoredStackEvent, OperationId: string) => ({ ...event, OperationId });
  await withMonitor(
    async ({ settled, poll, events }) => {
      events.mockResolvedValue([
        ofOperation(stackEvent('UPDATE_COMPLETE', 10), 'first'),
        ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'first')
      ]);
      await poll(2);
      expect(settled()).toBe('pending');
      events.mockResolvedValue([
        ofOperation(stackEvent('UPDATE_COMPLETE', 40), 'second'),
        ofOperation(stackEvent('UPDATE_IN_PROGRESS', 20), 'second'),
        ofOperation(stackEvent('UPDATE_COMPLETE', 10), 'first'),
        ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'first')
      ]);
      await poll();
      expect(settled()).toBe('resolved');
    },
    { operationId: 'second' }
  );
});

test('the stack status finishes monitoring when the completion event is missed', async () => {
  await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
    events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
    await poll();
    getDetails.mockResolvedValue(stackDetails('UPDATE_COMPLETE'));
    events.mockResolvedValue([]);
    await poll(2);
    await expect(monitoring).resolves.toEqual({});
  });
});

test('repeated stack status failures stop the monitoring with the AWS error', async () => {
  await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
    events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
    await poll();
    getDetails.mockRejectedValue(new Error('AccessDenied: cloudformation:DescribeStacks'));
    events.mockResolvedValue([]);
    await poll(4);
    await expect(monitoring).rejects.toThrow('AccessDenied');
  });
});

describe('stack deletes', () => {
  const deleteEvent = (logicalId: string, status: string, seconds: number, ResourceStatusReason?: string) => ({
    ...resourceEvent(logicalId, status, seconds),
    ...(ResourceStatusReason && { ResourceStatusReason })
  });

  test('a delete CloudFormation cancels fails with its reason instead of waiting forever', async () => {
    // Measured: the stack goes back to its previous status about a second after DELETE_IN_PROGRESS.
    let deletesStarted = false;
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        events.mockResolvedValue([
          {
            ...stackEvent('UPDATE_COMPLETE', 1),
            ResourceStatusReason: 'Delete canceled. Cannot delete export X as it is in use by other-stack.'
          },
          stackEvent('DELETE_IN_PROGRESS')
        ]);
        await poll();
        await expect(monitoring).rejects.toThrow('Delete canceled');
        expect(deletesStarted).toBe(false);
      },
      { action: 'delete', onResourceDeletesStarted: () => (deletesStarted = true) }
    );
  });

  test('a cancel seen only in the stack status still fails with its reason', async () => {
    await withMonitor(
      async ({ monitoring, poll, events, getDetails }) => {
        events.mockResolvedValue([stackEvent('DELETE_IN_PROGRESS')]);
        await poll();
        getDetails.mockResolvedValue({
          ...stackDetails('UPDATE_COMPLETE'),
          StackStatusReason: 'Delete canceled. Cannot delete export X as it is in use by other-stack.'
        });
        events.mockResolvedValue([]);
        await poll(2);
        await expect(monitoring).rejects.toThrow('in use by other-stack');
      },
      { action: 'delete' }
    );
  });

  test("a delete retried right after a failed one does not take the failed attempt's events for its own", async () => {
    let startCalls = 0;
    await withMonitor(
      async ({ settled, poll, events }) => {
        // The previous attempt, seconds before this request, is still within the polling window.
        events.mockResolvedValue([
          stackEvent('DELETE_IN_PROGRESS', 1),
          stackEvent('DELETE_FAILED', -6),
          deleteEvent('Sg', 'DELETE_FAILED', -7, 'resource has a dependent object'),
          deleteEvent('Sg', 'DELETE_IN_PROGRESS', -12),
          stackEvent('DELETE_IN_PROGRESS', -13)
        ]);
        await poll(2);
        expect(startCalls).toBe(0);
        expect(settled()).toBe('pending');
      },
      { action: 'delete', startedAfter: started, onResourceDeletesStarted: () => startCalls++ }
    );
  });

  test('a delete that has failed starts nothing more, also when its resource events are listed late', async () => {
    let startCalls = 0;
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        const start = stackEvent('DELETE_IN_PROGRESS', 1);
        // The poll sees only the stack fail. The read after the end lists the resource that could not be deleted.
        events.mockImplementation(async (_stack, since) => [
          stackEvent('DELETE_FAILED', 8),
          ...(since.getTime() < start.Timestamp.getTime()
            ? []
            : [deleteEvent('Sg', 'DELETE_FAILED', 7, 'resource has a dependent object')]),
          start
        ]);
        await poll();
        await expect(monitoring).rejects.toThrow('resource has a dependent object');
        expect(startCalls).toBe(0);
      },
      { action: 'delete', onResourceDeletesStarted: () => startCalls++ }
    );
  });

  test('a failed delete gives the command that leaves out what AWS could not delete', async () => {
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        const resources = spyOn(awsSdkManager.cloudFormation, 'getResources').mockResolvedValue([
          { LogicalResourceId: 'Sg', ResourceStatus: 'DELETE_FAILED' },
          { LogicalResourceId: 'Queue', ResourceStatus: 'DELETE_COMPLETE' }
        ] as Awaited<ReturnType<typeof awsSdkManager.cloudFormation.getResources>>);
        try {
          events.mockResolvedValue([
            stackEvent('DELETE_FAILED', 8),
            deleteEvent('Sg', 'DELETE_FAILED', 7, 'resource has a dependent object'),
            stackEvent('DELETE_IN_PROGRESS', 1)
          ]);
          const failure = monitoring.catch((error: unknown) => error);
          await poll();
          const { hint } = (await failure) as { hint?: string | string[] };
          expect([hint].flat()).toContainEqual(
            expect.stringMatching(/delete-stack --stack-name \S+ --region \S+ --retain-resources Sg$/)
          );
        } finally {
          resources.mockRestore();
        }
      },
      { action: 'delete' }
    );
  });

  test('reports that resource deletes have started at the first resource event', async () => {
    let startCalls = 0;
    await withMonitor(
      async ({ poll, events }) => {
        events.mockResolvedValue([stackEvent('DELETE_IN_PROGRESS')]);
        await poll();
        expect(startCalls).toBe(0);
        events.mockResolvedValue([
          deleteEvent('Queue', 'DELETE_COMPLETE', 3),
          deleteEvent('Queue', 'DELETE_IN_PROGRESS', 2),
          stackEvent('DELETE_IN_PROGRESS')
        ]);
        await poll(2);
        expect(startCalls).toBe(1);
      },
      { action: 'delete', onResourceDeletesStarted: () => startCalls++ }
    );
  });

  test('finishes once the caller accepts every pending resource; retained and deleted ones are not pending', async () => {
    const asked: string[][] = [];
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        events.mockResolvedValue([
          deleteEvent('Bucket', 'DELETE_SKIPPED', 2),
          deleteEvent('Queue', 'DELETE_COMPLETE', 2),
          deleteEvent('Cdn', 'DELETE_IN_PROGRESS', 1),
          stackEvent('DELETE_IN_PROGRESS')
        ]);
        await poll();
        await expect(monitoring).resolves.toEqual({
          deletionContinuesInBackground: [
            { logicalId: 'Cdn', resourceType: 'AWS::CloudFront::Distribution', physicalId: 'Cdn-id' }
          ]
        });
        expect(asked).toEqual([['Cdn']]);
      },
      {
        action: 'delete',
        stackResources: [
          ['Bucket', 'AWS::S3::Bucket'],
          ['Queue', 'AWS::SQS::Queue'],
          ['Cdn', 'AWS::CloudFront::Distribution']
        ],
        canFinishDeleteInBackground: async (pending) => {
          asked.push(pending.map(({ logicalId }) => logicalId));
          return pending;
        }
      }
    );
  });

  test('keeps waiting while a resource has failed to delete, or the caller declines', async () => {
    for (const failed of [true, false]) {
      let asked = 0;
      await withMonitor(
        async ({ settled, poll, events }) => {
          events.mockResolvedValue([
            ...(failed ? [deleteEvent('Sg', 'DELETE_FAILED', 2, 'resource has a dependent object')] : []),
            deleteEvent('Sg', 'DELETE_IN_PROGRESS', 1),
            stackEvent('DELETE_IN_PROGRESS')
          ]);
          await poll();
          expect(settled()).toBe('pending');
          expect(asked).toBe(failed ? 0 : 1);
        },
        {
          action: 'delete',
          stackResources: [['Sg', 'AWS::EC2::SecurityGroup']],
          canFinishDeleteInBackground: async () => {
            asked++;
            return undefined;
          }
        }
      );
    }
  });
});

describe('polling stack events', () => {
  test('a delete is polled every second, so its end is noticed within about a second', async () => {
    await withMonitor(
      async ({ monitoring, poll, pollingIntervalMs, events }) => {
        expect(pollingIntervalMs).toBe(1000);
        events.mockResolvedValue([stackEvent('DELETE_IN_PROGRESS')]);
        await poll();
        events.mockResolvedValue([stackEvent('DELETE_COMPLETE', 2)]);
        await poll();
        await expect(monitoring).resolves.toEqual({});
      },
      { action: 'delete' }
    );
  });

  test('an operation running for more than five minutes is polled every other second', async () => {
    const startedAt = performance.now();
    const clock = spyOn(performance, 'now').mockReturnValue(startedAt);
    try {
      await withMonitor(async ({ poll, events }) => {
        events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
        await poll(2);
        expect(events).toHaveBeenCalledTimes(2);
        clock.mockReturnValue(startedAt + 5 * 60_000 + 1);
        await poll(4);
        expect(events).toHaveBeenCalledTimes(4);
      });
    } finally {
      clock.mockRestore();
    }
  });
});

describe("AWS's clock", () => {
  afterEach(() => time.resetAwsClockSync());

  const withAwsDateResponses = async (run: (requests: () => number) => Promise<void>, { failing = false } = {}) => {
    let requests = 0;
    const fetch = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      requests++;
      if (failing) throw new Error('connect ETIMEDOUT');
      return new Response(null, { headers: { date: new Date(Date.now() + 30_000).toUTCString() } });
    }) as unknown as typeof globalThis.fetch);
    try {
      await run(() => requests);
    } finally {
      fetch.mockRestore();
    }
  };

  test('is read once and reused by later stack operations of the same command', async () => {
    await withAwsDateResponses(async (requests) => {
      time.startAwsClockSync();
      const first = await time.getAwsSynchronizedTime();
      const second = await time.getAwsSynchronizedTime();
      expect(requests()).toBe(1);
      // AWS's Date header has one-second resolution.
      expect(Math.abs(first.getTime() - (Date.now() + 30_000))).toBeLessThan(1500);
      expect(second.getTime()).toBeGreaterThanOrEqual(first.getTime());
    });
  });

  test('after a minute it is read again, while callers keep using the previous reading', async () => {
    const startedAt = performance.now();
    const clock = spyOn(performance, 'now').mockReturnValue(startedAt);
    try {
      await withAwsDateResponses(async (requests) => {
        await time.getAwsSynchronizedTime();
        clock.mockReturnValue(startedAt + 60_001);
        let pending = true;
        const later = time.getAwsSynchronizedTime().finally(() => (pending = false));
        await Promise.resolve();
        await Promise.resolve();
        expect(pending).toBe(false);
        expect(Math.abs((await later).getTime() - (Date.now() + 30_000))).toBeLessThan(1500);
        expect(requests()).toBe(2);
      });
    } finally {
      clock.mockRestore();
    }
  });

  test('falls back to the local clock when AWS cannot be reached, without asking again for every call', async () => {
    await withAwsDateResponses(
      async (requests) => {
        const now = await time.getAwsSynchronizedTime();
        await time.getAwsSynchronizedTime();
        expect(requests()).toBe(1);
        expect(Math.abs(now.getTime() - Date.now())).toBeLessThan(1000);
      },
      { failing: true }
    );
  });
});

describe('finishing an update when its cleanup starts', () => {
  const removedCdn = { finishWhenCleanupStarts: true, removedResources: ['SiteCdn'] };

  test('the deploy finishes at the cleanup event and says how many old resources AWS still deletes', async () => {
    await withMonitor(async ({ monitoring, poll, events }) => {
      events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
      await poll();
      events.mockResolvedValue([
        stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 30),
        stackEvent('UPDATE_IN_PROGRESS')
      ]);
      await poll();
      await expect(monitoring).resolves.toEqual({ resourcesDeletedInBackground: 1 });
    }, removedCdn);
  });

  test('an update that removes nothing finishes at the cleanup event without a note', async () => {
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
        await poll();
        events.mockResolvedValue([stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 30)]);
        await poll();
        await expect(monitoring).resolves.toEqual({});
      },
      { finishWhenCleanupStarts: true }
    );
  });

  test('the stack status finishes the deploy when the cleanup event is missed', async () => {
    await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
      events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
      await poll();
      getDetails.mockResolvedValue(stackDetails('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS'));
      events.mockResolvedValue([]);
      await poll(2);
      await expect(monitoring).resolves.toEqual({ resourcesDeletedInBackground: 1 });
    }, removedCdn);
  });

  test('a cleanup that already ended in the same batch still reports its failed deletions', async () => {
    await withMonitor(async ({ monitoring, poll, events }) => {
      events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
      await poll();
      events.mockResolvedValue(
        [
          stackEvent('UPDATE_IN_PROGRESS'),
          stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 30),
          resourceEvent('SiteCdn', 'DELETE_IN_PROGRESS', 31),
          resourceEvent('SiteCdn', 'DELETE_FAILED', 32),
          stackEvent('UPDATE_COMPLETE', 33)
        ].toReversed()
      );
      await poll();
      const result = (await monitoring) as { warningMessages?: string[] };
      expect(result.warningMessages?.[0]).toContain('errors occurred during old resources CLEANUP');
    }, removedCdn);
  });

  test('without the option, other updates still wait for the cleanup to end', async () => {
    await withMonitor(async ({ settled, monitoring, poll, events }) => {
      events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
      await poll();
      events.mockResolvedValue([stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 30)]);
      await poll();
      expect(settled()).toBe('pending');
      events.mockResolvedValue([stackEvent('UPDATE_COMPLETE', 90)]);
      await poll();
      await expect(monitoring).resolves.toEqual({});
    });
  });
});

describe('failed deletions of the last cleanup', () => {
  test('are the DELETE_FAILED events after the last cleanup started, newest per resource', () => {
    const events = [
      stackEvent('UPDATE_COMPLETE', 100),
      resourceEvent('OldCdn', 'DELETE_FAILED', 99),
      resourceEvent('OldCdn', 'DELETE_IN_PROGRESS', 60),
      resourceEvent('OldCdn', 'DELETE_FAILED', 50),
      resourceEvent('OldCdn', 'DELETE_IN_PROGRESS', 41),
      stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 40),
      // A deletion that failed during the update itself was retried and is not a cleanup failure.
      resourceEvent('Replaced', 'DELETE_FAILED', 20),
      stackEvent('UPDATE_IN_PROGRESS', 0)
    ];
    expect(findFailedCleanupDeletions(events).map(({ EventId }) => EventId)).toEqual(['OldCdn-DELETE_FAILED-99']);
  });

  test('are none when the cleanup deleted everything or there was no cleanup', () => {
    expect(
      findFailedCleanupDeletions([
        stackEvent('UPDATE_COMPLETE', 100),
        resourceEvent('OldCdn', 'DELETE_COMPLETE', 90),
        stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 40)
      ])
    ).toEqual([]);
    expect(findFailedCleanupDeletions([stackEvent('CREATE_COMPLETE', 10)])).toEqual([]);
    // A retry that deleted the resource after all.
    expect(
      findFailedCleanupDeletions([
        stackEvent('UPDATE_COMPLETE', 100),
        resourceEvent('OldCdn', 'DELETE_COMPLETE', 90),
        resourceEvent('OldCdn', 'DELETE_FAILED', 50),
        stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 40)
      ])
    ).toEqual([]);
  });
});

describe('reporting failed cleanup deletions', () => {
  /** A deployment bucket held in memory; `failReads` makes every read fail like a missing permission. */
  const withBucket = async (
    run: (bucket: { objects: Map<string, string>; puts: () => number }) => Promise<void>,
    { failReads = false } = {}
  ) => {
    const objects = new Map<string, string>();
    let putCount = 0;
    const get = spyOn(awsSdkManager.s3, 'getObjectText').mockImplementation(async ({ bucketName, s3Key }) => {
      const body = objects.get(`${bucketName}/${s3Key}`);
      if (failReads || body === undefined) throw new Error('NoSuchKey');
      return body;
    });
    const put = spyOn(awsSdkManager.s3, 'putObject').mockImplementation(async ({ bucketName, s3Key, body }) => {
      putCount++;
      objects.set(`${bucketName}/${s3Key}`, body as string);
      return {} as Awaited<ReturnType<typeof awsSdkManager.s3.putObject>>;
    });
    try {
      await run({ objects, puts: () => putCount });
    } finally {
      get.mockRestore();
      put.mockRestore();
    }
  };
  const report = (failures: MonitoredStackEvent[]) =>
    takeUnreportedCleanupFailures({ failures, deploymentBucketName: 'deployment-bucket' }).then((events) =>
      events.map(({ EventId }) => EventId)
    );

  test('reports each failure once, also to later commands that find no new stack events', async () => {
    await withBucket(async ({ objects, puts }) => {
      const oldCdn = resourceEvent('OldCdn', 'DELETE_FAILED', 99);
      expect(await report([oldCdn])).toEqual(['OldCdn-DELETE_FAILED-99']);
      expect(objects.get(`deployment-bucket/${REPORTED_CLEANUP_FAILURES_S3_KEY}`)).toBe(
        JSON.stringify(['OldCdn-DELETE_FAILED-99'])
      );
      expect(await report([oldCdn])).toEqual([]);
      expect(puts()).toBe(1);
      // A later update's cleanup fails again.
      const oldDatabase = resourceEvent('OldDatabase', 'DELETE_FAILED', 300);
      expect(await report([oldDatabase])).toEqual(['OldDatabase-DELETE_FAILED-300']);
      expect(await report([oldDatabase])).toEqual([]);
    });
  });

  // Not everything in the deployment bucket is an artifact; a bucket that still holds anything cannot be deleted.
  test('deleting the stack empties the whole deployment bucket, the record included', async () => {
    const stored = [
      { Key: REPORTED_CLEANUP_FAILURES_S3_KEY, VersionId: 'null' },
      { Key: 'bucket-sync-manifest/v000002.json', VersionId: 'null' },
      { Key: 'cf-templates/v000002-abc.yml', VersionId: 'null' }
    ];
    const listed = spyOn(awsSdkManager.s3, 'listObjectVersions').mockResolvedValue(
      stored as Awaited<ReturnType<typeof awsSdkManager.s3.listObjectVersions>>
    );
    const deleted = spyOn(awsSdkManager.s3, 'deleteObjects').mockResolvedValue(
      {} as Awaited<ReturnType<typeof awsSdkManager.s3.deleteObjects>>
    );
    try {
      await deploymentArtifactManager.deleteAllObjects();
      expect(deleted.mock.calls[0]?.[1]).toEqual(stored);
    } finally {
      listed.mockRestore();
      deleted.mockRestore();
    }
  });

  // A delete that is killed between emptying the bucket and asking CloudFormation is run again. It then needs the lock,
  // the stage's records (a sleeping stage is only partly woken before a delete, and must still be brought back if the
  // delete does not go through), and the record of the previous database instances a resize kept.
  test('before the delete is requested, the lock, the records of the stage and the resize record stay', async () => {
    const stored = [
      { Key: 'stack-operation-lock.json', VersionId: 'null' },
      { Key: 'stacktape-feature-delete-reconciled.json', VersionId: 'null' },
      { Key: 'stacktape-feature-state.json', VersionId: 'null' },
      { Key: 'stacktape-feature-state.backup.json', VersionId: 'null' },
      // Without the settings of the release in effect, the next command stops: it cannot tell which resources to
      // bring back (found on real AWS, PR #587 run 9).
      { Key: 'stage-settings-b7889ab19fda07b7bff8.json', VersionId: 'null' },
      { Key: 'database-resize-state.json', VersionId: 'null' },
      { Key: 'cf-templates/v000002-abc.yml', VersionId: 'null' }
    ];
    const listed = spyOn(awsSdkManager.s3, 'listObjectVersions').mockResolvedValue(
      stored as Awaited<ReturnType<typeof awsSdkManager.s3.listObjectVersions>>
    );
    const deleted = spyOn(awsSdkManager.s3, 'deleteObjects').mockResolvedValue(
      {} as Awaited<ReturnType<typeof awsSdkManager.s3.deleteObjects>>
    );
    try {
      await deploymentArtifactManager.deleteAllObjects({ keepStackLock: true });
      expect(deleted.mock.calls[0]?.[1]).toEqual([{ Key: 'cf-templates/v000002-abc.yml', VersionId: 'null' }]);
      // Once CloudFormation has the delete, everything goes.
      await deploymentArtifactManager.deleteAllObjects();
      expect(deleted.mock.calls[1]?.[1]).toEqual(stored);
    } finally {
      listed.mockRestore();
      deleted.mockRestore();
    }
  });

  test('reports every failure when the record cannot be read or there is no deployment bucket', async () => {
    await withBucket(
      async () => {
        const failure = resourceEvent('OldCdn', 'DELETE_FAILED', 99);
        expect(await report([failure])).toEqual(['OldCdn-DELETE_FAILED-99']);
        expect(await report([failure])).toEqual(['OldCdn-DELETE_FAILED-99']);
        expect(await takeUnreportedCleanupFailures({ failures: [failure], deploymentBucketName: undefined })).toEqual([
          failure
        ]);
      },
      { failReads: true }
    );
  });
});

test('the resources deleted during cleanup are the removed and replaced ones, not the retained ones', () => {
  const diff = diffTemplate(
    {
      Resources: {
        Removed: { Type: 'AWS::SQS::Queue', Properties: {} },
        Retained: { Type: 'AWS::SQS::Queue', DeletionPolicy: 'Retain', Properties: {} },
        Replaced: { Type: 'AWS::SQS::Queue', Properties: { QueueName: 'one' } },
        Updated: { Type: 'AWS::SQS::Queue', Properties: { VisibilityTimeout: 30 } }
      }
    },
    {
      Resources: {
        Replaced: { Type: 'AWS::SQS::Queue', Properties: { QueueName: 'two' } },
        Updated: { Type: 'AWS::SQS::Queue', Properties: { VisibilityTimeout: 60 } },
        Added: { Type: 'AWS::SQS::Queue', Properties: {} }
      }
    }
  );
  expect(countResourcesDeletedDuringCleanup(diff)).toBe(2);
  expect(countResourcesDeletedDuringCleanup(undefined)).toBe(0);
});

describe('a deploy that fails without automatic rollback', () => {
  const failedUpdate = async ({ outputs }: { outputs: Record<string, string> }) => {
    let error: unknown;
    const previous = stackManager.existingStackDetails;
    stackManager.existingStackDetails = {
      ...stackDetails('UPDATE_COMPLETE'),
      Outputs: Object.entries(outputs).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
      stackOutput: outputs
    };
    try {
      await withMonitor(async ({ monitoring, poll, events }) => {
        events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS')]);
        await poll();
        events.mockResolvedValue([
          { ...stackEvent('UPDATE_FAILED', 30), ResourceStatusReason: 'The following resource(s) failed to update' },
          stackEvent('UPDATE_IN_PROGRESS')
        ]);
        await poll();
        error = await monitoring.catch((err) => err);
      });
    } finally {
      stackManager.existingStackDetails = previous;
    }
    return ((error as { hints?: string[] }).hints ?? []).join('\n');
  };

  test('says the stack stays in UPDATE_FAILED and how to continue or undo it', async () => {
    const hints = await failedUpdate({ outputs: { StpDeploymentVersion: 'v000003' } });
    expect(hints).toContain('UPDATE_FAILED');
    expect(hints).toContain('deploy');
    expect(hints).toContain('stack recover');
  });

  test('after a failed first deploy, offers delete instead of recovery', async () => {
    const hints = await failedUpdate({ outputs: {} });
    expect(hints).toContain('delete');
    expect(hints).not.toContain('stack recover');
  });
});

describe('loading a deployed stack', () => {
  test.each([
    { loadsResourceDetails: true, reads: ['template', 'tags'] },
    { loadsResourceDetails: false, reads: ['template'] }
  ])('loads the template beside the function tags: %o', ({ loadsResourceDetails, reads: expectedReads }) =>
    withCredentiallessSynthesisBoundary(async () => {
      const { existingStackDetails, existingStackResources } = stackManager;
      const { localTargetAwsAccount } = globalStateManager;
      globalStateManager.localTargetAwsAccount = {
        id: 'local-account',
        organizationId: 'local',
        name: 'local',
        awsAccountId: '123456789012',
        connectionMode: 'BASIC',
        state: 'ACTIVE',
        primaryRegions: ['eu-west-1'],
        defaultRegion: 'eu-west-1'
      };
      globalStateManager.rawCommands = ['logs'];
      globalStateManager.rawArgs = { region: 'eu-west-1' };
      resetDomainServiceInitialization();
      const reads: string[] = [];
      const templateLoading = Promise.withResolvers<void>();
      const spies = [
        spyOn(awsSdkManager.cloudFormation, 'getDetails').mockResolvedValue(stackDetails('UPDATE_COMPLETE')),
        spyOn(awsSdkManager.cloudFormation, 'getResources').mockResolvedValue([
          {
            LogicalResourceId: 'ApiFunction',
            PhysicalResourceId: `${stackName}-api`,
            ResourceType: 'AWS::Lambda::Function',
            ResourceStatus: 'CREATE_COMPLETE',
            LastUpdatedTimestamp: started
          }
        ]),
        // The tags arrive only once the template is loading, so reading the template after them would never finish.
        spyOn(awsSdkManager.lambda, 'getFunctionTags').mockImplementation(async () => {
          await templateLoading.promise;
          reads.push('tags');
          return { team: 'payments' };
        })
      ];
      try {
        await stackManager.init({
          stackName,
          commandModifiesStack: false,
          commandRequiresDeployedStack: true,
          loadsResourceDetails,
          whileLoadingResourceDetails: async () => {
            expect(stackManager.existingStackDetails?.StackName).toBe(stackName);
            reads.push('template');
            templateLoading.resolve();
          }
        });
        expect(reads).toEqual([...expectedReads]);
        expect(
          stackManager.existingStackResources.map(({ LogicalResourceId, tags }) => [LogicalResourceId, tags])
        ).toEqual([['ApiFunction', loadsResourceDetails ? [{ key: 'team', value: 'payments' }] : undefined]]);
      } finally {
        for (const spy of spies) spy.mockRestore();
        resetDomainServiceInitialization();
        globalStateManager.localTargetAwsAccount = localTargetAwsAccount;
        Object.assign(stackManager, { existingStackDetails, existingStackResources });
      }
    })
  );
});

describe('continuing a stack an earlier deploy left failed', () => {
  const withStack = (status: StackDetails['StackStatus'], run: () => void) => {
    globalStateManager.rawCommands = ['deploy'];
    globalStateManager.rawArgs = { region: 'eu-west-1' };
    const { existingStackDetails, existingStackResources } = stackManager;
    stackManager.existingStackDetails = stackDetails(status);
    stackManager.existingStackResources = [];
    try {
      run();
    } finally {
      stackManager.existingStackDetails = existingStackDetails;
      stackManager.existingStackResources = existingStackResources;
    }
  };

  test.each(['CREATE_FAILED', 'UPDATE_FAILED'] as const)(
    'a deploy over %s updates the stack without rollback and never takes the fast path',
    (status) => {
      withStack(status, () => {
        expect(stackManager.stackActionType).toBe('update');
        expect(stackManager.continuesFailedStack).toBe(true);
        expect(stackManager.rollsBackOnFailure).toBe(false);
        expect(stackManager.reasonToContinueFailedStack).toContain(status);
      });
    }
  );

  test('a healthy stack is not continued', () => {
    withStack('UPDATE_COMPLETE', () => {
      expect(stackManager.continuesFailedStack).toBe(false);
      expect(stackManager.reasonToContinueFailedStack).toBeUndefined();
    });
  });
});

describe('an update that replaces resources', () => {
  const oldTemplate = {
    Resources: {
      Db: { Type: 'AWS::RDS::DBInstance', Properties: { DBInstanceClass: 'db.t4g.micro' } },
      Task: { Type: 'AWS::ECS::TaskDefinition', Properties: { Cpu: '256', Memory: '512' } },
      Service: { Type: 'AWS::ECS::Service', Properties: { TaskDefinition: { Ref: 'Task' } } }
    },
    Outputs: { StpDeploymentVersion: { Value: 'v000001' } }
  };
  const newTemplate = {
    ...oldTemplate,
    Resources: {
      ...oldTemplate.Resources,
      Task: { ...oldTemplate.Resources.Task, Properties: { Cpu: '512', Memory: '1024' } }
    }
  };

  const plan = (status: StackDetails['StackStatus'], { deployed }: { deployed: boolean }) => {
    globalStateManager.rawCommands = ['deploy'];
    globalStateManager.rawArgs = { region: 'eu-west-1' };
    templateManager.template = structuredClone(newTemplate) as never;
    stackManager.existingStackDetails = {
      ...stackDetails(status),
      Outputs: deployed ? [{ OutputKey: 'StpDeploymentVersion', OutputValue: 'v000001' }] : []
    };
    stackManager.existingStackResources = ['Db', 'Task'].map((LogicalResourceId) => ({ LogicalResourceId })) as never;
    stackManager.planUpdate(diffTemplate(oldTemplate, newTemplate));
  };

  test('a healthy stack rolls this update back on failure, because CloudFormation replaces only then', () => {
    plan('UPDATE_COMPLETE', { deployed: true });
    expect(stackManager.rollsBackOnFailure).toBe(true);
    expect(stackManager.reasonForRollbackOfUpdate).toContain('Task');
    expect(stackManager.getTemplateBeforeReplacing()).toBeUndefined();
  });

  test('a failed first deploy first removes what it replaces and what depends on it, keeping the database', () => {
    plan('CREATE_FAILED', { deployed: false });
    expect(stackManager.rollsBackOnFailure).toBe(false);
    const step = stackManager.getTemplateBeforeReplacing();
    expect(step?.removedResources).toEqual(['Service', 'Task']);
    expect(Object.keys(step!.template.Resources)).toEqual(['Db']);
    // A failure of the full deploy must still leave a stack that was never deployed.
    expect(step!.template.Outputs).toBeUndefined();
  });

  test('a never-deployed stack recreates resources whose update failed, whatever its stored template says', () => {
    globalStateManager.rawCommands = ['deploy'];
    globalStateManager.rawArgs = { region: 'eu-west-1' };
    templateManager.template = structuredClone(newTemplate) as never;
    stackManager.existingStackDetails = { ...stackDetails('UPDATE_FAILED'), Outputs: [] };
    stackManager.existingStackResources = [
      { LogicalResourceId: 'Db', ResourceType: 'AWS::RDS::DBInstance', ResourceStatus: 'UPDATE_ROLLBACK_COMPLETE' },
      {
        LogicalResourceId: 'Task',
        ResourceType: 'AWS::ECS::TaskDefinition',
        ResourceStatus: 'UPDATE_ROLLBACK_COMPLETE'
      }
    ] as never;
    // The stored template is the failed attempt's, so it already equals the new one.
    stackManager.planUpdate(diffTemplate(newTemplate, newTemplate));
    expect(stackManager.getTemplateBeforeReplacing()?.removedResources).toEqual(['Service', 'Task']);
  });

  test('a deployed stack recreates what its failed update added, keeping the release version', () => {
    globalStateManager.rawCommands = ['deploy'];
    globalStateManager.rawArgs = { region: 'eu-west-1' };
    templateManager.template = structuredClone(newTemplate) as never;
    stackManager.existingStackDetails = {
      ...stackDetails('UPDATE_FAILED'),
      Outputs: [{ OutputKey: 'StpDeploymentVersion', OutputValue: 'v000001' }],
      stackOutput: { StpDeploymentVersion: 'v000001' }
    };
    stackManager.existingStackResources = ['Db', 'Task'].map((LogicalResourceId) => ({ LogicalResourceId })) as never;
    // The last release had only the database; the failed update added the service.
    stackManager.planUpdate(diffTemplate(oldTemplate, newTemplate), {
      lastReleaseTemplate: { Resources: { Db: oldTemplate.Resources.Db } } as never
    });
    const step = stackManager.getTemplateBeforeReplacing();
    expect(step?.removedResources).toEqual(['Service', 'Task']);
    expect(step?.template.Outputs).toEqual({ StpDeploymentVersion: { Value: 'v000001' } });
  });

  test('a mapping change of a healthy stack rolls back on failure, as it can replace resources', () => {
    plan('UPDATE_COMPLETE', { deployed: true });
    stackManager.planUpdate(
      diffTemplate(
        { ...oldTemplate, Mappings: { Sizing: { Task: { Cpu: '256' } } } },
        { ...oldTemplate, Mappings: { Sizing: { Task: { Cpu: '512' } } } }
      )
    );
    expect(stackManager.rollsBackOnFailure).toBe(true);
    expect(stackManager.reasonForRollbackOfUpdate).toContain('mappings');
  });

  test('a deployed stack left in UPDATE_FAILED is not changed and is recovered first', () => {
    expect(() => plan('UPDATE_FAILED', { deployed: true })).toThrow(/cannot do while it continues a failed deploy/);
  });
});

describe('reading the events of one operation', () => {
  const lambda = (memory: number) => ({ Type: 'AWS::Lambda::Function', Properties: { MemorySize: memory } });
  const functions = (memory: number, names = ['ApiFunction', 'WorkerFunction', 'MailFunction']) => ({
    Resources: Object.fromEntries(names.map((name) => [name, lambda(memory)]))
  });
  const threeUpdates = { recordProgress: true, deployedTemplate: functions(512), updatedTemplate: functions(1024) };
  const statusOf = (logicalId: string) => operationSession.store.getSnapshot().stack?.resources[logicalId]?.status;
  const because = (event: MonitoredStackEvent, ResourceStatusReason: string) => ({ ...event, ResourceStatusReason });
  const ofOperation = (event: MonitoredStackEvent, OperationId: string) => ({ ...event, OperationId });
  const notFound = 'Resource handler returned message: "Function not found: arn:aws:lambda:eu-west-1:1:function:x"';

  test('a resource CloudFormation only cancelled is not a failed one, and neither is one it never started', async () => {
    // The order CloudFormation reported a real failed update in (18 Dec 2026): the cancelled resource had no event
    // before its UPDATE_FAILED, and the rollback is an operation of its own.
    await withMonitor(async ({ monitoring, poll, events }) => {
      events.mockResolvedValue([
        ofOperation(resourceEvent('ApiFunction', 'UPDATE_COMPLETE', 9), 'rollback'),
        ofOperation(stackEvent('UPDATE_ROLLBACK_IN_PROGRESS', 7), 'rollback'),
        ofOperation(
          because(resourceEvent('WorkerFunction', 'UPDATE_FAILED', 6), 'Resource update cancelled'),
          'update'
        ),
        ofOperation(because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), notFound), 'update'),
        ofOperation(resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5), 'update'),
        ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update')
      ]);
      await poll();
      const failure = await monitoring.then(
        () => undefined,
        (error: Error) => error
      );
      expect(failure?.message).toContain('Function not found');
      expect(failure?.message).not.toContain('cancelled');
      expect(['ApiFunction', 'WorkerFunction', 'MailFunction'].map(statusOf)).toEqual([
        'failed',
        'cancelled',
        'cancelled'
      ]);
    }, threeUpdates);
  });

  test('an update the user cancelled says so, instead of failing without a reason', async () => {
    await withMonitor(async ({ monitoring, poll, events }) => {
      const previousTargetStack = globalStateManager.targetStack;
      globalStateManager.targetStack = { ...previousTargetStack, stackName };
      events.mockResolvedValue([
        because(stackEvent('UPDATE_ROLLBACK_IN_PROGRESS', 7), 'User Initiated'),
        because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), 'Resource update cancelled'),
        resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5),
        stackEvent('UPDATE_IN_PROGRESS', 1)
      ]);
      try {
        await poll();
        await expect(monitoring).rejects.toThrow('cancelled by the user');
      } finally {
        globalStateManager.targetStack = previousTargetStack;
      }
    }, threeUpdates);
  });

  test('a failure known only from the status of the stack gets its cause from one more read of the events', async () => {
    await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
      const start = ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update');
      events.mockResolvedValue([start]);
      await poll();
      // The polls see nothing more. The read since the start of the operation lists what happened, the rollback's
      // own events included.
      events.mockImplementation(async (_stack, since) =>
        since.getTime() < start.Timestamp.getTime()
          ? []
          : [
              ofOperation(resourceEvent('ApiFunction', 'UPDATE_COMPLETE', 9), 'rollback'),
              ofOperation(because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), notFound), 'update'),
              ofOperation(resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5), 'update'),
              start
            ]
      );
      getDetails.mockResolvedValue({
        ...stackDetails('UPDATE_ROLLBACK_IN_PROGRESS'),
        StackStatusReason: 'The following resource(s) failed to update: [ApiFunction].'
      });
      await poll(2);
      await expect(monitoring).rejects.toThrow('Function not found');
      expect(statusOf('ApiFunction')).toBe('failed');
    }, threeUpdates);
  });

  test('after a success nothing stays open: unfinished is complete, untouched needed no change', async () => {
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        events.mockResolvedValue([
          stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 9),
          resourceEvent('WorkerFunction', 'UPDATE_IN_PROGRESS', 6),
          resourceEvent('ApiFunction', 'UPDATE_COMPLETE', 6),
          resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5),
          stackEvent('UPDATE_IN_PROGRESS', 1)
        ]);
        await poll();
        await expect(monitoring).resolves.toEqual({ resourcesDeletedInBackground: 1 });
        expect(['ApiFunction', 'WorkerFunction', 'MailFunction'].map(statusOf)).toEqual([
          'complete',
          'complete',
          'skipped'
        ]);
        // CloudFormation deletes it after the update has ended.
        expect(statusOf('OldFunction')).toBe('planned');
      },
      {
        ...threeUpdates,
        deployedTemplate: functions(512, ['ApiFunction', 'WorkerFunction', 'MailFunction', 'OldFunction']),
        finishWhenCleanupStarts: true
      }
    );
  });

  test('the newest start is this operation, also when older operations are in the window', async () => {
    await withMonitor(async ({ settled, poll, events }) => {
      events.mockResolvedValue([
        stackEvent('UPDATE_IN_PROGRESS', 30),
        stackEvent('UPDATE_COMPLETE', 10),
        stackEvent('UPDATE_IN_PROGRESS', 1)
      ]);
      await poll(2);
      expect(settled()).toBe('pending');
    });
  });

  test('a start older than the first window is found by looking further back', async () => {
    await withMonitor(async ({ monitoring, settled, poll, events }) => {
      // The machine's clock runs ahead of AWS's, so the first window starts after the operation did.
      events.mockImplementation(async (_stack, since) =>
        since.getTime() < started.getTime() - 60_000
          ? [stackEvent('UPDATE_COMPLETE', -30), stackEvent('UPDATE_IN_PROGRESS', -40)]
          : []
      );
      await poll(10);
      expect(settled()).toBe('pending');
      await poll();
      await expect(monitoring).resolves.toEqual({});
    });
  });

  test('an operation whose start never shows up fails instead of waiting forever', async () => {
    await withMonitor(async ({ monitoring, poll }) => {
      await poll(60);
      await expect(monitoring).rejects.toThrow('its start did not appear in the stack events');
    });
  });

  test('a creation that CloudFormation rolls back fails with the cause', async () => {
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        events.mockResolvedValue([
          because(stackEvent('ROLLBACK_IN_PROGRESS', 7), 'The following resource(s) failed to create: [ApiFunction].'),
          because(resourceEvent('ApiFunction', 'CREATE_FAILED', 6), notFound),
          resourceEvent('ApiFunction', 'CREATE_IN_PROGRESS', 5),
          stackEvent('CREATE_IN_PROGRESS', 1)
        ]);
        await poll();
        await expect(monitoring).rejects.toThrow('Function not found');
      },
      { action: 'create' }
    );
  });

  test('one failed read of the events does not end the monitoring; reads failing for a minute do', async () => {
    const clock = spyOn(performance, 'now').mockReturnValue(0);
    const unreachable = new Error('getaddrinfo ENOTFOUND cloudformation.eu-west-1.amazonaws.com');
    try {
      await withMonitor(async ({ monitoring, settled, poll, events }) => {
        events.mockRejectedValueOnce(unreachable);
        await poll();
        expect(settled()).toBe('pending');
        clock.mockReturnValue(50_000);
        events.mockResolvedValue([stackEvent('UPDATE_IN_PROGRESS', 1)]);
        await poll();
        events.mockRejectedValue(unreachable);
        await poll();
        // More than a minute after the first failed read, less than a minute after the reads started failing again.
        clock.mockReturnValue(100_000);
        await poll();
        expect(settled()).toBe('pending');
        // After five minutes every other poll is skipped; this is not that long.
        clock.mockReturnValue(111_000);
        await poll();
        await expect(monitoring).rejects.toThrow('ENOTFOUND');
      });
    } finally {
      clock.mockRestore();
    }
  });

  test('a failed read of the events does not lose a rollback the status of the stack had shown', async () => {
    await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
      const start = ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update');
      getDetails.mockResolvedValue(stackDetails('UPDATE_ROLLBACK_IN_PROGRESS'));
      events.mockResolvedValue([start]);
      await poll();
      // This poll asks for the status; the next one would use it, and cannot read the events.
      events.mockResolvedValue([]);
      await poll();
      getDetails.mockResolvedValue(stackDetails('UPDATE_IN_PROGRESS'));
      events.mockRejectedValueOnce(new Error('Rate exceeded'));
      await poll();
      events.mockImplementation(async (_stack, since) =>
        since.getTime() < start.Timestamp.getTime()
          ? []
          : [ofOperation(because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), notFound), 'update'), start]
      );
      await poll();
      await expect(monitoring).rejects.toThrow('Function not found');
    }, threeUpdates);
  });

  test('an update whose rollback has already ended has failed, and the success of another update is not its own', async () => {
    await withMonitor(
      async ({ settled, poll, events }) => {
        events.mockResolvedValue([
          ofOperation(stackEvent('UPDATE_COMPLETE', 30), 'later'),
          ofOperation(stackEvent('UPDATE_IN_PROGRESS', 20), 'later'),
          ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update')
        ]);
        await poll(2);
        expect(settled()).toBe('pending');
      },
      { operationId: 'update' }
    );
    await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
      events.mockResolvedValue([ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update')]);
      await poll();
      // The rollback's events were never listed: only the status of the stack says how the update ended.
      events.mockResolvedValue([]);
      getDetails.mockResolvedValue({
        ...stackDetails('UPDATE_ROLLBACK_COMPLETE'),
        StackStatusReason: 'Function not found'
      });
      await poll(2);
      await expect(monitoring).rejects.toThrow('Function not found');
    }, threeUpdates);
  });

  test('a success in the status of the stack does not win over the failure in the events', async () => {
    await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
      const start = ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update');
      // The status is still the one the previous update ended with.
      getDetails.mockResolvedValue(stackDetails('UPDATE_COMPLETE'));
      events.mockResolvedValue([start]);
      await poll();
      events.mockImplementation(async (_stack, since) =>
        since.getTime() < start.Timestamp.getTime()
          ? []
          : [
              ofOperation(stackEvent('UPDATE_ROLLBACK_IN_PROGRESS', 7), 'rollback'),
              ofOperation(because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), notFound), 'update'),
              ofOperation(resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5), 'update'),
              start
            ]
      );
      await poll(2);
      await expect(monitoring).rejects.toThrow('Function not found');
      expect(statusOf('ApiFunction')).toBe('failed');
    }, threeUpdates);
  });

  test('a continued rollback is not failed by the attempt before it', async () => {
    await withMonitor(
      async ({ settled, poll, events }) => {
        // Only the earlier attempt is listed, also once the search reaches further back.
        events.mockResolvedValue([
          stackEvent('UPDATE_ROLLBACK_FAILED', -160),
          stackEvent('UPDATE_ROLLBACK_IN_PROGRESS', -200)
        ]);
        await poll(12);
        expect(settled()).toBe('pending');
      },
      { action: 'rollback', startedAfter: new Date(started.getTime() - 160_000) }
    );
  });

  test('continuing a failed rollback monitors only what follows the events the stack already has', async () => {
    await withCredentiallessSynthesisBoundary(async () => {
      const calls: string[] = [];
      const newestEvent = new Date(started.getTime() - 160_000);
      let monitored: { operationId?: string; startedAfter?: Date } | undefined;
      const spies = [
        spyOn(awsSdkManager.cloudFormation, 'getNewestEventTime').mockImplementation(async () => {
          calls.push('newest event');
          return newestEvent;
        }),
        spyOn(awsSdkManager.cloudFormation, 'continueRollback').mockImplementation((async () => {
          calls.push('continue rollback');
          return {};
        }) as never),
        spyOn(stackManager, 'monitorStack').mockImplementation(async (_action, _stackId, _activity, options) => {
          monitored = options;
          return {};
        })
      ];
      const previousDetails = stackManager.existingStackDetails;
      stackManager.existingStackDetails = { ...stackDetails('UPDATE_ROLLBACK_FAILED'), StackId: stackName };
      Object.defineProperty(configManager, 'deploymentConfig', { configurable: true, get: () => undefined });
      const metadata = spyOn(deployedStackOverviewManager, 'getStackMetadata').mockReturnValue(undefined as never);
      try {
        await stackManager.rollbackStack();
        expect(calls).toEqual(['newest event', 'continue rollback']);
        expect(monitored).toEqual({ operationId: undefined, startedAfter: newestEvent });
      } finally {
        delete (configManager as { deploymentConfig?: unknown }).deploymentConfig;
        stackManager.existingStackDetails = previousDetails;
        for (const spy of [...spies, metadata]) spy.mockRestore();
      }
    });
  });

  test('the repeated "in progress" of a stack whose resources are configured is not its start', async () => {
    await withMonitor(
      async ({ monitoring, poll, events }) => {
        events.mockResolvedValue([
          ofOperation(stackEvent('CREATE_COMPLETE', 13), 'create'),
          { ...ofOperation(stackEvent('CREATE_IN_PROGRESS', 10), 'create'), DetailedStatus: 'CONFIGURATION_COMPLETE' },
          ofOperation(resourceEvent('ApiFunction', 'CREATE_COMPLETE', 7), 'create'),
          // In the millisecond the stack started.
          ofOperation(resourceEvent('ApiFunction', 'CREATE_IN_PROGRESS', 1), 'create'),
          ofOperation(stackEvent('CREATE_IN_PROGRESS', 1), 'create')
        ]);
        await poll();
        await expect(monitoring).resolves.toEqual({});
        expect(statusOf('ApiFunction')).toBe('complete');
        expect(operationSession.store.getSnapshot().stack?.resources.ApiFunction?.startedAt).toBe(
          started.getTime() + 1000
        );
      },
      { action: 'create', recordProgress: true, updatedTemplate: functions(512, ['ApiFunction']) }
    );
  });

  test('an event listed late does not undo what newer events of the resource said', async () => {
    await withMonitor(async ({ monitoring, poll, events }) => {
      const start = stackEvent('UPDATE_IN_PROGRESS', 1);
      // The old copy of the replaced function could not be deleted. Its replacement's completion is listed only
      // in the read after the end.
      events.mockImplementation(async (_stack, since) => [
        stackEvent('UPDATE_COMPLETE', 12),
        because(resourceEvent('ApiFunction', 'DELETE_FAILED', 10), 'Resource is in use'),
        resourceEvent('ApiFunction', 'DELETE_IN_PROGRESS', 9),
        stackEvent('UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 8),
        ...(since.getTime() < start.Timestamp.getTime() ? [] : [resourceEvent('ApiFunction', 'UPDATE_COMPLETE', 7)]),
        resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5),
        start
      ]);
      await poll();
      const result = (await monitoring) as { warningMessages?: string[] };
      expect(result.warningMessages?.[0]).toContain('Resource is in use');
    }, threeUpdates);
  });

  test('what a rollback did to a cancelled resource is not taken for the update, also before the rollback is listed', async () => {
    await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
      const previousTargetStack = globalStateManager.targetStack;
      globalStateManager.targetStack = { ...previousTargetStack, stackName };
      const start = stackEvent('UPDATE_IN_PROGRESS', 1);
      // A rollback the user asked for keeps the update's operation ID.
      const listed = [
        resourceEvent('ApiFunction', 'UPDATE_COMPLETE', 9),
        because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), 'Resource update cancelled'),
        resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5),
        start
      ];
      let readsSinceTheStart = 0;
      let startSeen = false;
      events.mockImplementation(async (_stack, since) => {
        if (since.getTime() < start.Timestamp.getTime()) return startSeen ? [] : [start];
        // The stack's own event is listed a read later than its resources'.
        return ++readsSinceTheStart === 1
          ? listed
          : [because(stackEvent('UPDATE_ROLLBACK_IN_PROGRESS', 7), 'User Initiated'), ...listed];
      });
      getDetails.mockResolvedValue({
        ...stackDetails('UPDATE_ROLLBACK_IN_PROGRESS'),
        StackStatusReason: 'User Initiated'
      });
      try {
        await poll();
        startSeen = true;
        await poll(2);
        await expect(monitoring).rejects.toThrow('cancelled by the user');
        expect(statusOf('ApiFunction')).toBe('cancelled');
      } finally {
        globalStateManager.targetStack = previousTargetStack;
      }
    }, threeUpdates);
  });

  test('the resource the stack names as failed gets its own reason, also when that is listed last', async () => {
    await withMonitor(async ({ monitoring, poll, events }) => {
      const start = ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update');
      const rollback = ofOperation(
        because(
          stackEvent('UPDATE_ROLLBACK_IN_PROGRESS', 7),
          'The following resource(s) failed to update: [ApiFunction].'
        ),
        'rollback'
      );
      let reads = 0;
      events.mockImplementation(async () =>
        ++reads < 3
          ? [rollback, start]
          : [
              rollback,
              ofOperation(because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), notFound), 'update'),
              start
            ]
      );
      await poll();
      await expect(monitoring).rejects.toThrow('Function not found');
      expect(statusOf('ApiFunction')).toBe('failed');
    }, threeUpdates);
  });

  test('a failure known only from the status of the stack is explained by the stack event that ended it', async () => {
    await withMonitor(async ({ monitoring, poll, events, getDetails }) => {
      const validation = spyOn(awsSdkManager.cloudFormation, 'getValidationErrors').mockResolvedValue([]);
      try {
        const start = ofOperation(stackEvent('UPDATE_IN_PROGRESS', 1), 'update');
        events.mockResolvedValue([start]);
        getDetails.mockResolvedValue(stackDetails('UPDATE_FAILED'));
        await poll();
        events.mockImplementation(async (_stack, since) =>
          since.getTime() < start.Timestamp.getTime()
            ? []
            : [
                {
                  ...ofOperation(stackEvent('UPDATE_FAILED', 3), 'update'),
                  DetailedStatus: 'VALIDATION_FAILED',
                  ResourceStatusReason: 'Validation failed with 1 error(s). Call DescribeEvents for details.'
                },
                start
              ]
        );
        await poll(2);
        await expect(monitoring).rejects.toThrow('Validation failed with 1 error');
        expect(validation).toHaveBeenCalledWith({ stackName, operationId: 'update' });
      } finally {
        validation.mockRestore();
      }
    }, threeUpdates);
  });

  test('a failure whose reason only contains the word "cancelled" is a failure', async () => {
    await withMonitor(async ({ monitoring, poll, events }) => {
      const missing =
        'Resource handler returned message: "Function not found: arn:aws:lambda:eu-west-1:1:function:order-cancelled"';
      events.mockResolvedValue([
        because(stackEvent('UPDATE_FAILED', 7), 'The following resource(s) failed to update: [ApiFunction].'),
        because(resourceEvent('ApiFunction', 'UPDATE_FAILED', 6), missing),
        because(
          resourceEvent('WorkerFunction', 'UPDATE_FAILED', 6),
          'Express mode deployment failed with: Resource update cancelled'
        ),
        resourceEvent('ApiFunction', 'UPDATE_IN_PROGRESS', 5),
        stackEvent('UPDATE_IN_PROGRESS', 1)
      ]);
      await poll();
      await expect(monitoring).rejects.toThrow('order-cancelled');
      expect(['ApiFunction', 'WorkerFunction'].map(statusOf)).toEqual(['failed', 'cancelled']);
    }, threeUpdates);
  });
});

describe('a container that cannot start, seen before CloudFormation gives up on it', () => {
  // CloudFormation waits up to three hours for a service whose containers start and exit. On 18 Dec 2026 a real update
  // sat in UPDATE_IN_PROGRESS for 25 minutes after the CLI had reported the failure, until it was cancelled by hand.
  const failingService = async (rollsBack: boolean) => {
    const failed = Object.getOwnPropertyDescriptor(EcsServiceDeploymentStatusPoller.prototype, 'hasFailedTask')!;
    Object.defineProperty(EcsServiceDeploymentStatusPoller.prototype, 'hasFailedTask', { get: () => true });
    Object.defineProperty(stackManager, 'rollsBackOnFailure', { get: () => rollsBack, configurable: true });
    const details = spyOn(EcsServiceDeploymentStatusPoller.prototype, 'getFailureMessage').mockReturnValue(
      'Container service-container exited with code 1'
    );
    const parent = spyOn(calculatedStackOverviewManager, 'findStpParentNameOfCfResource').mockReturnValue('api');
    let cancelled = 0;
    let error: Error | undefined;
    try {
      await withMonitor(async ({ poll, events, monitoring }) => {
        const cancel = spyOn(awsSdkManager.cloudFormation, 'cancelUpdate').mockResolvedValue(undefined as never);
        // The service's own poller must not take the place of the monitor's interval in this harness.
        const timers = spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
        try {
          events.mockResolvedValue([
            {
              ...resourceEvent('ApiService', 'UPDATE_IN_PROGRESS', 5),
              ResourceType: 'AWS::ECS::Service',
              PhysicalResourceId: 'arn:aws:ecs:eu-west-1:123456789012:service/api-cluster/api-service'
            },
            stackEvent('UPDATE_IN_PROGRESS', 1)
          ]);
          await poll();
          error = await monitoring.then(
            () => undefined,
            (reason: Error) => reason
          );
          cancelled = cancel.mock.calls.length;
        } finally {
          timers.mockRestore();
          cancel.mockRestore();
        }
      });
    } finally {
      Object.defineProperty(EcsServiceDeploymentStatusPoller.prototype, 'hasFailedTask', failed);
      delete (stackManager as { rollsBackOnFailure?: boolean }).rollsBackOnFailure;
      details.mockRestore();
      parent.mockRestore();
    }
    return { cancelled, message: error?.message ?? '' };
  };

  test('an update that rolls back is cancelled, so the rollback starts, and the failure names the service', async () => {
    const { cancelled, message } = await failingService(true);
    expect(cancelled).toBe(1);
    expect(message).toContain(
      'failed.\n\n  1. api\n     Service api failed to start\n\nContainer service-container exited with code 1'
    );
  });

  test('an update that keeps what it changed is left to CloudFormation', async () => {
    const { cancelled, message } = await failingService(false);
    expect(cancelled).toBe(0);
    expect(message).toContain('1. api\n     Service api failed to start');
  });
});

describe('loading a stack', () => {
  const firstStack = 'arn:aws:cloudformation:eu-west-1:123456789012:stack/monitor-test/first';
  const read = (overrides: Partial<StackDetails> = {}) => ({
    ...stackDetails('UPDATE_COMPLETE'),
    StackId: firstStack,
    LastUpdatedTime: started,
    ...overrides
  });

  /** Loads a stack that CloudFormation describes as `reads`, one after another. Returns the order of the requests. */
  const loadWithLock = async (reads: (StackDetails | null)[], command: 'deploy' | 'delete' = 'deploy') => {
    const order: string[] = [];
    const lockTaken = Promise.withResolvers<void>();
    const spies = [
      spyOn(awsSdkManager.cloudFormation, 'getDetails').mockImplementation(async () => {
        order.push('details');
        return reads[Math.min(order.filter((step) => step === 'details').length, reads.length) - 1] ?? null;
      }),
      spyOn(awsSdkManager.cloudFormation, 'getResources').mockImplementation(async () => {
        order.push('list');
        const listed = order.filter((step) => step === 'list').length;
        // The list arrives only once the lock is taken, so a load that waited for it first would hang.
        await lockTaken.promise;
        return [
          {
            LogicalResourceId: `Listing${listed}`,
            ResourceType: 'AWS::SQS::Queue',
            PhysicalResourceId: 'queue',
            ResourceStatus: 'CREATE_COMPLETE',
            LastUpdatedTimestamp: started
          }
        ];
      }),
      spyOn(misc, 'wait').mockResolvedValue(undefined as never)
    ];
    globalStateManager.rawCommands = [command];
    resetDomainServiceInitialization();
    try {
      await stackManager.init({
        stackName,
        commandModifiesStack: false,
        commandRequiresDeployedStack: true,
        takeStackLock: async () => {
          order.push('lock');
          lockTaken.resolve();
          return { abandon: async () => void order.push('abandon') };
        }
      });
      return {
        order,
        stackId: stackManager.existingStackDetails?.StackId,
        resources: stackManager.existingStackResources.map(({ LogicalResourceId }) => LogicalResourceId)
      };
    } finally {
      resetDomainServiceInitialization();
      spies.forEach((spy) => spy.mockRestore());
    }
  };

  test('lists the resources while it takes the lock, and keeps the list of a stack that stayed the same', async () => {
    const { order, resources } = await loadWithLock([read(), read()]);
    expect(order).toEqual(['details', 'list', 'lock', 'details']);
    expect(resources).toEqual(['Listing1']);
  });

  // Nothing about the lock itself says that it happened: a delete removes the lock with the bucket.
  test.each([
    ['updated', { LastUpdatedTime: new Date(started.getTime() + 1000) }],
    ['left in another state', { StackStatus: 'UPDATE_ROLLBACK_COMPLETE' as const }],
    ['deleted and created again', { StackId: 'second' }]
  ])('lists the resources again when the stack was %s before the lock was taken', async (_, change) => {
    const { order, resources, stackId } = await loadWithLock([read(), read(change)]);
    expect(order).toEqual(['details', 'list', 'lock', 'details', 'list']);
    expect(resources).toEqual(['Listing2']);
    expect(stackId).toBe(read(change).StackId);
  });

  test('lets go of the lock of a stack that is gone', async () => {
    const { order, stackId } = await loadWithLock([read(), null]);
    expect(order).toEqual(['details', 'list', 'lock', 'details', 'abandon', 'list']);
    expect(stackId).toBeUndefined();
    expect(stackManager.stackDeletedWhileWaiting).toBe(true);
  });

  test('a delete stops when the stack it waited for was replaced by a new one', async () => {
    await expect(loadWithLock([read(), read({ StackId: 'second' })], 'delete')).rejects.toThrow(
      'Another operation deleted stack monitor-test while this delete was running.'
    );
  });
});
