import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { STACKTAPE_TRPC_API_ENDPOINT } from 'src/config/params';
import { isRecord } from '@utils/misc';
import { authUrl, describeAnswer, isNetworkFailure, requestAuth } from './auth-request';
import { readAddress, STACKTAPE_CLI_CLIENT_ID } from './device-authorization';

/**
 * Signing in through a small browser window that comes back on its own: the OAuth flow for desktop apps (RFC 8252) with
 * PKCE (RFC 7636), served by the Stacktape API under `<api>/auth/cli`.
 *
 * The CLI registers its loopback return address and gets the address to open. When the person has signed in, the
 * window arrives at that return address with a one-time code, and `receive` exchanges it for the same short-lived
 * session token the device flow ends with. The random `state` proves that the arriving window belongs to this attempt,
 * and the verifier, which never leaves this process before the exchange, that the code was issued to it. Neither of
 * them, the code or the token is ever part of an error.
 */

/** The path of the local server a window returns to. The API accepts no other. */
export const WINDOW_RETURN_PATH = '/sign-in/return';

export type WindowSignInFailure = {
  ok: false;
  /**
   * `unsupported`: this API does not know the flow yet, so the device flow is the way in. `expired`: nobody finished in
   * time. `denied`: the person said no at Google or GitHub. `email-unverified`: the provider has not confirmed the
   * account's email address.
   */
  reason: 'unsupported' | 'expired' | 'denied' | 'email-unverified' | 'rate-limited' | 'network' | 'failed';
  detail?: string;
};

export type WindowSignInOutcome = { ok: true; sessionToken: string } | WindowSignInFailure;

export type WindowSignIn = {
  ok: true;
  /** The address to open in the window: the provider, or the Console's sign-in page. */
  address: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  /** Takes what a window brought back. False when it is not the window this attempt waits for. */
  receive: (returned: URLSearchParams) => boolean;
  /** Settles once with the session token or the reason there is none. Never rejects, and never settles after `cancel`. */
  completed: Promise<WindowSignInOutcome>;
  /** Stops waiting. Safe to call at any time, repeatedly. */
  cancel: () => void;
};

const randomValue = () => randomBytes(32).toString('base64url');

const isSameValue = (left: string, right: string) => {
  const [a, b] = [Buffer.from(left), Buffer.from(right)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const failureOf = (error: unknown): WindowSignInFailure => ({
  ok: false,
  reason: isNetworkFailure(error) ? 'network' : 'failed'
});

const answerFailure = (status: number, json: unknown): WindowSignInFailure => ({
  ok: false,
  reason: status === 429 ? 'rate-limited' : status >= 500 ? 'network' : 'failed',
  detail: describeAnswer(status, json)
});

const redeem = async (endpoint: string, body: Record<string, string>): Promise<WindowSignInOutcome> => {
  try {
    const answer = await requestAuth(authUrl(endpoint, '/cli/token'), {
      body: { grant_type: 'authorization_code', client_id: STACKTAPE_CLI_CLIENT_ID, ...body }
    });
    if (answer.status < 200 || answer.status >= 300) return answerFailure(answer.status, answer.json);
    const token = isRecord(answer.json) ? answer.json.access_token : undefined;
    return typeof token === 'string' && token !== ''
      ? { ok: true, sessionToken: token }
      : { ok: false, reason: 'failed', detail: 'No session was returned' };
  } catch (error) {
    return failureOf(error);
  }
};

export const startWindowSignIn = async ({
  endpoint = STACKTAPE_TRPC_API_ENDPOINT,
  returnAddress,
  provider
}: {
  endpoint?: string;
  /** `http://127.0.0.1:<port>/sign-in/return`, on the server that calls `receive`. */
  returnAddress: string;
  /** Where the window goes directly. Without one it opens the Console's sign-in page, with every way to sign in. */
  provider?: 'google' | 'github';
}): Promise<WindowSignIn | WindowSignInFailure> => {
  const state = randomValue();
  const verifier = randomValue();
  const ask = (through: typeof provider) =>
    requestAuth(authUrl(endpoint, '/cli/authorize'), {
      body: {
        client_id: STACKTAPE_CLI_CLIENT_ID,
        redirect_uri: returnAddress,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        ...(through === undefined ? {} : { provider: through })
      }
    });

  let answer: Awaited<ReturnType<typeof requestAuth>>;
  try {
    answer = await ask(provider);
    // A Console without this provider still signs in on its own page.
    if (answer.status === 400 && isRecord(answer.json) && answer.json.error === 'provider_unavailable') {
      answer = await ask(undefined);
    }
  } catch (error) {
    return failureOf(error);
  }
  if (answer.status === 404) return { ok: false, reason: 'unsupported' };
  if (answer.status < 200 || answer.status >= 300) return answerFailure(answer.status, answer.json);

  const { url, expires_in: expiresIn } = isRecord(answer.json) ? answer.json : {};
  const address = readAddress(url);
  if (address === undefined) return { ok: false, reason: 'failed', detail: 'The answer had no address to open' };
  const lifetimeMs = (typeof expiresIn === 'number' && expiresIn > 0 ? expiresIn : 600) * 1000;

  let isWaiting = true;
  let isCancelled = false;
  let settle: (outcome: WindowSignInOutcome) => void;
  const completed = new Promise<WindowSignInOutcome>((resolve) => {
    settle = (outcome) => {
      // Whoever cancelled the attempt has moved on and must not hear from it again.
      if (!isCancelled) resolve(outcome);
    };
  });
  const expiry = setTimeout(() => {
    isWaiting = false;
    settle({ ok: false, reason: 'expired' });
  }, lifetimeMs);
  expiry.unref?.();

  return {
    ok: true,
    address,
    expiresAt: Date.now() + lifetimeMs,
    completed,
    receive: (returned) => {
      const [code, error] = [returned.get('code'), returned.get('error')];
      if (!isWaiting || (!code && !error) || !isSameValue(returned.get('state') ?? '', state)) return false;
      isWaiting = false;
      clearTimeout(expiry);
      if (error) {
        settle({
          ok: false,
          reason: error === 'access_denied' ? 'denied' : error === 'email_not_verified' ? 'email-unverified' : 'failed'
        });
      } else if (code) {
        void redeem(endpoint, { code, code_verifier: verifier, redirect_uri: returnAddress }).then(settle);
      }
      return true;
    },
    cancel: () => {
      isWaiting = false;
      isCancelled = true;
      clearTimeout(expiry);
    }
  };
};
