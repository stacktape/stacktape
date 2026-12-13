import { scrubSensitiveText } from '@stacktape/console-api/sensitive-text';

const SENSITIVE_ASSIGNMENT =
  /\b(password|passwd|secret|token|authorization|api[_-]?key|access[_-]?key|private[_-]?key)\b(\s*[=:]\s*|\s+)((?:Bearer\s+)?[^\s,;]+)/gi;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const AWS_ACCESS_KEY_ID = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g;
const URL_CREDENTIALS = /(https?:\/\/)[^/@\s:]+:[^/@\s]+@/gi;
const URL_CONNECTION_CALLBACK_VALUE = /([?&](?:code|state|bitbucketPairingState|redirectTo)=)[^&#\s]*/gi;
const PRIVATE_KEY = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g;
const AWS_ACCOUNT_ID = /\b\d{12}\b/g;
const SENSITIVE_PROPERTY_KEY =
  /(?:password|passwd|secret|token|authorization|api[_-]?key|access[_-]?key|private[_-]?key|cookie)/i;

export const redactTelemetryText = (value: string) =>
  value
    .replace(PRIVATE_KEY, '[REDACTED_PRIVATE_KEY]')
    .replace(URL_CREDENTIALS, '$1[REDACTED]@')
    .replace(URL_CONNECTION_CALLBACK_VALUE, '$1[REDACTED]')
    .replace(SENSITIVE_ASSIGNMENT, '$1$2[REDACTED]')
    .replace(BEARER_TOKEN, 'Bearer [REDACTED]')
    .replace(AWS_ACCESS_KEY_ID, '[REDACTED_AWS_ACCESS_KEY_ID]');

/**
 * Error text gets the same masking as Stacktape Issues events (emails, IP addresses, card numbers, user home paths and
 * more token formats), plus AWS account IDs, which identify a customer in nearly every AWS error message.
 */
export const redactErrorTelemetryText = (value: string) =>
  scrubSensitiveText(redactTelemetryText(value)).replace(AWS_ACCOUNT_ID, '[REDACTED_AWS_ACCOUNT_ID]');

/**
 * posthog-js sends the project token as the `token` property of every event, and PostHog drops an event without it
 * while still answering 200. The token is public: it only names the ingestion project. Masking it with the other
 * `token` keys stopped every browser event from the Console, the docs and the website.
 */
const isPostHogProjectToken = (key: string, value: unknown) =>
  key === 'token' && typeof value === 'string' && /^phc_[A-Za-z0-9]+$/.test(value);

/**
 * posthog-js marks the docs' and the website's events with this flag. Its name contains "cookie", and PostHog refuses
 * an event whose flag is masked: HTTP 400, "event submitted with invalid cookieless mode".
 */
const isCookielessModeFlag = (key: string, value: unknown) => key === '$cookieless_mode' && typeof value === 'boolean';

const sanitizeValue = (value: unknown, redactText: (value: string) => string, seen: WeakSet<object>): unknown => {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, redactText, seen));

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isPostHogProjectToken(key, item) || isCookielessModeFlag(key, item)
        ? item
        : SENSITIVE_PROPERTY_KEY.test(key)
          ? '[REDACTED]'
          : sanitizeValue(item, redactText, seen)
    ])
  );
};

export const sanitizeTelemetryValue = (value: unknown): unknown =>
  sanitizeValue(value, redactTelemetryText, new WeakSet<object>());

export const sanitizeExceptionTelemetryValue = (value: unknown): unknown =>
  sanitizeValue(value, redactErrorTelemetryText, new WeakSet<object>());

export const sanitizeErrorForTelemetry = (error: unknown): Error => {
  const original = error instanceof Error ? error : new Error(String(error));
  const sanitized = new Error(redactErrorTelemetryText(original.message));
  sanitized.name = original.name;
  if (original.stack) sanitized.stack = redactErrorTelemetryText(original.stack);
  return sanitized;
};
