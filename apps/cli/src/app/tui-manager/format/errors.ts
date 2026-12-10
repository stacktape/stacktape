import { wrapLine } from './text';

export type ErrorDisplayData = {
  errorType: string;
  message: string;
  hints?: string[];
  stackTrace?: string;
  userStackTrace?: string;
  errorDetails?: { title: string; codeFrame?: string };
  errorTrackingId?: string;
  isExpected?: boolean;
};

export type StackError = {
  errorMessage: string;
  hints?: string[];
};

const ERROR_TYPE_LABELS: Record<string, string> = {
  API_KEY: 'API Key Error',
  API_SERVER: 'API Server Error',
  AWS_ACCOUNT: 'AWS Account Error',
  BUDGET: 'Budget Error',
  CLI: 'CLI Error',
  CONFIG: 'Configuration Error',
  CONFIG_GENERATION: 'Config Generation Error',
  CONFIG_VALIDATION: 'Config Validation Error',
  CONFIRMATION_REQUIRED: 'Confirmation Required',
  CONTAINER: 'Container Error',
  CREDENTIALS: 'Credentials Error',
  DIRECTIVE: 'Directive Error',
  DOCKER: 'Docker Error',
  DOMAIN_MANAGEMENT: 'Domain Management Error',
  EXISTING_STACK: 'Existing Stack Error',
  INPUT: 'Input Error',
  MISSING_OUTPUT: 'Missing Output Error',
  MISSING_PREREQUISITE: 'Missing Prerequisite',
  NON_EXISTING_RESOURCE: 'Resource Not Found',
  NON_EXISTING_STACK: 'Stack Not Found',
  NOT_YET_IMPLEMENTED: 'Not Yet Implemented',
  PACKAGING_CONFIG: 'Packaging Config Error',
  PARAMETER: 'Parameter Error',
  RELEASE_COMMAND: 'Release Command Error',
  RUNTIME: 'Runtime Error',
  SCRIPT: 'Script Error',
  SOURCE_CODE: 'Source Code Error',
  STACK: 'Stack Error',
  STACK_MONITORING: 'Stack Monitoring Error',
  SUBSCRIPTION_REQUIRED: 'Subscription Required',
  FREE_PLAN_LIMIT: 'Free Plan Limit Reached',
  SYNC_BUCKET: 'Bucket Sync Error',
  UNSUPPORTED_RESOURCE: 'Unsupported Resource'
};

const getErrorLabel = (errorType: string): string => {
  return ERROR_TYPE_LABELS[errorType] || `${errorType.replace(/_/g, ' ')} Error`;
};

const renderInlineCode = (
  text: string,
  colorize: (color: string, text: string) => string,
  makeBold: (text: string) => string
) => text.replace(/`([^`\n]+)`/g, (_match, content: string) => colorize('cyan', makeBold(content)));

export const renderErrorToString = (
  error: ErrorDisplayData,
  colorize: (color: string, text: string) => string,
  makeBold: (text: string) => string,
  /** The terminal width to wrap the message and the hints to; undefined (no terminal) leaves them unwrapped. */
  width?: number
): string => {
  const lines: string[] = [];
  const typeLabel = error.isExpected === false ? 'Unexpected Error' : getErrorLabel(error.errorType);

  lines.push('');
  lines.push(colorize('red', `[x] ${typeLabel}`));
  lines.push('');
  for (const messageLine of error.message.split('\n')) {
    lines.push(...wrapLine(renderInlineCode(messageLine, colorize, makeBold), width));
  }

  if (error.errorDetails) {
    lines.push('');
    lines.push(makeBold(colorize('red', '▌ Error details')));
    lines.push(makeBold(`  ${error.errorDetails.title}`));
    if (error.errorDetails.codeFrame) {
      lines.push('');
      for (const frameLine of error.errorDetails.codeFrame.split('\n')) {
        lines.push(`  ${colorize('gray', '│')} ${frameLine}`);
      }
    }
  } else if (error.userStackTrace) {
    lines.push('');
    lines.push(makeBold('Stack trace in your code:'));
    lines.push(colorize('cyan', error.userStackTrace));
  }

  const hints = error.hints || [];
  if (hints.length > 0) {
    lines.push('');
    lines.push(colorize('blue', makeBold('Hints:')));
    for (const hint of hints) {
      lines.push(...wrapLine(`  ${colorize('gray', '→')} ${renderInlineCode(hint, colorize, makeBold)}`, width));
    }
  }

  if (error.stackTrace) {
    lines.push('');
    lines.push(makeBold('Stack trace:'));
    lines.push(colorize('gray', error.stackTrace));
  }

  if (error.errorTrackingId) {
    lines.push('');
    lines.push(colorize('gray', `Error ID: ${error.errorTrackingId}`));
  }

  return lines.join('\n');
};

const cleanErrorMessage = (message: string): string => {
  let cleaned = message;
  cleaned = cleaned.replace(/\s*\(RequestToken:[^,]+,\s*HandlerErrorCode:[^)]+\)/gi, '');
  cleaned = cleaned.replace(/\s*\(RequestToken:[^)]+\)/gi, '');
  cleaned = cleaned.replace(/\s*\(HandlerErrorCode:[^)]+\)/gi, '');
  const handlerMatch = cleaned.match(/^Resource handler returned message:\s*"([\s\S]+)"\.?\s*$/);
  if (handlerMatch) {
    cleaned = handlerMatch[1];
  }
  cleaned = cleaned.replace(
    /\s*\(Service:[^,]+,\s*Status Code:\s*\d+,\s*Request ID:[^,]+,\s*SDK Attempt Count:\s*\d+\)/gi,
    ''
  );
  cleaned = cleaned.replace(/\s*\(Service:[^)]+\)/gi, '');
  cleaned = cleaned.replace(/\s*\(SDK Attempt Count:\s*\d+\)/gi, '');
  cleaned = cleaned.replace(/[ \t]{2,}/g, ' ').trim();
  return cleaned;
};

const parseErrorMessage = (message: string): { resource?: string; context?: string; error: string } => {
  const cleaned = cleanErrorMessage(message);

  const partOfMatch = cleaned.match(/^Resource\s+(\S+)\s+\(part of\s+([^)]+)\):\s*([\s\S]+)$/);
  if (partOfMatch) {
    return {
      resource: partOfMatch[1],
      context: partOfMatch[2],
      error: partOfMatch[3]
    };
  }

  const resourceMatch = cleaned.match(/^Resource\s+(\S+):\s*([\s\S]+)$/);
  if (resourceMatch) {
    return {
      resource: resourceMatch[1],
      error: resourceMatch[2]
    };
  }

  return { error: cleaned };
};

export const renderStackErrorsToString = (
  errors: StackError[],
  colorize: (color: string, text: string) => string
): string => {
  if (errors.length === 0) return '';

  const lines: string[] = [];

  errors.forEach((error, index) => {
    const parsed = parseErrorMessage(error.errorMessage);

    let header = colorize('red', `${index + 1}.`);
    if (parsed.resource) {
      header += ` ${parsed.resource}`;
      if (parsed.context) {
        header += ` (in ${parsed.context})`;
      }
    }
    lines.push(header);

    const errorLines = parsed.error.split('\n');
    for (const line of errorLines) {
      lines.push(`   ${line}`);
    }

    if (index < errors.length - 1) {
      lines.push('');
    }
  });

  return lines.join('\n');
};
