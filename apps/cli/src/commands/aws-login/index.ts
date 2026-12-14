import { globalStateManager } from '@application-services/global-state-manager';
import {
  awsLoginCommand,
  awsSignInTerminal,
  signInWithBrowser
} from '@application-services/global-state-manager/aws-sign-in';
import { selectAwsCredentialProfile } from '@application-services/global-state-manager/credential-source';
import { tuiManager } from '@application-services/tui-manager';
import { readAwsProfileSignIn, readCachedSsoToken, refreshSsoSession } from 'src/aws/sso-sign-in';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { CliError } from '@utils/errors';
import { canAskForConfirmation } from '../_utils/agent-mode';
import { createSsoProfile } from '../aws-profile-create';

const CREATE = 'stacktape aws-profile create';

/**
 * `stacktape aws login`: signs in with an IAM Identity Center profile through the browser, or says why a profile needs
 * no sign-in. A profile that does not exist yet can be set up here, in a terminal.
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
    if (canAskForConfirmation()) {
      const setUp = await tuiManager.promptConfirm({
        message: `There's no AWS profile "${profile}" on this machine. Set it up to sign in through your company (IAM Identity Center)?`,
        defaultValue: true
      });
      if (setUp) {
        const saved = await createSsoProfile(profile, args);
        return { profile, signedIn: true, accountId: saved.accountId, roleName: saved.roleName };
      }
    }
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
  if (signIn.kind !== 'sso') {
    const what = {
      keys: 'uses an access key',
      role: 'assumes a role with credentials of its own',
      other: 'gets its credentials without IAM Identity Center'
    }[signIn.kind];
    tuiManager.info(
      `Profile "${profile}" ${what}, so it needs no sign-in. To sign in through your company instead, create a profile with "${CREATE}".`
    );
    return { profile, signedIn: false, kind: signIn.kind };
  }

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
