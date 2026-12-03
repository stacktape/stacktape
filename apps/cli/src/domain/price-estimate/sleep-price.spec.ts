import { beforeAll, describe, expect, test } from 'bun:test';
import type { StacktapeConfig } from '@stacktape/config';
import { getRegionalPrice } from '@stacktape/pricing/catalog';
import { stringify } from 'yaml';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { computeDeployPrice } from './deploy-price';
import { formatDeployPrice, SLEEPING_STAGES_DOCS_URL } from './format';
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
/**
 * The B10 rehearsal's hours: awake 06:00 to 23:30 UTC every day. Each day also has the wake that starts 12 minutes
 * before 06:00, because `db` has to start, and 7 minutes of going to sleep.
 */
const awakeHours = { timezone: 'UTC', days: everyDay, from: '06:00', to: '23:30' };
const share = (7 * (17.5 + 19 / 60)) / 168;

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
      `  Fixed: $${Math.round(result.estimate!.fixed.monthlyUsd)}/mo (asleep 6 h 10 min a day; $${Math.round(awake.fixed.monthlyUsd)}/mo if always awake)`
    );
  });

  test('awake hours and whenIdle, as a preview with awake hours gets it: the lowest the bill can be', async () => {
    const awake = (await price(config())).estimate!;
    const result = await price(config({ awakeHours, whenIdle: true }));
    // Each day: the awake hours, 19 minutes of waking and going to sleep, and the 30 minutes `whenIdle` waits before the
    // stage sleeps.
    const withIdle = (7 * (18 + 19 / 60)) / 168;
    expect(result.estimate!.fixed.monthlyUsd).toBeCloseTo(awake.fixed.monthlyUsd - stopping() * (1 - withIdle), 1);
    expect(fixedLine(result)).toBe(
      `  Fixed: from $${Math.round(result.estimate!.fixed.monthlyUsd)}/mo (asleep at most 5 h 40 min a day; $${Math.round(awake.fixed.monthlyUsd)}/mo if always awake)`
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

describe('the tip a deploy of a non-production stage without sleep prints', () => {
  /** The suggested hours: 08:00 to 19:00 UTC, Monday to Friday, with 15 minutes of waking each day. */
  const suggestedShare = (5 * 11.25) / 168;
  const suggest = (newConfig: StacktapeConfig) =>
    computeDeployPrice({
      newConfig,
      region: REGION,
      loadPrices: async () => prices,
      readDeployedConfig: async () => undefined,
      suggestSleepFor: 'staging'
    });
  const withStackConfig = (stackConfig: object) => ({ ...config(), stackConfig }) as unknown as StacktapeConfig;

  test('prices the suggested hours with the same rule as a config that has them, and says how to hide it', async () => {
    const result = await suggest(config());
    const awake = result.estimate!.fixed.monthlyUsd;
    expect(result.sleepSuggestion!.stage).toBe('staging');
    expect(result.sleepSuggestion!.alwaysAwakeMonthlyUsd).toBe(awake);
    expect(result.sleepSuggestion!.asleepMonthlyUsd).toBeCloseTo(awake - stopping() * (1 - suggestedShare), 1);
    expect(formatDeployPrice(result).at(-1)).toBe(
      `Tip: staging runs all day. If it slept outside Mon–Fri 08:00–19:00 UTC, its fixed cost would be about $${Math.round(result.sleepSuggestion!.asleepMonthlyUsd)}/mo instead of $${Math.round(awake)}/mo. See ${SLEEPING_STAGES_DOCS_URL}. To hide this tip, set \`stackConfig.sleep: false\`.`
    );
    // The estimate itself stays the price of the stage as configured.
    expect(fixedLine(result)).toBe(`  Fixed: $${Math.round(awake)}/mo`);
  });

  test('not for a config with its own sleep, sleep: false included, or a deploy that does not ask for it', async () => {
    expect((await suggest(withStackConfig({ sleep: false }))).sleepSuggestion).toBeUndefined();
    expect((await suggest(withStackConfig({ sleep: { whenIdle: true } }))).sleepSuggestion).toBeUndefined();
    const notAsked = await price(config());
    expect(notAsked.sleepSuggestion).toBeUndefined();
    expect(formatDeployPrice(notAsked).some((line) => line.startsWith('Tip:'))).toBe(false);
  });

  test('not when sleep would save less than $10 a month', async () => {
    const small = { serviceName: 'shop', resources: { api: config().resources!.api } } as unknown as StacktapeConfig;
    const result = await suggest(small);
    // The worker's task alone: about $12 a month, of which sleep would stop about $8.
    expect(result.estimate!.fixed.monthlyUsd).toBeGreaterThan(10);
    expect(result.sleepSuggestion).toBeUndefined();
  });
});
