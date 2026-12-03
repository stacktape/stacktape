import { beforeAll, describe, expect, test } from 'bun:test';
import { estimateConfigPrice } from '@domain-services/price-estimate/estimate';
import { type LoadedPriceSnapshot, loadPriceSnapshotUncached } from '@domain-services/price-estimate/snapshot';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import type { PowerTarget, StillBilling } from '@helper-lambdas/stagePower/contract';
import { PAUSING_DATABASE_REASON } from '@stacktape/cost/sleep-plan';
import { EVERYTHING_ELSE, STOPPED_DATABASE_REASON, STOPPED_NAT_REASON } from '@helper-lambdas/stagePower/transition';
import type { StacktapeConfig } from '@stacktape/config';
import type { StackPricingEstimate } from '@stacktape/pricing/estimator';
import { stillBillingAmounts, stoppedMonthlyAmount, unreliableResources, withAmounts } from './amounts';

/**
 * The amounts are read from the real estimate of a real configuration, with the prices bundled with the CLI. So a
 * product that the estimator renames, or prices differently, fails here and not in front of a user.
 */

let prices: LoadedPriceSnapshot;
let estimate: StackPricingEstimate;

const packaging = { type: 'js-bundle', properties: { entryfilePath: 'src/index.ts' } };
const database = (engine: object) => ({
  type: 'relational-database',
  properties: { credentials: { masterUserPassword: "$Secret('db-password')" }, engine }
});
const config = {
  serviceName: 'shop',
  stackConfig: { nat: { type: 'ec2' } },
  resources: {
    api: {
      type: 'web-service',
      properties: {
        packaging,
        resources: { cpu: 0.25, memory: 512 },
        usePrivateSubnetsWithNAT: true,
        loadBalancing: { type: 'application-load-balancer' }
      }
    },
    worker: { type: 'worker-service', properties: { packaging, resources: { cpu: 0.25, memory: 512 } } },
    mainDb: database({
      type: 'postgres',
      properties: { version: '17', primaryInstance: { instanceSize: 'db.t4g.micro' } }
    }),
    aurora: database({
      type: 'aurora-postgresql-serverless-v2',
      properties: { version: '17', minCapacity: 0, maxCapacity: 2 }
    })
  }
} as unknown as StacktapeConfig;

const entry = (resourceName: string, reason: string): StillBilling => ({ resourceName, reason, monthlyUsd: null });
const LOAD_BALANCER = 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.';
const KEPT_AWAKE = 'It is listed in `keepAwake`, so it keeps running.';

/** The monthly price of the products of `resourceName` whose name matches. */
const priceOf = (resourceName: string, product: RegExp) =>
  estimate.resourcesBreakdown[resourceName]!.priceInfo.costBreakdown.filter(({ name }) => product.test(name)).reduce(
    (sum, { pricePerMonth }) => sum + (typeof pricePerMonth === 'number' ? pricePerMonth : 0),
    0
  );
const cents = (amount: number) => Math.round(amount * 100) / 100;

beforeAll(async () => {
  prices = await loadPriceSnapshotUncached({
    url: 'off',
    cacheFile: '/nonexistent/aws-prices.json.gz',
    bundledPath: bundledSnapshotPath
  });
  ({ estimate } = await estimateConfigPrice({ config, region: 'eu-west-1', prices }));
});

describe('the monthly amounts of what keeps billing while a stage sleeps', () => {
  test('a stopped database bills its storage, not its instance', () => {
    const amounts = stillBillingAmounts({
      estimate,
      unreliable: [],
      entries: [entry('mainDb', STOPPED_DATABASE_REASON)]
    });
    const storage = priceOf('mainDb', /^RDS-gp3-storage-postgres$/);
    expect(storage).toBeGreaterThan(0);
    // The estimate prices the instance too. A sleep stops it.
    expect(priceOf('mainDb', /^RDS-instance-/)).toBeGreaterThan(storage);
    expect(amounts.get('mainDb')).toBe(cents(storage));
  });

  test('a load balancer inside a sleeping service bills its hours, and the tasks bill nothing', () => {
    const amounts = stillBillingAmounts({
      estimate,
      unreliable: [],
      entries: [entry('api.loadBalancer', LOAD_BALANCER)]
    });
    const hours = priceOf('api', /^EC2-load-balancer-application$/);
    expect(hours).toBeGreaterThan(10);
    expect(amounts.get('api.loadBalancer')).toBe(cents(hours));
    expect(amounts.has('api')).toBe(false);
  });

  test('a stopped NAT instance bills its public IP address, a running one its whole price', () => {
    const address = priceOf('vpc nat', /^EC2-public-ip$/);
    const whole = estimate.resourcesBreakdown['vpc nat']!.priceInfo.totalMonthlyFlat;
    expect(address).toBeGreaterThan(0);
    expect(whole).toBeGreaterThan(address);
    const stopped = stillBillingAmounts({
      estimate,
      unreliable: [],
      entries: [entry('NAT instance', STOPPED_NAT_REASON)]
    });
    expect(stopped.get('NAT instance')).toBe(cents(address));
    const kept = stillBillingAmounts({
      estimate,
      unreliable: [],
      entries: [entry('NAT instance', 'Something is kept awake and may need the internet, so it keeps running.')]
    });
    expect(kept.get('NAT instance')).toBe(cents(whole));
    // Three zones, three stopped instances: the one price is shared between their entries.
    const zones = stillBillingAmounts({
      estimate,
      unreliable: [],
      entries: [1, 2, 3].map((zone) => entry(`NAT instance ${zone}`, STOPPED_NAT_REASON))
    });
    expect([...zones.values()]).toEqual([1, 2, 3].map(() => cents(address / 3)));
  });

  test('a resource that keeps running bills its whole fixed price, without the load balancer listed by itself', () => {
    const whole = estimate.resourcesBreakdown.api!.priceInfo.totalMonthlyFlat;
    const hours = priceOf('api', /^EC2-load-balancer-application$/);
    const amounts = stillBillingAmounts({
      estimate,
      unreliable: [],
      entries: [entry('api', KEPT_AWAKE), entry('api.loadBalancer', LOAD_BALANCER), entry('worker', KEPT_AWAKE)]
    });
    expect(amounts.get('api')).toBe(cents(whole - hours));
    expect(amounts.get('api.loadBalancer')).toBe(cents(hours));
    expect(amounts.get('worker')).toBe(cents(estimate.resourcesBreakdown.worker!.priceInfo.totalMonthlyFlat));
  });

  test('gives no amount where there is no fixed price, never a zero', () => {
    const entries = [
      // Aurora bills storage by use, and at minimum capacity 0 the paused database has no fixed compute price.
      entry('aurora', PAUSING_DATABASE_REASON),
      // Not in the configuration that was priced.
      entry('gone', KEPT_AWAKE),
      EVERYTHING_ELSE
    ];
    expect(stillBillingAmounts({ estimate, unreliable: [], entries }).size).toBe(0);
    expect(withAmounts(entries, { estimate, unreliable: [], pricesAsOf: prices.snapshot.createdAt })).toEqual(entries);
  });

  test('a password from a secret does not make a database unpriceable; a size from a directive does', () => {
    // The fixture's databases take their password from `$Secret()`.
    expect(unreliableResources(config)).toEqual([]);
    const sized = structuredClone(config) as unknown as {
      stackConfig: { nat: { instanceSize?: string } };
      resources: { mainDb: { properties: { engine: { properties: { primaryInstance: { instanceSize: string } } } } } };
    };
    sized.resources.mainDb.properties.engine.properties.primaryInstance.instanceSize = "$CliArgs('size')";
    sized.stackConfig.nat.instanceSize = "$CliArgs('nat')";
    expect(unreliableResources(sized as unknown as StacktapeConfig)).toEqual(['mainDb', 'stackConfig.nat']);
  });

  test('gives no amount for a resource whose size comes from a directive, or that the estimate could not price', () => {
    const entries = [entry('mainDb', STOPPED_DATABASE_REASON), entry('NAT instance', STOPPED_NAT_REASON)];
    expect(stillBillingAmounts({ estimate, unreliable: ['mainDb', 'stackConfig.nat'], entries }).size).toBe(0);
    const incomplete: StackPricingEstimate = {
      ...estimate,
      resourcesBreakdown: {
        ...estimate.resourcesBreakdown,
        mainDb: {
          ...estimate.resourcesBreakdown.mainDb!,
          priceInfo: { ...estimate.resourcesBreakdown.mainDb!.priceInfo, incomplete: true }
        }
      }
    };
    expect([...stillBillingAmounts({ estimate: incomplete, unreliable: [], entries }).keys()]).toEqual([
      'NAT instance'
    ]);
  });
});

describe('what the deployed sleep stops a month', () => {
  const targets: PowerTarget[] = [
    { kind: 'service', resourceName: 'api', logicalId: 'ApiService' },
    { kind: 'instance', resourceName: 'mainDb', logicalId: 'MainDbDbInstance' },
    { kind: 'group', resourceName: 'NAT instance (eu-west-1a)', logicalId: 'NatGroupA', use: 'nat' }
  ];
  const tasks = () => priceOf('api', /^ECS-(cpu|memory)-/);
  const instance = () => priceOf('mainDb', /^RDS-instance-/);

  test("the tasks, the database's instance and the NAT instance with its disk; not storage, load balancers or addresses", () => {
    const natInstance = priceOf('vpc nat', /^EC2-(instance-|ebs-)/);
    expect(tasks()).toBeGreaterThan(0);
    expect(instance()).toBeGreaterThan(0);
    expect(natInstance).toBeGreaterThan(0);
    expect(stoppedMonthlyAmount({ estimate, unreliable: [], targets })).toBeCloseTo(
      tasks() + instance() + natInstance,
      6
    );
  });

  test('no amount when a target is sized by a directive', () => {
    expect(stoppedMonthlyAmount({ estimate, unreliable: ['mainDb'], targets })).toBeUndefined();
    expect(stoppedMonthlyAmount({ estimate, unreliable: ['stackConfig.nat'], targets })).toBeUndefined();
    // The NAT's directive does not matter when the sleep does not stop the NAT instance.
    expect(
      stoppedMonthlyAmount({ estimate, unreliable: ['stackConfig.nat'], targets: targets.slice(0, 2) })
    ).toBeCloseTo(tasks() + instance(), 6);
  });
});
