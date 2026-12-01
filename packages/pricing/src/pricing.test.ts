import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parsePricingCsvFile, refreshPricingTable } from './internal/pricing';
import { createPriceSnapshot } from './snapshot';
let fixtureDirectory: string;
beforeAll(async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'stacktape-pricing-csv-'));
});
afterAll(async () => {
  await rm(fixtureDirectory, { force: true, recursive: true });
});
test('parses AWS CSV headers, product names, regions, and metadata', async () => {
  const fixturePath = join(fixtureDirectory, 'AmazonEC2.csv');
  await writeFile(
    fixturePath,
    [
      'format version',
      'disclaimer',
      'publication date',
      'version',
      'offer code',
      [
        'Service Code',
        'Product Family',
        'Instance Type',
        'Location Type',
        'Operating System',
        'Price Description',
        'Term Type',
        'Region Code',
        'Unit',
        'Price Per Unit',
        'Currency',
        'vCPU',
        'Memory',
        'Physical Processor'
      ].join(','),
      [
        'AmazonEC2',
        'Compute Instance',
        't4g.small',
        'AWS Region',
        'Linux',
        'Linux On Demand',
        'OnDemand',
        'eu-west-1',
        'Hrs',
        '0.0168',
        'USD',
        '2',
        '2 GiB',
        'AWS Graviton2'
      ].join(',')
    ].join('\n')
  );

  await expect(parsePricingCsvFile(fixturePath)).resolves.toEqual({
    'EC2-instance-t4g.small-Linux': {
      'eu-west-1': {
        ADDITIONAL_METADATA: {
          burstable: false,
          cpuArchitecture: 'ARM',
          memory: '2 GiB',
          vCpu: '2'
        },
        currency: 'USD',
        pricePerUnit: '0.0168',
        unit: 'Hrs'
      }
    }
  });
});

test('handles quoted commas, escaped quotes, blank columns, and a multi-name RDS product', async () => {
  const fixturePath = join(fixtureDirectory, 'AmazonRDS.csv');
  await writeFile(
    fixturePath,
    [
      'format version',
      'disclaimer',
      'publication date',
      'version',
      'offer code',
      [
        'Service Code',
        'Product Family',
        'Location Type',
        'Purchase Option',
        'Database Engine',
        'Usage Type',
        'Volume Type',
        'Deployment Option',
        'Storage',
        'Price Description',
        'Region Code',
        'Unit',
        'Price Per Unit',
        'Currency'
      ].join(','),
      [
        'AmazonRDS',
        'Database Storage',
        'AWS Region',
        '',
        'Any',
        'Aurora:StorageUsage',
        'General Purpose-Aurora',
        'Single-AZ',
        '',
        '"Storage, with ""quoted"" detail"',
        'eu-central-1',
        'GB-Mo',
        '0.10',
        'USD'
      ].join(',')
    ].join('\n')
  );

  await expect(parsePricingCsvFile(fixturePath)).resolves.toEqual({
    'RDS-gp2-storage-aurora-mysql': {
      'eu-central-1': {
        currency: 'USD',
        pricePerUnit: '0.10',
        unit: 'GB-Mo'
      }
    },
    'RDS-gp2-storage-aurora-postgresql': {
      'eu-central-1': {
        currency: 'USD',
        pricePerUnit: '0.10',
        unit: 'GB-Mo'
      }
    }
  });
});

test('reads the zonal NAT Gateway from the EC2 offer, not its regional or provisioned-bandwidth variants', async () => {
  const prices = await parsePricingCsvFile(join(import.meta.dir, 'fixtures', 'regional', 'AmazonEC2-nat.csv'));
  expect(Object.keys(prices).toSorted()).toEqual(['VPC-nat-gateway', 'VPC-nat-gateway-data']);
  expect(prices['VPC-nat-gateway']['eu-west-1']).toEqual({
    currency: 'USD',
    pricePerUnit: '0.0480000000',
    unit: 'Hrs'
  });
  expect(prices['VPC-nat-gateway']['us-east-1']).toEqual({
    currency: 'USD',
    pricePerUnit: '0.0450000000',
    unit: 'Hrs'
  });
  expect(prices['VPC-nat-gateway-data']['ap-south-1']).toEqual({
    currency: 'USD',
    pricePerUnit: '0.0560000000',
    unit: 'GB'
  });
});

test('keeps Aurora Serverless v1 and v2 capacity apart', async () => {
  const prices = await parsePricingCsvFile(join(import.meta.dir, 'fixtures', 'regional', 'AmazonRDS-serverless.csv'));
  expect(prices['RDS-serverless-V2-aurora-postgresql']['eu-west-1'].pricePerUnit).toBe('0.1400000000');
  expect(prices['RDS-serverless-aurora-postgresql']['eu-west-1'].pricePerUnit).toBe('0.0700000000');
});

test('reads ARM, provisioned, durable and CloudWatch prices', async () => {
  const lambda = await parsePricingCsvFile(join(import.meta.dir, 'fixtures', 'regional', 'AWSLambda.csv'));
  const cloudWatch = await parsePricingCsvFile(join(import.meta.dir, 'fixtures', 'regional', 'AmazonCloudWatch.csv'));
  expect(lambda['Lambda-execution-time-arm']['eu-west-1'].pricePerUnit).toBe('0.0000133334');
  expect(lambda['Lambda-execution-time']['eu-west-1'].pricePerUnit).toBe('0.0000166667');
  expect(lambda['Lambda-provisioned-concurrency']['eu-west-1'].pricePerUnit).toBe('0.0000046460');
  expect(lambda['Lambda-durable-operations']['us-east-1'].pricePerUnit).toBe('0.0000080000');
  expect(cloudWatch['CloudWatch-alarm']['eu-west-1']).toEqual({
    currency: 'USD',
    pricePerUnit: '0.1000000000',
    unit: 'Alarms'
  });
  expect(cloudWatch['CloudWatch-logs-ingestion']['eu-west-1'].pricePerUnit).toBe('0.5700000000');
});

test('a refresh validates every price before it writes the table, so a partial one changes nothing (review P1-12)', async () => {
  const written: string[][] = [];
  const refresh = refreshPricingTable({
    dynamoDbTableName: 'prices',
    downloadDirectory: 'unused',
    // Every offer but one: the CSV of the others is missing, as when a download fails half-way.
    dependencies: {
      downloadPricing: async ({ awsServiceOfferCode }) =>
        awsServiceOfferCode === 'AmazonECS'
          ? parsePricingCsvFile(join(import.meta.dir, 'fixtures', 'regional', 'AmazonECS.csv'))
          : {},
      writePrices: async ({ prices }) => {
        written.push(Object.keys(prices));
        return [];
      }
    },
    validate: (products) => createPriceSnapshot({ products, createdAt: new Date() })
  });
  await expect(refresh).rejects.toThrow('so the refresh that produced it was partial');
  expect(written).toEqual([]);
});
