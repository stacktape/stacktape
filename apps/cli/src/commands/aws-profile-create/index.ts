import { globalStateManager } from '@application-services/global-state-manager';
import {
  awsLoginCommand,
  awsSignInTerminal,
  signInWithAwsLogin
} from '@application-services/global-state-manager/aws-sign-in';
import { principalName } from 'src/aws/login-sign-in';
import { tuiManager } from '@application-services/tui-manager';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { fsPaths } from 'src/config/runtime-paths';
import { getIniFileContent } from '@utils/fs-utils';
import { upsertAwsProfile, writeLoginProfile } from '@utils/aws-config';
import { assertAwsProfileDoesNotExist } from '../_utils/aws-profile-input';
import { canAskForConfirmation } from '../_utils/agent-mode';
import { setUpSsoProfile, type SsoProfilePrompts } from './sso';

/** The prompts of a terminal, or none where no one can answer them. */
export const ssoProfilePrompts = (): SsoProfilePrompts | undefined =>
  canAskForConfirmation()
    ? {
        text: (input) => tuiManager.promptText(input),
        select: (input) => tuiManager.promptSelect(input)
      }
    : undefined;

/** Sets up an IAM Identity Center profile and says what was saved. Shared with `aws login` for a missing profile. */
export const createSsoProfile = async (profile: string, args: StacktapeCliArgs) => {
  const saved = await setUpSsoProfile({
    profile,
    answers: {
      ...(args.ssoStartUrl === undefined ? {} : { startUrl: args.ssoStartUrl }),
      ...(args.ssoRegion === undefined ? {} : { ssoRegion: args.ssoRegion }),
      ...(args.ssoAccountId === undefined ? {} : { accountId: args.ssoAccountId }),
      ...(args.ssoRoleName === undefined ? {} : { roleName: args.ssoRoleName }),
      ...(args.region === undefined ? {} : { region: args.region })
    },
    prompts: ssoProfilePrompts(),
    // The sign-in is what this command is for: it waits for the browser even where no one can be asked anything.
    terminal: awsSignInTerminal({ interactive: true, openBrowser: args.noBrowser !== true })
  });
  const account = saved.accountName === undefined ? saved.accountId : `${saved.accountName} (${saved.accountId})`;
  tuiManager.success(
    `Saved AWS profile ${profile}: account ${account}, role ${saved.roleName}. Stacktape signs in again by itself when the session expires.`
  );
  return saved;
};

/**
 * Signs in with the browser as a root or IAM user and saves the profile that uses the sign-in. Shared with `aws login`
 * for a missing profile.
 */
export const createLoginProfile = async (profile: string, args: StacktapeCliArgs) => {
  const region = args.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1';
  const outcome = await signInWithAwsLogin({
    region,
    // The sign-in is what this command is for: it waits for the browser even where no one can be asked anything.
    terminal: awsSignInTerminal({ interactive: true, openBrowser: args.noBrowser !== true }),
    intro: `Sign in to AWS in your browser as a root user or an IAM user.`,
    retry: awsLoginCommand(profile),
    joinKey: `new:${profile}`
  });
  await writeLoginProfile({
    profile,
    loginSession: outcome.loginSession,
    ...(args.region === undefined ? {} : { region: args.region })
  });
  tuiManager.success(
    `Saved AWS profile ${profile}: ${principalName(outcome.loginSession) === 'root' ? 'root user' : `IAM user ${principalName(outcome.loginSession)}`} of AWS account ${outcome.accountId}. Stacktape renews the sign-in by itself, and asks you to sign in again when it ends.`
  );
  return { accountId: outcome.accountId, loginSession: outcome.loginSession };
};

/** How a new profile signs in: from the flags, by asking, or with an access key where no one can be asked. */
export const chooseSignInMethod = async (args: StacktapeCliArgs, canAsk: boolean) => {
  const ssoFlags = [args.ssoStartUrl, args.ssoRegion, args.ssoAccountId, args.ssoRoleName].some(
    (value) => value !== undefined
  );
  if (args.browserSignIn === true) return 'browser';
  if (ssoFlags) return 'sso';
  if (!canAsk) return 'keys';
  return tuiManager.promptSelect({
    message: 'How does this profile sign in to AWS?',
    options: [
      {
        label: 'Sign in with your browser',
        value: 'browser',
        description: "Open AWS's sign-in page (root or IAM user) to get temporary credentials on this machine."
      },
      {
        label: 'Through my company (IAM Identity Center)',
        value: 'sso',
        description: 'Sign in through your browser. Stacktape signs in again when the session expires.'
      },
      {
        label: 'With an access key',
        value: 'keys',
        description: 'Paste an access key ID and secret access key of an IAM user.'
      }
    ]
  });
};

export const commandAwsProfileCreate = async () => {
  const args = globalStateManager.args as StacktapeCliArgs;
  const canAsk = canAskForConfirmation();
  const profileInput =
    args.profile ??
    (canAsk
      ? await tuiManager.promptText({
          message: 'Choose an arbitrary profile name:',
          description: '("default" will be used as default profile value in every command. Leave blank for "default")'
        })
      : undefined);
  const profile = profileInput || 'default';

  const [credsFileContent, configFileContent] = await Promise.all([
    getIniFileContent(fsPaths.awsCredentialsFilePath()),
    getIniFileContent(fsPaths.awsConfigFilePath())
  ]);

  assertAwsProfileDoesNotExist({
    profile,
    credentialsProfiles: credsFileContent,
    configProfiles: configFileContent
  });

  const method = await chooseSignInMethod(args, canAsk);
  if (method === 'browser') return createLoginProfile(profile, args);
  if (method === 'sso') return createSsoProfile(profile, args);

  const awsAccessKeyId = await tuiManager.promptText({
    message: 'AWS_ACCESS_KEY_ID:',
    description: '(from your AWS IAM user security credentials)'
  });

  const awsSecretAccessKey = await tuiManager.promptText({
    message: 'AWS_SECRET_ACCESS_KEY:',
    description: '(keep this secret - it will be stored locally)',
    isPassword: true
  });

  await upsertAwsProfile(profile, awsAccessKeyId, awsSecretAccessKey);
  tuiManager.success(`Saved credentials for AWS profile ${profile}.`);

  return null;
};
