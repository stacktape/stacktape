import { join } from 'node:path';
import { ALLOWED_MEMORY_VALUES_FOR_CPU } from '@stacktape/config/container-workload-resources';
import { calculateFlatMonthlyCost, type PricingInfo, type RegionalPricingInfo } from '@stacktape/pricing/catalog';
import { BUNDLED_SNAPSHOT_MODULE, buildPriceSnapshot, bundledSnapshotModuleSource } from '@stacktape/pricing/refresh';
import { AWS_PRICE_INFO_GENERATED_FOLDER_PATH } from 'src/config/project-paths';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { outputFile } from 'fs-extra';

/**
 * Refreshes the two committed price files from AWS's public price list, with no Stacktape account or Console:
 *
 * - `packages/pricing/generated/aws-prices.ts`: the complete price snapshot. The CLI and the Console price every
 *   estimate with it (`@stacktape/pricing/bundled`), so run this before each release.
 * - `prices.json`: the instance-size picker of the editor tooling, derived from the same prices.
 *
 * Downloads every offer file once (the EC2 one is about 6 GB) and takes several minutes.
 */
export const generateAwsPricingJson = (products: PricingInfo) => {
  const result: {
    [productType: string]: {
      instanceType?: string;
      vCpu?: string;
      memory?: string;
      label: string;
      additionalMessage?: string;
      monthlyCost: number;
    }[];
  } = {
    rdsInstances: [],
    fargateCpu: [],
    fargateMemory: [],
    elasticacheInstances: [],
    auroraInstances: [],
    ec2Instances: []
  };

  const productsStartingWith = (prefix: string): PricingInfo =>
    Object.fromEntries(Object.entries(products).filter(([productName]) => productName.startsWith(prefix)));
  const rdsPriceInfo = productsStartingWith('RDS-');
  const ecsPriceInfo = productsStartingWith('ECS-');
  const elasticachePriceInfo = productsStartingWith('ElastiCache-');
  const ec2PriceInfo = productsStartingWith('EC2-');

  const getAnyRegionProductPrice = (productPriceInfo: PricingInfo[string]): RegionalPricingInfo => {
    const productPriceInfoKeys = Object.keys(productPriceInfo);
    return productPriceInfo['us-east-1'] || productPriceInfo[productPriceInfoKeys[0]];
  };

  /** The instance type and size of an instance price row, which every such row has. */
  const instanceDetailsOf = (productName: string, regionalProductPrice: RegionalPricingInfo) => {
    const instanceType = productName.split('-').at(2);
    const metadata = regionalProductPrice.ADDITIONAL_METADATA;
    if (instanceType === undefined || metadata === undefined) {
      throw new Error(`The price row ${productName} has no instance type or size.`);
    }
    return { instanceType, metadata };
  };

  Object.entries(ec2PriceInfo).forEach(([productName, product]) => {
    if (productName.startsWith('EC2-instance-') && productName.endsWith('Linux')) {
      const regionalProductPrice = getAnyRegionProductPrice(product);
      const { instanceType, metadata } = instanceDetailsOf(productName, regionalProductPrice);
      if (metadata.cpuArchitecture === 'x86') {
        result.ec2Instances.push({
          label: instanceType,
          additionalMessage: `vCpu: ${metadata.vCpu}, memory: ${metadata.memory}`,
          instanceType,
          vCpu: metadata.vCpu,
          memory: metadata.memory,
          monthlyCost: calculateFlatMonthlyCost(regionalProductPrice)
        });
      }
    }
  });

  Object.entries(rdsPriceInfo).forEach(([productName, product]) => {
    // Single-AZ hours; the picker shows one price per size (Multi-AZ rows are named `RDS-instance-multi-az-…`).
    if (productName.startsWith('RDS-instance-db.') && productName.endsWith('postgres')) {
      const regionalProductPrice = getAnyRegionProductPrice(product);
      const { instanceType, metadata } = instanceDetailsOf(productName, regionalProductPrice);
      result.rdsInstances.push({
        label: instanceType,
        additionalMessage: `vCpu: ${metadata.vCpu}, memory: ${metadata.memory}`,
        instanceType,
        vCpu: metadata.vCpu,
        memory: metadata.memory,
        monthlyCost: calculateFlatMonthlyCost(regionalProductPrice)
      });
    }
    if (productName.startsWith('RDS-instance-db.') && productName.endsWith('aurora-postgresql')) {
      const regionalProductPrice = getAnyRegionProductPrice(product);
      const { instanceType, metadata } = instanceDetailsOf(productName, regionalProductPrice);
      result.auroraInstances.push({
        label: instanceType,
        additionalMessage: `vCpu: ${metadata.vCpu}, memory: ${metadata.memory}`,
        instanceType,
        vCpu: metadata.vCpu,
        memory: metadata.memory,
        monthlyCost: calculateFlatMonthlyCost(regionalProductPrice)
      });
    }
  });

  Object.entries(elasticachePriceInfo).forEach(([productName, product]) => {
    // Redis OSS node hours, as before Valkey rows were added (`ElastiCache-instance-valkey-…`).
    if (productName.startsWith('ElastiCache-instance-cache.')) {
      const regionalProductPrice = getAnyRegionProductPrice(product);
      const { instanceType, metadata } = instanceDetailsOf(productName, regionalProductPrice);
      result.elasticacheInstances.push({
        label: instanceType,
        additionalMessage: `vCpu: ${metadata.vCpu}, memory: ${metadata.memory}`,
        instanceType,
        vCpu: metadata.vCpu,
        memory: metadata.memory,
        monthlyCost: calculateFlatMonthlyCost(regionalProductPrice)
      });
    }
  });

  const allPossibleFargateCpuValues = Object.keys(ALLOWED_MEMORY_VALUES_FOR_CPU);
  const allPossibleFargateMemoryValues = Array.from(new Set(Object.values(ALLOWED_MEMORY_VALUES_FOR_CPU).flat()));

  Object.entries(ecsPriceInfo).forEach(([productName, product]) => {
    const regionalProductPrice = getAnyRegionProductPrice(product);
    if (productName.startsWith('ECS-cpu-AMD64-Linux')) {
      allPossibleFargateCpuValues.forEach((cpuVal) => {
        result.fargateCpu.push({
          label: cpuVal,

          vCpu: cpuVal,
          monthlyCost: calculateFlatMonthlyCost(regionalProductPrice) * Number(cpuVal)
        });
      });
    }
    if (productName.startsWith('ECS-memory-AMD64-Linux')) {
      allPossibleFargateMemoryValues.forEach((memVal) => {
        result.fargateMemory.push({
          label: `${memVal} MB`,
          memory: String(memVal),
          monthlyCost: calculateFlatMonthlyCost(regionalProductPrice) * (memVal / 1024)
        });
      });
    }
  });
  result.ec2Instances.sort(({ monthlyCost }, { monthlyCost: monthlyCost2 }) => monthlyCost - monthlyCost2);
  result.rdsInstances.sort(({ monthlyCost }, { monthlyCost: monthlyCost2 }) => monthlyCost - monthlyCost2);
  result.elasticacheInstances.sort(({ monthlyCost }, { monthlyCost: monthlyCost2 }) => monthlyCost - monthlyCost2);
  return result;
};

const generateAwsPricingJsonFile = async () => {
  logInfo('Downloading AWS price files (several minutes)...');
  const snapshot = await buildPriceSnapshot();
  await outputFile(BUNDLED_SNAPSHOT_MODULE, bundledSnapshotModuleSource(snapshot));
  await outputFile(
    join(AWS_PRICE_INFO_GENERATED_FOLDER_PATH, 'prices.json'),
    JSON.stringify(generateAwsPricingJson(snapshot.products))
  );
  logSuccess(`Price files generated from ${Object.keys(snapshot.products).length} products (${snapshot.createdAt}).`);
};

if (import.meta.main) {
  generateAwsPricingJsonFile().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
