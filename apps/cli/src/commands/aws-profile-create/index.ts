import { globalStateManager } from '@application-services/global-state-manager';
import { awsSignInTerminal } from '@application-services/global-state-manager/aws-sign-in';
import { tuiManager } from '@application-services/tui-manager';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { fsPaths } from 'src/config/runtime-paths';
import { getIniFileContent } from '@utils/fs-utils';
import { upsertAwsProfile } from '@utils/aws-config';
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

  const ssoFlags = [args.ssoStartUrl, args.ssoRegion, args.ssoAccountId, args.ssoRoleName].some(
    (value) => value !== undefined
  );
  const method = ssoFlags
    ? 'sso'
    : canAsk
      ? await tuiManager.promptSelect({
          message: 'How does this profile sign in to AWS?',
          options: [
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
        })
      : 'keys';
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
