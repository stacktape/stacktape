import { describe, expect, test } from 'bun:test';
import { LONG_AGO, PRICES, allOptions, postgres, series, service, snapshot, withMetric } from './__fixtures__/snapshot';
import { stageCostLines } from './cost-lines';
import type { ChangeFinding, Finding } from './findings';
import { runCostRules } from './rules';
import { stageCost, stageScenario } from './scenario';
import {
  metricRequests,
  metricSubjects,
  priceProducts,
  resolvePrices,
  smallerDatabaseClass,
  toHourlySeries,
  type StageSnapshot
} from './snapshot';

const HOURS_PER_MONTH = 720;

const lb = {
  resourceName: 'web',
  arn: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/shop-dev/abc',
  metricDimension: 'app/shop-dev/abc',
  kind: 'application' as const,
  createdAt: LONG_AGO
};
const officeHours = series((_, at) => {
  const weekday = at.getUTCDay() >= 1 && at.getUTCDay() <= 5;
  return weekday && at.getUTCHours() >= 8 && at.getUTCHours() <= 17 ? 400 : 12;
});
const lbSubject = metricSubjects.loadBalancer(lb.metricDimension);
const busyDevStage: StageSnapshot = snapshot({
  containerServices: [service()],
  loadBalancers: [lb],
  metrics: withMetric(
    withMetric(
      withMetric(
        withMetric(
          withMetric(withMetric({}, lbSubject, 'requests', officeHours), lbSubject, 'redirects', series(null)),
          lbSubject,
          'fixedResponses',
          series(null)
        ),
        lbSubject,
        'loadBalancer4xx',
        series(null)
      ),
      lbSubject,
      'loadBalancer5xx',
      series(null)
    ),
    metricSubjects.service('api'),
    'cpuMaxPercent',
    series(10)
  )
});

describe('stageScenario', () => {
  test('sleep and less CPU on the same service multiply instead of adding up', () => {
    const findings = runCostRules(busyDevStage, allOptions);
    const sleep = findings.find((finding) => finding.ruleId === 'non-production-always-on') as ChangeFinding;
    const resize = findings.find((finding) => finding.ruleId === 'oversized-fargate-service') as ChangeFinding;
    expect(sleep.monthlySavingUsd).toBeGreaterThan(0);
    expect(resize.monthlySavingUsd).toBeGreaterThan(0);

    const scenario = stageScenario(busyDevStage, findings);
    const saved = scenario.before.totalUsd - scenario.after.totalUsd;
    expect(saved).toBeLessThan(sleep.monthlySavingUsd! + resize.monthlySavingUsd!);

    // Independently: vCPU 1 → 0.25, memory unchanged, awake 5 × (12 hours + 8 minutes of waking before them + 2 of going
    // to sleep after them) of 168 hours, plus the stage check at 256 MB and the hours in which sleep's one custom metric
    // publishes.
    const awake = (5 * (12 + 10 / 60)) / 168;
    const check = ((HOURS_PER_MONTH * 60) / 5) * 0.25 * 0.0000166667 + (0.3 * (5 * 30)) / 7 / HOURS_PER_MONTH;
    const serviceAfter = HOURS_PER_MONTH * awake * (0.25 * 0.04048 + 2 * 0.004445);
    expect(scenario.after.totalUsd).toBeCloseTo(serviceAfter + check + HOURS_PER_MONTH * 0.0252, 2);
    expect(scenario.skipped).toContainEqual({
      key: expect.stringContaining('non-production-container-on-demand'),
      reason: 'no-saving'
    });
  });

  const synthetic = (key: string, saving: number, effects: ChangeFinding['effects'], group?: string): Finding => ({
    ...(runCostRules(busyDevStage, allOptions).find((finding) => finding.kind === 'change') as ChangeFinding),
    key,
    monthlySavingUsd: saving,
    effects,
    ...(group ? { alternativeGroup: group } : {})
  });

  test('of two alternatives only the larger saving counts', () => {
    const scenario = stageScenario(snapshot({ containerServices: [service()] }), [
      synthetic('a', 5, [{ kind: 'scale-quantity', lineId: 'api:fargate-vcpu', factor: 0.8 }], 'size'),
      synthetic('b', 10, [{ kind: 'scale-quantity', lineId: 'api:fargate-vcpu', factor: 0.5 }], 'size')
    ]);
    expect(scenario.applied).toEqual(['b']);
    expect(scenario.skipped).toEqual([{ key: 'a', reason: 'alternative' }]);
  });

  test('two prices for the same line conflict, and only the larger saving counts', () => {
    const scenario = stageScenario(snapshot({ containerServices: [service()] }), [
      synthetic('cheap', 3, [
        { kind: 'set-unit-price', lineId: 'api:fargate-vcpu', unitPriceUsd: 0.03, productName: 'x' }
      ]),
      synthetic('cheaper', 9, [
        { kind: 'set-unit-price', lineId: 'api:fargate-vcpu', unitPriceUsd: 0.02, productName: 'y' }
      ])
    ]);
    expect(scenario.applied).toEqual(['cheaper']);
    expect(scenario.skipped).toEqual([{ key: 'cheap', reason: 'conflict' }]);
  });
});

describe('stage cost lines (P0-10, P1-2)', () => {
  test('a missing price makes the stage cost unknown, not lower (reviewer: $0 and "Free" before)', () => {
    const { 'ECS-cpu-AMD64-Linux': _, ...withoutFargateCpu } = PRICES;
    const cost = stageCost(snapshot({ containerServices: [service()], prices: withoutFargateCpu }));
    expect(cost.complete).toBe(false);
    expect(cost.missingPrices).toEqual(['ECS-cpu-AMD64-Linux']);
  });

  test('read replicas are priced, each with its own storage', () => {
    const database = postgres({}, 'db.t4g.micro');
    database.instances.push({ ...database.instances[0]!, identifier: 'shop-dev-db-rep1', role: 'replica' });
    const { lines } = stageCostLines(snapshot({ databases: [database] }));
    expect(lines.filter((line) => line.productName === 'RDS-instance-db.t4g.micro-postgres')).toHaveLength(2);
    expect(lines.filter((line) => line.productName === 'RDS-gp3-storage-postgres')).toHaveLength(2);
  });

  test('mixed EC2 hosts are priced by their own type', () => {
    const ec2 = service({
      capacity: 'ec2',
      cpuVcpu: null,
      memoryMiB: null,
      ec2: {
        instances: [
          { instanceType: 'm5.large', count: 2 },
          { instanceType: 'c5.xlarge', count: 1 }
        ]
      }
    });
    const cost = stageCost(snapshot({ containerServices: [ec2] }));
    expect(cost.totalUsd).toBeCloseTo(HOURS_PER_MONTH * (2 * 0.107 + 0.192), 2);
  });

  test('a scaling service is priced at its minimum; tasks above it are named as depending on load', () => {
    const scaling = service({ autoscaling: true, minCount: 1, desiredCount: 4 });
    const cost = stageCost(snapshot({ containerServices: [scaling] }));
    expect(cost.zeroTrafficUsd).toBeCloseTo(HOURS_PER_MONTH * (0.04048 + 2 * 0.004445), 2);
    expect(cost.notPriced).toContain('tasks of api above its minimum of 1, which depend on load');
  });

  test('Aurora I/O-Optimized instances are priced at their own rates, never at standard ones', () => {
    const aurora = postgres(
      { kind: 'aurora', engineType: 'aurora-postgresql', auroraStorage: 'io-optimized' },
      'db.r6g.large'
    );
    aurora.instances[0]!.storage = null;
    const cost = stageCost(snapshot({ databases: [aurora] }));
    const line = cost.lines.find((candidate) => candidate.resourceName === 'db');
    expect(line?.productName).toBe('RDS-instance-io-optimized-db.r6g.large-aurora-postgresql');
    expect(line?.unitPriceUsd).toBe(0.372);
    expect(cost.notPriced).toContain('Aurora storage of db, which depends on the data');
    // Without the I/O-Optimized rate, the cost is unknown.
    const { 'RDS-instance-io-optimized-db.r6g.large-aurora-postgresql': _, ...withoutRate } = PRICES;
    const unknown = stageCost(snapshot({ databases: [aurora], prices: withoutRate }));
    expect(unknown.complete).toBe(false);
    expect(unknown.lines.some((candidate) => candidate.resourceName === 'db')).toBe(false);
  });
});

describe('snapshot helpers', () => {
  test('metric requests have unique keys and CloudWatch ids', () => {
    const facts = snapshot({
      containerServices: [service(), service({ resourceName: 'worker', serviceName: 'worker' })],
      natGateways: [{ natGatewayId: 'nat-1', createdAt: LONG_AGO, managedByStacktape: true }]
    });
    const requests = metricRequests(facts);
    expect(requests).toHaveLength(8);
    expect(new Set(requests.map((request) => request.key)).size).toBe(8);
    expect(new Set(requests.map((request) => request.query.Id)).size).toBe(8);
    for (const request of requests) expect(request.query.Id).toMatch(/^[a-z][a-zA-Z0-9_]*$/);
  });

  test('hourly series place sparse datapoints and leave the rest empty', () => {
    const result = toHourlySeries({
      windowEnd: new Date('2026-12-01T12:00:00.000Z'),
      windowDays: 1,
      timestamps: [new Date('2026-11-30T12:00:00.000Z'), new Date('2026-12-01T11:00:00.000Z')],
      values: [5, 7]
    });
    expect(result.values).toHaveLength(24);
    expect(result.values[0]).toBe(5);
    expect(result.values[23]).toBe(7);
  });

  test('prices resolve per region, fall back to the all-regions entry and skip what is not USD', () => {
    expect(
      resolvePrices(
        {
          'RDS-instance-db.t4g.micro-postgres': {
            'eu-west-1': {
              unit: 'Hrs',
              pricePerUnit: '0.017',
              currency: 'USD',
              ADDITIONAL_METADATA: { vCpu: '2', memory: '1 GiB' }
            }
          },
          'EC2-public-ip': { ALL_REGIONS: { unit: 'hr', pricePerUnit: '0.005', currency: 'USD' } },
          'Odd-product': { 'eu-west-1': { unit: 'Hrs', pricePerUnit: '1', currency: 'CNY' } }
        },
        'eu-west-1'
      )
    ).toEqual({
      'RDS-instance-db.t4g.micro-postgres': { unitPriceUsd: 0.017, unit: 'Hrs', vcpu: 2, memoryGib: 1 },
      'EC2-public-ip': { unitPriceUsd: 0.005, unit: 'hr' }
    });
  });

  test('price products include the stage check’s Lambda rate even without functions (P2)', () => {
    expect(smallerDatabaseClass('db.m6g.xlarge')).toBe('db.m6g.large');
    expect(priceProducts(snapshot({ containerServices: [service()] }))).toEqual(
      expect.arrayContaining(['Lambda-execution-time', 'Lambda-price-per-request'])
    );
  });
});
