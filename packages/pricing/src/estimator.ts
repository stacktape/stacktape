import type { StacktapeConfig } from '@stacktape/config';
import { estimateStackPrice } from './internal/estimate';
import { createDynamoDbPriceSource, type PriceSource } from './source';

export type ProductCostInformation = {
  name: string;
  description: string;
  priceModel: string;
  unsupportedProduct?: boolean;
  pricePerUnit?: number;
  unit?: string;
  adjustedPrice?: number;
  pricePerMonth?: number | false;
  pricePerMonthUpper?: number | false;
  /** Units the resource uses at its smallest configured size. */
  multiplier?: number;
  upperThresholdMultiplier?: number;
  /** Set for a charge another company than AWS bills, such as MongoDB Atlas. */
  vendor?: string;
  /**
   * For a usage price whose quantity comes from the configuration: what one use is and what the quantity is, such as
   * `each second of run time` and `1,024 MB`. A comparison names a change of it.
   */
  usageBasis?: { per: string; amount: string };
  /**
   * The charge ends while the resource's compute is stopped: Fargate tasks and their addresses, a stopped database
   * instance, instances of an Auto Scaling group at zero. Storage and addresses that stay allocated keep billing.
   */
  stopsWithCompute?: boolean;
  ADDITIONAL_METADATA?: {
    vCpu?: string;
    memory?: string;
    burstable?: boolean;
    cpuArchitecture?: 'ARM' | 'x86';
  };
};

export type ResourcePricingInformation = {
  priceInfo: {
    /** Subtotal of the fixed monthly prices available in USD. */
    totalMonthlyFlat: number;
    /** A requested product has no usable regional price, including usage rates. */
    incomplete: boolean;
    costBreakdown: ProductCostInformation[];
  };
  relatedAwsPricingDocs?: Record<string, string>;
  underTheHoodLink?: string;
  customComment?: string;
  /** Charges the resource also causes that the estimate does not price. `fixed`: they bill whatever the traffic. */
  notPriced?: { description: string; fixed: boolean }[];
  /** Charges another company bills, without a rate (Stacktape cannot check their price lists). */
  thirdParty?: { vendor: string; description: string }[];
  /** Context that is not a charge, such as where a shared NAT is paid. */
  notes?: string[];
};

export type StackPricingEstimate = {
  /** Subtotal; display as a monthly estimate only when incomplete is false. */
  flatMonthlyCost: number;
  incomplete: boolean;
  /** Resources unsupported by the estimator or whose lookup failed. */
  unpricedResources: string[];
  /** Why each of `unpricedResources` has no price, in plain words. */
  unpricedReasons?: Record<string, string>;
  resourcesBreakdown: Record<string, ResourcePricingInformation>;
};

/**
 * Prices an authored configuration. Pass `priceSource` (a snapshot in the CLI), or `dynamoDbTableName` for the
 * Console's price table. `sharedNetwork` says the stage uses the shared non-production network and its NAT.
 */
export const getCumulatedPriceInfoForStack = ({
  stackConfig,
  region = 'us-east-1',
  sharedNetwork,
  ioOptimizedDatabases,
  ...source
}: {
  stackConfig: StacktapeConfig;
  region?: string;
  sharedNetwork?: boolean;
  /** Aurora databases whose deployed cluster is I/O-Optimized, which the config cannot say. */
  ioOptimizedDatabases?: readonly string[];
} & ({ dynamoDbTableName: string } | { priceSource: PriceSource })): Promise<StackPricingEstimate> =>
  estimateStackPrice({
    stackConfig,
    priceSource:
      'priceSource' in source
        ? source.priceSource
        : createDynamoDbPriceSource({ dynamoDbTableName: source.dynamoDbTableName }),
    context: { region, sharedNetwork, ioOptimizedDatabases }
  });
