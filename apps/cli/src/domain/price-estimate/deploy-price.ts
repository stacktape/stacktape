import type { StacktapeConfig } from '@stacktape/config';
import { comparePriceSummaries, type PriceComparison, type PriceSummary } from '@stacktape/pricing/summary';
import { alarmTypeAppliesToResourceType } from '@domain-services/config-manager/utils/alarms';
import { getIsDirective } from '@utils/directives';
import { parseYamlQuietly } from '@utils/yaml';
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
  'cors',
  'routeRewrites',
  'healthCheck',
  'tags',
  'layers',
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
 * stored as authored, so such a value cannot be resolved again offline and would price as something else. Alarms
 * and overrides count: alarm metrics are priced, and an override can change a size.
 */
export const findPricedDirectives = (config: StacktapeConfig): string[] => [
  ...Object.entries(config.resources ?? {})
    .filter(([, resource]) => containsPricedDirective(resource))
    .map(([resourceName]) => resourceName),
  ...(['nat', 'vpc'] as const)
    .filter((key) => containsPricedDirective(config.stackConfig?.[key]))
    .map((key) => `stackConfig.${key}`)
];

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The stored YAML as a configuration, or why it cannot be priced. Parsed quietly: the stored config can hold
 * environment values, and the parser's warnings quote its lines.
 */
export const readStoredConfig = (yaml: string): StacktapeConfig | string => {
  let parsed: unknown;
  try {
    parsed = parseYamlQuietly(yaml);
  } catch {
    return 'it is not valid YAML';
  }
  if (!isPlainObject(parsed)) return 'it is not a configuration';
  if (parsed.resources !== undefined && !isPlainObject(parsed.resources)) return 'its `resources` is not a map';
  const damaged = Object.entries(parsed.resources ?? {}).find(
    ([, resource]) => !isPlainObject(resource) || typeof resource.type !== 'string'
  );
  if (damaged) return `its resource ${damaged[0]} has no type`;
  if (parsed.stackConfig !== undefined && !isPlainObject(parsed.stackConfig)) return 'its `stackConfig` is not a map';
  return { ...parsed, resources: parsed.resources ?? {} } as StacktapeConfig;
};

/** A Console global alarm: it applies to every resource of a matching type that does not disable it by name. */
export type GlobalAlarm = { name: string; trigger: { type: string } };

/**
 * The configuration with the Console's global alarms added to each resource they apply to, as a deploy creates them,
 * so their metrics are priced. Both sides of a comparison get today's global alarms: the difference is the config's.
 */
export const withGlobalAlarms = (config: StacktapeConfig, globalAlarms: GlobalAlarm[]): StacktapeConfig => {
  if (!globalAlarms.length) return config;
  return {
    ...config,
    resources: Object.fromEntries(
      Object.entries(config.resources ?? {}).map(([resourceName, definition]) => {
        const resource = definition as unknown as { type: string; properties?: Record<string, unknown> };
        const properties = resource.properties ?? {};
        const disabled = Array.isArray(properties.disabledGlobalAlarms) ? properties.disabledGlobalAlarms : [];
        const applied = globalAlarms.filter(
          ({ name, trigger }) => !disabled.includes(name) && alarmTypeAppliesToResourceType(trigger.type, resource.type)
        );
        if (!applied.length || (properties.alarms !== undefined && !Array.isArray(properties.alarms))) {
          return [resourceName, definition];
        }
        const alarms = [...applied, ...((properties.alarms as unknown[] | undefined) ?? [])];
        return [resourceName, { ...resource, properties: { ...properties, alarms } }];
      })
    ) as StacktapeConfig['resources']
  };
};

const describeError = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().replace(/\.$/, '');

type DeployedRead = { yaml?: string } | { error: unknown };

/**
 * Prices the new configuration and, when there is one, the deployed version, with the same prices and locally.
 * Never throws: a deploy must not fail because a price could not be computed. Whatever goes wrong with the deployed
 * version only removes the comparison and says why.
 *
 * `newConfig` is the resolved configuration of this deploy. The deployed version is the authored configuration the
 * CLI stored with that release (`stp-template/<version>.yml` in the deployment bucket). The deployed configuration is
 * read while the prices load.
 */
export const computeDeployPrice = async ({
  newConfig,
  region,
  sharedNetwork,
  deployedSharedNetwork = sharedNetwork,
  deployedVersion,
  skipComparisonReason,
  globalAlarms = [],
  readDeployedConfig,
  loadPrices = loadPriceSnapshot
}: {
  newConfig: StacktapeConfig;
  region: string;
  /** The new configuration runs in the shared non-production network, which pays for the NAT. */
  sharedNetwork?: boolean;
  /** The deployed template runs in the shared network (from the template, not from the new configuration). */
  deployedSharedNetwork?: boolean;
  /** The release that runs now; undefined for a first deploy. */
  deployedVersion?: string;
  /** Set when the deployed resources are not what the deployed configuration says, such as after a failed deploy. */
  skipComparisonReason?: string;
  /** The Console's global alarms for this stage, priced on both sides. */
  globalAlarms?: GlobalAlarm[];
  /** The YAML stored with `deployedVersion`, or undefined when the artifact does not exist. */
  readDeployedConfig: (version: string) => Promise<string | undefined>;
  loadPrices?: () => Promise<LoadedPriceSnapshot>;
}): Promise<DeployPriceV1> => {
  const result: DeployPriceV1 = { schemaVersion: DEPLOY_PRICE_SCHEMA_VERSION };
  const deployedRead: Promise<DeployedRead> | undefined =
    deployedVersion && !skipComparisonReason
      ? Promise.resolve()
          .then(() => readDeployedConfig(deployedVersion))
          .then(
            (yaml) => ({ yaml }),
            (error: unknown) => ({ error })
          )
      : undefined;
  try {
    const prices = await loadPrices();
    result.prices = {
      asOf: prices.snapshot.createdAt,
      ageDays: prices.ageDays,
      source: prices.origin,
      ...(prices.downloadProblem ? { downloadProblem: prices.downloadProblem } : {})
    };
    try {
      result.estimate = (
        await estimateConfigPrice({ config: withGlobalAlarms(newConfig, globalAlarms), region, prices, sharedNetwork })
      ).summary;
    } catch (error) {
      return {
        schemaVersion: result.schemaVersion,
        problem: `the configuration could not be priced: ${describeError(error)}`
      };
    }
    if (!deployedVersion) return { ...result, noComparisonReason: 'This is the first deploy of the stage.' };
    if (skipComparisonReason || !deployedRead) {
      return { ...result, noComparisonReason: skipComparisonReason ?? 'The deployed version is unknown.' };
    }
    try {
      const read = await deployedRead;
      if ('error' in read) {
        return {
          ...result,
          noComparisonReason: `The deployed configuration could not be read: ${describeError(read.error)}.`
        };
      }
      if (read.yaml === undefined) {
        return {
          ...result,
          noComparisonReason: `The configuration of the deployed version ${deployedVersion} is not in the deployment bucket.`
        };
      }
      const deployedConfig = readStoredConfig(read.yaml);
      if (typeof deployedConfig === 'string') {
        return {
          ...result,
          noComparisonReason: `The stored configuration of ${deployedVersion} cannot be priced: ${deployedConfig}.`
        };
      }
      const directives = findPricedDirectives(deployedConfig);
      if (directives.length) {
        return {
          ...result,
          noComparisonReason: `The deployed configuration sets ${directives.join(', ')} with directives that cannot be resolved again.`
        };
      }
      const deployed = (
        await estimateConfigPrice({
          config: withGlobalAlarms(deployedConfig, globalAlarms),
          region,
          prices,
          sharedNetwork: deployedSharedNetwork
        })
      ).summary;
      result.comparison = {
        deployedVersion,
        deployed,
        change: comparePriceSummaries({ before: deployed, after: result.estimate })
      };
      return result;
    } catch (error) {
      return {
        ...result,
        noComparisonReason: `The deployed configuration could not be priced: ${describeError(error)}.`
      };
    }
  } catch (error) {
    return { schemaVersion: result.schemaVersion, problem: describeError(error) };
  }
};
