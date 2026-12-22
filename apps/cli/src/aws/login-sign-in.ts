/**
 * Signing in to AWS with a browser as a root user or an IAM user, without an access key and without the AWS CLI: the
 * OAuth 2.0 authorization code flow of AWS Sign-In for developer tools ("console credentials", what `aws login` does).
 *
 * 1. The browser opens `https://{region}.signin.aws.amazon.com/v1/authorize` with PKCE. The person signs in there as
 *    they do for the AWS web console.
 * 2. AWS sends the authorization code back: to a server on `http://127.0.0.1:{port}/oauth/callback` (same device), or
 *    as a code the person pastes (cross device, when the browser is on another computer).
 * 3. `POST /v1/token` exchanges the code, with a DPoP proof signed by a fresh P-256 key. The answer holds temporary AWS
 *    credentials, a refresh token and an ID token whose subject is the principal's ARN.
 * 4. Everything goes to `~/.aws/login/cache/{sha256(arn)}.json` in the format the AWS SDK reads and refreshes
 *    (`@aws-sdk/credential-provider-login`), and the profile names the session with `login_session = <arn>`. From then
 *    on the SDK's `fromIni` renews the credentials itself, for up to the session's length.
 *
 * Nothing here logs or returns a credential, a refresh token, the DPoP key or an authorization code: they go to the
 * cache file only. Requests name Stacktape in their User-Agent.
 */

import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { errorMessage, escapeHtml, getHomeDir, isRecord } from '@utils/misc';
import { getStacktapeVersion } from '@utils/versioning';
import { z } from 'zod';

type Environment = Record<string, string | undefined>;

export const LOGIN_CLIENT_ID = {
  sameDevice: 'arn:aws:signin:::devtools/same-device',
  crossDevice: 'arn:aws:signin:::devtools/cross-device'
} as const;

/** The only callback path AWS Sign-In accepts for the same-device client. */
const CALLBACK_PATH = '/oauth/callback';

/** Like the AWS SDK, credentials that expire within five minutes are renewed before they are used. */
const EXPIRE_WINDOW_MS = 5 * 60_000;

/** Endpoint override, for tests against a local fake of AWS Sign-In. */
export type LoginEndpoints = { signIn?: string };

/**
 * The AWS Sign-In address of a region, by partition, as the SDK's endpoint rules have it. `AWS_ENDPOINT_URL_SIGNIN`
 * overrides it, as it does for the AWS SDK's own Sign-In client.
 */
export const signInBaseUrl = (region: string, endpoints?: LoginEndpoints, environment: Environment = process.env) =>
  (endpoints?.signIn ?? environment.AWS_ENDPOINT_URL_SIGNIN)?.replace(/\/$/, '') ??
  (region.startsWith('cn-')
    ? `https://${region}.signin.amazonaws.cn`
    : region.startsWith('us-gov-')
      ? `https://${region}.signin.amazonaws-us-gov.com`
      : `https://${region}.signin.aws.amazon.com`);

const userAgent = () => {
  let version = 'dev';
  try {
    version = getStacktapeVersion() || 'dev';
  } catch {
    // Not built with a version: a source run.
  }
  return `stacktape/${version} (+https://stacktape.com)`;
};

// ---------------------------------------------------------------------------------------------------------------------
// The token cache, in the AWS SDK's format

const cachedLoginTokenSchema = z
  .object({
    accessToken: z
      .object({
        accessKeyId: z.string().min(1),
        secretAccessKey: z.string().min(1),
        sessionToken: z.string().min(1),
        accountId: z.string().min(1),
        expiresAt: z.string().min(1)
      })
      .passthrough(),
    clientId: z.string().min(1),
    refreshToken: z.string().min(1),
    dpopKey: z.string().min(1),
    signInRegion: z.string().optional()
  })
  .passthrough();

type CachedLoginToken = z.infer<typeof cachedLoginTokenSchema>;

/** Where the AWS SDK and the AWS CLI look for login sessions. */
export const loginCacheDirectory = (environment: Environment = process.env) =>
  environment.AWS_LOGIN_CACHE_DIRECTORY?.replace(/^~(?=$|[\\/])/, getHomeDir()) ??
  join(getHomeDir(), '.aws', 'login', 'cache');

export const loginTokenCachePath = (loginSession: string, environment: Environment = process.env) =>
  join(loginCacheDirectory(environment), `${createHash('sha256').update(loginSession, 'utf8').digest('hex')}.json`);

const readCachedLoginToken = async (
  loginSession: string,
  environment: Environment = process.env
): Promise<CachedLoginToken | undefined> => {
  try {
    const parsed = cachedLoginTokenSchema.safeParse(
      JSON.parse(await readFile(loginTokenCachePath(loginSession, environment), 'utf8'))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** When the cached credentials of a session expire, or undefined when there are none. Never the credentials. */
export const loginSessionExpiry = async (loginSession: string, environment: Environment = process.env) => {
  const token = await readCachedLoginToken(loginSession, environment);
  const time = token === undefined ? Number.NaN : new Date(token.accessToken.expiresAt).getTime();
  return Number.isNaN(time) ? undefined : new Date(time);
};

/** Written whole and then renamed, readable only by this user, like the AWS CLI's cache. */
const writeCachedLoginToken = async (loginSession: string, token: CachedLoginToken, environment: Environment) => {
  const path = loginTokenCachePath(loginSession, environment);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, JSON.stringify(token, null, 2), { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
};

/**
 * Makes the session's credentials usable without a browser: true when they are fresh, or when the AWS SDK renews them
 * with the refresh token (the SDK writes the renewed ones to the cache). False when there is nothing to renew with or
 * AWS refuses: the session ended, the password changed, or the permission to renew is missing.
 */
export const refreshLoginSession = async ({
  profile,
  loginSession,
  environment = process.env,
  endpoints
}: {
  profile: string;
  loginSession: string;
  environment?: Environment;
  endpoints?: LoginEndpoints;
}): Promise<boolean> => {
  const expiry = await loginSessionExpiry(loginSession, environment);
  if (expiry === undefined) return false;
  if (expiry.getTime() - Date.now() > EXPIRE_WINDOW_MS) return true;
  try {
    const { fromIni } = await import('@aws-sdk/credential-providers');
    await fromIni({
      profile,
      ignoreCache: true,
      ...(environment.AWS_CONFIG_FILE === undefined ? {} : { configFilepath: environment.AWS_CONFIG_FILE }),
      ...(environment.AWS_SHARED_CREDENTIALS_FILE === undefined
        ? {}
        : { filepath: environment.AWS_SHARED_CREDENTIALS_FILE }),
      ...(endpoints?.signIn === undefined ? {} : { clientConfig: { endpoint: endpoints.signIn } })
    })();
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// PKCE and DPoP

const base64url = (data: Buffer) => data.toString('base64url');

/** A PKCE verifier from the characters RFC 7636 allows, and its SHA-256 challenge. */
export const createPkce = () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = randomBytes(64);
  const verifier = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
};

/** A DPoP proof (RFC 9449) for one request: ES256, the public key in the header. */
export const dpopProof = ({ privateKey, method, url }: { privateKey: KeyObject; method: string; url: string }) => {
  const { x, y } = privateKey.export({ format: 'jwk' });
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: 'EC', crv: 'P-256', x, y } };
  const payload = { htm: method, htu: url, iat: Math.floor(Date.now() / 1000), jti: randomUUID() };
  const signingInput = `${base64url(Buffer.from(JSON.stringify(header)))}.${base64url(Buffer.from(JSON.stringify(payload)))}`;
  const signature = sign('sha256', Buffer.from(signingInput), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${base64url(signature)}`;
};

/** The address the browser opens. Parameters as the AWS CLI sends them. */
export const loginAuthorizeUrl = ({
  base,
  clientId,
  state,
  challenge,
  redirectUri
}: {
  base: string;
  clientId: string;
  state: string;
  challenge: string;
  redirectUri: string;
}) => {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    state,
    code_challenge_method: 'SHA-256',
    scope: 'openid',
    redirect_uri: redirectUri,
    code_challenge: challenge
  });
  return `${base}/v1/authorize?${query.toString()}`;
};

/** The claims of an ID token. Its signature is not checked: it came straight from AWS over TLS, with the credentials. */
const idTokenClaims = (idToken: string): Record<string, unknown> => {
  const payload = idToken.split('.')[1];
  if (payload === undefined) throw new Error('AWS sent an ID token that is not a JWT.');
  const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return isRecord(claims) ? claims : {};
};

/** The account of a principal ARN (`arn:aws:iam::111122223333:user/alice`, `arn:aws:iam::111122223333:root`). */
export const accountIdOfArn = (arn: string) => /^arn:[\w-]+:[\w-]*:[\w-]*:(\d{12}):/.exec(arn)?.[1];

/** A short name for the principal: the IAM user name, or `root`. */
export const principalName = (arn: string) => (/:root$/.test(arn) ? 'root' : (arn.split('/').at(-1) ?? 'aws'));

const tokenAnswerSchema = z.object({
  accessToken: z.object({
    accessKeyId: z.string().min(1),
    secretAccessKey: z.string().min(1),
    sessionToken: z.string().min(1)
  }),
  tokenType: z.string().optional(),
  expiresIn: z.number().positive(),
  refreshToken: z.string().min(1),
  idToken: z.string().min(1)
});

/** What AWS said when it refused, without anything that was sent. */
class SignInRefusal extends Error {
  constructor(
    readonly errorType: string,
    readonly errorCode: string,
    message: string
  ) {
    super(message);
  }
}

const exchangeCode = async ({
  base,
  clientId,
  code,
  verifier,
  redirectUri,
  privateKey,
  signal
}: {
  base: string;
  clientId: string;
  code: string;
  verifier: string;
  redirectUri: string;
  privateKey: KeyObject;
  signal: AbortSignal;
}) => {
  const url = `${base}/v1/token`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': userAgent(),
      DPoP: dpopProof({ privateKey, method: 'POST', url })
    },
    body: JSON.stringify({ clientId, grantType: 'authorization_code', code, codeVerifier: verifier, redirectUri }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: 'error'
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const fields: Record<string, unknown> = isRecord(body) ? body : {};
    const errorType =
      response.headers.get('x-amzn-errortype')?.split(':')[0] ??
      (typeof fields.__type === 'string'
        ? (fields.__type.split('#').at(-1) ?? fields.__type)
        : `HTTP ${response.status}`);
    throw new SignInRefusal(
      errorType,
      typeof fields.error === 'string' ? fields.error : '',
      typeof fields.message === 'string' ? fields.message : `AWS answered ${response.status}.`
    );
  }
  const parsed = tokenAnswerSchema.safeParse(body);
  if (!parsed.success) throw new Error("AWS approved the sign-in but didn't send credentials.");
  return parsed.data;
};

// ---------------------------------------------------------------------------------------------------------------------
// Signing in

/** What the person opens; `needsCode` when they must paste the code AWS shows (cross device). */
export type LoginSignInPrompt = { url: string; needsCode: boolean };

export type LoginSignInFailure = 'denied' | 'timeout' | 'cancelled' | 'permission' | 'mismatch' | 'port' | 'failed';

export type LoginSignInOutcome =
  | {
      ok: true;
      /** The principal's ARN: what the profile's `login_session` names. */
      loginSession: string;
      accountId: string;
      /** The account's home region, when AWS says it has one. */
      homeRegion?: string;
      signInRegion: string;
    }
  | { ok: false; reason: LoginSignInFailure; detail: string };

export type LoginSignIn = {
  /** Resolves once the sign-in was saved, or why it was not. Never rejects. */
  completed: Promise<LoginSignInOutcome>;
  /** Stops waiting at once. */
  cancel: () => void;
  /**
   * Cross device: the code the AWS page shows, pasted. Answers why it can't be used when it isn't one, and the sign-in
   * then keeps waiting for a good one.
   */
  submitCode: (code: string) => Promise<{ ok: true } | { ok: false; detail: string }>;
};

const FAILURE_TEXT: Record<LoginSignInFailure, string> = {
  denied: 'The sign-in was denied or cancelled in the browser.',
  timeout: "The sign-in wasn't finished in time.",
  cancelled: 'The sign-in was cancelled.',
  permission:
    'This IAM user may not sign in to developer tools with the browser. It needs the signin:AuthorizeOAuth2Access and signin:CreateOAuth2Token permissions, which AdministratorAccess includes.',
  mismatch: "The browser answered for another sign-in, so Stacktape didn't use it. Sign in again.",
  port: "Couldn't listen on 127.0.0.1 for the browser's answer: the port is in use.",
  failed: "Couldn't sign in to AWS."
};

/** The page the browser shows after it was sent back here. */
const callbackPage = (title: string, text: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width"></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;line-height:1.5;color:#1d1d1f"><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p></body></html>`;

/**
 * A server on 127.0.0.1 for the browser's answer to one sign-in. Resolves the query of the first request to the
 * callback path; the browser then shows `page` for what came of it.
 */
const startCallbackServer = async (port: number) => {
  let deliver: (query: URLSearchParams) => void = () => {};
  const answered = new Promise<URLSearchParams>((resolve) => {
    deliver = resolve;
  });
  let respond: (page: { title: string; text: string }) => void = () => {};
  const pageShown = new Promise<{ title: string; text: string }>((resolve) => {
    respond = resolve;
  });
  let used = false;
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== CALLBACK_PATH || used) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    used = true;
    deliver(url.searchParams);
    void pageShown.then(({ title, text }) => {
      response
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer'
        })
        .end(callbackPage(escapeHtml(title), escapeHtml(text)));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  return {
    redirectUri: `http://127.0.0.1:${boundPort}${CALLBACK_PATH}`,
    answered,
    respond,
    close: () => {
      server.closeAllConnections?.();
      server.close();
    }
  };
};

/** One sign-in per key at a time: a second request joins it instead of opening another browser tab. */
const running = new Map<
  string,
  { handle: LoginSignIn; prompt?: LoginSignInPrompt; listeners: Set<(prompt: LoginSignInPrompt) => void> }
>();

/**
 * Signs in through the browser and saves the session in the AWS SDK's cache. Same device: a callback server on
 * 127.0.0.1 receives the code. Cross device: `submitCode` takes the code the AWS page shows. `onPrompt` gets the address
 * to open; `openBrowser` opens it on this machine.
 */
export const startLoginSignIn = ({
  region,
  crossDevice = false,
  onPrompt,
  openBrowser,
  endpoints,
  callbackPort = 0,
  timeoutMs = 10 * 60_000,
  joinKey,
  environment = process.env
}: {
  /** Where to sign in; the refresh token works only there. */
  region: string;
  crossDevice?: boolean;
  onPrompt: (prompt: LoginSignInPrompt) => void;
  openBrowser?: (url: string) => Promise<unknown>;
  endpoints?: LoginEndpoints;
  /** 0: any free port. */
  callbackPort?: number;
  timeoutMs?: number;
  /** Requests with the same key share one sign-in (the profile being signed in to). */
  joinKey?: string;
  environment?: Environment;
}): LoginSignIn & { joined: boolean } => {
  const existing = joinKey === undefined ? undefined : running.get(joinKey);
  if (existing !== undefined) {
    existing.listeners.add(onPrompt);
    if (existing.prompt !== undefined) onPrompt(existing.prompt);
    return { ...existing.handle, joined: true };
  }
  const controller = new AbortController();
  const listeners = new Set([onPrompt]);
  let receiveCode: (code: string) => Promise<{ ok: true } | { ok: false; detail: string }> = async () => ({
    ok: false,
    detail: 'This sign-in takes no code.'
  });
  const entry: { handle: LoginSignIn; prompt?: LoginSignInPrompt; listeners: typeof listeners } = {
    listeners,
    handle: {
      completed: Promise.resolve({ ok: false, reason: 'failed', detail: FAILURE_TEXT.failed }),
      cancel: () => controller.abort(),
      submitCode: (code) => receiveCode(code)
    }
  };
  entry.handle.completed = runLoginSignIn({
    region,
    crossDevice,
    endpoints,
    callbackPort,
    timeoutMs,
    environment,
    signal: controller.signal,
    onCodeReceiver: (receiver) => {
      receiveCode = receiver;
    },
    onPrompt: (prompt) => {
      entry.prompt = prompt;
      for (const listener of listeners) listener(prompt);
      if (!prompt.needsCode) void openBrowser?.(prompt.url).catch(() => {});
    }
  }).finally(() => {
    if (joinKey !== undefined && running.get(joinKey) === entry) running.delete(joinKey);
  });
  if (joinKey !== undefined) running.set(joinKey, entry);
  return { ...entry.handle, joined: false };
};

type LoginFailed = Extract<LoginSignInOutcome, { ok: false }>;

const loginFailure = (reason: LoginSignInFailure, detail?: string): LoginFailed => ({
  ok: false,
  reason,
  detail: detail ?? FAILURE_TEXT[reason]
});

type CallbackServer = Awaited<ReturnType<typeof startCallbackServer>>;

/** An answer from the browser, or the end of waiting for one. */
type LoginAnswer = { code: string; state: string } | { error: string; description?: string } | LoginFailed;

/** Starts the server for a same-device sign-in's answer, or says why it could not. */
const listenForBrowserAnswer = async (
  callbackPort: number
): Promise<{ callback: CallbackServer } | { failed: LoginFailed }> => {
  try {
    return { callback: await startCallbackServer(callbackPort) };
  } catch (error) {
    // The server fails with the error of its `error` event, a Node system error.
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    return {
      failed:
        code === 'EADDRINUSE' || code === 'EACCES'
          ? loginFailure(
              'port',
              `Couldn't listen on 127.0.0.1:${callbackPort} for the browser's answer: the port is in use.`
            )
          : loginFailure('failed', `Couldn't wait for the browser's answer: ${errorMessage(error)}`)
    };
  }
};

/** Passes the browser's answer on: from the callback server, or from the code a person types. */
const receiveBrowserAnswer = ({
  callback,
  answer,
  onCodeReceiver
}: {
  callback: CallbackServer | undefined;
  answer: (value: LoginAnswer) => void;
  onCodeReceiver: (receiver: (code: string) => Promise<{ ok: true } | { ok: false; detail: string }>) => void;
}) => {
  if (callback !== undefined) {
    void callback.answered.then((query) => {
      const code = query.get('code');
      const returnedState = query.get('state');
      const error = query.get('error');
      if (error !== null) {
        const description = query.get('error_description');
        answer({ error, ...(description === null ? {} : { description }) });
      } else if (code !== null && returnedState !== null) answer({ code, state: returnedState });
      else answer({ error: 'invalid_request', description: "The browser's answer had no authorization code." });
    });
  } else {
    onCodeReceiver(async (typed) => {
      // The AWS page shows base64 of `state=…&code=…`.
      let query: URLSearchParams;
      try {
        query = new URLSearchParams(Buffer.from(typed.trim(), 'base64').toString('utf8'));
      } catch {
        return { ok: false, detail: "That isn't the code AWS showed. Copy all of it." };
      }
      const code = query.get('code');
      const returnedState = query.get('state');
      if (code === null || returnedState === null) {
        return { ok: false, detail: "That isn't the code AWS showed. Copy all of it." };
      }
      answer({ code, state: returnedState });
      return { ok: true };
    });
  }
};

/** The code to exchange from the browser's answer, or what an answer without a usable one comes to. */
const codeOfAnswer = (received: LoginAnswer, state: string): { code: string } | LoginFailed => {
  if ('ok' in received) return received;
  if ('error' in received) {
    return received.error === 'access_denied'
      ? loginFailure('denied')
      : loginFailure('failed', `AWS didn't finish the sign-in: ${received.description ?? received.error}`);
  }
  if (received.state !== state) return loginFailure('mismatch');
  return { code: received.code };
};

/** What a refusal from AWS Sign-In comes to. */
const refusalOutcome = (error: SignInRefusal): LoginFailed =>
  error.errorCode === 'INSUFFICIENT_PERMISSIONS'
    ? loginFailure('permission')
    : error.errorCode === 'AUTHCODE_EXPIRED'
      ? loginFailure('timeout')
      : loginFailure(
          'failed',
          `AWS refused the sign-in (${error.errorType}${error.errorCode ? ` ${error.errorCode}` : ''}): ${error.message}`
        );

/** Saves the session AWS issued in the SDK's cache and says who signed in. */
const saveLoginSession = async ({
  token,
  region,
  clientId,
  privateKey,
  environment,
  signal,
  showPage
}: {
  token: Awaited<ReturnType<typeof exchangeCode>>;
  region: string;
  clientId: string;
  privateKey: KeyObject;
  environment: Environment;
  signal: AbortSignal;
  showPage: (title: string, text: string) => void;
}): Promise<LoginSignInOutcome> => {
  const claims = idTokenClaims(token.idToken);
  const loginSession = typeof claims.sub === 'string' ? claims.sub : undefined;
  const accountId = loginSession === undefined ? undefined : accountIdOfArn(loginSession);
  if (loginSession === undefined || accountId === undefined) {
    showPage("Couldn't sign in to AWS", "AWS didn't say who signed in.");
    return loginFailure('failed', "AWS didn't say who signed in.");
  }
  if (signal.aborted) return loginFailure('cancelled');
  await writeCachedLoginToken(
    loginSession,
    {
      accessToken: {
        ...token.accessToken,
        accountId,
        expiresAt: new Date(Date.now() + token.expiresIn * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
      },
      ...(token.tokenType === undefined ? {} : { tokenType: token.tokenType }),
      clientId,
      refreshToken: token.refreshToken,
      idToken: token.idToken,
      dpopKey: privateKey.export({ type: 'sec1', format: 'pem' }).toString(),
      // Refresh tokens are regional: the SDK renews where this sign-in happened.
      signInRegion: region
    },
    environment
  );
  showPage('Signed in to AWS', 'You can close this tab and go back to Stacktape.');
  const homeRegion = typeof claims.aws_home_region === 'string' ? claims.aws_home_region : undefined;
  return {
    ok: true,
    loginSession,
    accountId,
    signInRegion: region,
    ...(homeRegion === undefined ? {} : { homeRegion })
  };
};

const runLoginSignIn = async ({
  region,
  crossDevice,
  endpoints,
  callbackPort,
  timeoutMs,
  environment,
  signal,
  onPrompt,
  onCodeReceiver
}: {
  region: string;
  crossDevice: boolean;
  endpoints: LoginEndpoints | undefined;
  callbackPort: number;
  timeoutMs: number;
  environment: Environment;
  signal: AbortSignal;
  onPrompt: (prompt: LoginSignInPrompt) => void;
  onCodeReceiver: (receiver: (code: string) => Promise<{ ok: true } | { ok: false; detail: string }>) => void;
}): Promise<LoginSignInOutcome> => {
  const base = signInBaseUrl(region, endpoints, environment);
  const state = randomUUID();
  const { verifier, challenge } = createPkce();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const clientId = crossDevice ? LOGIN_CLIENT_ID.crossDevice : LOGIN_CLIENT_ID.sameDevice;

  let callback: CallbackServer | undefined;
  if (!crossDevice) {
    const listening = await listenForBrowserAnswer(callbackPort);
    if ('failed' in listening) return listening.failed;
    callback = listening.callback;
  }
  const redirectUri = callback?.redirectUri ?? `${base}/v1/sessions/confirmation`;

  let answer: (value: LoginAnswer) => void = () => {};
  const answered = new Promise<LoginAnswer>((resolve) => {
    answer = resolve;
  });
  const timer = setTimeout(() => answer(loginFailure('timeout')), timeoutMs);
  const onAbort = () => answer(loginFailure('cancelled'));
  signal.addEventListener('abort', onAbort, { once: true });
  // Cancelled while the callback server was starting.
  if (signal.aborted) onAbort();

  receiveBrowserAnswer({ callback, answer, onCodeReceiver });

  const showPage = (title: string, text: string) => callback?.respond({ title, text });
  try {
    onPrompt({
      url: loginAuthorizeUrl({ base, clientId, state, challenge, redirectUri }),
      needsCode: crossDevice
    });
    const received = await answered;
    const usable = codeOfAnswer(received, state);
    if ('ok' in usable) {
      showPage("Couldn't sign in to AWS", usable.detail);
      return usable;
    }
    const token = await exchangeCode({
      base,
      clientId,
      code: usable.code,
      verifier,
      redirectUri,
      privateKey,
      signal
    });
    return await saveLoginSession({ token, region, clientId, privateKey, environment, signal, showPage });
  } catch (error) {
    if (signal.aborted) return loginFailure('cancelled');
    if (error instanceof SignInRefusal) {
      const outcome = refusalOutcome(error);
      showPage("Couldn't sign in to AWS", outcome.detail);
      return outcome;
    }
    const detail = `Couldn't reach AWS Sign-In in ${region}: ${errorMessage(error)}`;
    showPage("Couldn't sign in to AWS", detail);
    return loginFailure('failed', detail);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    // The browser's page is written before the server goes.
    setTimeout(() => callback?.close(), 200).unref?.();
  }
};
