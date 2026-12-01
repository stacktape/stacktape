import { describe, expect, test } from 'bun:test';
import type { StackPricingEstimate } from '@stacktape/pricing/estimator';
import { getResourceCostLabel, getStackCostLabel } from '../commands/init/utils/output-formatting';
import { estimateConfigYaml, estimateMonthlyCost, formatMonthlyDelta } from './pricing';

const priced = (costs: StackPricingEstimate) => async () => costs;

describe('pricing presentation', () => {
  test('an incomplete subtotal is never presented as a monthly estimate', async () => {
    const resource = { priceInfo: { totalMonthlyFlat: 3.6, incomplete: true, costBreakdown: [] } };
    const costs = {
      flatMonthlyCost: 3.6,
      incomplete: true,
      unpricedResources: [],
      resourcesBreakdown: { api: resource }
    };
    expect(await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(costs))).toEqual({
      monthly: 'Estimate incomplete',
      byResource: { api: 'Price unavailable' },
      region: 'eu-west-1'
    });
    expect(getResourceCostLabel(resource)).toContain('Price unavailable');
    expect(getStackCostLabel(costs)).toContain('Estimate incomplete');
    expect(getStackCostLabel(costs)).not.toContain('$3.60');
  });

  test('a resource the estimator cannot price is named as unavailable, not left out', async () => {
    const costs = {
      flatMonthlyCost: 0,
      incomplete: true,
      unpricedResources: ['construct'],
      unpricedReasons: { construct: 'Stacktape cannot see which resources the construct creates.' },
      resourcesBreakdown: {}
    };
    expect((await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(costs)))?.byResource).toEqual({
      construct: 'Price unavailable'
    });
  });

  test('complete and zero-cost estimates retain monthly presentation', async () => {
    for (const amount of [0, 3.6]) {
      const costs = {
        flatMonthlyCost: amount,
        incomplete: false,
        unpricedResources: [],
        resourcesBreakdown: { api: { priceInfo: { totalMonthlyFlat: amount, incomplete: false, costBreakdown: [] } } }
      };
      const result = await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(costs));
      expect(result?.monthly).toBe(amount === 0 ? '$0/mo' : '$3.60/mo');
      expect(getStackCostLabel(costs)).toContain('/mo + pay-per-use costs');
    }
  });

  test('a known usage rate is shown as pay-per-use rather than a free monthly resource', async () => {
    const costs = {
      flatMonthlyCost: 0,
      incomplete: false,
      unpricedResources: [],
      resourcesBreakdown: {
        api: {
          priceInfo: {
            totalMonthlyFlat: 0,
            incomplete: false,
            costBreakdown: [
              { name: 'requests', description: 'HTTP requests', priceModel: 'pay-per-use', pricePerUnit: 0.000001 }
            ]
          }
        }
      }
    };
    expect(await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(costs))).toEqual({
      monthly: '$0/mo + pay-per-use costs',
      byResource: { api: 'pay-per-use' },
      region: 'eu-west-1',
      flatMonthly: 0
    });
  });

  test('a configuration that cannot be read has no price rather than an error', async () => {
    expect(await estimateMonthlyCost('resources: [unclosed', 'eu-west-1')).toBeUndefined();
    expect(await estimateConfigYaml('just a string')).toBeUndefined();
  });

  test('a choice shows what it adds or saves, and rounding noise reads as the same price', () => {
    expect([15.33, -3.8, 0.2, -0.4, 120.6].map(formatMonthlyDelta)).toEqual([
      '+$15/mo',
      '-$3.80/mo',
      'Same price',
      'Same price',
      '+$121/mo'
    ]);
  });
});
