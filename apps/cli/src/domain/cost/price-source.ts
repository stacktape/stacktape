import { GetProductsCommand, type Filter, type PricingClient } from '@aws-sdk/client-pricing';
import type { PricingInfo, RegionalPricingInfo } from '@stacktape/pricing/catalog';

/**
 * Where `stacktape cost` gets unit prices. The shape matches the price source of `@stacktape/pricing` (DESIGN 3.2:
 * `getPrices(productNames): Promise<PricingInfo>`), so moving to its local price snapshot changes only
 * `createCostPriceSource`.
 */
export type CostPriceSource = {
  /** Plain words for the output, for example "the AWS Price List API". */
  origin: string;
  /** Prices for the named products in `region`. A product that cannot be priced is absent; the call never throws for one. */
  getPrices: (productNames: string[], region: string) => Promise<PricingInfo>;
  /** When AWS published the prices used, once `getPrices` ran; null when unknown. */
  pricesAsOf: () => string | null;
  /** Why some prices could not be read, in plain words, or null. */
  problem: () => string | null;
};

/** A fixed set of prices, for tests and offline runs. */
export const fixedPriceSource = (prices: PricingInfo, { asOf = null as string | null } = {}): CostPriceSource => ({
  origin: 'fixed prices',
  getPrices: async (productNames) =>
    Object.fromEntries(productNames.filter((name) => prices[name]).map((name) => [name, prices[name]!])),
  pricesAsOf: () => asOf,
  problem: () => null
});

type ProductQuery = {
  serviceCode: string;
  filters: Array<[field: string, value: string, type?: 'TERM_MATCH' | 'CONTAINS']>;
  /** Picks the one product row that is this product. */
  matches: (attributes: Record<string, string>) => boolean;
};

const RDS_ENGINES: Record<string, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  'aurora-postgresql': 'Aurora PostgreSQL',
  'aurora-mysql': 'Aurora MySQL'
};

const usageTypeEndsWith = (suffix: string) => (attributes: Record<string, string>) =>
  new RegExp(`(^|-)${suffix.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).test(attributes.usagetype ?? '');

/** How to find each catalog product in the AWS Price List API. Products the cost rules do not use are not listed. */
export const priceListQuery = (productName: string): ProductQuery | null => {
  const fargate = /^ECS-(cpu|memory)-(AMD64|ARM)-Linux$/.exec(productName);
  if (fargate) {
    const arm = fargate[2] === 'ARM' ? 'ARM-' : '';
    const usage = fargate[1] === 'cpu' ? `Fargate-${arm}vCPU-Hours:perCPU` : `Fargate-${arm}GB-Hours`;
    return {
      serviceCode: 'AmazonECS',
      filters: [['usagetype', 'Fargate-', 'CONTAINS']],
      matches: usageTypeEndsWith(usage)
    };
  }
  const instance = /^EC2-instance-(.+)-Linux$/.exec(productName);
  if (instance) {
    return {
      serviceCode: 'AmazonEC2',
      filters: [
        ['instanceType', instance[1]!],
        ['operatingSystem', 'Linux'],
        ['tenancy', 'Shared'],
        ['preInstalledSw', 'NA'],
        ['capacitystatus', 'Used']
      ],
      matches: (attributes) => (attributes.usagetype ?? '').includes('BoxUsage')
    };
  }
  const database = /^RDS-instance-(db\.[a-z0-9-]+\.[a-z0-9]+)-(.+)$/.exec(productName);
  if (database) {
    const engine = RDS_ENGINES[database[2]!];
    if (!engine) return null;
    return {
      serviceCode: 'AmazonRDS',
      filters: [
        ['instanceType', database[1]!],
        ['databaseEngine', engine],
        ['deploymentOption', 'Single-AZ']
      ],
      matches: (attributes) => /(^|-)InstanceUsage:/.test(attributes.usagetype ?? '')
    };
  }
  const storage = /^RDS-gp2-storage-(.+)$/.exec(productName);
  if (storage) {
    const engine = RDS_ENGINES[storage[1]!];
    if (!engine) return null;
    return {
      serviceCode: 'AmazonRDS',
      filters: [
        ['productFamily', 'Database Storage'],
        ['databaseEngine', engine],
        ['deploymentOption', 'Single-AZ'],
        ['volumeType', engine.startsWith('Aurora') ? 'General Purpose-Aurora' : 'General Purpose']
      ],
      matches: (attributes) => !(attributes.usagetype ?? '').includes('IO-Optimized')
    };
  }
  const serverless = /^RDS-serverless-V2-(.+)$/.exec(productName);
  if (serverless) {
    const engine = RDS_ENGINES[serverless[1]!];
    if (!engine) return null;
    return {
      serviceCode: 'AmazonRDS',
      filters: [
        ['productFamily', 'ServerlessV2'],
        ['databaseEngine', engine]
      ],
      matches: (attributes) => /[-:]ServerlessV2Usage$/.test(attributes.usagetype ?? '')
    };
  }
  switch (productName) {
    case 'VPC-nat-gateway':
      return {
        serviceCode: 'AmazonEC2',
        filters: [['usagetype', 'NatGateway-Hours', 'CONTAINS']],
        matches: (attributes) =>
          usageTypeEndsWith('NatGateway-Hours')(attributes) && attributes.operation === 'NatGateway'
      };
    case 'VPC-nat-gateway-data':
      return {
        serviceCode: 'AmazonEC2',
        filters: [['usagetype', 'NatGateway-Bytes', 'CONTAINS']],
        matches: (attributes) =>
          usageTypeEndsWith('NatGateway-Bytes')(attributes) && attributes.operation === 'NatGateway'
      };
    case 'EC2-public-ip':
      return {
        serviceCode: 'AmazonVPC',
        filters: [['usagetype', 'PublicIPv4:InUseAddress', 'CONTAINS']],
        matches: usageTypeEndsWith('PublicIPv4:InUseAddress')
      };
    case 'EC2-load-balancer-application':
    case 'EC2-load-balancer-network': {
      const operation = productName.endsWith('application') ? 'LoadBalancing:Application' : 'LoadBalancing:Network';
      return {
        serviceCode: 'AWSELB',
        filters: [['usagetype', 'LoadBalancerUsage', 'CONTAINS']],
        matches: (attributes) =>
          usageTypeEndsWith('LoadBalancerUsage')(attributes) &&
          !/(^|-)(TS|Outposts)-/.test(attributes.usagetype ?? '') &&
          attributes.operation === operation
      };
    }
    case 'Lambda-execution-time':
      return {
        serviceCode: 'AWSLambda',
        filters: [['usagetype', 'Lambda-GB-Second', 'CONTAINS']],
        matches: usageTypeEndsWith('Lambda-GB-Second')
      };
    case 'Lambda-execution-time-arm':
      return {
        serviceCode: 'AWSLambda',
        filters: [['usagetype', 'Lambda-GB-Second-ARM', 'CONTAINS']],
        matches: usageTypeEndsWith('Lambda-GB-Second-ARM')
      };
    case 'CloudWatch-logs-storage':
      return {
        serviceCode: 'AmazonCloudWatch',
        filters: [['usagetype', 'TimedStorage-ByteHrs', 'CONTAINS']],
        matches: usageTypeEndsWith('TimedStorage-ByteHrs')
      };
    case 'CloudWatch-logs-ingestion':
      return {
        serviceCode: 'AmazonCloudWatch',
        filters: [['usagetype', 'DataProcessing-Bytes', 'CONTAINS']],
        matches: (attributes) =>
          usageTypeEndsWith('DataProcessing-Bytes')(attributes) && attributes.operation === 'PutLogEvents'
      };
    default:
      return null;
  }
};

type PriceListItem = {
  product?: { attributes?: Record<string, string> };
  publicationDate?: string;
  terms?: {
    OnDemand?: Record<
      string,
      { priceDimensions?: Record<string, { unit?: string; beginRange?: string; pricePerUnit?: { USD?: string } }> }
    >;
  };
};

/** The on-demand price of the first tier (usage from zero), which is what a small stack pays. */
const firstTierPrice = (item: PriceListItem) => {
  for (const term of Object.values(item.terms?.OnDemand ?? {})) {
    for (const dimension of Object.values(term.priceDimensions ?? {})) {
      if ((dimension.beginRange ?? '0') === '0' && dimension.pricePerUnit?.USD && dimension.unit)
        return { unit: dimension.unit, pricePerUnit: dimension.pricePerUnit.USD };
    }
  }
  return null;
};

const CONCURRENT_QUERIES = 4;

/**
 * Reads list prices from the AWS Price List API (`pricing:GetProducts`, free of charge) with the user's credentials.
 * Used until the price snapshot of `@stacktape/pricing` is available to the CLI.
 */
export const awsPriceListSource = (client: Pick<PricingClient, 'send'>): CostPriceSource => {
  let newestPublication: string | null = null;
  let problem: string | null = null;
  const priceOf = async (productName: string, region: string): Promise<RegionalPricingInfo | null> => {
    const query = priceListQuery(productName);
    if (!query) return null;
    const filters: Filter[] = [
      { Type: 'TERM_MATCH', Field: 'regionCode', Value: region },
      ...query.filters.map(([Field, Value, Type = 'TERM_MATCH']) => ({ Type, Field, Value }) as Filter)
    ];
    let nextToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const response = await client.send(
        new GetProductsCommand({
          ServiceCode: query.serviceCode,
          Filters: filters,
          NextToken: nextToken,
          MaxResults: 100
        })
      );
      for (const raw of response.PriceList ?? []) {
        // The SDK returns each item as a lazily parsed JSON string object.
        const item = (
          raw && typeof raw === 'object' && 'product' in raw ? raw : JSON.parse(String(raw))
        ) as PriceListItem;
        const attributes = item.product?.attributes ?? {};
        if (!query.matches(attributes)) continue;
        const price = firstTierPrice(item);
        if (!price) continue;
        if (item.publicationDate && (!newestPublication || item.publicationDate > newestPublication))
          newestPublication = item.publicationDate;
        const vCpu = attributes.vcpu;
        const memory = attributes.memory;
        return {
          ...price,
          currency: 'USD',
          ...(vCpu || memory
            ? { ADDITIONAL_METADATA: { ...(vCpu ? { vCpu } : {}), ...(memory ? { memory } : {}) } }
            : {})
        };
      }
      nextToken = response.NextToken;
      if (!nextToken) break;
    }
    return null;
  };

  return {
    origin: 'the AWS Price List API',
    getPrices: async (productNames, region) => {
      const result: PricingInfo = {};
      const queue = [...productNames];
      const worker = async () => {
        for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
          const price = await priceOf(name, region).catch((error: unknown) => {
            const reason = error instanceof Error ? error.name : 'error';
            problem ??= `Some prices could not be read from the AWS Price List API (${reason}); what they price is listed as not priced.`;
            return null;
          });
          if (price) result[name] = { [region]: price };
        }
      };
      await Promise.all(Array.from({ length: CONCURRENT_QUERIES }, worker));
      return result;
    },
    pricesAsOf: () => newestPublication,
    problem: () => problem
  };
};
