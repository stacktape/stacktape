import { describe, expect, test } from 'bun:test';
import { NAT_KEPT_AWAKE_REASON, planSleep, type SleepPlanInput } from './sleep-plan';

/**
 * `sleep.whenIdle` in the one plan the deploy, the stage-power workflow and `stacktape cost` share: what keeps running
 * while the stage sleeps keeps running what it connects to.
 */

const stage = (overrides: Partial<SleepPlanInput> = {}): SleepPlanInput => ({
  connectTo: { app: ['db'], orders: ['db'], db: [], jobs: [] },
  keepAwake: [],
  services: [{ resourceName: 'app' }],
  databases: [{ resourceName: 'db', aurora: false, pausing: false, readReplicas: false }],
  bastions: [],
  nat: 'none',
  ...overrides
});

describe('whenIdle: what functions connect to keeps running', () => {
  test("the review's case: a database a function connects to keeps running, with the reason and the deploy's line", () => {
    const plan = planSleep(stage({ whenIdle: true }));
    expect(plan.services).toEqual(['app']);
    expect(plan.databases).toEqual([]);
    expect(plan.stillBilling).toEqual([
      {
        resourceName: 'db',
        reason: '`orders` connects to it and keeps running while the stage sleeps, so it keeps running too.'
      }
    ]);
    expect(plan.usedWhileAsleep).toEqual([{ resourceName: 'db', users: ['orders'] }]);
  });

  test('twelve functions on one database: the reason names two and counts the rest (review P1 5)', () => {
    const functions = Array.from(
      { length: 12 },
      (_, index) => `orderWebhookHandler${String(index + 1).padStart(2, '0')}`
    );
    const plan = planSleep(
      stage({
        whenIdle: true,
        connectTo: { app: [], db: [], ...Object.fromEntries(functions.map((name) => [name, ['db']])) }
      })
    );
    expect(plan.services).toEqual(['app']);
    const [db] = plan.stillBilling;
    expect(db).toEqual({
      resourceName: 'db',
      reason:
        '`orderWebhookHandler01`, `orderWebhookHandler02` and 10 more connect to it and keep running while the stage sleeps, so it keeps running too.'
    });
    // The Console reads at most 300 characters of a reason.
    expect(db!.reason.length).toBeLessThanOrEqual(300);
    expect(plan.usedWhileAsleep).toEqual([{ resourceName: 'db', users: functions }]);
  });

  test('without whenIdle the awake hours stop it: someone chose them', () => {
    const plan = planSleep(stage());
    expect(plan.databases).toEqual([{ resourceName: 'db', kind: 'instance' }]);
    expect(plan.usedWhileAsleep).toEqual([]);
  });

  test('a container service a function connects to keeps running, and what it uses with it', () => {
    const plan = planSleep(
      stage({
        whenIdle: true,
        connectTo: { app: ['db'], caller: ['app', 'app'], db: [] },
        services: [{ resourceName: 'app' }]
      })
    );
    expect(plan.services).toEqual([]);
    expect(plan.databases).toEqual([]);
    expect(plan.stillBilling.map(({ resourceName, reason }) => `${resourceName}: ${reason}`)).toEqual([
      'app: `caller` connects to it and keeps running while the stage sleeps, so it keeps running too.',
      'db: `app`, which is kept awake, connects to it, so it keeps running.'
    ]);
    expect(plan.usedWhileAsleep).toEqual([{ resourceName: 'app', users: ['caller'] }]);
  });

  test('several users are named together', () => {
    const plan = planSleep(stage({ whenIdle: true, connectTo: { orders: ['db'], report: ['db'], db: [] } }));
    expect(plan.stillBilling[0]!.reason).toBe(
      '`orders`, `report` connect to it and keep running while the stage sleeps, so it keeps running too.'
    );
  });

  test("the deploy's line leaves out what keeps running anyway", () => {
    const listed = planSleep(stage({ whenIdle: true, keepAwake: ['db'] }));
    expect(listed.stillBilling[0]!.reason).toBe('It is listed in `keepAwake`, so it keeps running.');
    expect(listed.usedWhileAsleep).toEqual([]);
    const pausing = planSleep(
      stage({ whenIdle: true, databases: [{ resourceName: 'db', aurora: true, pausing: true, readReplicas: false }] })
    );
    expect(pausing.usedWhileAsleep).toEqual([]);
  });

  test('NAT instances keep running for functions in the VPC that reach the internet through them', () => {
    const nothingKept = { connectTo: { app: [], fetcher: [] }, databases: [], nat: 'instances' as const };
    const plan = planSleep(stage({ ...nothingKept, whenIdle: true, natFunctions: ['fetcher'] }));
    expect(plan.natInstancesStop).toBe(false);
    expect(plan.stillBilling).toEqual([
      {
        resourceName: 'NAT instance',
        reason:
          '`fetcher` reaches the internet through it and keeps running while the stage sleeps, so it keeps running.'
      }
    ]);
    expect(planSleep(stage({ ...nothingKept, natFunctions: ['fetcher'] })).natInstancesStop).toBe(true);
    const kept = planSleep(stage({ whenIdle: true, nat: 'instances', natFunctions: ['fetcher'] }));
    expect(kept.stillBilling.at(-1)).toEqual({ resourceName: 'NAT instance', reason: NAT_KEPT_AWAKE_REASON });
  });
});
