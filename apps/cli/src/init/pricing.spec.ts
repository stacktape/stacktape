import { describe, expect, test } from 'bun:test';
import { getRegionalPrice } from '@stacktape/pricing/catalog';
import stripAnsi from 'strip-ansi';
import type { StackPricingEstimate } from '@stacktape/pricing/estimator';
import { summarizeEstimate } from '@stacktape/pricing/summary';
import { getResourceCostLabel, getStackCostLabel } from '../commands/init/utils/output-formatting';
import { loadPriceSnapshot } from '@domain-services/price-estimate/snapshot';
import { stringify } from 'yaml';
import { estimateConfigYaml, estimateMonthlyCost, formatMonthlyDelta } from './pricing';

const priced = (estimate: StackPricingEstimate) => async () => ({
  estimate,
  summary: summarizeEstimate({ estimate, region: 'eu-west-1', pricesAsOf: '2026-12-01T00:00:00.000Z' })
});
const flat = (pricePerMonth: number, extra: object = {}) => ({
  name: 'p',
  description: 'p',
  priceModel: 'flat',
  pricePerMonth,
  ...extra
});
const resource = (costBreakdown: object[], extra: object = {}) => ({
  priceInfo: { totalMonthlyFlat: 0, incomplete: false, costBreakdown },
  ...extra
});
const estimateOf = (resourcesBreakdown: Record<string, unknown>, unpricedReasons: Record<string, string> = {}) =>
  ({
    flatMonthlyCost: 0,
    incomplete: false,
    unpricedResources: Object.keys(unpricedReasons),
    unpricedReasons,
    resourcesBreakdown
  }) as StackPricingEstimate;

describe('init shows the same four-part estimate as deploy (review P1-7)', () => {
  test('another company’s charge is named, never added to the AWS amount', async () => {
    const estimate = estimateOf({
      api: resource([flat(3.6)]),
      mongo: resource([], { thirdParty: [{ vendor: 'MongoDB Atlas', description: 'cluster tier M10' }] })
    });
    expect(await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(estimate))).toEqual({
      monthly: '$3.60/mo + MongoDB Atlas charges',
      byResource: { api: '$3.60/mo', mongo: 'billed by MongoDB Atlas' },
      region: 'eu-west-1',
      // The page's breakdown: each resource's own amount, and what it is made of.
      resourceFlat: { api: 3.6, mongo: 0 },
      lines: { api: [{ name: 'p', priceModel: 'flat', monthly: 3.6 }], mongo: [] },
      flatMonthly: 3.6
    });
    const { summary } = await priced(estimate)();
    expect(stripAnsi(getStackCostLabel(summary))).toBe('~$3.60/mo + MongoDB Atlas charges');
    expect(stripAnsi(getResourceCostLabel(summary, 'mongo'))).toBe('billed by MongoDB Atlas');
  });

  test('a charge that always bills but is not priced makes the amount a lower bound, and the resource is named', async () => {
    const estimate = estimateOf(
      { api: resource([flat(20)], { notPriced: [{ description: 'Cloud Map service discovery', fixed: true }] }) },
      { construct: 'Stacktape cannot see which resources the construct creates.' }
    );
    const price = await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(estimate));
    expect(price?.monthly).toBe('$20/mo or more');
    expect(price?.byResource).toEqual({ api: '$20/mo', construct: 'Estimate unavailable' });
    expect(price?.unpricedFixed).toEqual([
      'api: Cloud Map service discovery',
      'construct: Stacktape cannot see which resources the construct creates.'
    ]);
  });

  test('scaling from zero shows the maximum; usage-only resources say pay-per-use', async () => {
    const estimate = estimateOf({
      workers: resource([flat(0, { pricePerMonthUpper: 80 })]),
      fn: resource([
        { name: 'l', description: 'Lambda compute', priceModel: 'pay-per-use', pricePerUnit: 0.0000166667 }
      ])
    });
    const price = await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(estimate));
    expect(price?.monthly).toBe('$0/mo + pay-per-use costs');
    expect(price?.byResource).toEqual({ workers: '$0/mo (up to $80/mo)', fn: 'pay-per-use' });
    // The rate goes to the page, which shows what usage is billed at.
    expect(price?.resourceFlat).toEqual({ workers: 0, fn: 0 });
    expect(price?.resourceUpTo).toEqual({ workers: 80 });
    expect(price?.lines?.fn).toEqual([{ name: 'l', priceModel: 'pay-per-use', rate: 0.0000166667 }]);
    const { summary } = await priced(estimate)();
    expect(stripAnsi(getResourceCostLabel(summary, 'workers'))).toBe('~$0/mo (up to $80/mo)');
    expect(stripAnsi(getResourceCostLabel(summary, 'other'))).toBe('-');
  });

  test('a configuration that cannot be read has no price rather than an error', async () => {
    expect(await estimateMonthlyCost('resources: [unclosed', 'eu-west-1')).toBeUndefined();
    expect(await estimateConfigYaml('just a string')).toBeUndefined();
    expect(await estimateConfigYaml('- a list')).toBeUndefined();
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

describe('what the stage would cost if it slept', () => {
  const REGION = 'eu-west-1';
  const packaging = { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } };
  const api = { type: 'web-service', properties: { packaging, resources: { cpu: 0.25, memory: 512 } } };
  const worker = { ...api, type: 'worker-service' };
  const fn = { type: 'function', properties: { packaging: { ...packaging, type: 'stacktape-lambda-buildpack' } } };
  const db = {
    type: 'relational-database',
    properties: {
      engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: 'db.t4g.micro' }, version: '17' } }
    }
  };
  const aurora = {
    type: 'relational-database',
    properties: {
      engine: {
        type: 'aurora-postgresql-serverless-v2',
        properties: { minCapacity: 0, maxCapacity: 2, version: '17.4' }
      }
    }
  };
  const estimate = (resources: Record<string, object>, stackConfig?: object, region = REGION) =>
    estimateMonthlyCost(stringify({ ...(stackConfig ? { stackConfig } : {}), resources }), region);

  test('its containers and database instance stop billing, at AWS’s hourly prices; storage goes on', async () => {
    const { products } = (await loadPriceSnapshot()).snapshot;
    const rate = (product: string) => getRegionalPrice(products, product, REGION)!.pricePerUnit;
    const monthly = (product: string) => 720 * rate(product);
    // Half a gigabyte, a quarter of a vCPU, a public address, and its name in service discovery.
    const task =
      0.25 * monthly('ECS-cpu-AMD64-Linux') +
      0.5 * monthly('ECS-memory-AMD64-Linux') +
      monthly('EC2-public-ip') +
      rate('CloudMap-registered-resource');
    const instance = monthly('RDS-instance-db.t4g.micro-postgres');

    const price = (await estimate({ api, db }))!;
    expect(price.sleep!.savesMonthly).toBeCloseTo(task + instance, 6);
    expect(price.sleep!.databases).toBe(1);
    expect(price.resourceFlat!.api! - price.sleep!.resourceFlat.api!).toBeCloseTo(task, 6);
    expect(price.resourceFlat!.db! - price.sleep!.resourceFlat.db!).toBeCloseTo(instance, 6);
    expect(price.sleep!.resourceFlat.db!).toBeGreaterThan(0);
    // The same two prices whether or not the file has it on.
    const on = (await estimate({ api, db }, { sleep: { whenIdle: true } }))!;
    expect(on.sleep).toEqual(price.sleep!);
    expect(on.flatMonthly).toBe(price.flatMonthly);
  });

  test('a database that already pauses by itself is not one it stops', async () => {
    const price = (await estimate({ api, db: aurora }))!;
    expect(price.sleep!.databases).toBe(0);
    expect(price.sleep!.resourceFlat.db).toBe(price.resourceFlat!.db!);
  });

  test('nothing without a container a visit can wake, with another sleep, or where sleep does not work', async () => {
    expect((await estimate({ fn, db }))!.sleep).toBeUndefined();
    expect((await estimate({ worker, db }))!.sleep).toBeUndefined();
    const awakeHours = { timezone: 'UTC', days: ['monday'], from: '08:00', to: '18:00' };
    expect((await estimate({ api, db }, { sleep: { awakeHours } }))!.sleep).toBeUndefined();
    expect((await estimate({ api, db }, undefined, 'me-south-1'))?.sleep).toBeUndefined();
  });
});
