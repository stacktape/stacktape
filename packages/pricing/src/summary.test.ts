import { describe, expect, test } from 'bun:test';
import type { ProductCostInformation, StackPricingEstimate } from './estimator';
import { comparePriceSummaries, formatPullRequestCostLine, summarizeEstimate } from './summary';

const flat = (name: string, pricePerMonth: number, extra: Record<string, unknown> = {}) => ({
  name,
  description: name,
  priceModel: 'flat',
  pricePerUnit: pricePerMonth / 720,
  unit: 'Hrs',
  pricePerMonth,
  ...extra
});
const usage = (name: string, description: string, pricePerUnit: number, unit: string) => ({
  name,
  description,
  priceModel: 'pay-per-use',
  pricePerUnit,
  unit,
  pricePerMonth: false as const
});
const resource = (costBreakdown: ProductCostInformation[], extra: object = {}) => ({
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

const before: StackPricingEstimate = {
  flatMonthlyCost: 30,
  incomplete: false,
  unpricedResources: [],
  resourcesBreakdown: {
    api: resource([flat('ECS-cpu', 20), usage('ApiGateway', 'HTTP API requests', 0.000001, 'Requests')]),
    db: resource([flat('RDS', 10)])
  }
};
const after: StackPricingEstimate = {
  flatMonthlyCost: 52.5,
  incomplete: true,
  unpricedResources: ['construct'],
  unpricedReasons: { construct: 'Stacktape cannot see which resources the construct creates.' },
  resourcesBreakdown: {
    api: resource([flat('ECS-cpu', 20), usage('ApiGateway', 'HTTP API requests', 0.000001, 'Requests')]),
    db: resource([flat('RDS', 25, { pricePerMonthUpper: 50 })]),
    files: resource([usage('S3', 'Storage', 0.023, 'GB-Mo')]),
    mongo: resource([flat('Atlas', 57.6, { vendor: 'MongoDB Atlas' })]),
    'vpc nat': resource([
      flat('NAT', 7.5),
      { name: 'VPC-nat-gateway-data', description: 'NAT data', priceModel: 'pay-per-use', unsupportedProduct: true }
    ])
  }
};

describe('four-part summary', () => {
  test('splits fixed, usage, third-party and unpriced, and never adds a third-party charge to the AWS total', () => {
    const summary = summarizeEstimate({ estimate: after, region: 'eu-west-1', pricesAsOf: '2026-11-30T00:00:00.000Z' });
    expect(summary.fixed).toEqual({
      monthlyUsd: 52.5,
      resources: [
        { resourceName: 'db', monthlyUsd: 25, upToMonthlyUsd: 50 },
        { resourceName: 'api', monthlyUsd: 20 },
        { resourceName: 'vpc nat', monthlyUsd: 7.5 }
      ]
    });
    expect(summary.usage.map(({ resourceName, description }) => `${resourceName}: ${description}`)).toEqual([
      'api: HTTP API requests',
      'files: Storage'
    ]);
    expect(summary.thirdParty).toEqual([
      { resourceName: 'mongo', vendor: 'MongoDB Atlas', description: 'Atlas', monthlyUsd: 57.6 }
    ]);
    expect(summary.unpriced).toEqual([
      {
        resourceName: 'construct',
        reason: 'Stacktape cannot see which resources the construct creates.',
        fixedCostUnknown: true
      },
      { resourceName: 'vpc nat', reason: 'No eu-west-1 price for: NAT data.', fixedCostUnknown: false }
    ]);
  });
});

const summaryOf = (estimate: StackPricingEstimate) =>
  summarizeEstimate({ estimate, region: 'eu-west-1', pricesAsOf: '2026-11-30T00:00:00.000Z' });

describe('comparison with the deployed version', () => {
  test('the same configuration is no change', () => {
    const change = comparePriceSummaries({ before: summaryOf(before), after: summaryOf(before) });
    expect(change).toEqual({
      fixedDeltaUsd: 0,
      changedResources: [],
      usageAdded: [],
      usageRemoved: [],
      notCompared: []
    });
  });

  test('names the resources behind the difference, largest first', () => {
    const change = comparePriceSummaries({ before: summaryOf(before), after: summaryOf(after) });
    expect(change.fixedDeltaUsd).toBe(22.5);
    expect(change.changedResources).toEqual([
      { resourceName: 'db', beforeUsd: 10, afterUsd: 25 },
      { resourceName: 'vpc nat', beforeUsd: 0, afterUsd: 7.5 }
    ]);
    expect(change.usageAdded).toEqual([{ resourceName: 'files', description: 'Storage' }]);
    // A missing usage rate does not hide a known fixed cost; a resource with no price at all is left out.
    expect(change.notCompared).toEqual(['construct']);
  });

  test('the pull-request line states the fixed cost, the change and what is on top, never a bare total', () => {
    const summary = summaryOf(after);
    const comparison = comparePriceSummaries({ before: summaryOf(before), after: summary });
    expect(formatPullRequestCostLine({ summary, comparison })).toBe(
      '**Estimated cost:** $53/mo fixed (+$23/mo from the previous deploy), usage billed on top; 1 third-party charge; not priced: `construct`, `NAT`. AWS list prices in eu-west-1 as of 30 Nov 2026.'
    );
    expect(formatPullRequestCostLine({ summary: summaryOf(before) })).toBe(
      '**Estimated cost:** $30/mo fixed, usage billed on top. AWS list prices in eu-west-1 as of 30 Nov 2026.'
    );
  });
});
