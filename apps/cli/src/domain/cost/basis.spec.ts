import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChangeFinding, CostLine } from '@stacktape/cost/findings';
import { stageCost } from '@stacktape/cost/scenario';
import { buildSnapshot, priceProducts, resolvePrices, type StageFacts } from '@stacktape/cost/snapshot';
import { createSnapshotPriceSource } from '@stacktape/pricing/source';
import type { StackPricingEstimate } from '@stacktape/pricing/estimator';
import { estimateConfigPrice } from '../price-estimate/estimate';
import { loadPriceSnapshotUncached } from '../price-estimate/snapshot';
import {
  alignFindings,
  driftedResources,
  estimateBasis,
  exactFixedMonthlyUsd,
  fixedMonthlyUsdWithSleep
} from '@stacktape/cost/stage-scan';
import { deployedConfigEstimate } from '@stacktape/cost/stage-scan';

const HOURS = 720;
/** eu-west-1 list prices used by the synthetic case. */
const MULTI_AZ_MICRO = 0.034;
const SINGLE_AZ_MICRO = 0.017;
const MULTI_AZ_GP3 = 0.254;
const SINGLE_AZ_GP3 = 0.127;

const line = (
  overrides: Partial<CostLine> & Pick<CostLine, 'id' | 'productName' | 'quantityPerMonth' | 'unitPriceUsd'>
): CostLine => ({
  resourceName: 'db',
  label: overrides.id,
  unit: 'unit',
  billsWithZeroTraffic: true,
  ...overrides
});

/** The reviewer's database: Multi-AZ PostgreSQL db.t4g.micro, configured with 20 GB, grown to 1,000 GB. */
const grownDatabase = [
  line({
    id: 'db:instance',
    productName: 'RDS-instance-multi-az-db.t4g.micro-postgres',
    quantityPerMonth: HOURS,
    unitPriceUsd: MULTI_AZ_MICRO
  }),
  line({
    id: 'db:storage',
    productName: 'RDS-gp3-storage-multi-az-postgres',
    quantityPerMonth: 1000,
    unitPriceUsd: MULTI_AZ_GP3
  })
];
const configured = (storageGib: number): StackPricingEstimate => ({
  flatMonthlyCost: 0,
  incomplete: false,
  unpricedResources: [],
  resourcesBreakdown: {
    db: {
      priceInfo: {
        totalMonthlyFlat: 0,
        incomplete: false,
        costBreakdown: [
          {
            name: 'RDS-instance-multi-az-db.t4g.micro-postgres',
            description: 'instance',
            priceModel: 'flat',
            pricePerMonth: HOURS * MULTI_AZ_MICRO
          },
          {
            name: 'RDS-gp3-storage-multi-az-postgres',
            description: 'storage',
            priceModel: 'flat',
            pricePerMonth: storageGib * MULTI_AZ_GP3
          }
        ]
      }
    }
  }
});
const removeStandby = (saving: number): ChangeFinding => ({
  ruleId: 'non-production-multi-az-database',
  ruleVersion: 2,
  key: 'k',
  awsAccountId: '111111111111',
  region: 'eu-west-1',
  stackName: 'shop-dev',
  stackId: 'arn',
  projectName: 'shop',
  stage: 'dev',
  deploymentVersion: null,
  resourceName: 'db',
  title: 'Turn off the standby of the database db on this non-production stage.',
  evidence: { windowDays: 0, coverage: 1, facts: {}, summary: 'standby' },
  risk: 'non-production',
  warnings: [],
  kind: 'change',
  monthlySavingUsd: saving,
  edits: [],
  effects: [
    {
      kind: 'set-unit-price',
      lineId: 'db:instance',
      unitPriceUsd: SINGLE_AZ_MICRO,
      productName: 'RDS-instance-db.t4g.micro-postgres'
    },
    {
      kind: 'set-unit-price',
      lineId: 'db:storage',
      unitPriceUsd: SINGLE_AZ_GP3,
      productName: 'RDS-gp3-storage-postgres'
    }
  ]
});

describe('one basis for the cost now and the savings (reviewer P1-2)', () => {
  test('storage that grew outside the config makes the database unknown and withholds the standby saving', () => {
    // Before: "$30.28 now, $140.14 saved, −$109.86 after".
    const basis = estimateBasis(configured(20));
    const drifted = driftedResources(grownDatabase, basis);
    expect(drifted).toEqual(new Map([['db', ['RDS-gp3-storage-multi-az-postgres']]]));

    const [aligned] = alignFindings({ findings: [removeStandby(140.14)], lines: grownDatabase, basis, drifted });
    expect(aligned?.monthlySavingUsd).toBeNull();
    expect(aligned?.kind === 'change' && aligned.effects).toEqual([]);
    expect(aligned?.warnings.at(-1)).toContain('db as deployed differs from its config');

    const estimate = deployedConfigEstimate({
      summary: {
        region: 'eu-west-1',
        pricesAsOf: '2026-11-30T00:00:00.000Z',
        fixed: { monthlyUsd: 29.56, incomplete: false, resources: [] },
        usage: [],
        thirdParty: [],
        unpriced: [],
        notes: []
      },
      exactFixedUsd: exactFixedMonthlyUsd(basis),
      drifted,
      snapshot: { functions: [], logGroups: [], natGateways: [], metrics: {} },
      before: { lines: grownDatabase, missingPrices: [] }
    });
    expect(estimate.basis === 'deployed-config' && estimate.knownMonthlyUsd).toBeNull();
    expect(estimate.basis === 'deployed-config' && estimate.unknownBecause[0]).toContain('db as deployed differs');
  });

  test('when what is deployed matches its config, the saving stands and stays below the cost now', () => {
    const matching = [grownDatabase[0]!, { ...grownDatabase[1]!, quantityPerMonth: 20 }];
    const basis = estimateBasis(configured(20));
    const drifted = driftedResources(matching, basis);
    expect(drifted.size).toBe(0);
    const saving = HOURS * (MULTI_AZ_MICRO - SINGLE_AZ_MICRO) + 20 * (MULTI_AZ_GP3 - SINGLE_AZ_GP3);
    const [aligned] = alignFindings({ findings: [removeStandby(saving)], lines: matching, basis, drifted });
    expect(aligned?.monthlySavingUsd).toBe(saving);
    expect(saving).toBeLessThan(exactFixedMonthlyUsd(basis));
  });

  test('a saving larger than what its resource costs now is never shown', () => {
    const matching = [grownDatabase[0]!, { ...grownDatabase[1]!, quantityPerMonth: 20 }];
    const basis = estimateBasis(configured(20));
    const [aligned] = alignFindings({ findings: [removeStandby(500)], lines: matching, basis, drifted: new Map() });
    expect(aligned?.monthlySavingUsd).toBeNull();
    // Without a deploy estimate the scan's own pricing of what is deployed is the cost now.
    const [unestimated] = alignFindings({
      findings: [removeStandby(500)],
      lines: matching,
      basis: null,
      drifted: new Map()
    });
    expect(unestimated?.monthlySavingUsd).toBeNull();
  });

  test('the scan and the deploy estimator price a deployed service the same way: one month, one product', async () => {
    const prices = await loadPriceSnapshotUncached({
      network: false,
      cacheFile: join(tmpdir(), 'stacktape-no-cache.json.gz')
    });
    const facts = {
      awsAccountId: '111111111111',
      region: 'eu-west-1',
      stackName: 'shop-dev',
      stackId: 'arn',
      projectName: 'shop',
      stage: 'dev',
      deploymentVersion: null,
      stackCreatedAt: '2026-06-01T00:00:00.000Z',
      lastInfrastructureChangeAt: '2026-06-01T00:00:00.000Z',
      stageType: { type: 'non-production', source: 'name' },
      preview: false,
      sleepConfigured: false,
      backgroundWork: [],
      entryPointGaps: [],
      natGateways: [],
      natInstances: [],
      containerServices: [
        {
          resourceName: 'api',
          resourceType: 'worker-service',
          serviceArn: 'arn:svc',
          clusterName: 'c',
          serviceName: 'api',
          capacity: 'fargate',
          cpuVcpu: 1,
          memoryMiB: 2048,
          containerCpuUnits: 0,
          architecture: 'x86_64',
          desiredCount: 1,
          autoscaling: false,
          minCount: null,
          deploymentController: 'ecs',
          publicIp: false,
          serviceDiscovery: null,
          daemon: false,
          createdAt: '2026-06-01T00:00:00.000Z',
          sizeSince: '2026-06-01T00:00:00.000Z'
        }
      ],
      databases: [],
      loadBalancers: [],
      httpApis: [],
      functions: [],
      logGroups: [],
      bastions: [],
      connections: null,
      notScanned: [],
      unreadable: []
    } satisfies StageFacts;
    const catalog = await createSnapshotPriceSource(prices.snapshot).getPrices(priceProducts(facts));
    const snapshot = buildSnapshot({
      facts,
      takenAt: new Date('2026-12-01T12:00:00Z'),
      metrics: {},
      prices: resolvePrices(catalog, 'eu-west-1')
    });
    const { estimate } = await estimateConfigPrice({
      config: {
        resources: {
          api: {
            type: 'worker-service',
            properties: {
              packaging: { type: 'prebuilt-image', properties: { image: 'busybox' } },
              resources: { cpu: 1, memory: 2048 }
            }
          }
        }
      } as never,
      region: 'eu-west-1',
      prices
    });
    const lines = stageCost(snapshot).lines.filter((candidate) => candidate.resourceName === 'api');
    expect(lines.length).toBeGreaterThan(0);
    expect(driftedResources(lines, estimateBasis(estimate)).size).toBe(0);
    // A task with more CPU than its config says is drift.
    const bigger = lines.map((candidate) =>
      candidate.productName.startsWith('ECS-cpu-')
        ? { ...candidate, quantityPerMonth: candidate.quantityPerMonth * 2 }
        : candidate
    );
    expect([...driftedResources(bigger, estimateBasis(estimate)).keys()]).toEqual(['api']);
  });

  test('stacktape cost counts sleep as the deploy does: the known cost under awake hours, the full one without', async () => {
    const prices = await loadPriceSnapshotUncached({
      network: false,
      cacheFile: join(tmpdir(), 'stacktape-no-cache.json.gz')
    });
    const configWith = (sleep: object) =>
      ({
        stackConfig: { stageType: 'non-production', sleep },
        resources: {
          api: {
            type: 'worker-service',
            properties: {
              packaging: { type: 'prebuilt-image', properties: { image: 'busybox' } },
              resources: { cpu: 1, memory: 2048 }
            }
          }
        }
      }) as never;
    const knownOf = async (sleep: object) => {
      const config = configWith(sleep);
      const { estimate, summary } = await estimateConfigPrice({ config, region: 'eu-west-1', prices });
      const fixed = fixedMonthlyUsdWithSleep({ config, estimate });
      const stage = deployedConfigEstimate({
        summary,
        exactFixedUsd: fixed,
        snapshot: { functions: [], logGroups: [], natGateways: [], metrics: {} },
        before: { lines: [], missingPrices: [] }
      });
      return { awake: exactFixedMonthlyUsd(estimateBasis(estimate)), fixed, summary, stage };
    };
    // Monday to Friday, 08:00 to 19:00: everything the worker bills by the hour stops outside them.
    const weekdays = await knownOf({ awakeHours: { timezone: 'UTC', from: '08:00', to: '19:00' } });
    // Each awake period also has the 8 minutes of waking before 08:00 and 2 of going to sleep after 19:00.
    expect(weekdays.fixed).toBeCloseTo((weekdays.awake * 5 * (11 + 10 / 60)) / 168, 6);
    expect(weekdays.summary.fixed.monthlyUsd).toBe(Math.round(weekdays.fixed * 100) / 100);
    expect(weekdays.stage.basis === 'deployed-config' && weekdays.stage.knownMonthlyUsd).toBeCloseTo(weekdays.fixed, 6);
    // When unused only: the full price.
    const idle = await knownOf({ whenIdle: true });
    expect(idle.fixed).toBe(idle.awake);
    expect(idle.summary.sleep).toEqual({ kind: 'unscheduled' });
  });
});
