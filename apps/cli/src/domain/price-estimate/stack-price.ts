import type { StacktapeConfig } from '@stacktape/config';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { withTimeout } from '@utils/misc';
import {
  getStpTemplateS3Key,
  PRICE_BASELINE_UNKNOWN_METADATA_KEY
} from '../deployment-artifact-manager/artifact-names';
import { computeDeployPrice, DEPLOY_PRICE_SCHEMA_VERSION, type DeployPriceV1, type GlobalAlarm } from './deploy-price';
import { formatDeployPrice } from './format';
import type { LoadedPriceSnapshot } from './snapshot';

/** The deployed configuration is read from the deployment bucket within this time, retries included, or not compared. */
export const DEPLOYED_CONFIG_READ_TIMEOUT_MS = 4000;
/** Once a command needs the estimate, it waits at most this long more, then goes on without it. */
export const PRICE_ESTIMATE_WAIT_MS = 5000;

const describeError = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().replace(/\.$/, '');

export type StackPriceEstimate = {
  /** The estimate, or a `problem` when it failed or took too long. Never rejects. */
  result: () => Promise<DeployPriceV1>;
  /** Milliseconds from the start until the estimate was ready, and how long `result` waited for it. */
  timing: () => { totalMs?: number; waitedMs?: number };
};

/**
 * Starts pricing a stack's new configuration against its deployed version. Call it as soon as the configuration and
 * the stack's release are known: it runs while the deploy builds, reads only the deployment bucket, with a time limit,
 * and prices with the bundled prices.
 */
export const startStackPriceEstimate = ({
  config,
  region,
  sharedNetwork,
  deployedSharedNetwork,
  bucketName,
  deployedVersion,
  skipComparisonReason,
  deployedTemplate,
  globalAlarms,
  suggestSleepFor,
  readDeployedConfig,
  loadPrices,
  readTimeoutMs = DEPLOYED_CONFIG_READ_TIMEOUT_MS,
  waitMs = PRICE_ESTIMATE_WAIT_MS,
  now = Date.now
}: {
  config: StacktapeConfig;
  region: string;
  sharedNetwork?: boolean;
  /** The deployed template runs in the shared non-production network. */
  deployedSharedNetwork?: boolean;
  bucketName: string;
  /** The release that runs now; undefined for a stack that is being created. */
  deployedVersion: string | null | undefined;
  /** Why the deployed version must not be compared, such as a stack a failed deploy left half updated. */
  skipComparisonReason?: string;
  /** The deployed CloudFormation template; a rollback marks in it a release whose stored configuration is unknown. */
  deployedTemplate?: { Metadata?: Record<string, unknown> };
  /** The Console's global alarms for this stage. */
  globalAlarms?: GlobalAlarm[];
  /** The stage to suggest sleep to, when it may sleep and has no `sleep`. */
  suggestSleepFor?: string;
  /** Tests replace the S3 read and the price loading. */
  readDeployedConfig?: (input: { version: string; abortSignal: AbortSignal }) => Promise<string | undefined>;
  loadPrices?: () => Promise<LoadedPriceSnapshot>;
  readTimeoutMs?: number;
  waitMs?: number;
  now?: () => number;
}): StackPriceEstimate => {
  const startedAt = now();
  let readyAt: number | undefined;
  let waitedMs: number | undefined;
  const stopReading = new AbortController();
  const read =
    readDeployedConfig ??
    (async ({ version, abortSignal }) =>
      (await awsSdkManager.s3.getObjectIfExists({ bucketName, s3Key: getStpTemplateS3Key(version), abortSignal }))
        ?.body);
  const work = Promise.resolve()
    .then(() =>
      computeDeployPrice({
        newConfig: config,
        region,
        sharedNetwork,
        deployedSharedNetwork,
        deployedVersion: deployedVersion ?? undefined,
        skipComparisonReason:
          skipComparisonReason ??
          (deployedVersion && deployedTemplate?.Metadata?.[PRICE_BASELINE_UNKNOWN_METADATA_KEY] === deployedVersion
            ? `The rollback that created ${deployedVersion} could not store its configuration, so the deployed configuration is not known.`
            : undefined),
        globalAlarms,
        suggestSleepFor,
        ...(loadPrices ? { loadPrices } : {}),
        readDeployedConfig: (version) => {
          return withTimeout(
            read({ version, abortSignal: stopReading.signal }),
            readTimeoutMs,
            `the deployment bucket did not answer within ${readTimeoutMs / 1000} s`,
            () => stopReading.abort()
          );
        }
      })
    )
    .catch((error: unknown): DeployPriceV1 => ({
      schemaVersion: DEPLOY_PRICE_SCHEMA_VERSION,
      problem: describeError(error)
    }))
    .finally(() => {
      readyAt = now();
    });
  return {
    result: () => {
      const waitStartedAt = now();
      return withTimeout(work, waitMs, `it took longer than ${waitMs / 1000} s`, () => stopReading.abort())
        .catch((error: unknown): DeployPriceV1 => ({
          schemaVersion: DEPLOY_PRICE_SCHEMA_VERSION,
          problem: describeError(error)
        }))
        .finally(() => {
          waitedMs = now() - waitStartedAt;
        });
    },
    timing: () => ({ totalMs: readyAt === undefined ? undefined : readyAt - startedAt, waitedMs })
  };
};

/** Prints the estimate. Formatting problems print one line instead; they never reach the command. */
export const printStackPrice = (
  tui: { info: (message: string) => void; debug?: (message: string) => void },
  price: DeployPriceV1,
  estimate?: StackPriceEstimate
) => {
  let lines: string[];
  try {
    lines = formatDeployPrice(price);
  } catch (error) {
    lines = [`Could not estimate the price: ${describeError(error)}.`];
  }
  try {
    tui.info(lines.join('\n'));
    const timing = estimate?.timing();
    if (timing?.waitedMs !== undefined) {
      tui.debug?.(
        `Price estimate: ready after ${timing.totalMs ?? '?'} ms, the command waited ${timing.waitedMs} ms for it.`
      );
    }
  } catch {
    // Output that cannot be printed is not worth failing the command for.
  }
};
