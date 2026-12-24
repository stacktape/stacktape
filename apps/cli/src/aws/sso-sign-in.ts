/**
 * Signing in to AWS IAM Identity Center (SSO) without the AWS CLI: the device authorization of the SSO OIDC service,
 * approved in a browser, and the token written where the AWS SDK and the AWS CLI read it.
 *
 * The token file is `~/.aws/sso/cache/<sha1 of key>.json`. The key is the `sso-session` name, or the start URL for a
 * profile that names `sso_start_url` itself; the fields are the ones `@aws-sdk/token-providers` reads and refreshes
 * (`accessToken`, `expiresAt`, and for a session `clientId`, `clientSecret`, `registrationExpiresAt`, `refreshToken`).
 * The SDK's own providers keep refreshing it, and someone who also uses the AWS CLI sees one sign-in.
 *
 * Nothing here logs or returns a token, a client secret or a refresh token: they go to the cache file only.
 */

import type { SSOClientConfig } from '@aws-sdk/client-sso';
import type { SSOOIDCClientConfig } from '@aws-sdk/client-sso-oidc';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errorMessage, getHomeDir, waitUnlessAborted } from '@utils/misc';
import { z } from 'zod';

type Environment = Record<string, string | undefined>;

/** The scope the AWS CLI registers an `sso-session` with; it is what makes AWS issue a refresh token. */
export const DEFAULT_SSO_SCOPES = ['sso:account:access'];

/** Like the AWS SDK, a token that expires within five minutes is renewed before it is used. */
const EXPIRE_WINDOW_MS = 5 * 60_000;

/** Where one sign-in is kept, and what to sign in to. */
export type SsoSession = {
  /** The cache key: the `sso-session` name, or the start URL of an old-style profile. */
  cacheKey: string;
  /** The `sso-session` name; absent for an old-style profile, which gets no refresh token. */
  sessionName?: string;
  startUrl: string;
  /** The region of the IAM Identity Center instance. */
  region: string;
  scopes: string[];
};

/** What a profile is, as far as signing in goes. */
export type AwsProfileSignIn =
  | { kind: 'sso'; profile: string; session: SsoSession; accountId?: string; roleName?: string }
  /** A browser sign-in as a root or IAM user (`login_session`): see `login-sign-in.ts`. */
  | { kind: 'login'; profile: string; loginSession: string; region?: string }
  | { kind: 'keys' | 'role' | 'other'; profile: string }
  | { kind: 'missing'; profile: string }
  | { kind: 'invalid'; profile: string; problem: string };

const stringField = (section: Record<string, unknown> | undefined, key: string) => {
  const value = section?.[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
};

const scopesOf = (value: string | undefined) =>
  value === undefined
    ? DEFAULT_SSO_SCOPES
    : value
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean);

/**
 * How a profile signs in, read with the AWS SDK's own loader (so `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE` and
 * section names match `fromIni`). A profile that assumes a role through `source_profile` signs in with that profile:
 * the chain is followed to the profile at its end.
 */
export const readAwsProfileSignIn = async (
  profile: string,
  environment: Environment = process.env
): Promise<AwsProfileSignIn> => {
  const { parseKnownFiles, loadSsoSessionData } = await import('@smithy/core/config');
  const files = { filepath: environment.AWS_SHARED_CREDENTIALS_FILE, configFilepath: environment.AWS_CONFIG_FILE };
  const profiles = (await parseKnownFiles({ ...files, ignoreCache: true })) as Record<
    string,
    Record<string, unknown> | undefined
  >;
  const seen = new Set<string>();
  let name = profile;
  let data = profiles[name];
  if (data === undefined) return { kind: 'missing', profile };
  // A role profile whose credentials come from another profile signs in with that one.
  while (stringField(data, 'role_arn') !== undefined) {
    const source = stringField(data, 'source_profile');
    if (source === undefined) break;
    seen.add(name);
    if (seen.has(source) || profiles[source] === undefined) return { kind: 'role', profile };
    name = source;
    data = profiles[name];
  }
  const sessionName = stringField(data, 'sso_session');
  if (sessionName !== undefined) {
    const sessions = (await loadSsoSessionData({ configFilepath: files.configFilepath })) as Record<
      string,
      Record<string, unknown> | undefined
    >;
    const section = sessions[sessionName];
    const startUrl = stringField(section, 'sso_start_url');
    const region = stringField(section, 'sso_region');
    if (startUrl === undefined || region === undefined) {
      return {
        kind: 'invalid',
        profile,
        problem:
          section === undefined
            ? `Profile "${name}" uses sso-session "${sessionName}", which is not in your AWS config.`
            : `The sso-session "${sessionName}" in your AWS config has no ${startUrl === undefined ? 'sso_start_url' : 'sso_region'}.`
      };
    }
    return {
      kind: 'sso',
      profile,
      session: {
        cacheKey: sessionName,
        sessionName,
        startUrl,
        region,
        scopes: scopesOf(stringField(section, 'sso_registration_scopes'))
      },
      ...optional('accountId', stringField(data, 'sso_account_id')),
      ...optional('roleName', stringField(data, 'sso_role_name'))
    };
  }
  const startUrl = stringField(data, 'sso_start_url');
  if (startUrl !== undefined) {
    const region = stringField(data, 'sso_region');
    if (region === undefined) {
      return { kind: 'invalid', profile, problem: `Profile "${name}" has sso_start_url but no sso_region.` };
    }
    return {
      kind: 'sso',
      profile,
      session: { cacheKey: startUrl, startUrl, region, scopes: [] },
      ...optional('accountId', stringField(data, 'sso_account_id')),
      ...optional('roleName', stringField(data, 'sso_role_name'))
    };
  }
  if (name !== profile || stringField(data, 'role_arn') !== undefined) return { kind: 'role', profile };
  // Keys come before a browser sign-in in the AWS SDK, so a profile with both uses its keys.
  if (stringField(data, 'aws_access_key_id') !== undefined) return { kind: 'keys', profile };
  const loginSession = stringField(data, 'login_session');
  if (loginSession !== undefined) {
    return { kind: 'login', profile, loginSession, ...optional('region', stringField(data, 'region')) };
  }
  return { kind: 'other', profile };
};

const optional = <Key extends string>(key: Key, value: string | undefined): Partial<Record<Key, string>> => {
  const field: Partial<Record<Key, string>> = {};
  if (value !== undefined) field[key] = value;
  return field;
};

// ---------------------------------------------------------------------------------------------------------------------
// The token cache

const cachedTokenSchema = z
  .object({
    accessToken: z.string().min(1),
    expiresAt: z.string().min(1),
    startUrl: z.string().optional(),
    region: z.string().optional(),
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    registrationExpiresAt: z.string().optional(),
    refreshToken: z.string().optional()
  })
  .passthrough();

export type CachedSsoToken = z.infer<typeof cachedTokenSchema>;

/** The file the AWS SDK and the AWS CLI read this sign-in from. */
export const ssoTokenCachePath = (cacheKey: string) =>
  join(getHomeDir(), '.aws', 'sso', 'cache', `${createHash('sha1').update(cacheKey).digest('hex')}.json`);

/** The cached token, or undefined when there is none or the file cannot be read as one. */
export const readCachedSsoToken = async (session: Pick<SsoSession, 'cacheKey'>) => {
  try {
    const parsed = cachedTokenSchema.safeParse(JSON.parse(await readFile(ssoTokenCachePath(session.cacheKey), 'utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** Written whole and then renamed, readable only by this user, like the AWS CLI's cache. */
const writeCachedSsoToken = async (session: SsoSession, token: CachedSsoToken) => {
  const path = ssoTokenCachePath(session.cacheKey);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, JSON.stringify(token, null, 2), { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
};

const timeOf = (iso: string | undefined) => {
  const time = iso === undefined ? Number.NaN : new Date(iso).getTime();
  return Number.isNaN(time) ? undefined : time;
};

/** A token the AWS SDK uses without refreshing it. */
const isFresh = (token: CachedSsoToken | undefined, now = Date.now()) =>
  token !== undefined && (timeOf(token.expiresAt) ?? 0) - now > EXPIRE_WINDOW_MS;

// ---------------------------------------------------------------------------------------------------------------------
// AWS clients

/** Endpoint overrides, for tests against a local fake of the OIDC and portal services. */
export type SsoEndpoints = { oidc?: string; portal?: string };

const oidcClient = async (region: string, endpoints: SsoEndpoints | undefined) => {
  const [{ SSOOIDCClient }, { createFetchHandler }] = await Promise.all([
    import('@aws-sdk/client-sso-oidc'),
    import('./fetch-handler')
  ]);
  const config: SSOOIDCClientConfig = {
    region,
    requestHandler: createFetchHandler({ requestTimeout: 15_000 }),
    maxAttempts: 2,
    ...(endpoints?.oidc === undefined ? {} : { endpoint: endpoints.oidc })
  };
  return new SSOOIDCClient(config);
};

const portalClient = async (region: string, endpoints: SsoEndpoints | undefined) => {
  const [{ SSOClient }, { createFetchHandler }] = await Promise.all([
    import('@aws-sdk/client-sso'),
    import('./fetch-handler')
  ]);
  const config: SSOClientConfig = {
    region,
    requestHandler: createFetchHandler({ requestTimeout: 15_000 }),
    maxAttempts: 2,
    ...(endpoints?.portal === undefined ? {} : { endpoint: endpoints.portal })
  };
  return new SSOClient(config);
};

const nameOfError = (error: unknown) =>
  error !== null && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : '';

// ---------------------------------------------------------------------------------------------------------------------
// Silent refresh

/**
 * Renews the session with its refresh token, without a browser. False when there is nothing to renew with or AWS
 * refuses: the refresh token expired, or the client registration did.
 */
export const refreshSsoSession = async (
  session: SsoSession,
  { endpoints }: { endpoints?: SsoEndpoints } = {}
): Promise<boolean> => {
  const token = await readCachedSsoToken(session);
  if (isFresh(token)) return true;
  if (
    token?.clientId === undefined ||
    token.clientSecret === undefined ||
    token.refreshToken === undefined ||
    (timeOf(token.registrationExpiresAt) ?? 0) <= Date.now()
  ) {
    return false;
  }
  const client = await oidcClient(session.region, endpoints);
  try {
    const { CreateTokenCommand } = await import('@aws-sdk/client-sso-oidc');
    const answer = await client.send(
      new CreateTokenCommand({
        clientId: token.clientId,
        clientSecret: token.clientSecret,
        refreshToken: token.refreshToken,
        grantType: 'refresh_token'
      })
    );
    if (answer.accessToken === undefined || answer.expiresIn === undefined) return false;
    await writeCachedSsoToken(session, {
      ...token,
      accessToken: answer.accessToken,
      expiresAt: new Date(Date.now() + answer.expiresIn * 1000).toISOString(),
      refreshToken: answer.refreshToken ?? token.refreshToken
    });
    return true;
  } catch {
    return false;
  } finally {
    client.destroy();
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Signing in through the browser

/** What the person opens and checks: the address with the code filled in, and the code itself. */
export type SsoSignInPrompt = { url: string; code: string };

export type SsoSignInOutcome =
  | { ok: true }
  | { ok: false; reason: 'denied' | 'expired' | 'timeout' | 'cancelled' | 'failed'; detail: string };

export type SsoSignIn = {
  /** Resolves once the sign-in was approved and saved, or why it was not. Never rejects. */
  completed: Promise<SsoSignInOutcome>;
  /** Stops waiting at once. The browser page, if open, then shows an expired code. */
  cancel: () => void;
  /** Whether this call joined a sign-in that was already running for the same session. */
  joined: boolean;
};

type RunningSignIn = {
  completed: Promise<SsoSignInOutcome>;
  cancel: () => void;
  prompt?: SsoSignInPrompt;
  listeners: Set<(prompt: SsoSignInPrompt) => void>;
};

/** One sign-in per session at a time: a second request joins it instead of opening another browser tab. */
const running = new Map<string, RunningSignIn>();

const FAILURE_TEXT: Record<Exclude<SsoSignInOutcome, { ok: true }>['reason'], string> = {
  denied: 'The sign-in was denied in the browser.',
  expired: 'The sign-in code expired before it was approved.',
  timeout: "The sign-in wasn't approved in time.",
  cancelled: 'The sign-in was cancelled.',
  failed: "Couldn't sign in to AWS."
};

/**
 * Signs in to an IAM Identity Center session through the browser: registers this machine as a client (or reuses the
 * registration the cache holds), starts the device authorization, hands the address and code to `onPrompt` and opens
 * the browser, then polls until the person approves, denies, the code expires, `timeoutMs` passes, or `cancel`.
 */
export const startSsoSignIn = ({
  session,
  onPrompt,
  openBrowser,
  endpoints,
  timeoutMs = 10 * 60_000
}: {
  session: SsoSession;
  onPrompt: (prompt: SsoSignInPrompt) => void;
  /** Opens the address in a browser. Absent, the address is only handed to `onPrompt`. */
  openBrowser?: (url: string) => Promise<unknown>;
  endpoints?: SsoEndpoints;
  timeoutMs?: number;
}): SsoSignIn => {
  const existing = running.get(session.cacheKey);
  if (existing !== undefined) {
    existing.listeners.add(onPrompt);
    if (existing.prompt !== undefined) onPrompt(existing.prompt);
    return { completed: existing.completed, cancel: existing.cancel, joined: true };
  }
  const controller = new AbortController();
  const entry: RunningSignIn = {
    listeners: new Set([onPrompt]),
    cancel: () => controller.abort(),
    completed: Promise.resolve({ ok: true })
  };
  entry.completed = runSignIn({
    session,
    signal: controller.signal,
    endpoints,
    timeoutMs,
    onPrompt: (prompt) => {
      entry.prompt = prompt;
      for (const listener of entry.listeners) listener(prompt);
      void openBrowser?.(prompt.url).catch(() => {});
    }
  }).finally(() => {
    if (running.get(session.cacheKey) === entry) running.delete(session.cacheKey);
  });
  running.set(session.cacheKey, entry);
  return { completed: entry.completed, cancel: entry.cancel, joined: false };
};

type SsoFailureReason = Exclude<SsoSignInOutcome, { ok: true }>['reason'];

const ssoFailure = (reason: SsoFailureReason, detail?: string): SsoSignInOutcome => ({
  ok: false,
  reason,
  detail: detail ?? FAILURE_TEXT[reason]
});

type OidcClient = Awaited<ReturnType<typeof oidcClient>>;
type OidcModule = typeof import('@aws-sdk/client-sso-oidc');
type ClientRegistration = { clientId: string; clientSecret: string; expiresAt: string };

/** A registration in the cache while it is valid for 15 more minutes. The AWS CLI reuses it too, so this machine is one client. */
const reusableRegistration = (
  session: SsoSession,
  cached: CachedSsoToken | undefined
): ClientRegistration | undefined => {
  if (session.sessionName === undefined || cached?.clientId === undefined || cached.clientSecret === undefined) {
    return undefined;
  }
  const expiresAt = cached.registrationExpiresAt;
  if (expiresAt === undefined || (timeOf(expiresAt) ?? 0) - Date.now() <= 15 * 60_000) return undefined;
  return { clientId: cached.clientId, clientSecret: cached.clientSecret, expiresAt };
};

/** Registers this machine as a client of IAM Identity Center, or says why AWS did not. */
const registerClient = async ({
  client,
  oidc,
  session,
  signal
}: {
  client: OidcClient;
  oidc: OidcModule;
  session: SsoSession;
  signal: AbortSignal;
}): Promise<ClientRegistration | SsoSignInOutcome> => {
  const registered = await client.send(
    new oidc.RegisterClientCommand({
      clientName: 'stacktape',
      clientType: 'public',
      ...(session.scopes.length === 0 ? {} : { scopes: session.scopes })
    }),
    { abortSignal: signal }
  );
  if (registered.clientId === undefined || registered.clientSecret === undefined) {
    return ssoFailure('failed', "AWS didn't register this machine for sign-in.");
  }
  return {
    clientId: registered.clientId,
    clientSecret: registered.clientSecret,
    expiresAt: new Date((registered.clientSecretExpiresAt ?? 0) * 1000).toISOString()
  };
};

/** Asks for the token until the person approves the sign-in, refuses it, or the time runs out; then saves it. */
const pollForToken = async ({
  client,
  oidc,
  session,
  registration,
  deviceCode,
  deadline,
  codeDeadline,
  intervalMs: firstIntervalMs,
  signal
}: {
  client: OidcClient;
  oidc: OidcModule;
  session: SsoSession;
  registration: ClientRegistration;
  deviceCode: string;
  deadline: number;
  codeDeadline: number;
  intervalMs: number;
  signal: AbortSignal;
}): Promise<SsoSignInOutcome> => {
  let intervalMs = firstIntervalMs;
  while (true) {
    await waitUnlessAborted(intervalMs, signal);
    if (signal.aborted) return ssoFailure('cancelled');
    if (Date.now() > deadline) return ssoFailure('timeout');
    if (Date.now() > codeDeadline) return ssoFailure('expired');
    try {
      const token = await client.send(
        new oidc.CreateTokenCommand({
          clientId: registration.clientId,
          clientSecret: registration.clientSecret,
          deviceCode,
          grantType: 'urn:ietf:params:oauth:grant-type:device_code'
        }),
        { abortSignal: signal }
      );
      if (token.accessToken === undefined || token.expiresIn === undefined) {
        return ssoFailure('failed', 'AWS approved the sign-in but sent no token.');
      }
      if (signal.aborted) return ssoFailure('cancelled');
      const expiresAt = new Date(Date.now() + token.expiresIn * 1000).toISOString();
      await writeCachedSsoToken(
        session,
        session.sessionName === undefined
          ? // What the AWS CLI writes for a profile without an sso-session: no registration, no refresh.
            { startUrl: session.startUrl, region: session.region, accessToken: token.accessToken, expiresAt }
          : {
              startUrl: session.startUrl,
              region: session.region,
              accessToken: token.accessToken,
              expiresAt,
              clientId: registration.clientId,
              clientSecret: registration.clientSecret,
              registrationExpiresAt: registration.expiresAt,
              ...(token.refreshToken === undefined ? {} : { refreshToken: token.refreshToken })
            }
      );
      return { ok: true };
    } catch (error) {
      if (signal.aborted) return ssoFailure('cancelled');
      const name = nameOfError(error);
      if (name === 'AuthorizationPendingException') continue;
      if (name === 'SlowDownException') {
        intervalMs += 5_000;
        continue;
      }
      if (name === 'AccessDeniedException') return ssoFailure('denied');
      if (name === 'ExpiredTokenException') return ssoFailure('expired');
      return ssoFailure('failed', `Couldn't sign in to AWS: ${errorMessage(error)}`);
    }
  }
};

const runSignIn = async ({
  session,
  signal,
  endpoints,
  timeoutMs,
  onPrompt
}: {
  session: SsoSession;
  signal: AbortSignal;
  endpoints: SsoEndpoints | undefined;
  timeoutMs: number;
  onPrompt: (prompt: SsoSignInPrompt) => void;
}): Promise<SsoSignInOutcome> => {
  const deadline = Date.now() + timeoutMs;
  const client = await oidcClient(session.region, endpoints);
  try {
    const oidc = await import('@aws-sdk/client-sso-oidc');
    // A registration in the cache is reused while it is valid, as the AWS CLI does, so this machine is one client.
    const cached = await readCachedSsoToken(session);
    const registration =
      reusableRegistration(session, cached) ?? (await registerClient({ client, oidc, session, signal }));
    if ('ok' in registration) return registration;
    if (signal.aborted) return ssoFailure('cancelled');
    const authorization = await client.send(
      new oidc.StartDeviceAuthorizationCommand({
        clientId: registration.clientId,
        clientSecret: registration.clientSecret,
        startUrl: session.startUrl
      }),
      { abortSignal: signal }
    );
    const { deviceCode, userCode, verificationUriComplete, verificationUri } = authorization;
    const url = verificationUriComplete ?? verificationUri;
    if (deviceCode === undefined || userCode === undefined || url === undefined) {
      return ssoFailure('failed', "AWS didn't start the sign-in.");
    }
    onPrompt({ url, code: userCode });
    return await pollForToken({
      client,
      oidc,
      session,
      registration,
      deviceCode,
      deadline,
      codeDeadline: Date.now() + (authorization.expiresIn ?? 600) * 1000,
      intervalMs: Math.max(1, authorization.interval ?? 5) * 1000,
      signal
    });
  } catch (error) {
    if (signal.aborted) return ssoFailure('cancelled');
    const name = nameOfError(error);
    if (name === 'InvalidRequestException' || name === 'InvalidClientException') {
      return ssoFailure(
        'failed',
        `AWS refused the sign-in. Check the start URL ${session.startUrl} and region ${session.region}.`
      );
    }
    return ssoFailure('failed', `Couldn't reach AWS IAM Identity Center in ${session.region}: ${errorMessage(error)}`);
  } finally {
    client.destroy();
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// The accounts and roles of a session, for setting up a profile

export type SsoAccount = { accountId: string; accountName?: string; emailAddress?: string };

/** The token of a session that was just signed in to. Read from the cache: it is never passed around. */
const accessTokenOf = async (session: SsoSession) => {
  const token = await readCachedSsoToken(session);
  if (token === undefined || (timeOf(token.expiresAt) ?? 0) <= Date.now()) {
    throw new Error('The AWS sign-in expired. Sign in again.');
  }
  return token.accessToken;
};

/** The AWS accounts this sign-in can use, by name. */
export const listSsoAccounts = async (
  session: SsoSession,
  { endpoints }: { endpoints?: SsoEndpoints } = {}
): Promise<SsoAccount[]> => {
  const accessToken = await accessTokenOf(session);
  const client = await portalClient(session.region, endpoints);
  try {
    const { ListAccountsCommand } = await import('@aws-sdk/client-sso');
    const accounts: SsoAccount[] = [];
    let nextToken: string | undefined;
    do {
      const page = await client.send(new ListAccountsCommand({ accessToken, nextToken, maxResults: 100 }));
      for (const account of page.accountList ?? []) {
        if (account.accountId === undefined) continue;
        accounts.push({
          accountId: account.accountId,
          ...optional('accountName', account.accountName),
          ...optional('emailAddress', account.emailAddress)
        });
      }
      nextToken = page.nextToken;
    } while (nextToken !== undefined);
    return accounts.sort((left, right) =>
      (left.accountName ?? left.accountId).localeCompare(right.accountName ?? right.accountId)
    );
  } finally {
    client.destroy();
  }
};

/** The roles this sign-in can take in one account. */
export const listSsoAccountRoles = async (
  session: SsoSession,
  accountId: string,
  { endpoints }: { endpoints?: SsoEndpoints } = {}
): Promise<string[]> => {
  const accessToken = await accessTokenOf(session);
  const client = await portalClient(session.region, endpoints);
  try {
    const { ListAccountRolesCommand } = await import('@aws-sdk/client-sso');
    const roles: string[] = [];
    let nextToken: string | undefined;
    do {
      const page = await client.send(
        new ListAccountRolesCommand({ accessToken, accountId, nextToken, maxResults: 100 })
      );
      for (const role of page.roleList ?? []) if (role.roleName !== undefined) roles.push(role.roleName);
      nextToken = page.nextToken;
    } while (nextToken !== undefined);
    return roles.sort((left, right) => left.localeCompare(right));
  } finally {
    client.destroy();
  }
};

/** The `sso-session` name for a start URL: its subdomain (`acme` for https://acme.awsapps.com/start). */
export const ssoSessionNameFor = (startUrl: string) => {
  try {
    const host = new URL(startUrl).hostname;
    const name = host.split('.')[0]?.replace(/[^\w-]/g, '');
    return name ? name : 'stacktape';
  } catch {
    return 'stacktape';
  }
};

/**
 * The session to sign in to for a start URL that no profile names yet: named after the portal, unless an `sso-session`
 * of that name in the AWS config file points elsewhere, which then keeps its name and this one gets a free one.
 */
export const ssoSessionForStartUrl = async ({
  startUrl,
  region,
  environment = process.env
}: {
  startUrl: string;
  region: string;
  environment?: Environment;
}): Promise<SsoSession & { sessionName: string }> => {
  const { loadSsoSessionData } = await import('@smithy/core/config');
  const existing = (await loadSsoSessionData({ configFilepath: environment.AWS_CONFIG_FILE })) as Record<
    string,
    Record<string, unknown> | undefined
  >;
  const wanted = ssoSessionNameFor(startUrl);
  let sessionName = wanted;
  for (let index = 2; existing[sessionName] !== undefined; index += 1) {
    if (stringField(existing[sessionName], 'sso_start_url') === startUrl) break;
    sessionName = `${wanted}-${index}`;
  }
  return { cacheKey: sessionName, sessionName, startUrl, region, scopes: DEFAULT_SSO_SCOPES };
};

/** A start URL as people paste it: with or without `https://`, with or without `/start`. */
export const normalizeSsoStartUrl = (input: string): string | undefined => {
  const trimmed = input.trim();
  if (trimmed === '') return undefined;
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (url.protocol !== 'https:' || !url.hostname.includes('.')) return undefined;
    if (/\.awsapps\.com(\.cn)?$/.test(url.hostname) && (url.pathname === '/' || url.pathname === '')) {
      url.pathname = '/start';
    }
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
};
