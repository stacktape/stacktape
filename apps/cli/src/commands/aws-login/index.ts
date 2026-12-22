import { globalStateManager } from '@application-services/global-state-manager';
import {
  awsLoginCommand,
  awsSignInTerminal,
  signInWithAwsLogin,
  signInWithBrowser
} from '@application-services/global-state-manager/aws-sign-in';
import { loginSessionExpiry, refreshLoginSession } from 'src/aws/login-sign-in';
import { selectAwsCredentialProfile } from '@application-services/global-state-manager/credential-source';
import { tuiManager } from '@application-services/tui-manager';
import {
  readAwsProfileSignIn,
  readCachedSsoToken,
  refreshSsoSession,
  type AwsProfileSignIn
} from 'src/aws/sso-sign-in';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { CliError } from '@utils/errors';
import { canAskForConfirmation } from '../_utils/agent-mode';
import { chooseSignInMethod, createLoginProfile, createSsoProfile } from '../aws-profile-create';
import { upsertAwsProfile } from '@utils/aws-config';

const CREATE = 'stacktape aws-profile create';

/** Sets up a profile that does not exist yet, when a terminal can ask. `undefined` when it was not set up. */
const setUpMissingProfile = async (profile: string, args: StacktapeCliArgs) => {
  if (!canAskForConfirmation()) return undefined;
  const setUp = await tuiManager.promptConfirm({
    message: `There's no AWS profile "${profile}" on this machine. Set it up now?`,
    defaultValue: true
  });
  if (!setUp) return undefined;
  const method = await chooseSignInMethod(args, true);
  if (method === 'browser') {
    const saved = await createLoginProfile(profile, args);
    return { profile, signedIn: true, accountId: saved.accountId };
  }
  if (method === 'sso') {
    const saved = await createSsoProfile(profile, args);
    return { profile, signedIn: true, accountId: saved.accountId, roleName: saved.roleName };
  }
  const awsAccessKeyId = await tuiManager.promptText({ message: 'AWS_ACCESS_KEY_ID:' });
  const awsSecretAccessKey = await tuiManager.promptText({ message: 'AWS_SECRET_ACCESS_KEY:', isPassword: true });
  await upsertAwsProfile(profile, awsAccessKeyId, awsSecretAccessKey);
  tuiManager.success(`Saved credentials for AWS profile ${profile}.`);
  return { profile, signedIn: false, kind: 'keys' };
};

/** Renews or signs in to a profile with a browser sign-in (`login_session`). */
const signInLoginProfile = async (
  profile: string,
  signIn: Extract<AwsProfileSignIn, { kind: 'login' }>,
  args: StacktapeCliArgs
) => {
  const { loginSession } = signIn;
  if (await refreshLoginSession({ profile, loginSession })) {
    tuiManager.success(`You're signed in to AWS with profile "${profile}".`);
  } else {
    await signInWithAwsLogin({
      region: signIn.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1',
      // The sign-in is what this command is for: without a terminal it still prints the address and waits.
      terminal: awsSignInTerminal({ interactive: true, openBrowser: args.noBrowser !== true }),
      intro: `Sign in to AWS with profile "${profile}" in your browser.`,
      retry: awsLoginCommand(profile),
      joinKey: loginSession,
      expectedLoginSession: loginSession
    });
    tuiManager.success(`Signed in to AWS with profile "${profile}".`);
  }
  const expiry = await loginSessionExpiry(loginSession);
  return { profile, signedIn: true, ...(expiry === undefined ? {} : { expiresAt: expiry.toISOString() }) };
};

/** Renews or signs in to a profile that signs in with IAM Identity Center. */
const signInSsoProfile = async (
  profile: string,
  signIn: Extract<AwsProfileSignIn, { kind: 'sso' }>,
  args: StacktapeCliArgs
) => {
  const { session } = signIn;
  if (await refreshSsoSession(session)) {
    tuiManager.success(`You're signed in to AWS with profile "${profile}".`);
  } else {
    await signInWithBrowser({
      session,
      // The sign-in is what this command is for: without a terminal it still prints the address and waits.
      terminal: awsSignInTerminal({ interactive: true, openBrowser: args.noBrowser !== true }),
      intro: `Sign in to AWS with profile "${profile}" in your browser.`,
      retry: awsLoginCommand(profile)
    });
    tuiManager.success(`Signed in to AWS with profile "${profile}".`);
  }
  const token = await readCachedSsoToken(session);
  return {
    profile,
    signedIn: true,
    ...(signIn.accountId === undefined ? {} : { accountId: signIn.accountId }),
    ...(signIn.roleName === undefined ? {} : { roleName: signIn.roleName }),
    ...(token === undefined ? {} : { expiresAt: token.expiresAt })
  };
};

/**
 * `stacktape aws login`: signs in with an IAM Identity Center profile or a browser sign-in profile, or says why a
 * profile needs no sign-in. A profile that does not exist yet can be set up here, in a terminal.
 */
export const commandAwsLogin = async () => {
  const args = globalStateManager.args as StacktapeCliArgs;
  const profile =
    selectAwsCredentialProfile({
      requestedProfile: args.profile,
      environmentProfile: process.env.AWS_PROFILE,
      persistedProfile: globalStateManager.persistedState?.cliArgsDefaults?.profile,
      // Keys in the environment do not stop a sign-in someone asked for.
      environment: {}
    }) ?? 'default';
  const signIn = await readAwsProfileSignIn(profile);

  if (signIn.kind === 'missing') {
    const setUp = await setUpMissingProfile(profile, args);
    if (setUp !== undefined) return setUp;
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_PROFILE_NOT_FOUND',
      message: `There's no AWS profile "${profile}" on this machine.`,
      hints: [`Create it with "${CREATE}", or pass --profile with another one.`]
    });
  }
  if (signIn.kind === 'invalid') {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_SSO_PROFILE_INVALID',
      message: signIn.problem,
      hints: [`Fix it in your AWS config file, or create a new profile with "${CREATE}".`]
    });
  }
  if (signIn.kind === 'login') return signInLoginProfile(profile, signIn, args);
  if (signIn.kind !== 'sso') {
    const what = {
      keys: 'uses an access key',
      role: 'assumes a role with credentials of its own',
      other: 'gets its credentials another way'
    }[signIn.kind];
    tuiManager.info(
      `Profile "${profile}" ${what}, so it needs no sign-in. To sign in with your browser or through your company instead, create a profile with "${CREATE}".`
    );
    return { profile, signedIn: false, kind: signIn.kind };
  }
  return signInSsoProfile(profile, signIn, args);
};
