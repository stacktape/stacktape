import { describe, expect, test } from 'bun:test';
import type { ProductCostInformation, ResourcePricingInformation, StackPricingEstimate } from './estimator';
import {
  comparePriceSummaries,
  describeUsageChanges,
  formatFixedTotal,
  formatPullRequestCostLine,
  hasNonFixedChanges,
  summarizeEstimate
} from './summary';

const flat = (name: string, pricePerMonth: number, extra: Record<string, unknown> = {}): ProductCostInformation => ({
  name,
  description: name,
  priceModel: 'flat',
  pricePerUnit: pricePerMonth / 720,
  unit: 'Hrs',
  pricePerMonth,
  ...extra
});
const usage = (description: string, pricePerUnit: number, unit: string): ProductCostInformation => ({
  name: description,
  description,
  priceModel: 'pay-per-use',
  pricePerUnit,
  unit,
  pricePerMonth: false
});
const resource = (
  costBreakdown: ProductCostInformation[],
  extra: Partial<ResourcePricingInformation> = {}
): ResourcePricingInformation => ({
  priceInfo: {
    totalMonthlyFlat: costBreakdown.reduce(
      (sum, { pricePerMonth }) => sum + (typeof pricePerMonth === 'number' ? pricePerMonth : 0),
      0
    ),
    incomplete: costBreakdown.some(({ unsupportedProduct }) => unsupportedProduct),
    costBreakdown
  },
  ...extra
});
const estimateOf = (
  resourcesBreakdown: Record<string, ResourcePricingInformation>,
  unpricedReasons: Record<string, string> = {}
): StackPricingEstimate => ({
  flatMonthlyCost: 0,
  incomplete: false,
  unpricedResources: Object.keys(unpricedReasons),
  unpricedReasons,
  resourcesBreakdown
});
const summaryOf = (estimate: StackPricingEstimate) =>
  summarizeEstimate({ estimate, region: 'eu-west-1', pricesAsOf: '2026-11-30T00:00:00.000Z' });

const x86 = usage('Lambda compute', 0.0000166667, 'Lambda-GB-Second');
const arm = usage('Lambda compute', 0.0000133334, 'Lambda-GB-Second');

const before = estimateOf({
  api: resource([flat('ECS-cpu', 20), usage('HTTP API requests', 0.00000111, 'Requests')]),
  db: resource([flat('RDS', 10)]),
  fn: resource([x86])
});
const after = estimateOf(
  {
    api: resource([flat('ECS-cpu', 20), usage('HTTP API requests', 0.00000111, 'Requests')]),
    db: resource([flat('RDS', 25, { pricePerMonthUpper: 50 })]),
    fn: resource([arm]),
    workers: resource([flat('ECS-cpu', 0, { pricePerMonthUpper: 80 })]),
    mongo: resource([], { thirdParty: [{ vendor: 'MongoDB Atlas', description: 'cluster tier M10' }] }),
    'vpc nat': resource([
      flat('NAT', 7.5),
      { name: 'VPC-nat-gateway-data', description: 'NAT data', priceModel: 'pay-per-use', unsupportedProduct: true }
    ]),
    web: resource([flat('ECS-cpu', 5)], {
      notPriced: [{ description: 'Cloud Map service discovery', fixed: true }],
      notes: ['a note']
    })
  },
  { construct: 'Stacktape cannot see which resources the construct creates.' }
);

describe('four-part summary', () => {
  test('fixed with scaling maximums, usage, other companies, not priced and notes; vendors never add to the AWS total', () => {
    const summary = summaryOf(after);
    expect(summary.fixed).toEqual({
      monthlyUsd: 57.5,
      incomplete: true,
      resources: [
        { resourceName: 'db', monthlyUsd: 25, upToMonthlyUsd: 50 },
        { resourceName: 'api', monthlyUsd: 20 },
        { resourceName: 'vpc nat', monthlyUsd: 7.5 },
        { resourceName: 'web', monthlyUsd: 5 },
        // Scales from zero: shown with its maximum instead of disappearing (review P1-7).
        { resourceName: 'workers', monthlyUsd: 0, upToMonthlyUsd: 80 }
      ]
    });
    expect(summary.usage.map(({ resourceName, description }) => `${resourceName}: ${description}`)).toEqual([
      'api: HTTP API requests',
      'fn: Lambda compute'
    ]);
    expect(summary.thirdParty).toEqual([
      { resourceName: 'mongo', vendor: 'MongoDB Atlas', description: 'cluster tier M10' }
    ]);
    expect(summary.unpriced).toEqual([
      {
        resourceName: 'construct',
        reason: 'Stacktape cannot see which resources the construct creates.',
        fixedCostUnknown: true,
        alwaysBills: true
      },
      {
        resourceName: 'vpc nat',
        reason: 'No eu-west-1 price for: NAT data.',
        fixedCostUnknown: false,
        alwaysBills: false
      },
      { resourceName: 'web', reason: 'Cloud Map service discovery', fixedCostUnknown: false, alwaysBills: true }
    ]);
    expect(summary.notes).toEqual([{ resourceName: 'web', note: 'a note' }]);
    expect(formatFixedTotal(summary)).toBe('at least $58/mo');
  });
});

describe('rounding', () => {
  test('the total adds exact amounts and rounds once: two charges of $100.004 are $200.01 (cost re-check P1-1)', () => {
    const summary = summaryOf(
      estimateOf({ a: resource([flat('ECS-cpu', 100.004)]), b: resource([flat('RDS', 100.004)]) })
    );
    expect(summary.fixed.resources.map(({ monthlyUsd }) => monthlyUsd)).toEqual([100, 100]);
    expect(summary.fixed.monthlyUsd).toBe(200.01);
  });
});

describe('comparison with the deployed version', () => {
  test('the same configuration is no change', () => {
    const change = comparePriceSummaries({ before: summaryOf(before), after: summaryOf(before) });
    expect(change).toEqual({
      fixedDeltaUsd: 0,
      changedResources: [],
      usageAdded: [],
      usageRemoved: [],
      usageChanged: [],
      thirdPartyAdded: [],
      thirdPartyRemoved: [],
      notCompared: []
    });
    expect(hasNonFixedChanges(change)).toBe(false);
  });

  test('reports fixed changes, a new scaling maximum, a changed rate and a new vendor (review P1-10)', () => {
    const change = comparePriceSummaries({ before: summaryOf(before), after: summaryOf(after) });
    expect(change.fixedDeltaUsd).toBe(27.5);
    expect(change.changedResources).toEqual([
      { resourceName: 'db', beforeUsd: 10, afterUsd: 25, afterUpToUsd: 50 },
      { resourceName: 'vpc nat', beforeUsd: 0, afterUsd: 7.5 },
      { resourceName: 'web', beforeUsd: 0, afterUsd: 5 },
      { resourceName: 'workers', beforeUsd: 0, afterUsd: 0, afterUpToUsd: 80 }
    ]);
    // x86 to arm64: the same description at another rate is a removed and an added meter.
    expect(change.usageRemoved).toEqual([
      { resourceName: 'fn', description: 'Lambda compute', pricePerUnit: 0.0000166667, unit: 'Lambda-GB-Second' }
    ]);
    expect(change.usageAdded).toEqual([
      { resourceName: 'fn', description: 'Lambda compute', pricePerUnit: 0.0000133334, unit: 'Lambda-GB-Second' }
    ]);
    expect(change.thirdPartyAdded).toEqual([
      { resourceName: 'mongo', vendor: 'MongoDB Atlas', description: 'cluster tier M10' }
    ]);
    expect(change.notCompared).toEqual(['construct']);
    expect(hasNonFixedChanges(change)).toBe(true);
  });

  test('more memory per second of run time is a change of the usage price, in plain words (re-check P1-10)', () => {
    const compute = (memory: number) =>
      estimateOf({
        resizeImage: resource([
          {
            ...usage('Lambda compute', 0.0000166667, 'Lambda-GB-Second'),
            multiplier: memory / 1024,
            usageBasis: { per: 'each second of run time', amount: `${memory.toLocaleString('en-US')} MB` }
          },
          usage('Lambda requests', 0.0000002, 'Requests')
        ])
      });
    const change = comparePriceSummaries({ before: summaryOf(compute(128)), after: summaryOf(compute(1024)) });
    expect(change.fixedDeltaUsd).toBe(0);
    expect(change.usageAdded).toEqual([]);
    expect(change.usageChanged).toEqual([
      {
        resourceName: 'resizeImage',
        description: 'Lambda compute',
        factor: 8,
        before: { per: 'each second of run time', amount: '128 MB' },
        after: { per: 'each second of run time', amount: '1,024 MB' }
      }
    ]);
    expect(hasNonFixedChanges(change)).toBe(true);
    expect(describeUsageChanges(change)).toEqual([
      'resizeImage: each second of run time costs 8× more (1,024 MB instead of 128 MB)'
    ]);
    const smaller = comparePriceSummaries({ before: summaryOf(compute(1024)), after: summaryOf(compute(256)) });
    expect(describeUsageChanges(smaller)).toEqual([
      'resizeImage: each second of run time costs 4× less (256 MB instead of 1,024 MB)'
    ]);
  });

  test('a higher maximum alone is a change, with no change to the fixed amount', () => {
    const lower = estimateOf({ workers: resource([flat('ECS-cpu', 10, { pricePerMonthUpper: 20 })]) });
    const higher = estimateOf({ workers: resource([flat('ECS-cpu', 10, { pricePerMonthUpper: 40 })]) });
    const change = comparePriceSummaries({ before: summaryOf(lower), after: summaryOf(higher) });
    expect(change.fixedDeltaUsd).toBe(0);
    expect(change.changedResources).toEqual([
      { resourceName: 'workers', beforeUsd: 10, afterUsd: 10, beforeUpToUsd: 20, afterUpToUsd: 40 }
    ]);
  });

  test('the pull-request line states the fixed cost, the change and what is on top, never a bare total', () => {
    const summary = summaryOf(after);
    const comparison = comparePriceSummaries({ before: summaryOf(before), after: summary });
    expect(formatPullRequestCostLine({ summary, comparison })).toBe(
      '**Estimated cost:** at least $58/mo fixed (+$28/mo from the previous deploy), usage billed on top; billed by MongoDB Atlas; not priced: `construct`, `NAT`, `web`. AWS list prices in eu-west-1 as of 30 Nov 2026.'
    );
    expect(formatPullRequestCostLine({ summary: summaryOf(before) })).toBe(
      '**Estimated cost:** $30/mo fixed, usage billed on top. AWS list prices in eu-west-1 as of 30 Nov 2026.'
    );
  });
});

describe('what the fixed amount assumes about sleep', () => {
  const base = () => summaryOf(estimateOf({ web: resource([flat('ECS-cpu', 63.4)]) }));

  test('awake hours: the amount under the schedule, the hours asleep and the price if always awake', () => {
    const summary = {
      ...base(),
      sleep: {
        kind: 'schedule' as const,
        asleepHours: 6.25,
        per: 'day' as const,
        minimum: false,
        alwaysAwakeMonthlyUsd: 86.2
      }
    };
    expect(formatFixedTotal(summary)).toBe('$63/mo (asleep 6 h 15 min a day; $86/mo if always awake)');
    expect(formatFixedTotal({ ...summary, sleep: { ...summary.sleep, per: 'week', asleepHours: 111.75 } })).toBe(
      '$63/mo (asleep 112 h a week; $86/mo if always awake)'
    );
    // With whenIdle the stage can stay awake longer: the amount is a floor and the hours asleep a ceiling.
    const minimum = { ...summary, sleep: { ...summary.sleep, minimum: true, asleepHours: 5.75 } };
    expect(formatFixedTotal(minimum)).toBe('from $63/mo (asleep at most 5 h 45 min a day; $86/mo if always awake)');
    expect(formatPullRequestCostLine({ summary: minimum })).toBe(
      '**Estimated cost:** from $63/mo fixed (asleep at most 5 h 45 min a day; $86/mo if always awake). AWS list prices in eu-west-1 as of 30 Nov 2026.'
    );
    expect(formatPullRequestCostLine({ summary })).toBe(
      '**Estimated cost:** $63/mo fixed (asleep 6 h 15 min a day; $86/mo if always awake). AWS list prices in eu-west-1 as of 30 Nov 2026.'
    );
  });

  test('sleep when unused or by hand: the full price, and no number for the hours asleep', () => {
    const summary = { ...base(), sleep: { kind: 'unscheduled' as const } };
    expect(formatFixedTotal(summary)).toBe('$63/mo (less while asleep)');
    expect(
      formatPullRequestCostLine({ summary, comparison: comparePriceSummaries({ before: base(), after: summary }) })
    ).toBe(
      '**Estimated cost:** $63/mo fixed (no change from the previous deploy; less while asleep). AWS list prices in eu-west-1 as of 30 Nov 2026.'
    );
  });

  test('a stage that does not sleep says nothing about it', () => {
    expect(formatFixedTotal(base())).toBe('$63/mo');
  });
});
