import {
  calculateFlatMonthlyCost as calculateFlatMonthlyCostInternal,
  getRegionalPrice as getRegionalPriceInternal
} from './internal/estimate';
import { productsInfo } from './internal/products';

export type AwsServiceCsvOfferCode =
  | 'AmazonECS'
  | 'AmazonElastiCache'
  | 'AmazonEC2'
  | 'AmazonRDS'
  | 'AmazonES'
  | 'AmazonS3'
  | 'AmazonDynamoDB'
  | 'AmazonApiGateway'
  | 'AWSLambda'
  | 'AmazonCloudWatch'
  | 'awswaf'
  | 'AWSEvents'
  | 'AmazonCloudFront'
  | 'AmazonEFS';

export type RegionalPricingInfo = {
  unit: string;
  pricePerUnit: string;
  currency: string;
  ADDITIONAL_METADATA?: {
    vCpu?: string;
    memory?: string;
    burstable?: boolean;
    cpuArchitecture?: 'ARM' | 'x86';
  };
};

export type PricingInfo = Record<string, Record<string, RegionalPricingInfo>>;

/** The product-name builders, so a caller asks a price source for the same names the estimator uses. */
export const pricingProducts = productsInfo;

/** Loaded on first use, so importing the catalog never loads the price-file downloader (the CLI only estimates). */
export const downloadSimplePricingInfo = async (options: {
  downloadDirectory: string;
  awsServiceOfferCode: AwsServiceCsvOfferCode;
}): Promise<PricingInfo> => (await import('./internal/pricing')).downloadSimplePricingInfo(options);

export const calculateFlatMonthlyCost = (regionalPricing: RegionalPricingInfo): number =>
  calculateFlatMonthlyCostInternal(regionalPricing);

/**
 * A product's USD price in `region`, or its all-regions price. Undefined when the product has no usable price there
 * (missing, another currency, not a number).
 */
export const getRegionalPrice = (
  prices: PricingInfo,
  productName: string,
  region: string
): { pricePerUnit: number; unit: string } | undefined => getRegionalPriceInternal(prices, productName, region);
