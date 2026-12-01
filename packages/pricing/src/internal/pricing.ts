import { parse } from '@fast-csv/parse';
import { camelCase } from 'change-case';
import { createReadStream, remove } from 'fs-extra';
import Downloader from 'nodejs-file-downloader';
import type { NormalizedRelationalDatabaseEngine } from '@stacktape/config/relational-database-engines';
import type { AwsServiceCsvOfferCode, PricingInfo } from '../catalog';
import { loadProductPricesIntoDynamoTable } from './dynamodb';
import { ALL_REGIONS_MACRO, productsInfo } from './products';

const downloadFile = async ({ downloadTo, url, fileName }: { downloadTo: string; url: string; fileName: string }) => {
  return new Downloader({ url, directory: downloadTo, fileName }).download();
};

type CsvRow = {
  sku: string;
  offerTermCode: string;
  rateCode: string;
  termType: string;
  priceDescription: string;
  effectiveDate: string;
  startingRange: string;
  endingRange: string;
  description: string;
  unit: string;
  pricePerUnit: string;
  currency: string;
  productFamily: string;
  serviceCode: string;
  location: string;
  locationType: 'AWS Outpost' | 'AWS Region';
  tenancy: string;
  operatingSystem: 'Windows' | 'Linux';
  usageType: string;
  operation: string;
  cpuArchitecture: 'ARM';
  cpuType: string;
  externalInstanceType: string;
  memoryType: string;
  regionCode: string;
  resource: string;
  serviceName: string;
  storageType: string;
  cacheEngine: 'Redis' | 'Memcached';
  instanceType: string;
  marketOption: string;
  purchaseOption: string;
  databaseEngine: string;
  databaseEdition: string;
  volumeType: string;
  deploymentOption: string;
  storageMedia: 'GP2' | 'GP3' | 'GP3-PIOPS-Storage' | 'GP3-ThroughPut-Storage' | 'Managed-Storage';
  group: string;
  vCpu: string;
  memory: string;
  storage: string;
  physicalProcessor: string;
  storageClass: string;
  throughputClass: string;
};

const productNameBuilders: {
  [_offerCode in AwsServiceCsvOfferCode]?: (product: CsvRow) => string | string[] | undefined;
} = {
  AmazonECS: ({ productFamily, storageType, memoryType, cpuArchitecture, operatingSystem, cpuType }) => {
    if (
      productFamily !== 'Compute' ||
      (!storageType && !memoryType && !cpuType) ||
      (operatingSystem && operatingSystem !== 'Windows')
    ) {
      return;
    }
    return cpuType
      ? productsInfo.AmazonECS.cpu({ cpuArchitecture, operatingSystem }).name
      : memoryType
        ? productsInfo.AmazonECS.memory({ cpuArchitecture, operatingSystem }).name
        : storageType
          ? productsInfo.AmazonECS.storage().name
          : undefined;
  },
  AmazonEFS: ({ storageClass, productFamily, operation, throughputClass }) => {
    if (productFamily === 'Storage' && storageClass === 'General Purpose') {
      return productsInfo.AmazonEFS.storage().name;
    }
    if (productFamily === 'Storage' && storageClass === 'EFS Storage' && operation === 'Write') {
      return productsInfo.AmazonEFS.elasticWrites().name;
    }
    if (productFamily === 'Storage' && storageClass === 'EFS Storage' && operation === 'Read') {
      return productsInfo.AmazonEFS.elasticReads().name;
    }
    if (productFamily === 'Provisioned Throughput' && throughputClass === 'Provisioned') {
      return productsInfo.AmazonEFS.provisionedThroughput().name;
    }
    return undefined;
  },
  AmazonElastiCache: ({ productFamily, instanceType, cacheEngine, locationType, purchaseOption }) => {
    if (cacheEngine !== 'Redis' || locationType !== 'AWS Region' || purchaseOption) {
      return;
    }
    return productFamily === 'Cache Instance'
      ? productsInfo.AmazonElastiCache.instance({ instanceType }).name
      : productFamily === 'ElastiCache Serverless'
        ? productsInfo.AmazonElastiCache.serverless().name
        : undefined;
  },
  AmazonEC2: ({
    usageType,
    productFamily,
    instanceType,
    locationType,
    purchaseOption,
    operatingSystem,
    priceDescription,
    termType,
    operation
  }) => {
    if (termType !== 'OnDemand' || purchaseOption || locationType !== 'AWS Region') {
      return;
    }
    // The zonal NAT Gateway Stacktape creates. Regional and provisioned-bandwidth gateways have their own usage types.
    if (productFamily === 'NAT Gateway' && operation === 'NatGateway') {
      return /(^|-)NatGateway-Hours$/.test(usageType)
        ? productsInfo.AmazonVPC.natGateway().name
        : /(^|-)NatGateway-Bytes$/.test(usageType)
          ? productsInfo.AmazonVPC.natGatewayData().name
          : undefined;
    }
    return (productFamily === 'Compute Instance' || productFamily === 'Compute Instance (bare metal)') &&
      priceDescription.includes('On Demand') &&
      !priceDescription.includes('with') &&
      operatingSystem === 'Linux'
      ? productsInfo.AmazonEC2.instance({ instanceType, operatingSystem }).name
      : usageType.includes('LoadBalancerUsage')
        ? productsInfo.AmazonEC2.loadBalancer({
            type: productFamily === 'Load Balancer-Network' ? 'network' : 'application'
          }).name
        : usageType.includes('LCUUsage')
          ? productsInfo.AmazonEC2.loadBalancerLcu({
              type: productFamily === 'Load Balancer-Network' ? 'network' : 'application'
            }).name
          : undefined;
  },
  AmazonRDS: ({
    productFamily,
    instanceType,
    locationType,
    purchaseOption,
    databaseEngine,
    databaseEdition,
    volumeType,
    deploymentOption,
    usageType,
    storage
  }) => {
    if (
      purchaseOption ||
      locationType !== 'AWS Region' ||
      (productFamily !== 'Database Instance' &&
        productFamily !== 'Database Storage' &&
        productFamily !== 'Serverless' &&
        productFamily !== 'ServerlessV2')
    ) {
      return;
    }
    const dbEngine: NormalizedRelationalDatabaseEngine | 'ANY_AURORA' | undefined =
      databaseEngine === 'Aurora MySQL'
        ? 'aurora-mysql'
        : databaseEngine === 'Aurora PostgreSQL'
          ? 'aurora-postgresql'
          : databaseEngine === 'PostgreSQL'
            ? 'postgres'
            : databaseEngine === 'MariaDB'
              ? 'mariadb'
              : databaseEngine === 'MySQL'
                ? 'mysql'
                : databaseEngine === 'Oracle' && databaseEdition === 'Enterprise'
                  ? 'oracle-ee'
                  : databaseEngine === 'Oracle' && databaseEdition === 'Standard Two'
                    ? 'oracle-se2'
                    : databaseEngine === 'SQL Server' && databaseEdition === 'Web'
                      ? 'sqlserver-web'
                      : databaseEngine === 'SQL Server' && databaseEdition === 'Enterprise'
                        ? 'sqlserver-ee'
                        : databaseEngine === 'SQL Server' && databaseEdition === 'Standard'
                          ? 'sqlserver-se'
                          : databaseEngine === 'SQL Server' && databaseEdition === 'Express'
                            ? 'sqlserver-ex'
                            : databaseEngine === 'Any' && usageType.includes('Aurora')
                              ? 'ANY_AURORA'
                              : undefined;
    if (!dbEngine) {
      return;
    }
    if (dbEngine === 'ANY_AURORA') {
      return volumeType === 'General Purpose-Aurora' && deploymentOption === 'Single-AZ'
        ? [
            productsInfo.AmazonRDS.storage({ databaseEngine: 'aurora-mysql' }).name,
            productsInfo.AmazonRDS.storage({ databaseEngine: 'aurora-postgresql' }).name
          ]
        : undefined;
    }
    return productFamily === 'Database Instance' && deploymentOption === 'Single-AZ' && storage === 'EBS Only'
      ? productsInfo.AmazonRDS.instance({ instanceType, databaseEngine: dbEngine }).name
      : productFamily === 'Database Storage' &&
          (volumeType === 'General Purpose' || volumeType === 'General Purpose-Aurora') &&
          deploymentOption === 'Single-AZ'
        ? productsInfo.AmazonRDS.storage({ databaseEngine: dbEngine }).name
        : productFamily === 'Serverless'
          ? productsInfo.AmazonRDS.serverless({ databaseEngine: dbEngine }).name
          : productFamily === 'ServerlessV2' && !storage
            ? productsInfo.AmazonRDS.serverlessV2({ databaseEngine: dbEngine }).name
            : undefined;
  },
  AmazonES: ({ productFamily, instanceType, locationType, purchaseOption, storageMedia, termType }) => {
    if (purchaseOption || locationType !== 'AWS Region') {
      return;
    }
    return productFamily === 'Amazon OpenSearch Service Instance' && termType === 'OnDemand'
      ? productsInfo.AmazonES.instance({ instanceType }).name
      : productFamily === 'Amazon OpenSearch Service Serverless'
        ? productsInfo.AmazonES.serverless().name
        : productFamily === 'Amazon OpenSearch Service Volume' &&
            (storageMedia === 'GP3' || storageMedia === 'GP2' || storageMedia === 'Managed-Storage')
          ? productsInfo.AmazonES.storage({ storageMedia }).name
          : productFamily === 'Amazon OpenSearch Service Volume' && storageMedia === 'GP3-ThroughPut-Storage'
            ? productsInfo.AmazonES.storageThroughput().name
            : productFamily === 'Amazon OpenSearch Service Volume' && storageMedia === 'GP3-PIOPS-Storage'
              ? productsInfo.AmazonES.storageIops().name
              : undefined;
  },
  AmazonS3: ({ priceDescription, locationType, volumeType }) => {
    if (locationType !== 'AWS Region') {
      return;
    }
    return priceDescription.endsWith('per 1,000 PUT, COPY, POST, or LIST requests') ||
      priceDescription.includes('per 1,000 PUT, COPY, POST, or LIST requests in')
      ? productsInfo.AmazonS3.apiPutRequests().name
      : priceDescription.endsWith('per 10,000 GET and all other requests') ||
          priceDescription.includes('per 10,000 GET and all other requests in')
        ? productsInfo.AmazonS3.apiGetRequests().name
        : volumeType === 'Standard' &&
            (priceDescription.endsWith('first 50 TB / month of storage used') ||
              // special case do not ask me why
              priceDescription.includes('first 50 TB / month of storage used in Spain'))
          ? productsInfo.AmazonS3.storage().name
          : undefined;
  },
  AmazonDynamoDB: ({ purchaseOption, locationType, productFamily, unit, endingRange, volumeType }) => {
    if (purchaseOption || locationType !== 'AWS Region') {
      return;
    }
    return productFamily === 'Provisioned IOPS' && unit === 'WriteCapacityUnit-Hrs' && endingRange === 'Inf'
      ? productsInfo.AmazonDynamoDB.provisionedWriteCapacity().name
      : productFamily === 'Provisioned IOPS' && unit === 'ReadCapacityUnit-Hrs' && endingRange === 'Inf'
        ? productsInfo.AmazonDynamoDB.provisionedReadCapacity().name
        : productFamily === 'Amazon DynamoDB PayPerRequest Throughput' &&
            unit === 'WriteRequestUnits' &&
            endingRange === 'Inf'
          ? productsInfo.AmazonDynamoDB.onDemandWriteCapacity().name
          : productFamily === 'Amazon DynamoDB PayPerRequest Throughput' &&
              unit === 'ReadRequestUnits' &&
              endingRange === 'Inf'
            ? productsInfo.AmazonDynamoDB.onDemandReadCapacity().name
            : productFamily === 'Database Storage' &&
                endingRange === 'Inf' &&
                volumeType === 'Amazon DynamoDB - Indexed DataStore'
              ? productsInfo.AmazonDynamoDB.storage().name
              : productFamily === 'Database Storage' &&
                  endingRange === 'Inf' &&
                  volumeType === 'Amazon DynamoDB - Point-In-Time-Restore (PITR) Backup Storage'
                ? productsInfo.AmazonDynamoDB.pitrStorage().name
                : undefined;
  },
  AmazonApiGateway: ({ description, productFamily, startingRange }) => {
    return description === 'HTTP API Requests' && productFamily === 'API Calls' && Number(startingRange) === 0
      ? productsInfo.AmazonApiGateway.httpApiRequests().name
      : undefined;
  },
  AWSLambda: ({ group, priceDescription, regionCode }) => {
    if (!regionCode) {
      return;
    }
    switch (group) {
      case 'AWS-Lambda-Requests':
        return productsInfo.AWSLambda.request().name;
      case 'AWS-Lambda-Storage-Duration':
        return productsInfo.AWSLambda.ephemeralStorage().name;
      case 'AWS-Lambda-Duration':
        return priceDescription.endsWith('Tier-1') ? productsInfo.AWSLambda.duration().name : undefined;
      case 'AWS-Lambda-Duration-ARM':
        return priceDescription.endsWith('Tier-1') ? productsInfo.AWSLambda.durationArm().name : undefined;
      case 'AWS-Lambda-Edge-Requests':
        return productsInfo.AWSLambda.requestEdge().name;
      case 'AWS-Lambda-Edge-Duration':
        return productsInfo.AWSLambda.durationEdge().name;
      case 'AWS-Lambda-Provisioned-Concurrency':
        return productsInfo.AWSLambda.provisionedConcurrency({ arm: false }).name;
      case 'AWS-Lambda-Provisioned-Concurrency-ARM':
        return productsInfo.AWSLambda.provisionedConcurrency({ arm: true }).name;
      case 'AWS-Lambda-Durable-Execution-Operations':
        return productsInfo.AWSLambda.durableOperations().name;
      case 'AWS-Lambda-Durable-Execution-Written-Bytes':
        return productsInfo.AWSLambda.durableDataWritten().name;
      case 'AWS-Lambda-Durable-Execution-TimedStorage-ByteHrs':
        return productsInfo.AWSLambda.durableDataRetained().name;
      default:
        return undefined;
    }
  },
  AmazonCloudWatch: ({ productFamily, usageType, locationType, startingRange }) => {
    if (locationType !== 'AWS Region' || Number(startingRange) !== 0) {
      return;
    }
    return productFamily === 'Alarm' && /(^|-)CW:AlarmMonitorUsage$/.test(usageType)
      ? productsInfo.AmazonCloudWatch.alarm().name
      : productFamily === 'Data Payload' && /(^|-)DataProcessing-Bytes$/.test(usageType)
        ? productsInfo.AmazonCloudWatch.logsIngestion().name
        : productFamily === 'Storage Snapshot' && /(^|-)TimedStorage-ByteHrs$/.test(usageType)
          ? productsInfo.AmazonCloudWatch.logsStorage().name
          : undefined;
  }
};

const getProductNameBuilder = (serviceCode: string) => {
  switch (serviceCode) {
    case 'AmazonECS':
      return productNameBuilders.AmazonECS;
    case 'AmazonEFS':
      return productNameBuilders.AmazonEFS;
    case 'AmazonElastiCache':
      return productNameBuilders.AmazonElastiCache;
    case 'AmazonEC2':
      return productNameBuilders.AmazonEC2;
    case 'AmazonRDS':
      return productNameBuilders.AmazonRDS;
    case 'AmazonES':
      return productNameBuilders.AmazonES;
    case 'AmazonS3':
      return productNameBuilders.AmazonS3;
    case 'AmazonDynamoDB':
      return productNameBuilders.AmazonDynamoDB;
    case 'AmazonApiGateway':
      return productNameBuilders.AmazonApiGateway;
    case 'AWSLambda':
      return productNameBuilders.AWSLambda;
    case 'AmazonCloudWatch':
      return productNameBuilders.AmazonCloudWatch;
    default:
      return undefined;
  }
};

const getAdditionalMetadataAboutProductFromRow = (
  productName: string,
  row: CsvRow
): PricingInfo[string][string]['ADDITIONAL_METADATA'] | undefined => {
  if (
    productName.startsWith('RDS-instance') ||
    productName.startsWith('ElastiCache-instance') ||
    productName.startsWith('EC2-instance')
  ) {
    return {
      vCpu: row.vCpu,
      memory: row.memory,
      burstable: row.instanceType.split('.')?.[1]?.startsWith('t'),
      cpuArchitecture: productName.startsWith('EC2-instance')
        ? row.physicalProcessor.includes('Apple') || row.physicalProcessor.includes('Graviton')
          ? 'ARM'
          : 'x86'
        : undefined
    };
  }
  return undefined;
};

export const parsePricingCsvFile = async (path: string) => {
  const result: PricingInfo = {};

  const processRow = (row: CsvRow) => {
    const productNameBuilder = getProductNameBuilder(row.serviceCode);
    if (!productNameBuilder) {
      return;
    }
    const productName = productNameBuilder(row); // can return multiple product names
    const productNames = Array.isArray(productName) ? productName : [productName];
    for (const resolvedProductName of productNames) {
      if (!resolvedProductName) {
        continue;
      }
      result[resolvedProductName] = result[resolvedProductName] || {};
      const additionalMetadata = getAdditionalMetadataAboutProductFromRow(resolvedProductName, row);
      result[resolvedProductName][row.regionCode] = {
        unit: row.unit,
        pricePerUnit: row.pricePerUnit,
        currency: row.currency,
        ...(additionalMetadata ? { ADDITIONAL_METADATA: additionalMetadata } : {})
      };
    }
  };

  await new Promise((resolve, reject) => {
    createReadStream(path)
      .pipe(parse({ headers: (headers) => headers.map((header) => camelCase(header ?? '')), skipLines: 5 }))
      .on('error', (error) => reject(error))
      .on('data', (row) => processRow(row))
      .on('end', (rowCount: number) => resolve(`Parsed ${rowCount} rows`));
  });

  return result;
};

export const downloadSimplePricingInfo = async ({
  downloadDirectory,
  awsServiceOfferCode
}: {
  downloadDirectory: string;
  awsServiceOfferCode: AwsServiceCsvOfferCode;
}) => {
  const downloadUrl = `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/${awsServiceOfferCode}/current/index.csv`;
  const { filePath: downloadedFilePath } = await downloadFile({
    downloadTo: downloadDirectory,
    url: downloadUrl,
    fileName: `${awsServiceOfferCode}.csv`
  });
  if (!downloadedFilePath) {
    throw new Error(`AWS pricing download did not produce a file for ${awsServiceOfferCode}.`);
  }

  const prices = await parsePricingCsvFile(downloadedFilePath);
  await remove(downloadedFilePath);
  return prices;
};

const SERVICES_WITH_STATIC_PRICES: {
  AtlasMongo: PricingInfo;
  awswaf: PricingInfo;
  AWSEvents: PricingInfo;
  AmazonCloudFront: PricingInfo;
  UpstashRedis: PricingInfo;
  AmazonCognito: PricingInfo;
  AmazonEC2: PricingInfo;
} = {
  AtlasMongo: {
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M2' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.0125' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M5' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.034' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M10' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.08' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M20' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.20' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M30' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.54' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M40' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '1.04' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M50' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '2.00' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M60' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '3.95' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M80' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '7.30' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M140' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '10.99' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M200' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '14.59' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M300' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '21.85' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M400' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '22.40' }
    },
    [productsInfo.AtlasMongo.cluster({ clusterTier: 'M700' }).name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '33.26' }
    }
  },
  awswaf: {
    [productsInfo.awswaf.firewall().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.007' }
    },
    [productsInfo.awswaf.firewallRule().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.0013' }
    },
    [productsInfo.awswaf.firewallRequests().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'per million requests', pricePerUnit: '0.6' }
    }
  },
  AWSEvents: {
    [productsInfo.AWSEvents.publishedMessages().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: '1M requests', pricePerUnit: '1.0' }
    }
  },
  AmazonCloudFront: {
    [productsInfo.AmazonCloudFront.requests().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: '10,000 requests', pricePerUnit: '0.009' }
    }
  },

  UpstashRedis: {
    [productsInfo.UpstashRedis.commands().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: '100,000 commands', pricePerUnit: '0.2' }
    }
  },
  AmazonCognito: {
    [productsInfo.AmazonCognito.mau().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: '1 mau', pricePerUnit: '0.0055' }
    }
  },
  // AWS charges the same for a public IPv4 address in every region.
  AmazonEC2: {
    [productsInfo.AmazonEC2.publicIp().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hr', pricePerUnit: '0.005' }
    }
  }
};

/** Every AWS offer the price table and the snapshot are built from, in the order they are downloaded. */
export const PRICED_OFFERS = Object.keys(productNameBuilders) as AwsServiceCsvOfferCode[];

/**
 * Downloads every offer, one at a time, and adds the static prices. `onPrices` sees each batch as it is ready, so the
 * Console can write it to the table before the next large file is downloaded. Later batches replace a product of the
 * same name, exactly as a later table write does, so the result is what the table holds after a complete refresh.
 */
export const collectAllPrices = async ({
  downloadDirectory,
  downloadPricing = downloadSimplePricingInfo,
  onPrices
}: {
  downloadDirectory: string;
  downloadPricing?: typeof downloadSimplePricingInfo;
  onPrices?: (prices: PricingInfo) => Promise<unknown>;
}): Promise<PricingInfo> => {
  const products: PricingInfo = {};
  for (const awsServiceOfferCode of PRICED_OFFERS) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- process large AWS offer files sequentially to bound memory use
    const prices = await downloadPricing({ awsServiceOfferCode, downloadDirectory });
    // oxlint-disable-next-line eslint/no-await-in-loop -- finish each offer before downloading the next large CSV
    await onPrices?.(prices);
    Object.assign(products, prices);
  }
  for (const prices of Object.values(SERVICES_WITH_STATIC_PRICES)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- preserve deterministic sequential writes after dynamic offers
    await onPrices?.(prices);
    Object.assign(products, prices);
  }
  return products;
};

/** Refreshes the Console's price table and returns every price it wrote, once every offer was written. */
export const refreshPricingTable = async ({
  dynamoDbTableName,
  downloadDirectory,
  dependencies = {
    downloadPricing: downloadSimplePricingInfo,
    writePrices: loadProductPricesIntoDynamoTable
  }
}: {
  dynamoDbTableName: string;
  downloadDirectory: string;
  dependencies?: {
    downloadPricing: typeof downloadSimplePricingInfo;
    writePrices: typeof loadProductPricesIntoDynamoTable;
  };
}): Promise<PricingInfo> =>
  collectAllPrices({
    downloadDirectory,
    downloadPricing: dependencies.downloadPricing,
    onPrices: (prices) => dependencies.writePrices({ prices, dynamoDbTableName })
  });
