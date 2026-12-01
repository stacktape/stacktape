import { beforeAll, describe, expect, test } from 'bun:test';
import type { StacktapeConfig } from '@stacktape/config';
import { getRegionalPrice } from '@stacktape/pricing/catalog';
import { stringify } from 'yaml';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { computeDeployPrice, findPricedDirectives } from './deploy-price';
import { formatDeployPrice } from './format';
import { loadPriceSnapshotUncached, type LoadedPriceSnapshot } from './snapshot';

let prices: LoadedPriceSnapshot;
let rate: (productName: string) => number;
const REGION = 'eu-west-1';

beforeAll(async () => {
  prices = await loadPriceSnapshotUncached({
    url: 'off',
    cacheFile: '/nonexistent/aws-prices.json.gz',
    bundledPath: bundledSnapshotPath
  });
  rate = (productName) => getRegionalPrice(prices.snapshot.products, productName, REGION)!.pricePerUnit;
});

const config = ({ cpu = 0.25, environment = [] as object[], database = false } = {}) =>
  ({
    serviceName: 'shop',
    resources: {
      api: {
        type: 'web-service',
        properties: {
          packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } },
          resources: { cpu, memory: 512 },
          environment
        }
      },
      ...(database
        ? {
            db: {
              type: 'relational-database',
              properties: {
                credentials: { masterUserPassword: "$Secret('db-password')" },
                engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: 'db.t4g.micro' } } }
              }
            }
          }
        : {})
    }
  }) as unknown as StacktapeConfig;

/** The deployment bucket: release versions to the authored YAML stored with them. */
const bucket = (releases: Record<string, StacktapeConfig | string>) => {
  const reads: string[] = [];
  return {
    reads,
    readDeployedConfig: async (version: string) => {
      reads.push(version);
      const release = releases[version];
      return release === undefined ? undefined : typeof release === 'string' ? release : stringify(release);
    }
  };
};

const deploy = (
  options: Partial<Parameters<typeof computeDeployPrice>[0]> & {
    readDeployedConfig: (version: string) => Promise<string | undefined>;
  }
) => computeDeployPrice({ newConfig: config(), region: REGION, loadPrices: async () => prices, ...options });

describe('the price shown before a deploy', () => {
  test('a first deploy shows the new estimate only', async () => {
    const { reads, readDeployedConfig } = bucket({});
    const price = await deploy({ deployedVersion: undefined, readDeployedConfig });
    expect(reads).toEqual([]);
    expect(price.comparison).toBeUndefined();
    expect(price.noComparisonReason).toBe('This is the first deploy of the stage.');
    const task = (0.25 * rate('ECS-cpu-AMD64-Linux') + 0.5 * rate('ECS-memory-AMD64-Linux') + 0.005) * 720;
    expect(price.estimate?.fixed.monthlyUsd).toBeCloseTo(task, 2);
    expect(formatDeployPrice(price)[0]).toMatch(
      /^Monthly cost estimate at AWS list prices in eu-west-1 as of \d+ \w+ 2026(, \d+ days old)?, bundled with this CLI:$/
    );
  });

  test('a no-op deploy and a code-only deploy (fast deploy or code swap) show no change', async () => {
    const { reads, readDeployedConfig } = bucket({ v7: config() });
    const price = await deploy({ deployedVersion: 'v7', readDeployedConfig });
    expect(reads).toEqual(['v7']);
    expect(price.comparison?.change).toEqual({
      fixedDeltaUsd: 0,
      changedResources: [],
      usageAdded: [],
      usageRemoved: [],
      notCompared: []
    });
    expect(formatDeployPrice(price)[2]).toBe('  Change from the deployed version v7: no change fixed');
  });

  test('a changed size shows the difference and the resource behind it', async () => {
    const { readDeployedConfig } = bucket({ v7: config({ cpu: 0.25 }) });
    const price = await deploy({
      newConfig: config({ cpu: 1, database: true }),
      deployedVersion: 'v7',
      readDeployedConfig
    });
    const cpuDelta = 0.75 * rate('ECS-cpu-AMD64-Linux') * 720;
    const database = (rate('RDS-instance-db.t4g.micro-postgres') + 0.005) * 720 + 20 * rate('RDS-gp2-storage-postgres');
    expect(price.comparison?.change.fixedDeltaUsd).toBeCloseTo(cpuDelta + database, 1);
    expect(price.comparison?.change.changedResources.map(({ resourceName }) => resourceName).toSorted()).toEqual([
      'api',
      'db'
    ]);
    expect(formatDeployPrice(price)[2]).toMatch(
      /^ {2}Change from the deployed version v7: \+\$\d+\/mo fixed · api \$\d+\/mo → \$\d+\/mo, db \$0\.00\/mo → \$\d+\/mo$/
    );
  });

  test('rollback: the deployed version is the restored release, whose stored config is a copy of the older one', async () => {
    // `rollback --version v5` created v9 with the config of v5; the next deploy compares against v9.
    const { reads, readDeployedConfig } = bucket({
      v5: config({ cpu: 1 }),
      v8: config({ cpu: 4 }),
      v9: config({ cpu: 1 })
    });
    const price = await deploy({ newConfig: config({ cpu: 1 }), deployedVersion: 'v9', readDeployedConfig });
    expect(reads).toEqual(['v9']);
    expect(price.comparison?.change.fixedDeltaUsd).toBe(0);
  });

  test('a missing old artifact shows the new estimate only', async () => {
    const { readDeployedConfig } = bucket({});
    const price = await deploy({ deployedVersion: 'v3', readDeployedConfig });
    expect(price.estimate).toBeDefined();
    expect(price.comparison).toBeUndefined();
    expect(price.noComparisonReason).toBe(
      'The configuration of the deployed version v3 is not in the deployment bucket.'
    );
    expect(formatDeployPrice(price)[2]).toBe(
      '  No comparison with the deployed version: The configuration of the deployed version v3 is not in the deployment bucket.'
    );
  });

  test('a deployed config whose priced settings come from directives is not compared; directives elsewhere are fine', async () => {
    const withDirective = config();
    (withDirective.resources.api as { properties: { resources: { cpu: unknown } } }).properties.resources.cpu =
      "$CliArgs('cpu')";
    const directive = await deploy({
      deployedVersion: 'v4',
      readDeployedConfig: bucket({ v4: withDirective }).readDeployedConfig
    });
    expect(directive.comparison).toBeUndefined();
    expect(directive.noComparisonReason).toBe(
      'The deployed configuration sets api with directives that cannot be resolved again.'
    );

    const environmentOnly = config({ environment: [{ name: 'DB', value: "$ResourceParam('db', 'host')" }] });
    expect(findPricedDirectives(environmentOnly)).toEqual([]);
    const compared = await deploy({
      newConfig: environmentOnly,
      deployedVersion: 'v4',
      readDeployedConfig: bucket({ v4: environmentOnly }).readDeployedConfig
    });
    expect(compared.comparison?.change.fixedDeltaUsd).toBe(0);
  });

  test('a failed price download still compares, with the bundled prices, and says so', async () => {
    const price = await deploy({
      deployedVersion: 'v7',
      readDeployedConfig: bucket({ v7: config() }).readDeployedConfig,
      loadPrices: async () => ({ ...prices, origin: 'bundled', downloadProblem: 'fetch failed' })
    });
    expect(price.prices?.source).toBe('bundled');
    expect(price.comparison?.change.fixedDeltaUsd).toBe(0);
    expect(formatDeployPrice(price)[0]).toContain('bundled with this CLI because newer prices could not be downloaded');
  });

  test('nothing about prices can fail the deploy', async () => {
    const noPrices = await deploy({
      deployedVersion: 'v7',
      readDeployedConfig: bucket({}).readDeployedConfig,
      loadPrices: async () => {
        throw new Error('No usable prices');
      }
    });
    expect(noPrices).toEqual({ schemaVersion: 1, problem: 'No usable prices' });
    expect(formatDeployPrice(noPrices)).toEqual(['Cost estimate unavailable: No usable prices.']);

    const unreadable = await deploy({
      deployedVersion: 'v7',
      readDeployedConfig: async () => {
        throw new Error('AccessDenied');
      }
    });
    expect(unreadable.noComparisonReason).toBe('The deployed configuration could not be read: AccessDenied');

    const brokenYaml = await deploy({ deployedVersion: 'v7', readDeployedConfig: async () => 'resources: [unclosed' });
    expect(brokenYaml.noComparisonReason).toBe('The stored configuration of v7 is not valid YAML.');
  });
});

describe('unit prices', () => {
  test('are written out in plain numbers, per 1M for tiny request rates', async () => {
    const { formatUnitPrice } = await import('./format');
    expect(formatUnitPrice({ pricePerUnit: 0.0000002, unit: 'Requests' })).toBe('$0.20 per 1M requests');
    expect(formatUnitPrice({ pricePerUnit: 0.000000034, unit: 'GB-Seconds' })).toBe('$0.000000034 per GB-second');
    expect(formatUnitPrice({ pricePerUnit: 0.0000166667, unit: 'Lambda-GB-Second' })).toBe('$0.0000167 per GB-second');
    expect(formatUnitPrice({ pricePerUnit: 0.4, unit: 'GB-Mo' })).toBe('$0.40 per GB-month');
  });
});
