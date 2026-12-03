import { createReadStream } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { get } from 'node:https';
import { PassThrough, Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parse } from '@fast-csv/parse';
import { camelCase } from 'change-case';
import type { NormalizedRelationalDatabaseEngine } from '@stacktape/config/relational-database-engines';
import type { AwsServiceCsvOfferCode, PricingInfo } from '../catalog';
import { loadProductPricesIntoDynamoTable } from './dynamodb';
import { ALL_REGIONS_MACRO, productsInfo } from './products';
import { skipReservedRows } from './reserved-rows';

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
  cacheEngine: 'Redis' | 'Valkey' | 'Memcached';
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
  AmazonElastiCache: ({ productFamily, instanceType, cacheEngine, locationType, purchaseOption, usageType }) => {
    const engine = cacheEngine === 'Redis' ? 'redis' : cacheEngine === 'Valkey' ? 'valkey' : undefined;
    if (!engine || locationType !== 'AWS Region' || purchaseOption) {
      return;
    }
    // The base node hour only: Extended Support rows share the product family and the instance type.
    if (productFamily === 'Cache Instance') {
      return /^([A-Z0-9]+-)?NodeUsage:/.test(usageType)
        ? productsInfo.AmazonElastiCache.instance({ instanceType, engine }).name
        : undefined;
    }
    if (productFamily !== 'ElastiCache Serverless') return;
    if (/(^|-)CachedData:/.test(usageType)) {
      return [
        productsInfo.AmazonElastiCache.serverlessStorage({ engine }).name,
        ...(engine === 'redis' ? [productsInfo.AmazonElastiCache.serverless().name] : [])
      ];
    }
    return /(^|-)ElastiCacheProcessingUnits:/.test(usageType)
      ? productsInfo.AmazonElastiCache.serverlessEcpu({ engine }).name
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
    // gp3 volumes in one zone, such as an instance's root volume.
    if (productFamily === 'Storage' && /(^|-)EBS:VolumeUsage\.gp3$/.test(usageType)) {
      return productsInfo.AmazonEC2.ebsGp3Storage().name;
    }
    return (productFamily === 'Compute Instance' || productFamily === 'Compute Instance (bare metal)') &&
      priceDescription.includes('On Demand') &&
      !priceDescription.includes('with') &&
      operatingSystem === 'Linux'
      ? productsInfo.AmazonEC2.instance({ instanceType, operatingSystem }).name
      : loadBalancerProductName({ productFamily, usageType });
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
    if (purchaseOption || locationType !== 'AWS Region') {
      return;
    }
    // Aurora Standard bills I/O requests; I/O-Optimized clusters (not created by Stacktape) do not.
    if (productFamily === 'System Operation') {
      return /^([A-Z0-9]+-)?Aurora:StorageIOUsage$/.test(usageType) && databaseEngine === 'Any'
        ? productsInfo.AmazonRDS.auroraIoRequests().name
        : undefined;
    }
    if (
      productFamily !== 'Database Instance' &&
      productFamily !== 'Database Storage' &&
      productFamily !== 'Serverless' &&
      productFamily !== 'ServerlessV2'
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
      if (volumeType === 'IO Optimized-Aurora' && deploymentOption === 'Single-AZ') {
        return productsInfo.AmazonRDS.auroraIoOptimizedStorage().name;
      }
      return volumeType === 'General Purpose-Aurora' && deploymentOption === 'Single-AZ'
        ? [
            productsInfo.AmazonRDS.storage({ databaseEngine: 'aurora-mysql' }).name,
            productsInfo.AmazonRDS.storage({ databaseEngine: 'aurora-postgresql' }).name
          ]
        : undefined;
    }
    // Aurora I/O-Optimized clusters: their own instance and capacity rates.
    if (
      storage === 'Aurora IO Optimization Mode' &&
      (dbEngine === 'aurora-mysql' || dbEngine === 'aurora-postgresql')
    ) {
      return productFamily === 'Database Instance' && deploymentOption === 'Single-AZ'
        ? productsInfo.AmazonRDS.instanceIoOptimized({ instanceType, databaseEngine: dbEngine }).name
        : productFamily === 'ServerlessV2'
          ? productsInfo.AmazonRDS.serverlessV2IoOptimized({ databaseEngine: dbEngine }).name
          : undefined;
    }
    if (productFamily === 'Database Instance' && deploymentOption === 'Multi-AZ' && storage === 'EBS Only') {
      return productsInfo.AmazonRDS.instanceMultiAz({ instanceType, databaseEngine: dbEngine }).name;
    }
    if (productFamily === 'Database Storage' && volumeType === 'General Purpose-GP3') {
      return deploymentOption === 'Single-AZ' || deploymentOption === 'Multi-AZ'
        ? productsInfo.AmazonRDS.gp3Storage({ databaseEngine: dbEngine, multiAz: deploymentOption === 'Multi-AZ' }).name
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
  AmazonDynamoDB: ({ purchaseOption, locationType, productFamily, unit, endingRange, volumeType, usageType }) => {
    // Standard table class only: Infrequent Access rows share the units and product families.
    if (purchaseOption || locationType !== 'AWS Region' || /(^|-)IA-/.test(usageType)) {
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
      case 'AWS-Lambda-Duration-Provisioned':
        return productsInfo.AWSLambda.durationProvisioned({ arm: false }).name;
      case 'AWS-Lambda-Duration-Provisioned-ARM':
        return productsInfo.AWSLambda.durationProvisioned({ arm: true }).name;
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
      : productFamily === 'Metric' && /(^|-)CW:MetricMonitorUsage$/.test(usageType)
        ? productsInfo.AmazonCloudWatch.customMetric().name
        : productFamily === 'Data Payload' && /(^|-)DataProcessing-Bytes$/.test(usageType)
          ? productsInfo.AmazonCloudWatch.logsIngestion().name
          : productFamily === 'Storage Snapshot' && /(^|-)TimedStorage-ByteHrs$/.test(usageType)
            ? productsInfo.AmazonCloudWatch.logsStorage().name
            : undefined;
  },
  // Per web ACL and rule per month, and the first request tier (up to 1,500 WCUs).
  awswaf: ({ usageType, locationType }) => {
    if (locationType !== 'AWS Region') return;
    return /^([A-Z0-9]+-)?WebACLV2$/.test(usageType)
      ? productsInfo.awswaf.firewall().name
      : /^([A-Z0-9]+-)?RuleV2$/.test(usageType)
        ? productsInfo.awswaf.firewallRule().name
        : /^([A-Z0-9]+-)?RequestV2-Tier1$/.test(usageType)
          ? productsInfo.awswaf.firewallRequests().name
          : undefined;
  },
  // Custom events published to a bus, per 64 KB chunk.
  AWSEvents: ({ productFamily, usageType, operation, locationType }) => {
    if (locationType !== 'AWS Region') return;
    return productFamily === 'EventBridge' && operation === 'PutEvents' && /(^|-)Event-64K-Chunks$/.test(usageType)
      ? productsInfo.AWSEvents.publishedMessages().name
      : undefined;
  }
};

/** Application and Network Load Balancer hours and capacity units. Classic and Gateway Load Balancers are other rows. */
const loadBalancerProductName = ({ productFamily, usageType }: { productFamily: string; usageType: string }) => {
  const type =
    productFamily === 'Load Balancer-Application'
      ? 'application'
      : productFamily === 'Load Balancer-Network'
        ? 'network'
        : undefined;
  if (!type) return undefined;
  return /^([A-Z0-9]+-)?LoadBalancerUsage$/.test(usageType)
    ? productsInfo.AmazonEC2.loadBalancer({ type }).name
    : /^([A-Z0-9]+-)?LCUUsage$/.test(usageType)
      ? productsInfo.AmazonEC2.loadBalancerLcu({ type }).name
      : undefined;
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
    case 'awswaf':
      return productNameBuilders.awswaf;
    case 'AWSEvents':
      return productNameBuilders.AWSEvents;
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

/**
 * Offers whose products all come from on-demand rows: their builders reject every other TermType. Their Reserved rows
 * are removed before CSV parsing, which saves most of the EC2 file's parsing time.
 */
const OFFERS_PRICED_ON_DEMAND_ONLY = new Set<AwsServiceCsvOfferCode>(['AmazonEC2']);

/**
 * Parses an AWS price file row by row, so memory use does not grow with the file (EC2's is about 6 GB).
 * `skipReserved` removes the Reserved rows before parsing; use it only for offers whose builder ignores them.
 */
const parsePricingCsv = async (
  source: Readable,
  { skipReserved = false }: { skipReserved?: boolean } = {}
): Promise<PricingInfo> => {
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

  await pipeline(
    source,
    skipReserved ? skipReservedRows() : new PassThrough(),
    parse({ headers: (headers) => headers.map((header) => camelCase(header ?? '')), skipLines: 5 }),
    new Writable({
      objectMode: true,
      write(row: CsvRow, _encoding, callback) {
        try {
          processRow(row);
          callback();
        } catch (error) {
          callback(error as Error);
        }
      }
    })
  );
  return result;
};

export const parsePricingCsvFile = (path: string, options?: { skipReserved?: boolean }) =>
  parsePricingCsv(createReadStream(path), options);

/** A download that receives nothing for this long fails, instead of holding the loader until its Lambda timeout. */
const DOWNLOAD_STALL_TIMEOUT_MS = 60_000;

const openPriceFile = (awsServiceOfferCode: AwsServiceCsvOfferCode) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    const url = `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/${awsServiceOfferCode}/current/index.csv`;
    const request = get(url, { timeout: DOWNLOAD_STALL_TIMEOUT_MS }, (response) => {
      if (response.statusCode === 200) return resolve(response);
      response.resume();
      reject(new Error(`AWS pricing download of ${awsServiceOfferCode} failed with HTTP ${response.statusCode}.`));
    });
    request.on('timeout', () =>
      request.destroy(
        new Error(
          `AWS pricing download of ${awsServiceOfferCode} received nothing for ${DOWNLOAD_STALL_TIMEOUT_MS / 1000} s.`
        )
      )
    );
    request.on('error', reject);
  });

/**
 * Downloads an offer's price file from AWS and parses it as it arrives. The file is never stored or held whole: the EC2
 * one is about 6 GB, which in a 10 GB Lambda function left no room when it was buffered and written to `/tmp`.
 */
export const downloadSimplePricingInfo = async ({
  awsServiceOfferCode
}: {
  awsServiceOfferCode: AwsServiceCsvOfferCode;
}): Promise<PricingInfo> =>
  parsePricingCsv(await openPriceFile(awsServiceOfferCode), {
    skipReserved: OFFERS_PRICED_ON_DEMAND_ONLY.has(awsServiceOfferCode)
  });

// WAF and EventBridge come from their offer files (regional) since Dec 2026. CloudFront, Cognito, MongoDB Atlas and
// Upstash stay for the Console's legacy estimates; the estimator no longer prices them (rates depend on viewer location,
// the user pool's feature plan, or another company's price list).
const SERVICES_WITH_STATIC_PRICES: {
  AtlasMongo: PricingInfo;
  AmazonCloudFront: PricingInfo;
  UpstashRedis: PricingInfo;
  AmazonCognito: PricingInfo;
  AWSCloudMap: PricingInfo;
  AmazonRoute53: PricingInfo;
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
  // Route 53 is global; Cloud Map's registered-instance rate is the same in every region (checked 2 Dec 2026).
  AWSCloudMap: {
    [productsInfo.AWSCloudMap.registeredResource().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'resource-month', pricePerUnit: '0.10' }
    },
    [productsInfo.AWSCloudMap.apiCalls().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'API call', pricePerUnit: '0.000001' }
    }
  },
  AmazonRoute53: {
    [productsInfo.AmazonRoute53.hostedZone().name]: {
      [ALL_REGIONS_MACRO]: { currency: 'USD', unit: 'hosted zone-month', pricePerUnit: '0.50' }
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
 * Downloads every offer, one at a time, and adds the static prices. Later offers replace a product of the same name,
 * so the result is what the table holds after a complete refresh.
 */
export const collectAllPrices = async ({
  downloadPricing = downloadSimplePricingInfo
}: {
  downloadPricing?: typeof downloadSimplePricingInfo;
} = {}): Promise<PricingInfo> => {
  const products: PricingInfo = {};
  for (const awsServiceOfferCode of PRICED_OFFERS) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- process large AWS offer files sequentially to bound memory use
    Object.assign(products, await downloadPricing({ awsServiceOfferCode }));
  }
  for (const prices of Object.values(SERVICES_WITH_STATIC_PRICES)) Object.assign(products, prices);
  return products;
};

/**
 * Refreshes the Console's price table. Every offer is downloaded and the whole set passes `validate` before the first
 * write, so a refresh that fails half-way or produces a partial set leaves the table as it was.
 */
export const refreshPricingTable = async <Validated>({
  dynamoDbTableName,
  validate,
  dependencies = {
    downloadPricing: downloadSimplePricingInfo,
    writePrices: loadProductPricesIntoDynamoTable
  }
}: {
  dynamoDbTableName: string;
  validate: (prices: PricingInfo) => Validated;
  dependencies?: {
    downloadPricing: typeof downloadSimplePricingInfo;
    writePrices: typeof loadProductPricesIntoDynamoTable;
  };
}): Promise<Validated> => {
  const prices = await collectAllPrices({ downloadPricing: dependencies.downloadPricing });
  const validated = validate(prices);
  await dependencies.writePrices({ prices, dynamoDbTableName });
  return validated;
};
