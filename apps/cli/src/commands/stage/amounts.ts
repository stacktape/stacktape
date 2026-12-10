import { getStpTemplateS3Key } from '@domain-services/deployment-artifact-manager/artifact-names';
import { readStoredConfig } from '@domain-services/price-estimate/deploy-price';
import { estimateConfigPrice } from '@domain-services/price-estimate/estimate';
import { loadPriceSnapshot } from '@domain-services/price-estimate/snapshot';
import type { PowerTarget, StillBilling } from '@helper-lambdas/stagePower/contract';
import { PAUSING_DATABASE_REASON, stoppedMonthlyUsdOf } from '@stacktape/cost/sleep-plan';
import { EVERYTHING_ELSE, STOPPED_DATABASE_REASON, STOPPED_NAT_REASON } from '@helper-lambdas/stagePower/transition';
import type { StacktapeConfig } from '@stacktape/config';
import { findPricedDirectives } from '@stacktape/cost/stage-scan';
import type { ResourcePricingInformation, StackPricingEstimate } from '@stacktape/pricing/estimator';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { withTimeout } from '@utils/misc';

/**
 * Monthly amounts for the list of what keeps billing while a stage sleeps.
 *
 * They come from the local price estimate of the deployed configuration: AWS list prices, fixed charges only. The
 * estimate lists each resource's charges as products. An amount covers the charge its entry names and nothing else:
 *
 * - a resource that keeps running: its whole fixed price;
 * - a stopped or paused database: its storage, where storage has a fixed price (Aurora storage is billed by use);
 * - a stopped NAT instance: its public IP address;
 * - a load balancer inside a service: its hourly price.
 *
 * A public IP address of a load balancer or of a stopped database is in no amount: the estimate does not say whose
 * address it is. An amount that cannot be computed is left out. The list then shows the entry without an amount,
 * never with zero.
 */

/** The key of the stack's NAT in the estimate (`packages/pricing`). It is not a resource name. */
const NAT_KEY = 'vpc nat';
const isNatEntry = (resourceName: string) => /^NAT (?:gateway|instance)/.test(resourceName);

/** Names of the estimate's products (`packages/pricing/src/internal/products.ts`). */
const DATABASE_STORAGE = /^RDS-.*-storage-/;
const PUBLIC_ADDRESS = /^EC2-public-ip$/;
/** The hourly price of a load balancer. Its price per unit of traffic is a charge by use. */
const LOAD_BALANCER_HOURS = /^EC2-load-balancer-(?!lcu-)/;

const flat = (resource: ResourcePricingInformation, keep: (productName: string) => boolean = () => true) =>
  resource.priceInfo.costBreakdown.reduce(
    (sum, { name, pricePerMonth }) => sum + (typeof pricePerMonth === 'number' && keep(name) ? pricePerMonth : 0),
    0
  );

export type PricedStage = {
  estimate: StackPricingEstimate;
  /** When the prices were read from AWS (ISO). */
  pricesAsOf: string;
  /**
   * Resources (and `stackConfig.nat`, `stackConfig.vpc`) whose size comes from a directive. The deployed configuration
   * is stored as authored, so their price would be the price of something else.
   */
  unreliable: string[];
};

/** By the entry's `resourceName`. An entry without a known amount is not in the map. */
export const stillBillingAmounts = ({
  estimate,
  unreliable,
  entries
}: Pick<PricedStage, 'estimate' | 'unreliable'> & { entries: StillBilling[] }): Map<string, number> => {
  const amounts = new Map<string, number>();
  const ownerOf = (resourceName: string) => resourceName.split('.')[0]!;
  const isNested = (resourceName: string) => resourceName.includes('.');
  const sameOwner = (resourceName: string) =>
    entries.filter((entry) => isNested(entry.resourceName) && ownerOf(entry.resourceName) === ownerOf(resourceName));
  const natEntries = entries.filter(({ resourceName }) => isNatEntry(resourceName)).length;
  const natUnreliable = unreliable.some((name) => name.startsWith('stackConfig.'));
  for (const { resourceName, reason } of entries) {
    if (resourceName === EVERYTHING_ELSE.resourceName) continue;
    if (isNatEntry(resourceName) ? natUnreliable : unreliable.includes(ownerOf(resourceName))) continue;
    const resource = estimate.resourcesBreakdown[isNatEntry(resourceName) ? NAT_KEY : ownerOf(resourceName)];
    // A product without a price makes the sum too low: better no amount than a wrong one.
    if (!resource || resource.priceInfo.incomplete) continue;
    let amount: number;
    if (isNatEntry(resourceName)) {
      // One entry for each NAT instance that was stopped, and one price for all of them.
      amount = flat(resource, (name) => reason !== STOPPED_NAT_REASON || PUBLIC_ADDRESS.test(name)) / natEntries;
    } else if (isNested(resourceName)) {
      // Something Stacktape creates inside a resource, such as `api.loadBalancer`. Only load balancers are listed so.
      amount = flat(resource, (name) => LOAD_BALANCER_HOURS.test(name)) / sameOwner(resourceName).length;
    } else if (reason === STOPPED_DATABASE_REASON || reason === PAUSING_DATABASE_REASON) {
      amount = flat(resource, (name) => DATABASE_STORAGE.test(name));
    } else {
      // The resource keeps running. A load balancer inside it has an entry of its own.
      const ownLoadBalancerEntry = sameOwner(resourceName).length > 0;
      amount = flat(resource, (name) => !ownLoadBalancerEntry || !LOAD_BALANCER_HOURS.test(name));
    }
    const rounded = Math.round(amount * 100) / 100;
    if (rounded > 0) amounts.set(resourceName, rounded);
  }
  return amounts;
};

/**
 * What the deployed sleep's targets bill a month while they run, at list prices: the charges that end while they are
 * stopped (`@stacktape/cost`'s `stoppedMonthlyUsdOf`). Undefined when a target's price is incomplete or comes from a
 * directive, or when the targets bill nothing the estimate prices.
 */
export const stoppedMonthlyAmount = ({
  estimate,
  unreliable,
  targets
}: Pick<PricedStage, 'estimate' | 'unreliable'> & { targets: PowerTarget[] }): number | undefined => {
  const keys = targets.map((target) =>
    target.kind === 'group' && target.use === 'nat' ? NAT_KEY : target.resourceName
  );
  const natUnreliable = unreliable.some((name) => name.startsWith('stackConfig.'));
  if (keys.some((key) => (key === NAT_KEY ? natUnreliable : unreliable.includes(key)))) return undefined;
  if (keys.some((key) => estimate.resourcesBreakdown[key]?.priceInfo.incomplete)) return undefined;
  const amount = stoppedMonthlyUsdOf({ estimate, stopping: keys });
  return amount > 0 ? amount : undefined;
};

/** The entries with the amounts that are known. */
export const withAmounts = (entries: StillBilling[], priced: PricedStage | undefined): StillBilling[] => {
  if (!priced) return entries;
  const amounts = stillBillingAmounts({ ...priced, entries });
  return entries.map((entry) => ({ ...entry, monthlyUsd: amounts.get(entry.resourceName) ?? entry.monthlyUsd }));
};

/**
 * Which resources of a stored configuration cannot be priced again: the ones the deploy's price output names
 * (`findPricedDirectives`), judged without `credentials`. A password from `$Secret()` is a directive, but it changes
 * no price, and nearly every database has one.
 */
export const unreliableResources = (config: StacktapeConfig): string[] =>
  findPricedDirectives({
    ...config,
    resources: Object.fromEntries(
      Object.entries(config.resources ?? {}).map(([name, resource]) => {
        const properties: object | undefined = resource.properties;
        if (!properties || !('credentials' in properties)) return [name, resource];
        const { credentials: _credentials, ...priced } = properties;
        return [name, { ...resource, properties: priced }];
      })
    )
  } as StacktapeConfig);

/** `stage status` waits at most this long for the amounts, then shows the list without them. */
const AMOUNTS_WAIT_MS = 5000;

/**
 * Prices the configuration the stage was last deployed with. Reads that configuration from the deployment bucket and
 * the prices from the local copy or the public price file. Never throws: a status that cannot show amounts is still a
 * status.
 */
export const estimateDeployedStage = ({
  bucketName,
  deployedVersion,
  region,
  sharedNetwork
}: {
  bucketName: string;
  deployedVersion: string | null;
  region: string;
  sharedNetwork: boolean;
}): Promise<PricedStage | undefined> => {
  if (!deployedVersion) return Promise.resolve(undefined);
  const stopReading = new AbortController();
  const work = (async () => {
    const stored = await awsSdkManager.s3.getObjectIfExists({
      bucketName,
      s3Key: getStpTemplateS3Key(deployedVersion),
      abortSignal: stopReading.signal
    });
    const config = stored?.body ? readStoredConfig(stored.body) : undefined;
    // A string says why the stored configuration cannot be priced.
    if (!config || typeof config === 'string') return undefined;
    const prices = await loadPriceSnapshot();
    const { estimate } = await estimateConfigPrice({ config, region, prices, sharedNetwork });
    return { estimate, pricesAsOf: prices.snapshot.createdAt, unreliable: unreliableResources(config) };
  })();
  return withTimeout(work, AMOUNTS_WAIT_MS, 'the amounts took too long', () => stopReading.abort()).catch(
    () => undefined
  );
};
