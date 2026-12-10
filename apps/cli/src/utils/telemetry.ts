import type { StacktapeArgs, StacktapeCommand } from 'src/config/cli/types';
import { randomUUID } from 'node:crypto';
import type { ProductAnalyticsEventMap } from '@stacktape/analytics/events';
import { ANALYTICS_EVENTS, getCommonEventProperties } from '@stacktape/analytics/events';
import {
  getPostHogEnvironment,
  getPostHogIngestionHost,
  POSTHOG_PRODUCTION_PROJECT_TOKEN
} from '@stacktape/analytics/posthog';
import {
  redactErrorTelemetryText,
  sanitizeErrorForTelemetry,
  sanitizeExceptionTelemetryValue,
  sanitizeTelemetryValue
} from '@stacktape/analytics/privacy';
import { PostHog } from 'posthog-node';
import { globalStateManager } from '@application-services/global-state-manager';
import { IS_DEV, IS_TELEMETRY_DISABLED } from '@config';
import { getTimeSinceProcessStart } from '@utils/misc';
import { canHandOffTelemetry, handOffTelemetryRequest } from '@utils/telemetry-sender';
import { getStacktapeVersion } from '@utils/versioning';
import { getTimeZone, isCiEnvironment, toAccountFreeTelemetryProperties } from '@utils/telemetry-allowlist';
import { getRunContextProperties, hasReportableErrorMessage, toTelemetryErrorMessage } from '@utils/telemetry-context';

const explicitProjectToken = process.env.POSTHOG_PROJECT_TOKEN || process.env.STP_POSTHOG_PROJECT_TOKEN;
const version = (() => {
  try {
    return getStacktapeVersion();
  } catch {
    // STACKTAPE_VERSION is injected by the dev/release bundlers and is intentionally absent in source-level tests.
    return 'dev';
  }
})();
const environment = getPostHogEnvironment({
  explicitEnvironment: process.env.POSTHOG_ENVIRONMENT || process.env.STP_POSTHOG_ENVIRONMENT,
  version,
  isDevelopment: IS_DEV
});
const projectToken = explicitProjectToken || (environment === 'production' ? POSTHOG_PRODUCTION_PROJECT_TOKEN : null);
const telemetryEnabled = !IS_TELEMETRY_DISABLED && Boolean(projectToken);
const fallbackDistinctId = `cli:${randomUUID()}`;

/**
 * posthog-node rewrites frame paths relative to the working directory, which turns the executable's fixed
 * `/$bunfs/root/stacktape` into `../../$bunfs/root/stacktape` with one `../` per directory level. Frames without a
 * source map would then differ by the user's directory, and the path would reveal its depth.
 */
const restoreExecutableFramePaths = (properties: Record<string, any> | undefined) => {
  for (const exception of properties?.$exception_list ?? []) {
    for (const frame of exception?.stacktrace?.frames ?? []) {
      if (typeof frame.filename === 'string') {
        frame.filename = frame.filename.replace(/^(?:\.\.\/)+(\$bunfs\/)/, '/$1');
      }
    }
  }
  return properties;
};

const posthogOptions: ConstructorParameters<typeof PostHog>[1] = {
  host: process.env.POSTHOG_HOST || process.env.STP_POSTHOG_HOST || getPostHogIngestionHost(environment),
  flushAt: 1,
  flushInterval: 0,
  requestTimeout: 1500,
  // posthog-node turns GeoIP off by default. The project derives the country and city from the IP address and then
  // discards the address.
  disableGeoip: false,
  before_send: (event) =>
    event
      ? ({
          ...event,
          properties:
            event.event === '$exception'
              ? sanitizeExceptionTelemetryValue(restoreExecutableFramePaths(event.properties))
              : sanitizeTelemetryValue(event.properties)
        } as typeof event)
      : null
};

const posthogClient = telemetryEnabled ? new PostHog(projectToken!, posthogOptions) : null;

/**
 * Builds a request exactly as the shared client does, then hands it to the detached telemetry sender instead of
 * sending it (`utils/telemetry-sender.ts`). Uncompressed, so the request passes to the sender as text; the sender makes
 * the one attempt.
 */
const createHandOffClient = () =>
  new PostHog(projectToken!, {
    ...posthogOptions,
    disableCompression: true,
    fetchRetryCount: 0,
    fetch: async (url, { headers, body }) => {
      if (typeof body === 'string') handOffTelemetryRequest({ url, headers, body });
      return new Response(null, { status: 200 });
    }
  });

let accountFreeNoticeShown = false;

/** The first-run notice was shown, now or in an earlier run, so telemetry without an account may be sent. */
export const markTelemetryNoticeShown = () => {
  accountFreeNoticeShown = true;
};

/** Whether anything may be sent, and under which rules. Without an API key: the allowlist, never in CI. */
const telemetryMode = (): 'signed-in' | 'account-free' | 'off' => {
  if (!globalStateManager.isAccountFree) return 'signed-in';
  return accountFreeNoticeShown && !isCiEnvironment() ? 'account-free' : 'off';
};

/** Whether the CLI would report anonymous usage without an account, and so has to show the first-run notice. */
export const accountFreeTelemetryWouldSend = () => telemetryEnabled && !isCiEnvironment();

/** The identity events are attributed to, exported for feature modules that capture their own. */
export const getTelemetryIdentity = () => getIdentity();

const getIdentity = () => {
  const userId = globalStateManager.userData?.id;
  const organizationId = globalStateManager.organizationData?.id;
  return {
    distinctId: userId || globalStateManager.systemId || fallbackDistinctId,
    hasIdentifiedUser: Boolean(userId),
    groups: organizationId ? { organization: organizationId } : undefined
  };
};

const getCommonProperties = () => getCommonEventProperties({ app: 'cli', environment, version });

const toCaptureMessage = <TEvent extends keyof ProductAnalyticsEventMap>(
  distinctId: string,
  event: TEvent,
  properties: ProductAnalyticsEventMap[TEvent],
  options: { processPersonProfile?: boolean }
) => {
  const props: Record<string, any> = { ...getCommonProperties(), ...properties };
  if (options.processPersonProfile === false) {
    props.$process_person_profile = false;
  }
  return { distinctId, event, properties: props };
};

export const capturePostHogEvent = <TEvent extends keyof ProductAnalyticsEventMap>(
  distinctId: string,
  event: TEvent,
  properties: ProductAnalyticsEventMap[TEvent],
  options: { processPersonProfile?: boolean } = {}
) => {
  // Feature events carry more than the allowlist; only the command's completion is reported without an account.
  if (telemetryMode() !== 'signed-in') return;
  posthogClient?.capture(toCaptureMessage(distinctId, event, properties, options));
};

export const identifyPostHogUser = (distinctId: string, properties: Record<string, any> = {}) => {
  if (telemetryMode() !== 'signed-in') return;
  posthogClient?.identify({ distinctId, properties: sanitizeTelemetryValue(properties) as Record<string, any> });
};

export const aliasPostHogUser = (distinctId: string, alias: string) => {
  if (telemetryMode() !== 'signed-in') return;
  if (distinctId !== alias) posthogClient?.alias({ distinctId, alias });
};

export const flushPostHog = async () => {
  try {
    await posthogClient?.flush();
  } catch {
    // Telemetry must never make a CLI operation fail.
  }
};

/**
 * The completion report of a command. By default the exit does not wait for it: the detached sender posts it after the
 * CLI has exited. `waitForDelivery` sends it from this process and waits, for exits that end the CLI's own process tree;
 * so does a CLI run from source. Either way, events captured earlier in the command that are still being sent, such as
 * login's alias and identify, are waited for.
 */
export const reportTelemetryEvent = async ({
  outcome,
  error,
  args,
  command,
  invocationId,
  waitForDelivery = false
}: {
  outcome: string;
  /**
   * The failure the user saw. Sent only for a signed-in user, masked like a crash report, and only for categories that
   * do not quote the user's configuration, code or command output.
   */
  error?: { category: string; message: string };
  args: StacktapeArgs;
  command: StacktapeCommand;
  invocationId: string;
  waitForDelivery?: boolean;
}) => {
  const mode = telemetryMode();
  if (!posthogClient || mode === 'off') return;
  const { distinctId, hasIdentifiedUser, groups } = getIdentity();
  const normalizedOutcome =
    outcome === 'SUCCESS' ? 'success' : outcome === 'USER_INTERRUPTION' ? 'user_interruption' : 'error';

  const message =
    mode === 'account-free'
      ? accountFreeCompletionMessage({ distinctId, command, outcome: normalizedOutcome, errorCode: outcome })
      : toCaptureMessage(
          distinctId,
          ANALYTICS_EVENTS.cliCommandCompleted,
          {
            command,
            args_keys: args ? Object.keys(args).sort() : null,
            duration_ms: getTimeSinceProcessStart(),
            outcome: normalizedOutcome,
            ...(normalizedOutcome === 'error' ? { error_code: outcome } : {}),
            ...(normalizedOutcome === 'error' && error
              ? {
                  error_category: error.category,
                  ...(hasReportableErrorMessage(error.category)
                    ? { error_message: toTelemetryErrorMessage(redactErrorTelemetryText(error.message)) }
                    : {})
                }
              : {}),
            ...getRunContextProperties(),
            locale: Intl.DateTimeFormat().resolvedOptions().locale,
            timezone: getTimeZone(),
            platform: process.platform,
            invocation_id: invocationId,
            ...(groups ? { $groups: groups } : {})
          },
          // only create person profiles for identified users
          { processPersonProfile: hasIdentifiedUser }
        );
  if (waitForDelivery || !canHandOffTelemetry()) {
    posthogClient.capture(message);
  } else {
    await createHandOffClient().captureImmediate(message);
  }

  return flushPostHog();
};

/** The completion event without an account: only allowlisted fields, attributed to the random install ID. */
const accountFreeCompletionMessage = ({
  distinctId,
  command,
  outcome,
  errorCode
}: {
  distinctId: string;
  command: StacktapeCommand;
  outcome: 'success' | 'user_interruption' | 'error';
  errorCode: string;
}) => ({
  distinctId,
  event: ANALYTICS_EVENTS.cliCommandCompleted,
  properties: {
    ...toAccountFreeTelemetryProperties({
      ...getCommonProperties(),
      command,
      outcome,
      ...(outcome === 'error' ? { error_code: errorCode } : {}),
      platform: process.platform,
      arch: process.arch,
      is_ci: isCiEnvironment(),
      timezone: getTimeZone()
    }),
    // PostHog adds the country and city it derives from the sender's IP address, then discards the address.
    $process_person_profile: false
  }
});

declare const STACKTAPE_ERROR_TRACKING_CHUNK_ID: string | undefined;

/**
 * Tells posthog-node which uploaded source map describes this executable's frames: it attaches the chunk ID registered
 * for a stack to every frame from the same file. Release builds define the ID and upload the map
 * (`writeErrorTrackingSourceMap` in `scripts/release/build-cli-sources.ts`); other builds leave it empty.
 */
const registerErrorTrackingChunk = () => {
  const chunkId = typeof STACKTAPE_ERROR_TRACKING_CHUNK_ID === 'string' ? STACKTAPE_ERROR_TRACKING_CHUNK_ID : '';
  const stack = new Error().stack;
  if (!chunkId || !stack) return;
  const registry = globalThis as { _posthogChunkIds?: Record<string, string> };
  registry._posthogChunkIds ??= {};
  registry._posthogChunkIds[stack] = chunkId;
};

export const reportErrorToPostHog = async ({
  error,
  args,
  command,
  invocationId,
  mechanism
}: {
  error: unknown;
  args?: StacktapeArgs | null;
  command?: StacktapeCommand;
  invocationId?: string;
  mechanism: 'command_handler' | 'uncaught_exception' | 'unhandled_rejection';
}) => {
  // An exception carries its message and stack, which can name the user's files and resources.
  if (!posthogClient || telemetryMode() !== 'signed-in') return null;

  registerErrorTrackingChunk();
  const errorTrackingId = randomUUID();
  const { distinctId, hasIdentifiedUser, groups } = getIdentity();
  try {
    await posthogClient.captureExceptionImmediate(sanitizeErrorForTelemetry(error), distinctId, {
      ...getCommonProperties(),
      error_tracking_id: errorTrackingId,
      mechanism,
      command,
      invocation_id: invocationId,
      platform: process.platform,
      runtime_version: process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.versions.node}`,
      ...getRunContextProperties(),
      ...(args ? { args_keys: Object.keys(args).sort() } : {}),
      ...(groups ? { $groups: groups } : {}),
      ...(!hasIdentifiedUser ? { $process_person_profile: false } : {})
    });
    return errorTrackingId;
  } catch {
    return null;
  }
};
