/**
 * The AWS sign-in a command needs before it loads the credentials of an IAM Identity Center (SSO) profile. A session that
 * is still valid, or one the refresh token renews, needs nothing. Otherwise a person at a terminal signs in through the
 * browser and the command goes on; anywhere else the command fails with the Stacktape command that signs in.
 */

import {
  readAwsProfileSignIn,
  readCachedSsoToken,
  refreshSsoSession,
  startSsoSignIn,
  type SsoEndpoints,
  type SsoSession
} from 'src/aws/sso-sign-in';
import {
  loginSessionExpiry,
  refreshLoginSession,
  startLoginSignIn,
  type LoginEndpoints,
  type LoginSignIn,
  type LoginSignInOutcome
} from 'src/aws/login-sign-in';
import { tuiManager } from '@application-services/tui-manager';
import { CliError } from '@utils/errors';
import { hasEnvironmentCredentialSource } from './credential-source';

type Environment = Record<string, string | undefined>;

/** The command that signs in to a profile, as a person types it. */
export const awsLoginCommand = (profile: string | undefined) =>
  `stacktape aws login${profile === undefined || profile === 'default' ? '' : ` --profile ${profile}`}`;

export const awsSignInRequired = ({ profile, hadSession }: { profile: string; hadSession: boolean }) =>
  new CliError({
    category: 'CREDENTIALS',
    code: 'AWS_SSO_SIGN_IN_REQUIRED',
    message: hadSession
      ? `The AWS sign-in for profile "${profile}" expired.`
      : `You're not signed in to AWS with profile "${profile}".`,
    hints: [`Run "${awsLoginCommand(profile)}" to sign in, then run this command again.`]
  });

/**
 * The profile whose sign-in a command depends on: the one it selected, or `default`, which the AWS SDK's chain reads
 * when nothing else is set. None when keys or another source in the environment come first.
 */
export const profileToSignIn = (selectedProfile: string | undefined, environment: Environment) =>
  selectedProfile ?? (hasEnvironmentCredentialSource(environment) ? undefined : 'default');

export type AwsSignInTerminal = {
  /** Whether a person can act on a browser sign-in now: an interactive terminal, not an agent. */
  interactive: boolean;
  print: (line: string) => void;
  /** Shown while the browser sign-in waits; returns how to end it. */
  wait?: (text: string) => { done: (ok: boolean) => void };
  openBrowser?: (url: string) => Promise<unknown>;
};

/** The terminal the CLI runs in: lines through the TUI, a spinner while it waits, and the default browser. */
export const awsSignInTerminal = ({
  interactive,
  openBrowser = true
}: {
  interactive: boolean;
  /** False with `--no-browser`: the address is only printed. */
  openBrowser?: boolean;
}): AwsSignInTerminal => ({
  interactive,
  print: (line) => tuiManager.info(line),
  wait: (text) => {
    const spinner = tuiManager.createSpinner({ text });
    return {
      done: (ok) =>
        ok ? spinner.success({ text: 'Approved in the browser' }) : spinner.error('Sign-in did not finish')
    };
  },
  ...(openBrowser ? { openBrowser: async (url: string) => (await import('open')).default(url) } : {})
});

/** Sessions being made usable in this process, so concurrent credential loads ask the person once. */
const ensuring = new Map<string, Promise<void>>();

/**
 * Makes sure the profile's SSO session can be used: does nothing for a profile that is not SSO, renews silently when it
 * can, and otherwise signs in through the browser or fails with `stacktape aws login`.
 */
export const ensureAwsSignIn = async ({
  profile,
  environment = process.env,
  terminal,
  endpoints,
  loginEndpoints
}: {
  profile: string | undefined;
  environment?: Environment;
  terminal: AwsSignInTerminal;
  endpoints?: SsoEndpoints;
  /** For tests against a local fake of AWS Sign-In. */
  loginEndpoints?: LoginEndpoints;
}): Promise<void> => {
  if (profile === undefined) return;
  const signIn = await readAwsProfileSignIn(profile, environment).catch(() => undefined);
  if (signIn?.kind === 'login') {
    const key = `login:${signIn.loginSession}`;
    const current = ensuring.get(key);
    if (current !== undefined) return current;
    const work = loginIfNeeded({
      profile,
      loginSession: signIn.loginSession,
      region: signIn.region ?? environment.AWS_REGION ?? environment.AWS_DEFAULT_REGION ?? 'us-east-1',
      environment,
      terminal,
      loginEndpoints
    }).finally(() => ensuring.delete(key));
    ensuring.set(key, work);
    return work;
  }
  if (signIn?.kind !== 'sso') return;
  const { session } = signIn;
  const current = ensuring.get(session.cacheKey);
  if (current !== undefined) return current;
  const work = signInIfNeeded({ profile, session, terminal, endpoints }).finally(() =>
    ensuring.delete(session.cacheKey)
  );
  ensuring.set(session.cacheKey, work);
  return work;
};

/**
 * {@link ensureAwsSignIn} for a credential provider, which the AWS SDK calls for every client: checks again only once the
 * session it made usable is about to expire, and never again for a profile that is not SSO.
 */
export const createAwsSignInGuard = (options: Parameters<typeof ensureAwsSignIn>[0]) => {
  let checkAfter = 0;
  return async () => {
    if (options.profile === undefined || Date.now() < checkAfter) return;
    const signIn = await readAwsProfileSignIn(options.profile, options.environment ?? process.env).catch(
      () => undefined
    );
    if (signIn?.kind === 'login') {
      await ensureAwsSignIn(options);
      const expiry = await loginSessionExpiry(signIn.loginSession, options.environment ?? process.env);
      checkAfter = expiry === undefined ? 0 : expiry.getTime() - 5 * 60_000;
      return;
    }
    if (signIn?.kind !== 'sso') {
      checkAfter = Number.POSITIVE_INFINITY;
      return;
    }
    await ensureAwsSignIn(options);
    const token = await readCachedSsoToken(signIn.session);
    checkAfter = token === undefined ? 0 : new Date(token.expiresAt).getTime() - 5 * 60_000;
  };
};

const signInIfNeeded = async ({
  profile,
  session,
  terminal,
  endpoints
}: {
  profile: string;
  session: SsoSession;
  terminal: AwsSignInTerminal;
  endpoints: SsoEndpoints | undefined;
}) => {
  if (await refreshSsoSession(session, endpoints === undefined ? {} : { endpoints })) return;
  const hadSession = (await readCachedSsoToken(session)) !== undefined;
  if (!terminal.interactive) throw awsSignInRequired({ profile, hadSession });
  await signInWithBrowser({
    session,
    terminal,
    endpoints,
    intro: hadSession
      ? `The AWS sign-in for profile "${profile}" expired. Sign in again in your browser to continue.`
      : `Profile "${profile}" isn't signed in to AWS yet. Sign in in your browser to continue.`,
    retry: awsLoginCommand(profile)
  });
  terminal.print(`Signed in to AWS with profile "${profile}".`);
};

const loginIfNeeded = async ({
  profile,
  loginSession,
  region,
  environment,
  terminal,
  loginEndpoints
}: {
  profile: string;
  loginSession: string;
  region: string;
  environment: Environment;
  terminal: AwsSignInTerminal;
  loginEndpoints: LoginEndpoints | undefined;
}) => {
  if (
    await refreshLoginSession({
      profile,
      loginSession,
      environment,
      ...(loginEndpoints === undefined ? {} : { endpoints: loginEndpoints })
    })
  ) {
    return;
  }
  const hadSession = (await loginSessionExpiry(loginSession, environment)) !== undefined;
  if (!terminal.interactive) throw awsSignInRequired({ profile, hadSession });
  await signInWithAwsLogin({
    region,
    terminal,
    environment,
    joinKey: loginSession,
    ...(loginEndpoints === undefined ? {} : { endpoints: loginEndpoints }),
    intro: hadSession
      ? `The AWS sign-in for profile "${profile}" expired. Sign in again in your browser to continue.`
      : `Profile "${profile}" isn't signed in to AWS yet. Sign in in your browser to continue.`,
    retry: awsLoginCommand(profile),
    expectedLoginSession: loginSession
  });
  terminal.print(`Signed in to AWS with profile "${profile}".`);
};

/**
 * Waits for a sign-in in the browser as a terminal shows it: one line on why, then what `onPrompt` prints, a spinner
 * while it waits, and Ctrl+C to stop. Fails with what went wrong and the command that tries again.
 */
const waitForBrowser = async <Success extends { ok: true }>({
  terminal,
  intro,
  retry,
  code,
  start
}: {
  terminal: AwsSignInTerminal;
  intro: string;
  retry: string;
  code: string;
  start: (wait: (text: string) => void) => {
    completed: Promise<Success | { ok: false; detail: string }>;
    cancel: () => void;
  };
}): Promise<Success> => {
  terminal.print(intro);
  let waiting: { done: (ok: boolean) => void } | undefined;
  const running = start((text) => {
    waiting = terminal.wait?.(text);
  });
  // Ctrl+C stops waiting at once; the application's own signal handler then ends the process.
  const stop = () => running.cancel();
  process.once('SIGINT', stop);
  try {
    const outcome = await running.completed;
    waiting?.done(outcome.ok);
    if (outcome.ok === false) {
      throw new CliError({
        category: 'CREDENTIALS',
        code,
        message: outcome.detail,
        hints: [`Run "${retry}" to try again.`]
      });
    }
    return outcome;
  } finally {
    process.off('SIGINT', stop);
  }
};

/** Where the browser is: on another computer over SSH, the answer can't come back to 127.0.0.1 here. */
export const browserIsElsewhere = (environment: Environment = process.env) =>
  environment.SSH_CONNECTION !== undefined && environment.TERM_PROGRAM !== 'vscode';

/**
 * A browser sign-in as a root or IAM user, as a terminal shows it. With a browser on this machine the answer comes back
 * by itself; otherwise (`--no-browser`, SSH) the person opens the address anywhere and pastes the code it shows, which
 * needs a terminal to paste into.
 */
export const signInWithAwsLogin = async ({
  region,
  terminal,
  environment = process.env,
  endpoints,
  intro,
  retry,
  joinKey,
  crossDevice = terminal.openBrowser === undefined || browserIsElsewhere(environment),
  readCode,
  expectedLoginSession
}: {
  region: string;
  terminal: AwsSignInTerminal;
  environment?: Environment;
  endpoints?: LoginEndpoints;
  intro: string;
  retry: string;
  joinKey?: string;
  crossDevice?: boolean;
  /** Asks for the code the AWS page shows. Absent where no one can type it. */
  readCode?: () => Promise<string>;
  /** The person the profile is for: signing in as someone else is refused, as it would change whom the profile is. */
  expectedLoginSession?: string;
}) => {
  const askCode =
    readCode ??
    (terminal.interactive && process.stdin.isTTY
      ? () => tuiManager.promptText({ message: 'Paste the code the AWS page shows:' })
      : undefined);
  if (crossDevice && askCode === undefined) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_LOGIN_NEEDS_TERMINAL',
      message: 'Signing in from a browser on another computer needs a terminal to paste the code into.',
      hints: [`Run "${retry}" in a terminal, or without --no-browser on a computer with a browser.`]
    });
  }
  const outcome = await waitForBrowser<Extract<LoginSignInOutcome, { ok: true }>>({
    terminal,
    intro,
    retry,
    code: 'AWS_LOGIN_FAILED',
    start: (wait) => {
      let running: LoginSignIn | undefined;
      const handle = startLoginSignIn({
        region,
        crossDevice,
        environment,
        ...(endpoints === undefined ? {} : { endpoints }),
        ...(joinKey === undefined ? {} : { joinKey }),
        ...(terminal.openBrowser === undefined || crossDevice ? {} : { openBrowser: terminal.openBrowser }),
        onPrompt: ({ url, needsCode }) => {
          if (!needsCode) {
            terminal.print(`If the browser didn't open, go to ${url}`);
            wait('Waiting for you to sign in to AWS in the browser');
            return;
          }
          terminal.print(`Open ${url} in a browser, sign in, then paste the code the page shows.`);
          void (async () => {
            while (true) {
              const typed = askCode === undefined ? undefined : await askCode().catch(() => undefined);
              if (typed === undefined) return running?.cancel();
              const accepted = await handle.submitCode(typed);
              if (accepted.ok === true) return wait('Finishing the sign-in');
              terminal.print(accepted.detail);
            }
          })();
        }
      });
      running = handle;
      return handle;
    }
  });
  if (outcome.ok && expectedLoginSession !== undefined && outcome.loginSession !== expectedLoginSession) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_LOGIN_OTHER_PRINCIPAL',
      message: `You signed in as ${outcome.loginSession}, but this profile is for ${expectedLoginSession}.`,
      hints: [
        `Run "${retry}" and sign in as ${expectedLoginSession}, or create another profile with "stacktape aws-profile create".`
      ]
    });
  }
  return outcome;
};

/**
 * The browser sign-in as a terminal shows it: one line on why, the address and the code, a spinner while it waits.
 * Fails with what went wrong and the command that tries again.
 */
export const signInWithBrowser = async ({
  session,
  terminal,
  endpoints,
  intro,
  retry
}: {
  session: SsoSession;
  terminal: AwsSignInTerminal;
  endpoints?: SsoEndpoints | undefined;
  intro: string;
  /** The command that tries again, for the failure's hint. */
  retry: string;
}) => {
  await waitForBrowser({
    terminal,
    intro,
    retry,
    code: 'AWS_SSO_SIGN_IN_FAILED',
    start: (wait) =>
      startSsoSignIn({
        session,
        ...(endpoints === undefined ? {} : { endpoints }),
        ...(terminal.openBrowser === undefined ? {} : { openBrowser: terminal.openBrowser }),
        onPrompt: ({ url, code }) => {
          terminal.print(`If the browser didn't open, go to ${url}`);
          terminal.print(`Check that the page shows the code ${code}, then approve it.`);
          wait('Waiting for you to approve the sign-in in the browser');
        }
      })
  });
};
