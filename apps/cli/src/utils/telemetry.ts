import type { StacktapeArgs, StacktapeCommand } from 'src/config/cli/types';
import type { PageCrash } from 'src/init/server/page-crash';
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
import { cliCommands } from 'src/config/cli/commands';
import { publicCommandName } from 'src/config/cli/public-names';
import { globalStateManager } from '@application-services/global-state-manager';
import { IS_DEV, IS_TELEMETRY_DISABLED } from '@config';
import { errorTrackingChunkIdOf, executableFilesInStack } from '@utils/error-tracking-chunks';
import { getTimeSinceProcessStart } from '@utils/misc';
import { canHandOffTelemetry, handOffTelemetryRequest } from '@utils/telemetry-sender';
import { getStacktapeVersion } from '@utils/versioning';
import { getTimeZone, toAccountFreeTelemetryProperties } from '@utils/telemetry-allowlist';
import {
  detectCiProvider,
  getConfigResourceProperties,
  getFailureProperties,
  getRunContextProperties,
  hasReportableErrorMessage,
  isInternalRun,
  toTelemetryErrorMessage
} from '@utils/telemetry-context';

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
/** Identifies this run in events without an account. The CLI's own invocation ID can come from the environment. */
const accountFreeInvocationId = randomUUID();

/**
 * posthog-node rewrites frame paths relative to the working directory, which turns the executable's fixed
 * `/$bunfs/root/stacktape` into `../../$bunfs/root/stacktape` with one `../` per directory level. Frames without a
 * source map would then differ by the user's directory, and the path would reveal its depth.
 */
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;
const restoreExecutableFramePaths = (properties: Record<string, unknown> | undefined) => {
  for (const exception of listOf(properties?.$exception_list)) {
    const stacktrace = isObject(exception) && 'stacktrace' in exception ? exception.stacktrace : undefined;
    for (const frame of listOf(isObject(stacktrace) && 'frames' in stacktrace ? stacktrace.frames : undefined)) {
      if (isObject(frame) && 'filename' in frame && typeof frame.filename === 'string') {
        frame.filename = frame.filename.replace(/^(?:\.\.\/)+(\$bunfs\/)/, '/$1');
      }
    }
  }
  return properties;
};

/**
 * The command as people type it, such as `aws call`. A known command name replaces the masked one, because masking takes
 * the second word of `secret get` for a secret. Anything else can be what the user typed, so it stays as masked.
 */
const getPublicCommandProperty = (command: unknown) => {
  const id = cliCommands.find((name) => name === command);
  return id ? { command: publicCommandName(id) } : {};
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
          properties: {
            ...((event.event === '$exception'
              ? sanitizeExceptionTelemetryValue(restoreExecutableFramePaths(event.properties))
              : sanitizeTelemetryValue(event.properties)) as object),
            ...getPublicCommandProperty(event.properties?.command),
            // Here rather than where events are built, so that no event can miss it.
            ...(isInternalRun({ rememberedOnMachine: globalStateManager.persistedState?.internalMachine })
              ? { internal: true }
              : {})
          }
        } as typeof event)
      : null
};

const posthogClient = telemetryEnabled ? new PostHog(projectToken!, posthogOptions) : null;

/**
 * Builds a request exactly as the shared client does, then hands it to the detached telemetry sender instead of
 * sending it (`utils/telemetry-sender.ts`). Uncompressed, so the request passes to the sender as text; the sender makes
 * the one attempt. What is captured before `flush` goes out as one request.
 */
const createHandOffClient = () =>
  new PostHog(projectToken!, {
    ...posthogOptions,
    flushAt: 20,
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

const runsInCi = () => detectCiProvider() !== undefined;

/** Whether anything may be sent, and under which rules. Without an API key: the allowlist, never in CI. */
const telemetryMode = (): 'signed-in' | 'account-free' | 'off' => {
  if (!globalStateManager.isAccountFree || globalStateManager.telemetryReporter) return 'signed-in';
  return accountFreeNoticeShown && !runsInCi() ? 'account-free' : 'off';
};

/** Whether the CLI would report anonymous usage without an account, and so has to show the first-run notice. */
export const accountFreeTelemetryWouldSend = () => telemetryEnabled && !runsInCi();

const getIdentity = () => {
  const { userData, organizationData, telemetryReporter } = globalStateManager;
  const userId = userData?.id ?? telemetryReporter?.userId;
  const organizationId = organizationData?.id ?? telemetryReporter?.organizationId;
  return {
    distinctId: userId || globalStateManager.systemId || fallbackDistinctId,
    hasIdentifiedUser: Boolean(userId),
    groups: organizationId ? { organization: organizationId } : undefined
  };
};

const getCommonProperties = () => getCommonEventProperties({ app: 'cli', environment, version });

/** The event as this run may send it, or undefined when it may not. Without an account, reduced to the allowlist. */
const toCaptureMessage = <TEvent extends keyof ProductAnalyticsEventMap>(
  event: TEvent,
  properties: ProductAnalyticsEventMap[TEvent]
) => {
  const mode = telemetryMode();
  if (mode === 'off') return undefined;
  const { distinctId, hasIdentifiedUser, groups } = getIdentity();
  if (mode === 'account-free') {
    const allowed = toAccountFreeTelemetryProperties(event, {
      ...getCommonProperties(),
      ...properties,
      invocation_id: accountFreeInvocationId
    });
    // PostHog adds the country and city it derives from the sender's IP address, then discards the address.
    return allowed && { distinctId, event, properties: { ...allowed, $process_person_profile: false } };
  }
  return {
    distinctId,
    event,
    properties: {
      ...getCommonProperties(),
      ...properties,
      ...(groups ? { $groups: groups } : {}),
      // only create person profiles for identified users
      ...(hasIdentifiedUser ? {} : { $process_person_profile: false })
    }
  };
};

/**
 * Sends what `capture` captures. By default nothing waits for it: the detached sender posts it. `waitForDelivery` sends
 * it from this process and waits, for exits that end the CLI's own process tree; so does a CLI run from source.
 */
const deliver = async (capture: (client: PostHog) => void, { waitForDelivery }: { waitForDelivery: boolean }) => {
  if (!posthogClient) return;
  try {
    const client = waitForDelivery || !canHandOffTelemetry() ? posthogClient : createHandOffClient();
    capture(client);
    await client.flush();
  } catch {
    // Telemetry must never make a CLI operation fail.
  }
};

/** Reports something that happened during a command, under the rules that apply to this run. */
export const captureTelemetryEvent = async <TEvent extends keyof ProductAnalyticsEventMap>(
  event: TEvent,
  properties: ProductAnalyticsEventMap[TEvent],
  { waitForDelivery = false }: { waitForDelivery?: boolean } = {}
) => {
  const message = toCaptureMessage(event, properties);
  if (message) await deliver((client) => client.capture(message), { waitForDelivery });
};

/**
 * The signed-in user to link this machine's install ID to, the first time a command has loaded them; PostHog then
 * counts what the install sent before the sign-in as theirs. Never in CI, where every run can have a new install ID.
 */
const takeUserToLink = async () => {
  const user = globalStateManager.userData;
  if (!user || telemetryMode() !== 'signed-in' || runsInCi()) return undefined;
  try {
    return (await globalStateManager.rememberTelemetryLink(user.id)) ? user : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The completion report of a command, and with it the one-time link of this install to the signed-in user. See
 * `deliver` for `waitForDelivery`.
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
   * The failure the user saw. Its message is sent only for a signed-in user, masked like a crash report, and only for
   * categories that do not quote the user's configuration, code or command output. `thrown` is the error as it was
   * thrown, which names the AWS error code, and `phase` the deployment phase it ended.
   */
  error?: { category: string; message: string; thrown?: unknown; phase?: string };
  /** Null when reading it failed, for example when the CLI failed before it read its arguments. */
  args: StacktapeArgs | null;
  command: StacktapeCommand | null;
  invocationId: string | null;
  waitForDelivery?: boolean;
}) => {
  if (!posthogClient) return;
  const normalizedOutcome =
    outcome === 'SUCCESS' ? 'success' : outcome === 'USER_INTERRUPTION' ? 'user_interruption' : 'error';
  const message = toCaptureMessage(ANALYTICS_EVENTS.cliCommandCompleted, {
    command,
    args_keys: args ? Object.keys(args).sort() : null,
    duration_ms: getTimeSinceProcessStart(),
    outcome: normalizedOutcome,
    ...(normalizedOutcome === 'error' ? { error_code: outcome } : {}),
    ...(normalizedOutcome === 'error' && error
      ? {
          error_category: error.category,
          ...getFailureProperties({ error: error.thrown, phase: error.phase }),
          ...(hasReportableErrorMessage(error.category)
            ? { error_message: toTelemetryErrorMessage(redactErrorTelemetryText(error.message)) }
            : {})
        }
      : {}),
    ...getRunContextProperties(),
    ...getConfigResourceProperties(command),
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    timezone: getTimeZone(),
    platform: process.platform,
    invocation_id: invocationId
  });
  if (!message) return;
  const userToLink = await takeUserToLink();
  await deliver(
    (client) => {
      if (userToLink) {
        client.alias({ distinctId: userToLink.id, alias: globalStateManager.systemId });
        client.identify({ distinctId: userToLink.id, properties: { email: userToLink.email, name: userToLink.name } });
      }
      client.capture(message);
    },
    { waitForDelivery }
  );
};

declare const STACKTAPE_ERROR_TRACKING_CHUNK_ID: string | undefined;

/**
 * Tells posthog-node which uploaded source map describes each of the executable's files in `error`'s stack: it attaches
 * the chunk ID registered for a stack to every frame from the same file. Release builds define the build's ID and upload
 * the maps (`writeErrorTrackingSourceMaps` in `scripts/release/build-cli-sources.ts`); other builds leave it empty.
 */
const registerErrorTrackingChunks = (error: Error) => {
  const buildId = typeof STACKTAPE_ERROR_TRACKING_CHUNK_ID === 'string' ? STACKTAPE_ERROR_TRACKING_CHUNK_ID : '';
  if (!buildId) return;
  const registry = globalThis as { _posthogChunkIds?: Record<string, string> };
  registry._posthogChunkIds ??= {};
  for (const { path, fileName } of executableFilesInStack(error.stack ?? '')) {
    registry._posthogChunkIds[`Error\n    at file (${path}:1:1)`] = errorTrackingChunkIdOf({ buildId, fileName });
  }
};

/**
 * Reports a crash of the init wizard's page. Only code of ours runs there, so unlike the CLI's own exceptions the type
 * and the places in our bundle are sent without an account too. The message can quote the user's project: it is sent
 * for a signed-in user only, masked.
 */
export const reportInitPageCrash = async ({
  type,
  message,
  frames,
  screen,
  stopped,
  invocationId
}: PageCrash & { invocationId: string }) => {
  const mode = telemetryMode();
  if (!posthogClient || mode === 'off') return;
  const { distinctId, hasIdentifiedUser, groups } = getIdentity();
  const isSignedIn = mode === 'signed-in';
  await deliver(
    (client) =>
      client.capture({
        distinctId,
        event: '$exception',
        properties: {
          ...getCommonProperties(),
          $exception_list: [
            {
              type,
              value: isSignedIn && message ? message : `The init page crashed on "${screen}"`,
              mechanism: { type: 'generic', handled: false, synthetic: false },
              stacktrace: {
                type: 'raw',
                // PostHog groups by these. `custom` frames are taken as they are: the bundle keeps its function names.
                frames: frames.map(({ functionName, file, line, column }) => ({
                  platform: 'custom',
                  lang: 'javascript',
                  function: functionName,
                  filename: `init-ui/${file}`,
                  lineno: line,
                  colno: column,
                  in_app: true,
                  resolved: true
                }))
              }
            }
          ],
          $exception_level: 'error',
          mechanism: 'init_page',
          screen,
          // The step could not be drawn; otherwise the page went on working.
          page_stopped: stopped,
          command: 'init',
          invocation_id: isSignedIn ? invocationId : accountFreeInvocationId,
          platform: process.platform,
          ...(isSignedIn && groups ? { $groups: groups } : {}),
          ...(isSignedIn && hasIdentifiedUser ? {} : { $process_person_profile: false })
        }
      }),
    // The wizard runs on, and a crash is often followed by Ctrl+C, which would end a detached sender too.
    { waitForDelivery: true }
  );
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
  command?: StacktapeCommand | null;
  invocationId?: string;
  mechanism: 'command_handler' | 'uncaught_exception' | 'unhandled_rejection';
}) => {
  // An exception carries its message and stack, which can name the user's files and resources.
  if (!posthogClient || telemetryMode() !== 'signed-in') return null;

  const errorTrackingId = randomUUID();
  const { distinctId, hasIdentifiedUser, groups } = getIdentity();
  try {
    const reported = sanitizeErrorForTelemetry(error);
    registerErrorTrackingChunks(reported);
    await posthogClient.captureExceptionImmediate(reported, distinctId, {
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
