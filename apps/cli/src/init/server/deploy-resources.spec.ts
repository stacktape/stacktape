import { describe, expect, test } from 'bun:test';
import {
  deployResourceList,
  foldDeployResource,
  pageRecord,
  recordDeployEvent,
  type DeployResource
} from './deploy-resources';

const stack = (resources: unknown[], action = 'create') => ({
  type: 'stack',
  ts: '2026-12-18T10:00:00.000Z',
  id: 'op:activity:24',
  action,
  status: 'started',
  resources
});

const resource = (ts: string, logicalId: string, status: string, extra: Record<string, unknown> = {}) => ({
  type: 'resource',
  ts,
  logicalId,
  resourceType: 'AWS::RDS::DBInstance',
  action: 'CREATE',
  status,
  ...extra
});

const fold = (records: unknown[]) => {
  const resources = new Map<string, DeployResource>();
  for (const record of records) foldDeployResource(resources, record);
  return deployResourceList(resources);
};

describe('the AWS resources of a deploy', () => {
  test('the stack record plans every resource, in its order, with its owner and usual time', () => {
    expect(
      fold([
        stack([
          {
            logicalId: 'MainDatabaseDbInstance',
            resourceType: 'AWS::RDS::DBInstance',
            action: 'CREATE',
            owner: 'db',
            expectedSeconds: 960
          },
          { logicalId: 'StpStageNetworkSecurityGroup', resourceType: 'AWS::EC2::SecurityGroup', action: 'CREATE' }
        ])
      ])
    ).toEqual([
      {
        id: 'MainDatabaseDbInstance',
        type: 'AWS::RDS::DBInstance',
        action: 'CREATE',
        status: 'planned',
        owner: 'db',
        expectedSeconds: 960
      },
      { id: 'StpStageNetworkSecurityGroup', type: 'AWS::EC2::SecurityGroup', action: 'CREATE', status: 'planned' }
    ]);
  });

  test('a resource starts at its first "in progress", ignores the repeats, and ends with its reason', () => {
    const [database] = fold([
      stack([
        {
          logicalId: 'MainDatabaseDbInstance',
          resourceType: 'AWS::RDS::DBInstance',
          action: 'CREATE',
          owner: 'db',
          expectedSeconds: 960
        }
      ]),
      resource('2026-12-18T10:00:05.000Z', 'MainDatabaseDbInstance', 'in-progress', { owner: 'db' }),
      resource('2026-12-18T10:00:40.000Z', 'MainDatabaseDbInstance', 'in-progress', {
        owner: 'db',
        reason: 'Resource creation Initiated'
      }),
      resource('2026-12-18T10:09:10.000Z', 'MainDatabaseDbInstance', 'failed', {
        owner: 'db',
        reason: 'DB quota exceeded'
      })
    ]);
    expect(database).toEqual({
      id: 'MainDatabaseDbInstance',
      type: 'AWS::RDS::DBInstance',
      action: 'CREATE',
      status: 'failed',
      owner: 'db',
      expectedSeconds: 960,
      startedAt: '2026-12-18T10:00:05.000Z',
      endedAt: '2026-12-18T10:09:10.000Z',
      reason: 'DB quota exceeded'
    });
  });

  test('a resource AWS cancelled is not a failure, and has no start unless AWS had started it', () => {
    const [never, started] = fold([
      stack([
        { logicalId: 'Late', resourceType: 'AWS::SNS::Topic', action: 'CREATE' },
        { logicalId: 'Running', resourceType: 'AWS::Lambda::Function', action: 'UPDATE' }
      ]),
      resource('2026-12-18T10:00:02.000Z', 'Running', 'in-progress', { action: 'UPDATE' }),
      resource('2026-12-18T10:00:05.000Z', 'Late', 'cancelled'),
      resource('2026-12-18T10:00:05.000Z', 'Running', 'cancelled', {
        action: 'UPDATE',
        reason: 'Resource update cancelled'
      })
    ]);
    expect(never).toMatchObject({ id: 'Late', status: 'cancelled', endedAt: '2026-12-18T10:00:05.000Z' });
    expect(never?.startedAt).toBeUndefined();
    expect(started).toMatchObject({
      id: 'Running',
      status: 'cancelled',
      startedAt: '2026-12-18T10:00:02.000Z',
      endedAt: '2026-12-18T10:00:05.000Z'
    });
  });

  test('the removal of a replaced copy leaves the resource as the update it is', () => {
    const [bucket] = fold([
      resource('2026-12-18T10:00:05.000Z', 'AppBucket', 'complete', { action: 'UPDATE' }),
      resource('2026-12-18T10:01:00.000Z', 'AppBucket', 'in-progress', { action: 'DELETE', cleanup: true })
    ]);
    expect(bucket).toMatchObject({ action: 'UPDATE', status: 'complete' });
  });

  test('a later plan with another action starts the resource over; the same plan keeps what is done', () => {
    const planned = { logicalId: 'AppBucket', resourceType: 'AWS::S3::Bucket', action: 'CREATE' };
    const done = resource('2026-12-18T10:00:05.000Z', 'AppBucket', 'complete');
    expect(fold([stack([planned]), done, stack([planned])])[0]?.status).toBe('complete');
    expect(fold([stack([planned]), done, stack([{ ...planned, action: 'DELETE' }], 'rollback')])[0]).toMatchObject({
      action: 'DELETE',
      status: 'planned'
    });
  });

  test('anything but a stack or a resource changes nothing', () => {
    const resources = new Map<string, DeployResource>();
    expect(foldDeployResource(resources, { type: 'log', message: 'hello' })).toBe(false);
    expect(foldDeployResource(resources, { type: 'event', phase: 'INITIALIZE', eventType: 'LOAD_CONFIG_FILE' })).toBe(
      false
    );
    expect(resources.size).toBe(0);
  });
});

describe('the records the page gets', () => {
  test('resource records live in the folded list, and a stack record goes without its plan', () => {
    expect(pageRecord(resource('2026-12-18T10:00:05.000Z', 'AppBucket', 'complete'))).toBeUndefined();
    expect(pageRecord(stack([{ logicalId: 'AppBucket', action: 'CREATE' }]))).toEqual({
      type: 'stack',
      ts: '2026-12-18T10:00:00.000Z',
      id: 'op:activity:24',
      action: 'create',
      status: 'started'
    });
  });

  test('build output leaves a full list first, and only the newest progress of an activity stays', () => {
    const plan = { type: 'plan', id: 'a:1', phase: 'BUILD_AND_PACKAGE', status: 'pending' };
    const output = { type: 'output', id: 'a:2', lines: ['#1 building'] };
    const oldTick = { type: 'event', id: 'a:3', status: 'running', progress: { done: 1, total: 4 } };
    const newTick = { ...oldTick, progress: { done: 2, total: 4 } };
    const log = { type: 'log', level: 'info', message: 'later' };
    let list: unknown[] = [];
    for (const record of [plan, output, oldTick]) list = recordDeployEvent(list, record, 3);
    expect(list).toEqual([plan, output, oldTick]);
    list = recordDeployEvent(list, newTick, 3);
    expect(list).toEqual([plan, output, newTick]);
    list = recordDeployEvent(list, log, 3);
    expect(list).toEqual([plan, newTick, log]);
  });
});
