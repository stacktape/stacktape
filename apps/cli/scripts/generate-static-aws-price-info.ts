import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALLOWED_MEMORY_VALUES_FOR_CPU } from '@stacktape/config/container-workload-resources';
import { calculateFlatMonthlyCost, type PricingInfo, type RegionalPricingInfo } from '@stacktape/pricing/catalog';
import { buildPriceSnapshot } from '@stacktape/pricing/refresh';
import { encodePriceSnapshot } from '@stacktape/pricing/snapshot';
import { AWS_PRICE_INFO_GENERATED_FOLDER_PATH } from 'src/config/project-paths';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { outputFile } from 'fs-extra';

/**
 * Refreshes the two committed price files from AWS's public price list, with no Stacktape account or Console:
 *
 * - `aws-prices.json.gz`: the complete price snapshot bundled with the CLI. Cost estimates use it when the published
 *   snapshot cannot be downloaded (offline, blocked, or not published yet).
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

  Object.entries(ec2PriceInfo).forEach(([productName, product]) => {
    if (productName.startsWith('EC2-instance-') && productName.endsWith('Linux')) {
      const instanceType = productName.split('-').at(2);
      const regionalProductPrice = getAnyRegionProductPrice(product);
      if (regionalProductPrice.ADDITIONAL_METADATA.cpuArchitecture === 'x86') {
        result.ec2Instances.push({
          label: instanceType,
          additionalMessage: `vCpu: ${regionalProductPrice.ADDITIONAL_METADATA.vCpu}, memory: ${regionalProductPrice.ADDITIONAL_METADATA.memory}`,
          instanceType,
          vCpu: regionalProductPrice.ADDITIONAL_METADATA.vCpu,
          memory: regionalProductPrice.ADDITIONAL_METADATA.memory,
          monthlyCost: calculateFlatMonthlyCost(regionalProductPrice)
        });
      }
    }
  });

  Object.entries(rdsPriceInfo).forEach(([productName, product]) => {
    // Single-AZ hours; the picker shows one price per size (Multi-AZ rows are named `RDS-instance-multi-az-…`).
    if (productName.startsWith('RDS-instance-db.') && productName.endsWith('postgres')) {
      const instanceType = productName.split('-').at(2);
      const regionalProductPrice = getAnyRegionProductPrice(product);
      result.rdsInstances.push({
        label: instanceType,
        additionalMessage: `vCpu: ${regionalProductPrice.ADDITIONAL_METADATA.vCpu}, memory: ${regionalProductPrice.ADDITIONAL_METADATA.memory}`,
        instanceType,
        vCpu: regionalProductPrice.ADDITIONAL_METADATA.vCpu,
        memory: regionalProductPrice.ADDITIONAL_METADATA.memory,
        monthlyCost: calculateFlatMonthlyCost(regionalProductPrice)
      });
    }
    if (productName.startsWith('RDS-instance-db.') && productName.endsWith('aurora-postgresql')) {
      const instanceType = productName.split('-').at(2);
      const regionalProductPrice = getAnyRegionProductPrice(product);
      result.auroraInstances.push({
        label: instanceType,
        additionalMessage: `vCpu: ${regionalProductPrice.ADDITIONAL_METADATA.vCpu}, memory: ${regionalProductPrice.ADDITIONAL_METADATA.memory}`,
        instanceType,
        vCpu: regionalProductPrice.ADDITIONAL_METADATA.vCpu,
        memory: regionalProductPrice.ADDITIONAL_METADATA.memory,
        monthlyCost: calculateFlatMonthlyCost(regionalProductPrice)
      });
    }
  });

  Object.entries(elasticachePriceInfo).forEach(([productName, product]) => {
    // Redis OSS node hours, as before Valkey rows were added (`ElastiCache-instance-valkey-…`).
    if (productName.startsWith('ElastiCache-instance-cache.')) {
      const instanceType = productName.split('-').at(2);
      const regionalProductPrice = getAnyRegionProductPrice(product);
      result.elasticacheInstances.push({
        label: instanceType,
        additionalMessage: `vCpu: ${regionalProductPrice.ADDITIONAL_METADATA.vCpu}, memory: ${regionalProductPrice.ADDITIONAL_METADATA.memory}`,
        instanceType,
        vCpu: regionalProductPrice.ADDITIONAL_METADATA.vCpu,
        memory: regionalProductPrice.ADDITIONAL_METADATA.memory,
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
  const downloadDirectory = await mkdtemp(join(tmpdir(), 'stacktape-aws-prices-'));
  try {
    const snapshot = await buildPriceSnapshot({ downloadDirectory });
    await outputFile(join(AWS_PRICE_INFO_GENERATED_FOLDER_PATH, 'aws-prices.json.gz'), encodePriceSnapshot(snapshot));
    await outputFile(
      join(AWS_PRICE_INFO_GENERATED_FOLDER_PATH, 'prices.json'),
      JSON.stringify(generateAwsPricingJson(snapshot.products))
    );
    logSuccess(`Price files generated from ${Object.keys(snapshot.products).length} products (${snapshot.createdAt}).`);
  } finally {
    await rm(downloadDirectory, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  generateAwsPricingJsonFile().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
