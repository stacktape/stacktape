import { describe, expect, test } from 'bun:test';
import { LONG_AGO, series, service, snapshot, withMetric } from './__fixtures__/snapshot';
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

const HOURS_PER_MONTH = 730;

describe('stageScenario', () => {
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
  const busyDevStage: StageSnapshot = snapshot({
    containerServices: [service()],
    loadBalancers: [lb],
    metrics: withMetric(
      withMetric(
        withMetric({}, metricSubjects.loadBalancer(lb.metricDimension), 'requests', officeHours),
        metricSubjects.service('api'),
        'cpuMaxPercent',
        series(10)
      ),
      metricSubjects.service('api'),
      'memoryMaxPercent',
      series(20)
    )
  });

  test('sleep and a smaller size on the same service multiply instead of adding up', () => {
    const findings = runCostRules(busyDevStage);
    const sleep = findings.find((finding) => finding.ruleId === 'non-production-always-on') as ChangeFinding;
    const resize = findings.find((finding) => finding.ruleId === 'oversized-fargate-service') as ChangeFinding;
    expect(sleep.monthlySavingUsd).toBeGreaterThan(0);
    expect(resize.monthlySavingUsd).toBeGreaterThan(0);

    const scenario = stageScenario(busyDevStage, findings);
    const saved = scenario.before.totalUsd - scenario.after.totalUsd;
    expect(saved).toBeLessThan(sleep.monthlySavingUsd! + resize.monthlySavingUsd!);

    // Independently: vCPU 1 → 0.25 and memory 2 → 1 GB, awake 60 of 168 hours, plus the stage check.
    const awake = 60 / 168;
    const check = ((HOURS_PER_MONTH * 60) / 5) * 0.125 * 0.0000166667;
    const serviceAfter = HOURS_PER_MONTH * awake * (0.25 * 0.04048 + 1 * 0.004445);
    expect(scenario.after.totalUsd).toBeCloseTo(serviceAfter + check + HOURS_PER_MONTH * 0.0252, 2);
    expect(scenario.applied).toEqual(expect.arrayContaining([sleep.key, resize.key]));
    // The Spot finding has no price, so it is listed but not counted.
    expect(scenario.skipped).toContainEqual({
      key: expect.stringContaining('non-production-container-on-demand'),
      reason: 'no-saving'
    });
  });

  test('the estimate splits what bills with zero traffic from what depends on use', () => {
    const cost = stageCost(busyDevStage);
    expect(cost.zeroTrafficUsd).toBeCloseTo(HOURS_PER_MONTH * (0.04048 + 2 * 0.004445 + 0.0252), 2);
    expect(cost.dependsOnUseUsd).toBe(0);
    expect(cost.notPriced).toContain('load balancer capacity units, which depend on traffic');
  });

  const synthetic = (key: string, saving: number, effects: ChangeFinding['effects'], group?: string): Finding => ({
    ...(runCostRules(busyDevStage).find((finding) => finding.kind === 'change') as ChangeFinding),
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
    expect(scenario.before.totalUsd - scenario.after.totalUsd).toBeCloseTo(0.5 * HOURS_PER_MONTH * 0.04048, 2);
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

  test('the total never falls below zero, even when every finding applies', () => {
    const scenario = stageScenario(busyDevStage, runCostRules(busyDevStage));
    expect(scenario.after.totalUsd).toBeGreaterThan(0);
    expect(scenario.after.totalUsd).toBeLessThan(scenario.before.totalUsd);
  });
});

describe('snapshot helpers', () => {
  test('metric requests have unique keys and CloudWatch ids', () => {
    const facts = snapshot({
      containerServices: [service(), service({ resourceName: 'worker', serviceName: 'worker' })],
      natGateways: [{ natGatewayId: 'nat-1', createdAt: LONG_AGO }]
    });
    const requests = metricRequests(facts);
    expect(requests).toHaveLength(6);
    expect(new Set(requests.map((request) => request.key)).size).toBe(6);
    expect(new Set(requests.map((request) => request.query.Id)).size).toBe(6);
    for (const request of requests) expect(request.query.Id).toMatch(/^[a-z][a-zA-Z0-9_]*$/);
  });

  test('hourly series place sparse datapoints and leave the rest empty', () => {
    const end = new Date('2026-12-01T12:00:00.000Z');
    const result = toHourlySeries({
      windowEnd: end,
      windowDays: 1,
      timestamps: [new Date('2026-11-30T12:00:00.000Z'), new Date('2026-12-01T11:00:00.000Z')],
      values: [5, 7]
    });
    expect(result.values).toHaveLength(24);
    expect(result.values[0]).toBe(5);
    expect(result.values[23]).toBe(7);
    expect(result.values.filter((value) => value === null)).toHaveLength(22);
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

  test('price products include the smaller database classes a rule may compare', () => {
    expect(smallerDatabaseClass('db.m6g.xlarge')).toBe('db.m6g.large');
    expect(smallerDatabaseClass('db.t4g.micro')).toBeNull();
    expect(
      priceProducts(snapshot({ databases: [], natGateways: [{ natGatewayId: 'n', createdAt: LONG_AGO }] }))
    ).toEqual(['EC2-instance-t4g.nano-Linux', 'EC2-public-ip', 'VPC-nat-gateway', 'VPC-nat-gateway-data']);
  });
});
