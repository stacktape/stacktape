import { stacktapeConsoleUrl, STACKTAPE_TRPC_API_ENDPOINT } from 'src/config/params';
import { isRecord } from '@utils/misc';
import { authUrl, describeAnswer, isNetworkFailure, requestAuth } from './auth-request';
import { DEVICE_CODE_GRANT_TYPE, STACKTAPE_CLI_CLIENT_ID } from './device-authorization';

/**
 * Signing up and signing in with an email and a password, without a browser: what the init wizard's form asks for.
 *
 * The API issues CLI keys only to sessions of the device flow, so a signed-in person's own session approves a device
 * code this CLI asked for, the same two requests the Console's `/device` page makes. The password, the emailed code
 * and the session cookie pass through this module and are never stored, printed or logged, or part of a failure.
 */

export type EmailSignInFailure = {
  ok: false;
  reason:
    /** The API refused the password someone chose; `detail` is its sentence for them. */
    | 'password-refused'
    | 'email-refused'
    /** Wrong email or password. The API does not say which. */
    | 'wrong-credentials'
    /** The account needs a second factor or single sign-on, which only the Console's own pages can ask for. */
    | 'needs-browser'
    | 'wrong-code'
    | 'code-expired'
    | 'too-many-codes'
    /** The address was signed up again with another password after the code was sent. */
    | 'newer-sign-up'
    | 'rate-limited'
    | 'network'
    | 'failed';
  detail?: string;
};

type SignedIn = { ok: true; sessionToken: string };
/** The address has to be confirmed first: a code is on its way to it. */
type CodeSent = { ok: true; codeSent: true };
export type EmailSignInOutcome = SignedIn | CodeSent | EmailSignInFailure;

type Credentials = { email: string; password: string };
type Answer = Awaited<ReturnType<typeof requestAuth>>;

const isSuccess = ({ status }: Answer) => status >= 200 && status < 300;
const errorCodeOf = ({ json }: Answer) => (isRecord(json) && typeof json.code === 'string' ? json.code : undefined);

const FAILURE_REASONS: Readonly<Record<string, EmailSignInFailure['reason']>> = {
  PASSWORD_COMPROMISED: 'password-refused',
  PASSWORD_TOO_SHORT: 'password-refused',
  PASSWORD_TOO_LONG: 'password-refused',
  INVALID_EMAIL: 'email-refused',
  INVALID_EMAIL_OR_PASSWORD: 'wrong-credentials',
  SSO_REQUIRED: 'needs-browser',
  INVALID_OTP: 'wrong-code',
  OTP_EXPIRED: 'code-expired',
  TOO_MANY_ATTEMPTS: 'too-many-codes',
  SIGN_UP_PASSWORD_MISMATCH: 'newer-sign-up'
};

const failureFrom = (answer: Answer): EmailSignInFailure => {
  if (answer.status === 429) return { ok: false, reason: 'rate-limited' };
  const code = errorCodeOf(answer);
  const reason = code === undefined ? undefined : FAILURE_REASONS[code];
  if (reason === 'password-refused') {
    const message = isRecord(answer.json) ? answer.json.message : undefined;
    return { ok: false, reason, ...(typeof message === 'string' ? { detail: message.slice(0, 200) } : {}) };
  }
  if (reason !== undefined) return { ok: false, reason };
  if (answer.status === 401) return { ok: false, reason: 'wrong-credentials' };
  return { ok: false, reason: 'failed', detail: describeAnswer(answer.status, answer.json) };
};

const cookiesOf = ({ headers }: Answer): string =>
  headers
    .getSetCookie()
    .map((cookie) => (cookie.split(';')[0] ?? '').trim())
    .filter((pair) => !pair.endsWith('='))
    .join('; ');

export const createEmailSignIn = ({ endpoint = STACKTAPE_TRPC_API_ENDPOINT }: { endpoint?: string } = {}) => {
  // The API takes a request that carries a session cookie only from the Console's own origin.
  const origin = new URL(stacktapeConsoleUrl()).origin;
  const post = (path: string, body: Record<string, unknown>, cookie?: string) =>
    requestAuth(authUrl(endpoint, path), {
      body,
      headers: { Origin: origin, ...(cookie === undefined ? {} : { Cookie: cookie }) }
    });

  const guarded = async <Outcome>(
    step: () => Promise<Outcome | EmailSignInFailure>
  ): Promise<Outcome | EmailSignInFailure> => {
    try {
      return await step();
    } catch (error) {
      return isNetworkFailure(error) ? { ok: false, reason: 'network' } : { ok: false, reason: 'failed' };
    }
  };

  /** Turns the session an answer signed in into the session token the key exchange takes. */
  const asCliSession = async (signedIn: Answer): Promise<SignedIn | EmailSignInFailure> => {
    const cookie = cookiesOf(signedIn);
    // Without a scope the approval is for every organization of the account; the exchange then asks which one.
    const issued = await post('/device/code', { client_id: STACKTAPE_CLI_CLIENT_ID });
    if (!isSuccess(issued)) return failureFrom(issued);
    const userCode = isRecord(issued.json) ? issued.json.user_code : undefined;
    const deviceCode = isRecord(issued.json) ? issued.json.device_code : undefined;
    if (typeof userCode !== 'string' || typeof deviceCode !== 'string') return failureFrom(issued);
    const looked = await requestAuth(authUrl(endpoint, `/device?user_code=${encodeURIComponent(userCode)}`), {
      headers: { Origin: origin, Cookie: cookie }
    });
    if (!isSuccess(looked)) return failureFrom(looked);
    const approved = await post('/device/approve', { userCode }, cookie);
    if (!isSuccess(approved)) return failureFrom(approved);
    const redeemed = await post('/device/token', {
      grant_type: DEVICE_CODE_GRANT_TYPE,
      device_code: deviceCode,
      client_id: STACKTAPE_CLI_CLIENT_ID
    });
    const token = isRecord(redeemed.json) ? redeemed.json.access_token : undefined;
    // The browser session has done its part. Not waited for: it makes no difference to the person.
    void post('/sign-out', {}, cookie).catch(() => {});
    return isSuccess(redeemed) && typeof token === 'string' ? { ok: true, sessionToken: token } : failureFrom(redeemed);
  };

  const sendCode = async (email: string): Promise<{ ok: true } | EmailSignInFailure> => {
    const sent = await post('/email-otp/send-verification-otp', { email, type: 'email-verification' });
    return isSuccess(sent) ? { ok: true } : failureFrom(sent);
  };

  const signIn = async (credentials: Credentials): Promise<SignedIn | EmailSignInFailure | { unverified: true }> => {
    const answer = await post('/sign-in/email', credentials);
    if (errorCodeOf(answer) === 'EMAIL_NOT_VERIFIED') return { unverified: true };
    if (!isSuccess(answer)) return failureFrom(answer);
    // A second factor: an authenticator app here, or the one an older account still has in Cognito.
    const { twoFactorRedirect, cognitoChallenge } = isRecord(answer.json) ? answer.json : {};
    if (twoFactorRedirect === true || cognitoChallenge) return { ok: false, reason: 'needs-browser' };
    return asCliSession(answer);
  };

  return {
    /** Creates an account and sends its code, or signs in when the account exists and the password is its own. */
    signUp: (credentials: Credentials) =>
      guarded<EmailSignInOutcome>(async () => {
        // The API answers a sign-up for an existing account like any other, so that nobody can look an address up; the
        // person would wait for a code that never comes.
        const existing = await signIn(credentials);
        if (!('unverified' in existing) && (existing.ok !== false || existing.reason !== 'wrong-credentials')) {
          return existing;
        }
        const answer = await post('/sign-up/email', { ...credentials, name: '', utm: { origin: 'cli' } });
        return isSuccess(answer) ? { ok: true, codeSent: true } : failureFrom(answer);
      }),

    signIn: (credentials: Credentials) =>
      guarded<EmailSignInOutcome>(async () => {
        const outcome = await signIn(credentials);
        if (!('unverified' in outcome)) return outcome;
        const sent = await sendCode(credentials.email);
        return sent.ok === false ? sent : { ok: true, codeSent: true };
      }),

    /** Confirms the address with the emailed code, which also signs in. The code counts only with the password. */
    confirm: ({ email, password, code }: Credentials & { code: string }) =>
      guarded<SignedIn>(async () => {
        const answer = await post('/email-otp/verify-email', { email, password, otp: code });
        return isSuccess(answer) ? asCliSession(answer) : failureFrom(answer);
      }),

    sendCode: (email: string) => guarded<{ ok: true }>(() => sendCode(email))
  };
};
