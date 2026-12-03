import { beforeAll, describe, expect, test } from 'bun:test';
import type { StacktapeConfig } from '@stacktape/config';
import { getRegionalPrice } from '@stacktape/pricing/catalog';
import { stringify } from 'yaml';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { computeDeployPrice } from './deploy-price';
import { formatDeployPrice } from './format';
import { loadPriceSnapshotUncached, type LoadedPriceSnapshot } from './snapshot';

/**
 * The deploy's estimate of a stage with `sleep`, from the bundled price list. `stacktape cost` prices the deployed
 * config with the same `estimateConfigPrice`.
 */

let prices: LoadedPriceSnapshot;
let rate: (productName: string) => number;
const REGION = 'eu-west-1';
const HOURS = 720;

beforeAll(async () => {
  prices = await loadPriceSnapshotUncached({
    url: 'off',
    cacheFile: '/nonexistent/aws-prices.json.gz',
    bundledPath: bundledSnapshotPath
  });
  rate = (productName) => getRegionalPrice(prices.snapshot.products, productName, REGION)!.pricePerUnit;
});

const packaging = { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } };

/** A worker in a public subnet and a PostgreSQL database, with `sleep` when given. */
const config = (sleep?: object) =>
  ({
    serviceName: 'shop',
    ...(sleep ? { stackConfig: { stageType: 'non-production', sleep } } : {}),
    resources: {
      api: { type: 'worker-service', properties: { packaging, resources: { cpu: 0.25, memory: 512 } } },
      db: {
        type: 'relational-database',
        properties: { engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: 'db.t4g.micro' } } } }
      }
    }
  }) as unknown as StacktapeConfig;

const everyDay = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
/** The B10 rehearsal's hours: awake 06:00 to 23:30 UTC every day, priced with 15 minutes of waking a day. */
const awakeHours = { timezone: 'UTC', days: everyDay, from: '06:00', to: '23:30' };
const share = (7 * 17.75) / 168;

const price = (newConfig: StacktapeConfig, deployed?: StacktapeConfig) =>
  computeDeployPrice({
    newConfig,
    region: REGION,
    loadPrices: async () => prices,
    deployedVersion: deployed ? 'v1' : undefined,
    readDeployedConfig: async () => (deployed ? stringify(deployed) : undefined)
  });
const fixedLine = (result: Awaited<ReturnType<typeof price>>) =>
  formatDeployPrice(result).find((line) => line.startsWith('  Fixed:'));
/** What sleep stops, a month: the task (vCPU, memory and its public address) and the database instance. */
const stopping = () =>
  (0.25 * rate('ECS-cpu-AMD64-Linux') + 0.5 * rate('ECS-memory-AMD64-Linux') + rate('EC2-public-ip')) * HOURS +
  rate('RDS-instance-db.t4g.micro-postgres') * HOURS;

describe('the price of a stage that sleeps', () => {
  test('awake hours: tasks and the database instance for the awake hours, storage and addresses in full', async () => {
    const awake = (await price(config())).estimate!;
    const result = await price(config({ awakeHours }));
    expect(result.estimate!.fixed.monthlyUsd).toBeCloseTo(awake.fixed.monthlyUsd - stopping() * (1 - share), 1);
    expect(result.estimate!.sleep).toEqual({
      kind: 'schedule',
      asleepHours: 24 * (1 - share),
      per: 'day',
      minimum: false,
      alwaysAwakeMonthlyUsd: awake.fixed.monthlyUsd
    });
    expect(fixedLine(result)).toBe(
      `  Fixed: $${Math.round(result.estimate!.fixed.monthlyUsd)}/mo (asleep 6 h 15 min a day; $${Math.round(awake.fixed.monthlyUsd)}/mo if always awake)`
    );
  });

  test('awake hours and whenIdle, as a preview with awake hours gets it: the lowest the bill can be', async () => {
    const awake = (await price(config())).estimate!;
    const result = await price(config({ awakeHours, whenIdle: true }));
    // Each day: the awake hours, 15 minutes of waking and the 30 minutes `whenIdle` waits before the stage sleeps.
    const withIdle = (7 * 18.25) / 168;
    expect(result.estimate!.fixed.monthlyUsd).toBeCloseTo(awake.fixed.monthlyUsd - stopping() * (1 - withIdle), 1);
    expect(fixedLine(result)).toBe(
      `  Fixed: from $${Math.round(result.estimate!.fixed.monthlyUsd)}/mo (asleep at most 5 h 45 min a day; $${Math.round(awake.fixed.monthlyUsd)}/mo if always awake)`
    );
  });

  test('whenIdle alone, as a preview gets it, and sleep by hand: the full price and "less while asleep"', async () => {
    const awake = (await price(config())).estimate!;
    for (const sleep of [{ whenIdle: true }, {}]) {
      const result = await price(config(sleep));
      expect(result.estimate!.fixed.monthlyUsd).toBe(awake.fixed.monthlyUsd);
      expect(result.estimate!.sleep).toEqual({ kind: 'unscheduled' });
      expect(fixedLine(result)).toBe(`  Fixed: $${Math.round(awake.fixed.monthlyUsd)}/mo (less while asleep)`);
    }
  });

  test('what keeping the database awake costs: its instance for a whole month, for the sleep line', async () => {
    const instance = rate('RDS-instance-db.t4g.micro-postgres') * HOURS;
    for (const sleep of [{ whenIdle: true }, { awakeHours }]) {
      const [database, ...others] = (await price(config(sleep))).sleepingDatabases ?? [];
      expect(others).toEqual([]);
      expect(database?.resourceName).toBe('db');
      expect(database?.monthlyUsd).toBeCloseTo(instance, 6);
    }
    expect((await price(config({ whenIdle: true, keepAwake: ['db'] }))).sleepingDatabases).toBeUndefined();
    expect((await price(config())).sleepingDatabases).toBeUndefined();
  });

  test('adding awake hours shows the saving against the deployed version', async () => {
    const result = await price(config({ awakeHours }), config());
    expect(result.comparison!.change.fixedDeltaUsd).toBeCloseTo(-stopping() * (1 - share), 0);
  });
});
