/** Requests to Better Auth, which the Stacktape API serves under `<api>/auth`, and reading what they answer. */

const REQUEST_TIMEOUT_MS = 30_000;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const CONNECTION_FAILURE =
  /fetch failed|unable to connect|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ConnectionRefused|ConnectionClosed|socket|network/i;

/** Whether a failed request never reached the API or got no answer from it, as opposed to an answer saying no. */
export const isNetworkFailure = (error: unknown): boolean => {
  for (let current = error, depth = 0; current !== undefined && current !== null && depth < 5; depth += 1) {
    if (!(current instanceof Error)) return false;
    const code = (current as { code?: unknown }).code;
    if (current.name === 'AbortError' || current.name === 'TimeoutError') return true;
    if (CONNECTION_FAILURE.test(current.message) || (typeof code === 'string' && CONNECTION_FAILURE.test(code))) {
      return true;
    }
    current = current.cause;
  }
  return false;
};

export const authUrl = (endpoint: string, path: string) => `${endpoint.replace(/\/+$/, '')}/auth${path}`;

/** A request to Better Auth's routes: a POST of `body`, or a GET without one. Answers of any status resolve. */
export const requestAuth = async (
  url: string,
  {
    body,
    headers = {},
    signal
  }: { body?: Record<string, unknown>; headers?: Record<string, string>; signal?: AbortSignal } = {}
) => {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = text === '' ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json, headers: response.headers };
};

/** A short, printable reason from an error answer, for the person to quote when asking for help. */
export const describeAnswer = (status: number, json: unknown): string => {
  const parts = isRecord(json)
    ? [json.error, json.error_description, json.message].filter(
        (part): part is string => typeof part === 'string' && part !== ''
      )
    : [];
  const described = parts.length === 0 ? `HTTP ${status}` : parts.join(': ');
  return described.replace(/[^\x20-\x7E]/g, '').slice(0, 200);
};
