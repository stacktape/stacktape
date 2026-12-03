import type { StacktapeConfig } from '@stacktape/config';
import { comparePriceSummaries, type PriceComparison, type PriceSummary } from '@stacktape/pricing/summary';
import { alarmTypeAppliesToResourceType } from '@domain-services/config-manager/utils/alarms';
import { findPricedDirectives, storedConfigOf } from '@stacktape/cost/stage-scan';
import { parseYamlQuietly } from '@utils/yaml';
import { estimateConfigPrice, type SleepSuggestion } from './estimate';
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
  /**
   * What each database the new configuration's `sleep` stops costs a month while it runs (its instance, not its
   * storage). The deploy's sleep line names it next to `sleep.keepAwake`. Absent when there are none.
   */
  sleepingDatabases?: { resourceName: string; monthlyUsd: number }[];
  /**
   * Only for a deploy of a non-production stage without `sleep`: what it would cost asleep outside
   * `SUGGESTED_AWAKE_HOURS`, when that saves enough to mention. The deploy prints it as a tip under the estimate.
   */
  sleepSuggestion?: SleepSuggestion & { stage: string };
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
  return storedConfigOf(parsed);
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
  suggestSleepFor,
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
  /** The stage to suggest sleep to, when it may sleep and has no `sleep` (`sleepSuggestion`). */
  suggestSleepFor?: string;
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
      const priced = await estimateConfigPrice({
        config: withGlobalAlarms(newConfig, globalAlarms),
        region,
        prices,
        sharedNetwork,
        suggestSleep: suggestSleepFor !== undefined
      });
      result.estimate = priced.summary;
      if (priced.sleepingDatabases?.length) result.sleepingDatabases = priced.sleepingDatabases;
      if (priced.sleepSuggestion && suggestSleepFor !== undefined) {
        result.sleepSuggestion = { ...priced.sleepSuggestion, stage: suggestSleepFor };
      }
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
