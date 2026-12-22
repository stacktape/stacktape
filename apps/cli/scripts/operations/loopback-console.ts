import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { CurrentUserAndOrgDataResponse } from '@stacktape/console-api/api-key';
import { isRecord } from '@utils/misc';

/**
 * The Stacktape API procedures a day-2 CLI command reaches, answered on loopback the way the Console's tRPC batch
 * endpoint answers them (`/stacktape-api/<procedures>?batch=1`). Only the configured API key is accepted, except by the
 * anonymous procedures. Unknown procedures fail with NOT_FOUND and are recorded.
 *
 * Better Auth's routes under `/stacktape-api/auth/*` (the device authorization flow `stacktape login` uses) answer
 * only when a scenario registers them with `onAuth`; the request body is parsed as JSON and recorded.
 */

export const LOOPBACK_API_KEY = 'stp-operations-loopback-key';
export const OFFLINE_ACCOUNT_ID = '111122223333';

const TRPC_ERROR_CODES: Record<string, number> = {
  UNAUTHORIZED: -32001,
  FORBIDDEN: -32003,
  NOT_FOUND: -32004,
  INTERNAL_SERVER_ERROR: -32603
};
const TRPC_HTTP_STATUS: Record<string, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INTERNAL_SERVER_ERROR: 500
};

export type ConsoleCall = { procedure: string; input: unknown };
export type ConsoleHandler = (input: unknown) => unknown | Promise<unknown>;
export type AuthCall = { path: string; body: unknown };
type AuthAnswer = { status: number; body: unknown; headers?: Record<string, string> };
export type AuthHandler = (
  body: unknown,
  request: { headers: IncomingMessage['headers'] }
) => AuthAnswer | Promise<AuthAnswer>;

/** Procedures of the anonymous tRPC surface: they are answered without an API key. */
const ANONYMOUS_PROCEDURES = new Set(['exchangeTokenForApiKey', 'stackPriceEstimation']);

export class ConsoleProcedureError extends Error {
  constructor(
    readonly code: keyof typeof TRPC_ERROR_CODES,
    message: string
  ) {
    super(message);
  }
}

export const developerIdentity = ({
  projectName,
  role = 'OWNER',
  accountId = OFFLINE_ACCOUNT_ID
}: {
  projectName: string;
  role?: string;
  accountId?: string;
}): CurrentUserAndOrgDataResponse => ({
  user: { id: 'user_operations', name: 'Operations Tester', email: 'operations@example.test' },
  organization: { id: 'org_operations', name: 'Operations Org', role },
  connectedAwsAccounts: [
    {
      id: 'acc_operations',
      organizationId: 'org_operations',
      name: 'operations-account',
      awsAccountId: accountId,
      state: 'ACTIVE',
      primaryRegions: ['eu-west-1'],
      defaultRegion: 'eu-west-1',
      connectionMode: 'BASIC',
      securityScanning: 'OFF'
    }
  ],
  projects: [
    {
      id: 'prj_operations',
      organizationId: 'org_operations',
      name: projectName,
      configPath: null,
      defaultRegion: 'eu-west-1'
    }
  ],
  permissions: ['deployments:deploy', 'deployments:delete-non-production'],
  isProjectScoped: false
});

const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
};

export type LoopbackConsole = {
  endpoint: string;
  calls: ConsoleCall[];
  authCalls: AuthCall[];
  unexpected: string[];
  on: (procedure: string, handler: ConsoleHandler) => void;
  /** Answers `POST <endpoint>/auth<path>`, for example `/device/token`, or a GET with `GET /device`. */
  onAuth: (path: string, handler: AuthHandler) => void;
  close: () => Promise<void>;
};

/** Starts the configured Console procedures on a random loopback port. */
export const startLoopbackConsole = async ({ identity }: { identity: CurrentUserAndOrgDataResponse }) => {
  const handlers = new Map<string, ConsoleHandler>([
    ['currentUserAndOrgData', () => identity],
    ['recordStackOperation', () => ({ success: true })]
  ]);
  const calls: ConsoleCall[] = [];
  const authCalls: AuthCall[] = [];
  const authHandlers = new Map<string, AuthHandler>();
  const unexpected: string[] = [];
  const sockets = new Set<Socket>();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (!url.pathname.startsWith('/stacktape-api/')) {
      unexpected.push(request.url ?? '/');
      response.writeHead(403, { 'content-type': 'text/plain' });
      response.end('Outbound requests are refused in this scenario.');
      return;
    }
    if (url.pathname.startsWith('/stacktape-api/auth/')) {
      const path = url.pathname.slice('/stacktape-api/auth'.length);
      const text = await readBody(request);
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Recorded as the raw text: a scenario asserting on the body sees what was sent.
      }
      authCalls.push({ path, body });
      const handler = authHandlers.get(request.method === 'POST' ? path : `${request.method} ${path}`);
      if (!handler) {
        unexpected.push(`${request.method} ${url.pathname}`);
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'not_found' }));
        return;
      }
      const answer = await handler(body, { headers: request.headers });
      response.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
      response.end(JSON.stringify(answer.body));
      return;
    }
    const procedures = decodeURIComponent(url.pathname.replace(/^\/stacktape-api\//, '')).split(',');
    const rawInput = request.method === 'POST' ? await readBody(request) : (url.searchParams.get('input') ?? '{}');
    const batchInput = JSON.parse(rawInput || '{}') as Record<string, unknown>;
    const apiKey = request.headers.stp_api_key;
    const items = await Promise.all(
      procedures.map(async (procedure, index) => {
        const input = batchInput[String(index)];
        calls.push({ procedure, input });
        const fail = (code: keyof typeof TRPC_ERROR_CODES, message: string) => ({
          status: TRPC_HTTP_STATUS[code],
          item: {
            error: { message, code: TRPC_ERROR_CODES[code], data: { code, httpStatus: TRPC_HTTP_STATUS[code] } }
          }
        });
        if (apiKey !== LOOPBACK_API_KEY && !ANONYMOUS_PROCEDURES.has(procedure)) {
          return fail('UNAUTHORIZED', 'Invalid API key.');
        }
        const handler = handlers.get(procedure);
        if (!handler) {
          unexpected.push(procedure);
          return fail('NOT_FOUND', `No procedure ${procedure}.`);
        }
        try {
          return { status: 200, item: { result: { data: (await handler(input)) ?? null } } };
        } catch (error) {
          if (error instanceof ConsoleProcedureError) return fail(error.code, error.message);
          return fail('INTERNAL_SERVER_ERROR', String(error));
        }
      })
    );
    const status = items.every(({ status: itemStatus }) => itemStatus === items[0].status) ? items[0].status : 207;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(items.map(({ item }) => item)));
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    endpoint: `http://127.0.0.1:${port}/stacktape-api`,
    calls,
    authCalls,
    unexpected,
    on: (procedure, handler) => {
      handlers.set(procedure, handler);
    },
    onAuth: (path, handler) => {
      authHandlers.set(path, handler);
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      })
  } satisfies LoopbackConsole;
};

/** The Better Auth session token the loopback device flow hands out. Distinctive, so a leak is found by one search. */
export const LOOPBACK_SESSION_TOKEN = 'better-auth-session-loopback-secret';
export const LOOPBACK_DEVICE_CODE = 'device-code-loopback-secret';
export const LOOPBACK_USER_CODE = 'WDJB-MJHT';
export const LOOPBACK_VERIFICATION_URI = 'https://console.stacktape.test/device';

/**
 * What the token endpoint answers to each poll, in order; the last answer repeats. `approve` returns the session
 * token, `unavailable` is a 503 without an OAuth error, and the rest are the RFC 8628 error codes.
 */
export type DevicePollAnswer =
  | 'authorization_pending'
  | 'slow_down'
  | 'expired_token'
  | 'access_denied'
  | 'approve'
  | 'unavailable';

/**
 * Registers Better Auth's device authorization routes on a loopback Console, answering polls from a script. A poll
 * that is not shaped as RFC 8628 requires (grant type, client ID, the issued device code) is refused with
 * `invalid_request`, so a scenario sees a client that sends the wrong request.
 */
export const scriptDeviceAuthorization = (
  api: LoopbackConsole,
  { answers, interval = 0.05, expiresIn = 120 }: { answers: DevicePollAnswer[]; interval?: number; expiresIn?: number }
) => {
  // When each poll arrived, on the monotonic clock: tests compare the time between polls, and the wall clock can step
  // back by seconds on a loaded machine.
  const polls: number[] = [];
  api.onAuth('/device/code', (body) => {
    const clientId = (body as { client_id?: unknown } | null)?.client_id;
    if (clientId !== 'stacktape-cli') return { status: 400, body: { error: 'invalid_client' } };
    return {
      status: 200,
      body: {
        device_code: LOOPBACK_DEVICE_CODE,
        user_code: LOOPBACK_USER_CODE,
        verification_uri: LOOPBACK_VERIFICATION_URI,
        verification_uri_complete: `${LOOPBACK_VERIFICATION_URI}?user_code=${LOOPBACK_USER_CODE}`,
        expires_in: expiresIn,
        interval
      }
    };
  });
  api.onAuth('/device/token', (body) => {
    const request = (body ?? {}) as Record<string, unknown>;
    if (
      request.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code' ||
      request.client_id !== 'stacktape-cli' ||
      request.device_code !== LOOPBACK_DEVICE_CODE
    ) {
      return { status: 400, body: { error: 'invalid_request' } };
    }
    const answer = answers[Math.min(polls.length, answers.length - 1)];
    polls.push(performance.now());
    if (answer === 'approve') {
      return { status: 200, body: { access_token: LOOPBACK_SESSION_TOKEN, token_type: 'Bearer', expires_in: 300 } };
    }
    if (answer === 'unavailable') return { status: 503, body: { message: 'Service Unavailable' } };
    return { status: 400, body: { error: answer, error_description: `Loopback answer: ${answer}` } };
  });
  return { polls };
};

/** The six-digit code every loopback sign-up "emails". */
export const LOOPBACK_EMAIL_CODE = '424242';
const LOOPBACK_BROWSER_COOKIE = 'stacktape.session_token=browser-session-loopback-secret';

/**
 * Registers Better Auth's email routes on a loopback Console, with what decides the answer in production: an address
 * that already has an account signs up without saying so, an unconfirmed one cannot sign in, a code counts only with
 * the password of the sign-up, and a session cookie counts only with an Origin. Approving the device code of a
 * signed-in person needs that cookie. `accounts` changes as people sign up.
 */
export const scriptEmailAccounts = (
  api: LoopbackConsole,
  {
    accounts = new Map(),
    passwordProblem
  }: {
    accounts?: Map<string, { password: string; isConfirmed: boolean; needsSecondFactor?: boolean }>;
    /** Refuses a sign-up's password, as the check against leaked passwords does. */
    passwordProblem?: { code: string; message: string };
  } = {}
) => {
  const refuse = (status: number, code: string, message = code) => ({ status, body: { code, message } });
  const signedIn = {
    status: 200,
    body: { user: {} },
    headers: { 'set-cookie': `${LOOPBACK_BROWSER_COOKIE}; Path=/; HttpOnly` }
  };
  let codeAttempts = 0;
  /** Device codes a signed-in person approved. */
  let approvals = 0;

  api.onAuth('/sign-up/email', (body) => {
    const { email = '', password = '' } = textFields(body);
    if (passwordProblem) return refuse(400, passwordProblem.code, passwordProblem.message);
    if (accounts.get(email)?.isConfirmed !== true) accounts.set(email, { password, isConfirmed: false });
    codeAttempts = 0;
    return { status: 200, body: { token: null } };
  });
  api.onAuth('/sign-in/email', (body) => {
    const { email = '', password = '' } = textFields(body);
    const account = accounts.get(email);
    if (account?.password !== password) return refuse(401, 'INVALID_EMAIL_OR_PASSWORD', 'Invalid email or password');
    if (!account.isConfirmed) return refuse(403, 'EMAIL_NOT_VERIFIED', 'Email not verified');
    if (account.needsSecondFactor === true) return { status: 200, body: { twoFactorRedirect: true } };
    return signedIn;
  });
  api.onAuth('/email-otp/send-verification-otp', () => {
    codeAttempts = 0;
    return { status: 200, body: { success: true } };
  });
  api.onAuth('/email-otp/verify-email', (body) => {
    const { email = '', password = '', otp = '' } = textFields(body);
    const account = accounts.get(email);
    codeAttempts += 1;
    if (codeAttempts > 3) return refuse(403, 'TOO_MANY_ATTEMPTS', 'Too many attempts');
    if (account === undefined || otp !== LOOPBACK_EMAIL_CODE) return refuse(400, 'INVALID_OTP', 'Invalid OTP');
    if (account.password !== password) return refuse(400, 'SIGN_UP_PASSWORD_MISMATCH');
    account.isConfirmed = true;
    return signedIn;
  });

  const withSession =
    (answer: () => unknown): AuthHandler =>
    (_body, { headers }) => {
      if (headers.origin === undefined) return refuse(403, 'MISSING_OR_NULL_ORIGIN');
      if (headers.cookie !== LOOPBACK_BROWSER_COOKIE) return refuse(401, 'UNAUTHORIZED');
      return { status: 200, body: answer() };
    };
  api.onAuth(
    'GET /device',
    withSession(() => ({ status: 'pending' }))
  );
  api.onAuth(
    '/device/approve',
    withSession(() => {
      approvals += 1;
      return { success: true };
    })
  );
  api.onAuth(
    '/sign-out',
    withSession(() => ({ success: true }))
  );
  return { accounts, approvals: () => approvals };
};

/** The text fields of a request body. A field of another type, or a body that is not an object, reads as absent. */
const textFields = (body: unknown): Partial<Record<string, string>> =>
  isRecord(body)
    ? Object.fromEntries(
        Object.entries(body).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      )
    : {};

export const LOOPBACK_WINDOW_CODE = 'window-code-loopback-secret';
export const LOOPBACK_WINDOW_ADDRESS = 'https://console.stacktape.test/auth/cli/start';

/**
 * Registers the sign-in window's routes on a loopback Console: `/cli/authorize` keeps what the CLI asked for, and
 * `/cli/token` gives the session token once, for the code `returnAddress` hands out and the verifier of its challenge.
 * `returnAddress` is the address the Console would send the window to after the person signed in, or said no.
 */
export const scriptWindowSignIn = (
  api: LoopbackConsole,
  { providers = ['google', 'github'], expiresIn = 600 }: { providers?: string[]; expiresIn?: number } = {}
) => {
  let asked: Partial<Record<string, string>> | undefined;
  let isCodeValid = false;
  const refuse = (error: string) => ({ status: 400, body: { error, error_description: `Loopback answer: ${error}` } });

  api.onAuth('/cli/authorize', (body) => {
    const request = textFields(body);
    if (
      request.client_id !== 'stacktape-cli' ||
      request.code_challenge_method !== 'S256' ||
      !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/sign-in\/return$/.test(request.redirect_uri ?? '')
    ) {
      return refuse('invalid_request');
    }
    if (request.provider !== undefined && !providers.includes(request.provider)) return refuse('provider_unavailable');
    asked = request;
    return {
      status: 200,
      body: { url: `${LOOPBACK_WINDOW_ADDRESS}?through=${request.provider ?? 'console'}`, expires_in: expiresIn }
    };
  });
  api.onAuth('/cli/token', (body) => {
    const { code, code_verifier: verifier = '', redirect_uri: redirectUri, grant_type: grantType } = textFields(body);
    const isRight =
      isCodeValid &&
      code === LOOPBACK_WINDOW_CODE &&
      grantType === 'authorization_code' &&
      asked !== undefined &&
      redirectUri === asked.redirect_uri &&
      createHash('sha256').update(verifier).digest('base64url') === asked.code_challenge;
    isCodeValid = false;
    return isRight
      ? { status: 200, body: { access_token: LOOPBACK_SESSION_TOKEN, token_type: 'Bearer', expires_in: 600 } }
      : refuse('invalid_grant');
  });
  return {
    asked: () => asked,
    /** The address the window arrives at. `error` is the reason the Console gives instead of a code. */
    returnAddress: ({ error, state = asked?.state }: { error?: string; state?: string } = {}) => {
      isCodeValid = error === undefined;
      const result: Record<string, string> = error === undefined ? { code: LOOPBACK_WINDOW_CODE } : { error };
      return `${String(asked?.redirect_uri)}?${new URLSearchParams({ ...result, state: state ?? '' })}`;
    }
  };
};
