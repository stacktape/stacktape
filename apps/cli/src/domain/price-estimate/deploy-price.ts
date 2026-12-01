import type { StacktapeConfig } from '@stacktape/config';
import { comparePriceSummaries, type PriceComparison, type PriceSummary } from '@stacktape/pricing/summary';
import { getIsDirective } from '@utils/directives';
import { parseYaml } from '@utils/yaml';
import { estimateConfigPrice } from './estimate';
import { loadPriceSnapshot, type LoadedPriceSnapshot } from './snapshot';

export const DEPLOY_PRICE_SCHEMA_VERSION = 1;

/**
 * What a deploy, `diff` or an agent gets: the monthly estimate of the new configuration in four parts and, when the
 * deployed version can be priced the same way, what changes. Versioned because agents read it.
 */
export type DeployPriceV1 = {
  schemaVersion: typeof DEPLOY_PRICE_SCHEMA_VERSION;
  /** The new configuration. Absent only when no estimate could be made; `problem` says why. */
  estimate?: PriceSummary;
  prices?: {
    asOf: string;
    ageDays: number;
    source: LoadedPriceSnapshot['origin'];
    /** Why newer prices could not be downloaded, when the download was tried and failed. */
    downloadProblem?: string;
  };
  /** The deployed version priced with the same prices, and the difference. */
  comparison?: { deployedVersion: string; deployed: PriceSummary; change: PriceComparison };
  /** Why there is no comparison: a first deploy, a missing artifact, or a deployed config the CLI cannot read. */
  noComparisonReason?: string;
  problem?: string;
};

/** Keys whose values never change what the estimator charges; a directive under them does not affect the price. */
const KEYS_WITHOUT_PRICE_EFFECT = new Set([
  'environment',
  'connectTo',
  'iamRoleStatements',
  'events',
  'customDomains',
  'domainNames',
  'packaging',
  'alarms',
  'disabledGlobalAlarms',
  'logging',
  'cors',
  'routeRewrites',
  'healthCheck',
  'tags',
  'layers',
  'overrides',
  'notificationTargets',
  'secrets'
]);

const containsPricedDirective = (value: unknown): boolean => {
  if (getIsDirective(value)) return true;
  if (Array.isArray(value)) return value.some(containsPricedDirective);
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).some(
      ([key, child]) => !KEYS_WITHOUT_PRICE_EFFECT.has(key) && containsPricedDirective(child)
    );
  }
  return false;
};

/**
 * Resources (and `stackConfig.nat`/`vpc`) whose priced settings come from a directive. The deployed configuration is
 * stored as authored, so such a value cannot be resolved again offline and would price as something else.
 */
export const findPricedDirectives = (config: StacktapeConfig): string[] => [
  ...Object.entries(config.resources ?? {})
    .filter(([, resource]) => containsPricedDirective((resource as { properties?: unknown }).properties))
    .map(([resourceName]) => resourceName),
  ...(['nat', 'vpc'] as const)
    .filter((key) => containsPricedDirective(config.stackConfig?.[key]))
    .map((key) => `stackConfig.${key}`)
];

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Prices the new configuration and, when there is one, the deployed version, with the same prices and locally.
 * Never throws: a deploy must not fail because a price could not be computed.
 *
 * `newConfig` is the resolved configuration of this deploy. The deployed version is the authored configuration the
 * CLI stored with that release (`stp-template/<version>.yml` in the deployment bucket).
 */
export const computeDeployPrice = async ({
  newConfig,
  region,
  sharedNetwork,
  deployedVersion,
  readDeployedConfig,
  loadPrices = loadPriceSnapshot
}: {
  newConfig: StacktapeConfig;
  region: string;
  sharedNetwork?: boolean;
  /** The release that runs now; undefined for a first deploy. */
  deployedVersion?: string;
  /** The YAML stored with `deployedVersion`, or undefined when the artifact does not exist. */
  readDeployedConfig: (version: string) => Promise<string | undefined>;
  loadPrices?: () => Promise<LoadedPriceSnapshot>;
}): Promise<DeployPriceV1> => {
  const result: DeployPriceV1 = { schemaVersion: DEPLOY_PRICE_SCHEMA_VERSION };
  let prices: LoadedPriceSnapshot;
  try {
    prices = await loadPrices();
  } catch (error) {
    return { ...result, problem: describeError(error) };
  }
  result.prices = {
    asOf: prices.snapshot.createdAt,
    ageDays: prices.ageDays,
    source: prices.origin,
    ...(prices.downloadProblem ? { downloadProblem: prices.downloadProblem } : {})
  };
  try {
    result.estimate = (await estimateConfigPrice({ config: newConfig, region, prices, sharedNetwork })).summary;
  } catch (error) {
    return { ...result, problem: `The configuration could not be priced: ${describeError(error)}` };
  }

  if (!deployedVersion) return { ...result, noComparisonReason: 'This is the first deploy of the stage.' };
  let deployedYaml: string | undefined;
  try {
    deployedYaml = await readDeployedConfig(deployedVersion);
  } catch (error) {
    return { ...result, noComparisonReason: `The deployed configuration could not be read: ${describeError(error)}` };
  }
  if (deployedYaml === undefined) {
    return {
      ...result,
      noComparisonReason: `The configuration of the deployed version ${deployedVersion} is not in the deployment bucket.`
    };
  }
  let deployedConfig: StacktapeConfig;
  try {
    deployedConfig = parseYaml(deployedYaml) ?? {};
  } catch {
    return { ...result, noComparisonReason: `The stored configuration of ${deployedVersion} is not valid YAML.` };
  }
  const directives = findPricedDirectives(deployedConfig);
  if (directives.length) {
    return {
      ...result,
      noComparisonReason: `The deployed configuration sets ${directives.join(', ')} with directives that cannot be resolved again.`
    };
  }
  try {
    const deployed = (await estimateConfigPrice({ config: deployedConfig, region, prices, sharedNetwork })).summary;
    result.comparison = {
      deployedVersion,
      deployed,
      change: comparePriceSummaries({ before: deployed, after: result.estimate })
    };
  } catch (error) {
    return { ...result, noComparisonReason: `The deployed configuration could not be priced: ${describeError(error)}` };
  }
  return result;
};
