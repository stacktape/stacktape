import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StacktapeConfig } from '@stacktape/config';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { stringify } from 'yaml';
import bundledSnapshotPath from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import type { DeployPriceV1 } from './deploy-price';
import { loadPriceSnapshotUncached, type LoadedPriceSnapshot } from './snapshot';
import { printStackPrice, startStackPriceEstimate } from './stack-price';

/**
 * Rule 1 of the cost features: the estimate never fails, blocks or noticeably slows a deploy, a diff or a rollback.
 * Each failure is injected at its step; the command always gets a result, within the time limit, and the estimate of
 * the new configuration is exactly what it is without the failure.
 */
const newConfig = {
  resources: {
    api: {
      type: 'worker-service',
      properties: {
        packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } },
        resources: { cpu: 0.25, memory: 512 }
      }
    }
  }
} as unknown as StacktapeConfig;

let directory: string;
let prices: LoadedPriceSnapshot;
let baseline: DeployPriceV1;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'stacktape-stack-price-'));
  prices = await loadPriceSnapshotUncached({
    url: 'off',
    cacheFile: join(directory, 'none'),
    bundledPath: bundledSnapshotPath
  });
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  baseline = await startStackPriceEstimate({
    config: newConfig,
    region: 'eu-west-1',
    bucketName: 'deployment-bucket',
    deployedVersion: 'v000007',
    loadPrices: async () => prices,
    readDeployedConfig: async () => stringify(newConfig)
  }).result();
});
afterAll(async () => {
  await chmod(join(directory, 'read-only'), 0o700).catch(() => undefined);
  await rm(directory, { recursive: true, force: true });
});

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

/** Reads through the real S3 client path, with `getObjectIfExists` answering as S3 would. */
const s3Answers = (
  answer: (input: { abortSignal?: AbortSignal }) => Promise<{ etag: string; body: string } | undefined>
) => {
  const spy = spyOn(awsSdkManager.s3, 'getObjectIfExists').mockImplementation((input) => answer(input));
  restore = () => spy.mockRestore();
  return spy;
};

const estimateWith = (options: Partial<Parameters<typeof startStackPriceEstimate>[0]>) =>
  startStackPriceEstimate({
    config: newConfig,
    region: 'eu-west-1',
    bucketName: 'deployment-bucket',
    deployedVersion: 'v000007',
    loadPrices: async () => prices,
    readTimeoutMs: 200,
    waitMs: 1000,
    ...options
  });

const expectUnchangedEstimate = (price: DeployPriceV1) => {
  expect(baseline.comparison?.change.fixedDeltaUsd).toBe(0);
  expect(price.estimate).toEqual(baseline.estimate!);
  expect(price.prices).toEqual(baseline.prices!);
  expect(price.problem).toBeUndefined();
};

describe('a failure at any step leaves the command’s result unchanged', () => {
  test('malformed YAML in the stored configuration', async () => {
    s3Answers(async () => ({ etag: '"e"', body: 'resources: [unclosed' }));
    const price = await estimateWith({}).result();
    expectUnchangedEstimate(price);
    expect(price.noComparisonReason).toBe(
      'The stored configuration of v000007 cannot be priced: it is not valid YAML.'
    );
  });

  test('a stored configuration that is missing', async () => {
    s3Answers(async () => undefined);
    const price = await estimateWith({}).result();
    expectUnchangedEstimate(price);
    expect(price.noComparisonReason).toBe(
      'The configuration of the deployed version v000007 is not in the deployment bucket.'
    );
  });

  test('access denied to the deployment bucket', async () => {
    s3Answers(async () => {
      throw Object.assign(new Error('Failed to get object from bucket deployment-bucket. Access Denied'), {
        name: 'AccessDenied'
      });
    });
    const price = await estimateWith({}).result();
    expectUnchangedEstimate(price);
    expect(price.noComparisonReason).toBe(
      'The deployed configuration could not be read: Failed to get object from bucket deployment-bucket. Access Denied.'
    );
  });

  test('a deployment bucket that does not answer: the read is aborted at its time limit', async () => {
    let aborted = false;
    s3Answers(
      ({ abortSignal }) =>
        new Promise((_, reject) =>
          abortSignal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          })
        )
    );
    const started = performance.now();
    const price = await estimateWith({}).result();
    expect(performance.now() - started).toBeLessThan(900);
    expect(aborted).toBe(true);
    expectUnchangedEstimate(price);
    expect(price.noComparisonReason).toBe(
      'The deployed configuration could not be read: the deployment bucket did not answer within 0.2 s.'
    );
  });

  test('a price download that hangs and a corrupt cached copy: the bundled prices are used in time', async () => {
    const cacheFile = join(directory, 'cache', 'aws-prices.json.gz');
    await mkdir(join(directory, 'cache'), { recursive: true });
    await writeFile(cacheFile, 'corrupt snapshot');
    const started = performance.now();
    const price = await estimateWith({
      readDeployedConfig: async () => stringify(newConfig),
      loadPrices: () =>
        loadPriceSnapshotUncached({
          url: 'https://prices.example/v1/aws-prices.json.gz',
          cacheFile,
          bundledPath: bundledSnapshotPath,
          downloadTimeoutMs: 200,
          fetchImpl: (async () => new Promise<Response>(() => undefined)) as unknown as typeof fetch
        })
    }).result();
    expect(performance.now() - started).toBeLessThan(900);
    expect(price.estimate).toEqual(baseline.estimate!);
    expect(price.prices?.source).toBe('bundled');
    expect(price.prices?.downloadProblem).toBe('the price download took longer than 0.2 s');
    expect(price.comparison?.change.fixedDeltaUsd).toBe(0);
  });

  test('a corrupt published snapshot and an unwritable cache directory', async () => {
    const readOnly = join(directory, 'read-only');
    await mkdir(readOnly, { recursive: true });
    await chmod(readOnly, 0o500);
    const price = await estimateWith({
      readDeployedConfig: async () => stringify(newConfig),
      loadPrices: () =>
        loadPriceSnapshotUncached({
          url: 'https://prices.example/v1/aws-prices.json.gz',
          cacheFile: join(readOnly, 'cache', 'aws-prices.json.gz'),
          bundledPath: bundledSnapshotPath,
          fetchImpl: (async () => new Response('not a snapshot')) as unknown as typeof fetch
        })
    }).result();
    expect(price.estimate).toEqual(baseline.estimate!);
    expect(price.prices?.source).toBe('bundled');
    expect(price.prices?.downloadProblem).toBe(
      'The price snapshot is not usable: it is not a gzip file, or it is truncated.'
    );
  });

  test('prices that never load: the command waits at most its limit and gets one reason', async () => {
    const estimate = estimateWith({ loadPrices: () => new Promise(() => undefined), waitMs: 200 });
    const started = performance.now();
    const price = await estimate.result();
    expect(performance.now() - started).toBeLessThan(900);
    expect(price).toEqual({ schemaVersion: 1, problem: 'it took longer than 0.2 s' });
    const printed: string[] = [];
    printStackPrice({ info: (line) => printed.push(line) }, price, estimate);
    expect(printed).toEqual(['Could not estimate the price: it took longer than 0.2 s.']);
  });

  test('output that cannot be formatted or printed never reaches the command', () => {
    const printed: string[] = [];
    const broken = { schemaVersion: 1, estimate: { fixed: null }, prices: { asOf: 'x' } } as unknown as DeployPriceV1;
    expect(() => printStackPrice({ info: (line) => printed.push(line) }, broken)).not.toThrow();
    expect(printed).toHaveLength(1);
    expect(printed[0]).toStartWith('Could not estimate the price: ');
    expect(() =>
      printStackPrice(
        {
          info: () => {
            throw new Error('terminal closed');
          }
        },
        baseline
      )
    ).not.toThrow();
  });

  test('the command learns how long it waited, for the debug log', async () => {
    const estimate = estimateWith({ readDeployedConfig: async () => stringify(newConfig) });
    await estimate.result();
    const { totalMs, waitedMs } = estimate.timing();
    expect(totalMs).toBeNumber();
    expect(waitedMs).toBeNumber();
    const debug: string[] = [];
    printStackPrice({ info: () => undefined, debug: (line) => debug.push(line) }, baseline, estimate);
    expect(debug[0]).toMatch(/^Price estimate: ready after \d+ ms, the command waited \d+ ms for it\.$/);
  });
});
