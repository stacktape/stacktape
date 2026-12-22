import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_DEV } from '@config';
import { getRelativePath, isFileAccessible } from '@utils/fs-utils';
// stack-trace 1.0.0 is ESM-only with named exports; the namespace import works for both module
// shapes Bun resolves here.
import * as stacktrace from 'stack-trace';
import stripAnsi from 'strip-ansi';

export type ErrorCategory =
  | 'API_KEY'
  | 'CLI'
  | 'MISSING_PREREQUISITE'
  | 'EXISTING_STACK'
  | 'NON_EXISTING_STACK'
  | 'NON_EXISTING_RESOURCE'
  | 'MISSING_OUTPUT'
  | 'CONFIG_VALIDATION'
  | 'CONFIG_GENERATION'
  | 'PACKAGING'
  | 'PACKAGING_CONFIG'
  | 'DOCKER'
  | 'CONFIG'
  | 'SOURCE_CODE'
  | 'LOGIN'
  | 'QUOTA'
  | 'RELEASE_COMMAND'
  | 'DIRECTIVE'
  | 'PARAMETER'
  | 'HOOK'
  | 'FILE_ACCESS'
  | 'CREDENTIALS'
  | 'NOT_YET_IMPLEMENTED'
  | 'STACK'
  | 'DEPLOYMENT'
  | 'BUDGET'
  | 'AWS'
  | 'DOMAIN_MANAGEMENT'
  | 'CLOUDFORMATION'
  | 'STACK_MONITORING'
  | 'SYNC_BUCKET'
  | 'USERPOOL'
  | 'INPUT'
  | 'BUILD_CODE'
  | 'API_SERVER'
  | 'SCRIPT'
  | 'RAILPACK'
  | 'AWS_ACCOUNT'
  | 'LIMIT_EXCEEDED'
  | 'GUARDRAIL'
  | 'SUBSCRIPTION_REQUIRED'
  | 'FREE_PLAN_LIMIT'
  | 'SESSION_MANAGER'
  | 'UNSUPPORTED_RESOURCE'
  | 'INSTALL_DEPENDENCIES'
  | 'CONFIRMATION_REQUIRED'
  | 'DEVICE';

/** @deprecated Use ErrorCategory while legacy error call sites are migrated. */
export type ErrorType = ErrorCategory;

export type CliErrorOptions = {
  category: ErrorCategory;
  code: string;
  message: string;
  hints?: string | string[];
  cause?: unknown;
  userStackTrace?: string;
  detail?: { title: string; codeFrame?: string };
  /** Machine-readable details the command result carries with the error, such as a session that still runs. */
  data?: Record<string, unknown>;
};

export type ErrorDetails = {
  prettyStackTrace: string | null;
  originalErrorType: string;
  code: string;
  errorType: ErrorCategory | 'UNEXPECTED';
  errorTrackingId: string | null;
};

export class CliError extends Error {
  readonly category: ErrorCategory;
  readonly code: string;
  readonly hints: string[];
  readonly userStackTrace?: string;
  readonly errorDetails?: { title: string; codeFrame?: string };
  readonly data?: Record<string, unknown>;
  details?: ErrorDetails;

  // Transitional aliases for catch sites that have not moved to instanceof yet.
  readonly isExpected = true;
  readonly type: ErrorCategory;
  readonly hint?: string | string[];

  constructor({ category, code, message, hints, cause, userStackTrace, detail, data }: CliErrorOptions) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'CliError';
    this.category = category;
    this.type = category;
    this.code = code;
    this.hints = hints ? (Array.isArray(hints) ? hints : [hints]) : [];
    this.hint = hints;
    this.userStackTrace = userStackTrace;
    this.errorDetails = detail;
    this.data = data;
  }
}

/**
 * An operation that must be confirmed, in a run that cannot ask: CI, `--agent`, machine-readable output or no terminal.
 * Every such refusal has the code CONFIRMATION_REQUIRED, so automation can branch on it; only `--yes` confirms.
 */
export const confirmationRequiredError = ({ message, hints }: { message: string; hints?: string | string[] }) =>
  new CliError({ category: 'CONFIRMATION_REQUIRED', code: 'CONFIRMATION_REQUIRED', message, hints });

const isBundledStacktapeInternalFrame = (fileName: string) => {
  const normalizedFileName = fileName.replaceAll('\\', '/').replace(/^[./]+/, '');
  const bundledInternalPrefixes = ['src/', 'scripts/', 'helper-lambdas/', '@generated/'];

  return (
    bundledInternalPrefixes.some((prefix) => normalizedFileName.startsWith(prefix)) &&
    !isFileAccessible(join(process.cwd(), normalizedFileName))
  );
};

/** @deprecated Prefer CliError with a descriptive machine-readable code. */
type ExpectedErrorMetadata = {
  /** The stack operation goes on in CloudFormation after the CLI stopped waiting for it. */
  stackOperationStillRunning?: boolean;
  /** A script that ran past its deadline, and whether its process tree was stopped. */
  timedOut?: boolean;
  processTreeStopped?: boolean;
  survivingPids?: number[];
};

export class ExpectedError extends CliError {
  metadata?: ExpectedErrorMetadata;

  constructor(type: ErrorType, message: string, hint?: string | string[], metadata?: ExpectedErrorMetadata) {
    super({ category: type, code: `${type}_ERROR`, message, hints: hint });
    this.name = type;
    this.metadata = metadata;
  }
}

/**
 * The message of `error`, or, when it has none, what else tells what failed: its name and code, the messages of the
 * errors it wraps (an `AggregateError` of a connection to several addresses has no message of its own), and where it
 * was thrown. A failure must never be reported as an unknown error while the error says more.
 */
export const describeErrorWithoutMessage = (error: Error): string => {
  if (error.message) return error.message;
  const code = (error as NodeJS.ErrnoException).code;
  const inner = [
    ...((error as Partial<AggregateError>).errors ?? []),
    ...(error.cause !== undefined ? [error.cause] : [])
  ]
    .map((item) => (item instanceof Error ? describeErrorWithoutMessage(item) : String(item)))
    .filter(Boolean);
  const frame = error.stack
    ?.split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith('at '));
  return [
    `${error.name || 'Error'}${code ? ` (${code})` : ''} without a message`,
    inner.length ? `: ${[...new Set(inner)].join('; ')}` : '',
    frame ? `, thrown ${frame}` : ''
  ].join('');
};

export class UnexpectedError extends Error {
  readonly isExpected = false;
  details?: ErrorDetails;

  constructor({ error, customMessage }: { error?: unknown; customMessage?: string }) {
    const originalError = error instanceof Error ? error : error === undefined ? undefined : new Error(String(error));
    const message =
      [customMessage?.trimEnd(), originalError && describeErrorWithoutMessage(originalError)]
        .filter(Boolean)
        .join('\n') || 'Unknown error';
    super(message, originalError ? { cause: originalError } : undefined);
    this.name = originalError?.name || 'UnexpectedError';
    if (originalError) {
      // Without frames of its own, the wrapped error must not borrow this constructor's: every such error would then
      // look thrown by the error handler and fall into one error-tracking issue.
      this.stack = originalError.stack || `${this.name}: ${this.message}`;
    }
  }
}

export class UserCodeError extends CliError {
  constructor(message: string, originalError: Error, hint?: string | string[]) {
    super({
      category: 'SOURCE_CODE',
      code: 'SOURCE_CODE_LOAD_FAILED',
      message: `${message}\n${originalError.message}`,
      hints: hint,
      cause: originalError
    });
    this.stack = originalError.stack;
    const hintArray = Array.isArray(hint) ? hint : hint ? [hint] : [];
    if (originalError instanceof CliError) {
      hintArray.push(...originalError.hints);
    }
    this.hints.splice(0, this.hints.length, ...hintArray);
  }
}

export type HandledError = CliError | UnexpectedError;

/** A handled error with its details filled in, as `normalizeCliError` returns it. */
export type HandledErrorWithDetails = HandledError & { details: ErrorDetails };

/** The hints of a Stacktape error, for reports that keep an error's message and its hints apart. */
export const getErrorHints = (error: unknown): string[] | undefined =>
  error instanceof CliError && error.hints.length ? error.hints : undefined;

/** A failure with its hints, one per line, for logs and terminal output. */
export const withHintLines = (message: string, hints: string[] | undefined) =>
  hints?.length ? `${message}\n${hints.map((hint) => `Hint: ${hint}`).join('\n')}` : message;

export const getReturnableError = (error: HandledError) => {
  const details = error.details || getErrorDetails(error);
  const res = new Error();
  delete res.stack;
  res.message = stripAnsi(error.message);
  if (IS_DEV) {
    res.stack = stripAnsi(`[${details.errorType}] ${error.message}\n${details.prettyStackTrace}`);
  }
  const hints = error instanceof CliError ? error.hints : [];
  return Object.assign(res, {
    details: {
      errorId: details.errorTrackingId,
      errorType: details.errorType,
      code: details.code,
      hints: hints.length ? hints : null,
      ...(error instanceof CliError && error.data ? { data: error.data } : {})
    }
  });
};

/**
 * The path of a `file://` URL. A URL with a drive letter or a host is a Windows path. Any other one, like Lambda's
 * `file:///var/runtime/index.mjs`, is a POSIX path on every platform: Windows' `fileURLToPath` rejects it.
 */
export const filePathFromUrl = (url: string, windows = process.platform === 'win32') => {
  try {
    const { host, pathname } = new URL(url);
    if (host || /^\/[A-Za-z]:/.test(pathname)) return fileURLToPath(url, { windows });
    return decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
};

/**
 * The path of a stack frame's file as the reader can find it. A `file://` URL (Node ES modules, Lambda's runtime
 * `file:///var/runtime/index.mjs`) is read as its path first. A local file is shown relative to the working directory;
 * an absolute path that is not on this machine (`/var/task`, `/var/runtime` in a Lambda log) stays absolute, so it does
 * not look like a project file.
 */
const getFramePath = (fileName: string) => {
  let path = fileName;
  if (path.startsWith('file://')) {
    const urlPath = filePathFromUrl(path);
    if (urlPath === undefined) return { path, isLocal: false };
    path = urlPath;
  }
  if (isAbsolute(path)) {
    return isFileAccessible(path)
      ? { path: getRelativePath(path).replaceAll('\\', '/'), isLocal: true }
      : { path: path.replaceAll('\\', '/'), isLocal: false };
  }
  return { path: getRelativePath(join(process.cwd(), path)).replaceAll('\\', '/'), isLocal: true };
};

/** Frames of Node.js, of installed packages and of the Lambda runtime are not the project's code. */
const isDependencyFrame = (path: string) =>
  path.includes('node_modules') || path.includes('node:') || /(^|\/)var\/runtime\//.test(path);

const getPrettyStacktrace = (
  error: Error,
  colorizeOwnCode?: (msg: string) => string,
  colorizeDependencyCode?: (msg: string) => string
) => {
  if (!error.stack) {
    return '';
  }
  const trace = stacktrace.parse(error);
  return trace
    .filter(({ fileName, native }) => {
      if (fileName) {
        return (
          !native &&
          !fileName.startsWith('internal/') &&
          fileName !== '------' &&
          !fileName.startsWith('node:internal') &&
          fileName !== 'vm.js' &&
          !fileName.includes('bootstrap_node.js') &&
          (IS_DEV ? true : !fileName.includes('__publish-folder') && !fileName.includes('stacktape.js:1'))
        );
      }
      return false;
    })
    .map((callsite) => {
      const { fileName, lineNumber, columnNumber, functionName } = callsite;
      let adjustedFunctionName = `${functionName} `;
      if (functionName && functionName.includes('Object.')) {
        adjustedFunctionName = '';
      } else if (!functionName) {
        adjustedFunctionName = '<anonymous> ';
      }
      const framePath = getFramePath(fileName);
      const isUserCode = !isDependencyFrame(framePath.path);
      const adjustedFileName = framePath.path.replace('C:/snapshot/core/', '').replace('/snapshot/core/', '');
      const position = `(${isUserCode && framePath.isLocal ? './' : ''}${adjustedFileName}:${lineNumber}${
        columnNumber ? `:${columnNumber}` : ''
      })`;
      const res = `at ${adjustedFunctionName}${fileName ? position : ''}`;
      return isUserCode
        ? colorizeOwnCode
          ? colorizeOwnCode(res)
          : res
        : colorizeDependencyCode
          ? colorizeDependencyCode(res)
          : res;
    })
    .join('\n');
};

/**
 * Get a pretty stack trace showing only user code frames (for config errors)
 */
export const getUserCodeStackTrace = (error: Error, colorize?: (msg: string) => string): string | null => {
  if (!error.stack) {
    return null;
  }
  const trace = stacktrace.parse(error);
  const userFrames = trace
    .filter(({ fileName, native }) => {
      if (native || !fileName) return false;
      if (fileName === '------' || fileName === 'native') return false;
      if (fileName.startsWith('internal/') || fileName.startsWith('node:')) return false;
      // Only include user code, not node_modules or stacktape internals
      if (fileName.includes('node_modules')) return false;
      if (fileName.includes('stacktape/src') || fileName.includes('stacktape\\src')) return false;
      if (fileName.includes('__publish-folder') || fileName.includes('stacktape.js')) return false;
      if (isBundledStacktapeInternalFrame(fileName)) return false;
      // Filter Bun's package install cache (e.g. ~/.bun/install/cache/stacktape@x.y.z/index.js)
      const normalized = fileName.replaceAll('\\', '/');
      if (normalized.includes('/.bun/install/')) return false;
      return true;
    })
    .map((callsite) => {
      const { fileName, lineNumber, columnNumber, functionName } = callsite;
      // Format function name
      let adjustedFunctionName = '';
      if (functionName && !functionName.includes('Object.')) {
        adjustedFunctionName = `${functionName} `;
      } else if (!functionName) {
        adjustedFunctionName = '<anonymous> ';
      }

      const framePath = getFramePath(fileName);
      const position = `${framePath.isLocal ? './' : ''}${framePath.path}:${lineNumber}${columnNumber ? `:${columnNumber}` : ''}`;
      const line = `  at ${adjustedFunctionName}(${position})`;
      return colorize ? colorize(line) : line;
    });

  return userFrames.length > 0 ? userFrames.join('\n') : null;
};

export const getErrorDetails = (error: HandledError): ErrorDetails => {
  const isExpected = error instanceof CliError;
  const prettyStackTrace = IS_DEV ? getPrettyStacktrace(error) : null;
  const originalErrorType = isExpected ? '' : error.name || 'Error';
  const errorType = isExpected ? error.category : 'UNEXPECTED';
  const code = isExpected ? error.code : 'UNEXPECTED_ERROR';
  return {
    prettyStackTrace,
    originalErrorType,
    code,
    errorType,
    errorTrackingId: null
  };
};

export const attemptToGetUsefulExpectedError = (error: Error) => {
  if (`${error}`.includes('ENOSPC')) {
    return new CliError({
      category: 'DEVICE',
      code: 'DEVICE_NO_SPACE',
      message: `There seems to be no space left on the device. Error: ${error}`,
      hints: 'Please free up some space on the device and try again.',
      cause: error
    });
  }
  if (
    `${error?.message || error}`.includes(
      'Resource name not set. Make sure to add the resource to the resources object in your config.'
    )
  ) {
    return new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_VALIDATION_RESOURCE_NAME_MISSING',
      message:
        'Resource name not set. Make sure to add the resource to the resources object in your config. The resource name is automatically derived from the object key.',
      hints:
        'If you create a resource instance, assign it under config.resources (for example resources: { myApi: api }).',
      cause: error
    });
  }
  return null;
};

export const getErrorFromString = (
  errorString: string,
  format: {
    message?: (message: string) => string;
    dependencyFrame?: (frame: string) => string;
  } = {}
) => {
  let [message, ...stackArray] = errorString.split('    at');

  // Stacktape-built image
  if (message.includes('/app/index.js:')) {
    message = message.split('\n\n')[1];
  }

  const stack = stackArray.filter(Boolean).join('    at');
  const error = new Error(message);
  error.stack = `${message}\n    at${stack}`;

  // console.log(error);
  let prettyStacktrace = getPrettyStacktrace(error, undefined, format.dependencyFrame);

  if (!prettyStacktrace.endsWith('\n')) {
    prettyStacktrace += '\n';
  }
  if (!message.endsWith('\n')) {
    message += '\n';
  }

  return `\n${format.message ? format.message(message) : message}${prettyStacktrace}`;
};

// export const handleStderrData = (data, killProcessFn) => {
//   const parsedData: string = data.toString();
//   if (parsedData !== '\n') {
//     if (parsedData.includes('at ')) {
//       const err = getErrorFromString(parsedData);
//       killProcessFn('SIGTERM', { forceKillAfterTimeout: 4000 });
//       throw err;
//     }
//   }
// };

export const messageOf = (error: unknown): string | undefined => (error instanceof Error ? error.message : undefined);
