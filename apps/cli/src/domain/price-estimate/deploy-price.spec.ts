import { beforeAll, describe, expect, test } from 'bun:test';
import type { StacktapeConfig } from '@stacktape/config';
import { getRegionalPrice } from '@stacktape/pricing/catalog';
import { stringify } from 'yaml';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { findPricedDirectives } from '@stacktape/cost/stage-scan';
import { computeDeployPrice, withGlobalAlarms } from './deploy-price';
import { formatDeployPrice, formatUnitPrice } from './format';
import { loadPriceSnapshotUncached, type LoadedPriceSnapshot } from './snapshot';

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

const config = ({ cpu = 0.25, environment = [] as object[], database = false } = {}) =>
  ({
    serviceName: 'shop',
    resources: {
      api: {
        type: 'worker-service',
        properties: { packaging, resources: { cpu, memory: 512 }, environment }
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

const task = (cpu: number) =>
  (cpu * rate('ECS-cpu-AMD64-Linux') + 0.5 * rate('ECS-memory-AMD64-Linux') + 0.005) * HOURS;

describe('the price shown before a deploy', () => {
  test('a first deploy shows the new estimate only', async () => {
    const { reads, readDeployedConfig } = bucket({});
    const price = await deploy({ deployedVersion: undefined, readDeployedConfig });
    expect(reads).toEqual([]);
    expect(price.comparison).toBeUndefined();
    expect(price.noComparisonReason).toBe('This is the first deploy of the stage.');
    expect(price.estimate?.fixed.monthlyUsd).toBeCloseTo(task(0.25), 2);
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
      usageChanged: [],
      thirdPartyAdded: [],
      thirdPartyRemoved: [],
      notCompared: []
    });
    expect(formatDeployPrice(price)).toContain('  Change from the deployed version v7: no change fixed');
  });

  test('a changed size shows the difference and the resources behind it', async () => {
    const { readDeployedConfig } = bucket({ v7: config({ cpu: 0.25 }) });
    const price = await deploy({
      newConfig: config({ cpu: 1, database: true }),
      deployedVersion: 'v7',
      readDeployedConfig
    });
    const database =
      (rate('RDS-instance-db.t4g.micro-postgres') + 0.005) * HOURS + 20 * rate('RDS-gp3-storage-postgres');
    expect(price.comparison?.change.fixedDeltaUsd).toBeCloseTo(task(1) - task(0.25) + database, 1);
    expect(price.comparison?.change.changedResources.map(({ resourceName }) => resourceName).toSorted()).toEqual([
      'api',
      'db'
    ]);
    const lines = formatDeployPrice(price);
    expect(lines).toContainEqual(expect.stringMatching(/^ {2}Change from the deployed version v7: \+\$\d+\/mo fixed$/));
    expect(lines).toContainEqual(expect.stringMatching(/^ {4}db \$0\.00\/mo → \$\d+\/mo, at the configured maximum/));
    // No maximum on either side: the line does not repeat the amounts as a maximum.
    expect(lines).toContainEqual(expect.stringMatching(/^ {4}api \$\d+(\.\d+)?\/mo → \$\d+(\.\d+)?\/mo$/));
  });

  test('a function with eight times the memory says each second costs 8× more (re-check P1-10)', async () => {
    const resizeImage = (memory: number) =>
      ({
        resources: {
          resizeImage: { type: 'function', properties: { packaging: { type: 'stacktape-lambda-buildpack' }, memory } }
        }
      }) as unknown as StacktapeConfig;
    const price = await deploy({
      newConfig: resizeImage(1024),
      deployedVersion: 'v7',
      readDeployedConfig: bucket({ v7: resizeImage(128) }).readDeployedConfig
    });
    expect(price.comparison?.change.fixedDeltaUsd).toBe(0);
    expect(price.comparison?.change.usageChanged).toContainEqual(
      expect.objectContaining({ resourceName: 'resizeImage', description: 'Lambda compute', factor: 8 })
    );
    const lines = formatDeployPrice(price);
    expect(lines).toContain('  Change from the deployed version v7: no change fixed');
    expect(lines).toContain('    resizeImage: each second of run time costs 8× more (1,024 MB instead of 128 MB)');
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
    const price = await deploy({ deployedVersion: 'v3', readDeployedConfig: bucket({}).readDeployedConfig });
    expect(price.estimate).toBeDefined();
    expect(price.comparison).toBeUndefined();
    expect(formatDeployPrice(price)).toContain(
      '  No comparison with the deployed version: The configuration of the deployed version v3 is not in the deployment bucket.'
    );
  });

  test('a stack a failed deploy left half updated is not compared, and its config is not read (review P1-8)', async () => {
    const { reads, readDeployedConfig } = bucket({ v7: config() });
    const price = await deploy({
      deployedVersion: 'v7',
      skipComparisonReason: 'The last deploy failed and left the stack in UPDATE_FAILED.',
      readDeployedConfig
    });
    expect(reads).toEqual([]);
    expect(price.estimate).toBeDefined();
    expect(price.noComparisonReason).toBe('The last deploy failed and left the stack in UPDATE_FAILED.');
  });

  test('the deployed side uses the deployed network: leaving a shared stage shows no NAT saving (review P1-8)', async () => {
    const privateWorker = config();
    (
      privateWorker.resources.api as unknown as { properties: Record<string, unknown> }
    ).properties.usePrivateSubnetsWithNAT = true;
    const lambdaOnly = {
      resources: { api: { type: 'function', properties: { packaging: { type: 'stacktape-lambda-buildpack' } } } }
    } as unknown as StacktapeConfig;
    const price = await deploy({
      newConfig: lambdaOnly,
      sharedNetwork: false,
      deployedSharedNetwork: true,
      deployedVersion: 'v7',
      readDeployedConfig: bucket({ v7: privateWorker }).readDeployedConfig
    });
    expect(price.comparison?.deployed.fixed.resources.map(({ resourceName }) => resourceName)).toEqual(['api']);
    expect(price.comparison?.change.changedResources.map(({ resourceName }) => resourceName)).toEqual(['api']);
  });

  test('Console global alarms are priced on both sides of the comparison (review P1-5)', async () => {
    const functionConfig = {
      resources: {
        handler: { type: 'function', properties: { packaging: { type: 'stacktape-lambda-buildpack' } } },
        quiet: {
          type: 'function',
          properties: { packaging: { type: 'stacktape-lambda-buildpack' }, disabledGlobalAlarms: ['errors'] }
        },
        db: { type: 'dynamo-db-table', properties: {} }
      }
    } as unknown as StacktapeConfig;
    const globalAlarms = [{ name: 'errors', trigger: { type: 'lambda-error-rate' } }];
    const withAlarms = withGlobalAlarms(functionConfig, globalAlarms);
    expect(withAlarms.resources.handler).toMatchObject({ properties: { alarms: globalAlarms } });
    expect((withAlarms.resources.quiet as { properties: object }).properties).not.toHaveProperty('alarms');
    expect((withAlarms.resources.db as { properties: object }).properties).not.toHaveProperty('alarms');
    const price = await deploy({
      newConfig: functionConfig,
      globalAlarms,
      deployedVersion: 'v2',
      readDeployedConfig: bucket({ v2: functionConfig }).readDeployedConfig
    });
    // A Lambda error-rate alarm watches two metrics.
    expect(price.estimate?.fixed.resources).toContainEqual({ resourceName: 'handler', monthlyUsd: 0.2 });
    expect(price.comparison?.change.fixedDeltaUsd).toBe(0);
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

  test('a stack with a database whose password comes from $Secret() is compared', async () => {
    const environment = [{ name: 'DATABASE_URL', value: "$ResourceParam('db', 'connectionString')" }];
    const deployed = config({ database: true, environment });
    const price = await deploy({
      newConfig: config({ cpu: 1, database: true, environment }),
      deployedVersion: 'v9',
      readDeployedConfig: bucket({ v9: deployed }).readDeployedConfig
    });
    expect(price.noComparisonReason).toBeUndefined();
    expect(price.comparison?.change.fixedDeltaUsd).toBeCloseTo(task(1) - task(0.25), 1);
    expect(price.comparison?.change.changedResources.map(({ resourceName }) => resourceName)).toEqual(['api']);
  });

  test('alarms and overrides from directives count as priced directives (review P1-9)', async () => {
    const alarms = config();
    (alarms.resources.api as unknown as { properties: Record<string, unknown> }).properties.alarms =
      "$CustomDirective('alarms')";
    const overrides = config();
    (overrides.resources.api as unknown as Record<string, unknown>).overrides = {
      ecsTaskDefinition: { Cpu: "$CliArgs('cpu')" }
    };
    expect(findPricedDirectives(alarms)).toEqual(['api']);
    expect(findPricedDirectives(overrides)).toEqual(['api']);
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
});

describe('a damaged deployed configuration never fails the deploy (review P0-1)', () => {
  const baseline = async () =>
    (await deploy({ deployedVersion: undefined, readDeployedConfig: bucket({}).readDeployedConfig })).estimate;

  for (const [stored, reason] of [
    ['resources: [unclosed', 'it is not valid YAML'],
    ['just a string', 'it is not a configuration'],
    ['resources: some-text', 'its `resources` is not a map'],
    // The reviewer's reproduction: a resource entry that is null.
    [stringify({ resources: { old: null } }), 'its resource old has no type'],
    [stringify({ resources: { old: { properties: {} } } }), 'its resource old has no type'],
    [stringify({ resources: {}, stackConfig: 'x' }), 'its `stackConfig` is not a map']
  ] as const) {
    test(`${reason}: the new estimate is unchanged and one reason is given`, async () => {
      const price = await deploy({ deployedVersion: 'v7', readDeployedConfig: async () => stored });
      expect(price.estimate).toEqual(await baseline());
      expect(price.comparison).toBeUndefined();
      expect(price.noComparisonReason).toBe(`The stored configuration of v7 cannot be priced: ${reason}.`);
      expect(price.problem).toBeUndefined();
    });
  }

  test('a read that throws, synchronously or not, leaves the new estimate unchanged', async () => {
    for (const readDeployedConfig of [
      async () => {
        throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
      },
      (() => {
        throw new Error('no credentials');
      }) as () => Promise<string>
    ]) {
      const price = await deploy({ deployedVersion: 'v7', readDeployedConfig });
      expect(price.estimate).toEqual(await baseline());
      expect(price.noComparisonReason).toMatch(
        /^The deployed configuration could not be read: (Access Denied|no credentials)\.$/
      );
    }
  });

  test('no usable prices: one line, and nothing else', async () => {
    const noPrices = await deploy({
      deployedVersion: 'v7',
      readDeployedConfig: bucket({}).readDeployedConfig,
      loadPrices: async () => {
        throw new Error('No usable prices: the download failed (timeout) and the bundled copy is unreadable.');
      }
    });
    expect(noPrices).toEqual({
      schemaVersion: 1,
      problem: 'No usable prices: the download failed (timeout) and the bundled copy is unreadable'
    });
    expect(formatDeployPrice(noPrices)).toEqual([
      'Could not estimate the price: No usable prices: the download failed (timeout) and the bundled copy is unreadable.'
    ]);
  });
});

describe('the terminal output (review P1-6)', () => {
  test('every meter and every name is shown; x86 and arm64 compute are separate lines; the NAT note is a note', async () => {
    const lambda = (architecture?: string) => ({
      type: 'function',
      properties: { packaging: { type: 'stacktape-lambda-buildpack' }, ...(architecture ? { architecture } : {}) }
    });
    const price = await deploy({
      newConfig: {
        resources: {
          a: lambda(),
          b: lambda('arm64'),
          c: lambda(),
          table: { type: 'dynamo-db-table', properties: {} },
          worker: {
            type: 'worker-service',
            properties: { packaging, resources: { cpu: 0.25, memory: 512 }, usePrivateSubnetsWithNAT: true }
          },
          construct: { type: 'aws-cdk-construct', properties: { moduleName: 'm', constructName: 'c' } }
        }
      } as unknown as StacktapeConfig,
      sharedNetwork: true,
      deployedVersion: undefined,
      readDeployedConfig: bucket({}).readDeployedConfig
    });
    const lines = formatDeployPrice(price);
    const text = lines.join('\n');
    expect(text).not.toContain('more');
    expect(lines).toContainEqual('    Lambda compute: $0.0000167 per GB-second (a, c)');
    expect(lines).toContainEqual('    Lambda compute (arm64): $0.0000133 per GB-second (b)');
    expect(lines).toContainEqual(expect.stringMatching(/^ {4}DynamoDB .*read.*\(table\)$/));
    expect(lines).toContainEqual(expect.stringMatching(/^ {4}DynamoDB .*write.*\(table\)$/));
    expect(lines).toContainEqual('    construct: Stacktape cannot see which resources the construct creates');
    const notes = lines.indexOf('  Notes:');
    expect(notes).toBeGreaterThan(lines.indexOf('  Billed per use:'));
    expect(lines[notes + 1]).toStartWith('    NAT: This stage uses the shared NAT instance');
    expect(lines.slice(lines.indexOf('  Billed per use:'), notes).join('\n')).not.toContain('NAT');
  });

  test('unit prices are written out in plain numbers, per 1M for tiny counted rates', () => {
    expect(formatUnitPrice({ pricePerUnit: 0.0000002, unit: 'Requests' })).toBe('$0.20 per 1M requests');
    expect(formatUnitPrice({ pricePerUnit: 0.000000034, unit: 'GB-Seconds' })).toBe('$0.000000034 per GB-second');
    expect(formatUnitPrice({ pricePerUnit: 0.0000166667, unit: 'Lambda-GB-Second' })).toBe('$0.0000167 per GB-second');
    expect(formatUnitPrice({ pricePerUnit: 0.4, unit: 'GB-Mo' })).toBe('$0.40 per GB-month');
    expect(formatUnitPrice({ pricePerUnit: 0.000001, unit: '64K-Chunks' })).toBe('$1.00 per 1M events (64 KB)');
    expect(formatUnitPrice({ pricePerUnit: 0.0000000025, unit: 'ElastiCacheProcessingUnit' })).toBe(
      '$0.0025 per 1M processing units'
    );
  });
});
