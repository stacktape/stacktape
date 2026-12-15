import { describe, expect, test } from 'bun:test';
import { LONG_AGO, PRICES, postgres, service, snapshot } from './__fixtures__/snapshot';
import { stageCostLines } from './cost-lines';
import type { ChangeFinding, Finding } from './findings';
import { stageCost, stageScenario } from './scenario';
import { metricRequests, priceProducts, resolvePrices, smallerDatabaseClass, toHourlySeries } from './snapshot';

const HOURS_PER_MONTH = 720;

describe('stageScenario', () => {
  const { awsAccountId, region, stackId } = snapshot();
  const synthetic = (key: string, saving: number, effects: ChangeFinding['effects'], group?: string): Finding => ({
    kind: 'change',
    ruleId: 'oversized-fargate-service',
    ruleVersion: 1,
    awsAccountId,
    region,
    stackId,
    projectName: 'shop',
    stackName: 'shop-dev',
    stage: 'dev',
    deploymentVersion: '12',
    title: 'Run api on less.',
    evidence: { windowDays: 14, coverage: 1, facts: {}, summary: '' },
    risk: 'needs-approval',
    warnings: [],
    edits: [],
    key,
    monthlySavingUsd: saving,
    effects,
    ...(group ? { alternativeGroup: group } : {})
  });

  test('two changes to one quantity multiply instead of adding up', () => {
    const scenario = stageScenario(snapshot({ containerServices: [service()] }), [
      synthetic('sleep', 20, [{ kind: 'scale-quantity', lineId: 'api:fargate-vcpu', factor: 0.5 }]),
      synthetic('resize', 10, [{ kind: 'scale-quantity', lineId: 'api:fargate-vcpu', factor: 0.25 }])
    ]);
    const vcpu = HOURS_PER_MONTH * 0.04048;
    expect(scenario.before.totalUsd - scenario.after.totalUsd).toBeCloseTo(vcpu * (1 - 0.5 * 0.25), 6);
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
