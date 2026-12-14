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
  endpoints
}: {
  profile: string | undefined;
  environment?: Environment;
  terminal: AwsSignInTerminal;
  endpoints?: SsoEndpoints;
}): Promise<void> => {
  if (profile === undefined) return;
  const signIn = await readAwsProfileSignIn(profile, environment).catch(() => undefined);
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
  terminal.print(intro);
  let waiting: { done: (ok: boolean) => void } | undefined;
  const signIn = startSsoSignIn({
    session,
    ...(endpoints === undefined ? {} : { endpoints }),
    ...(terminal.openBrowser === undefined ? {} : { openBrowser: terminal.openBrowser }),
    onPrompt: ({ url, code }) => {
      terminal.print(`If the browser didn't open, go to ${url}`);
      terminal.print(`Check that the page shows the code ${code}, then approve it.`);
      waiting = terminal.wait?.('Waiting for you to approve the sign-in in the browser');
    }
  });
  // Ctrl+C stops waiting at once; the application's own signal handler then ends the process.
  const stop = () => signIn.cancel();
  process.once('SIGINT', stop);
  try {
    const outcome = await signIn.completed;
    waiting?.done(outcome.ok);
    if (outcome.ok === false) {
      throw new CliError({
        category: 'CREDENTIALS',
        code: 'AWS_SSO_SIGN_IN_FAILED',
        message: outcome.detail,
        hints: [`Run "${retry}" to try again.`]
      });
    }
  } finally {
    process.off('SIGINT', stop);
  }
};
