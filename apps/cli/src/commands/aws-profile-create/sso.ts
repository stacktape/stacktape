/**
 * Setting up a profile that signs in with IAM Identity Center (SSO), which replaces `aws configure sso`: the start URL
 * and the region, a sign-in through the browser, the account and the role, and the profile written in the
 * `sso-session` style. Every answer can come from a flag; what has no flag is asked in a terminal.
 */

import { SUPPORTED_AWS_REGIONS } from '@stacktape/config/aws-regions';
import {
  listSsoAccountRoles,
  listSsoAccounts,
  normalizeSsoStartUrl,
  refreshSsoSession,
  ssoSessionForStartUrl,
  type SsoAccount,
  type SsoEndpoints
} from 'src/aws/sso-sign-in';
import { signInWithBrowser, type AwsSignInTerminal } from '@application-services/global-state-manager/aws-sign-in';
import { CliError } from '@utils/errors';
import { writeSsoProfile } from '@utils/aws-config';

export type SsoProfileAnswers = {
  startUrl?: string;
  ssoRegion?: string;
  accountId?: string;
  roleName?: string;
  /** The region commands with this profile use. Written only when given. */
  region?: string;
};

/** What the setup asks when a flag does not answer it. Absent when no one can answer: the flag is then required. */
export type SsoProfilePrompts = {
  text: (input: { message: string; description?: string }) => Promise<string>;
  select: (input: {
    message: string;
    options: { label: string; value: string }[];
    defaultValue?: string;
  }) => Promise<string>;
};

const missingFlag = (flag: string, what: string) =>
  new CliError({
    category: 'CREDENTIALS',
    code: 'AWS_SSO_SETUP_INPUT_MISSING',
    message: `Pass ${flag} with ${what}.`,
    hints: ['Without a terminal to ask in, every answer has to come from a flag.']
  });

/** The start URL from its flag or the terminal, checked. */
const readStartUrl = async (answers: SsoProfileAnswers, prompts: SsoProfilePrompts | undefined) => {
  const rawStartUrl =
    answers.startUrl ??
    (await prompts?.text({
      message: 'Your AWS access portal URL (SSO start URL):',
      description: '(for example https://acme.awsapps.com/start; ask whoever manages your AWS access)'
    }));
  if (rawStartUrl === undefined) throw missingFlag('--sso-start-url', 'your AWS access portal URL');
  const startUrl = normalizeSsoStartUrl(rawStartUrl);
  if (startUrl === undefined) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_SSO_START_URL_INVALID',
      message: `"${rawStartUrl}" isn't an AWS access portal URL. It looks like https://acme.awsapps.com/start.`
    });
  }
  return startUrl;
};

/** The region of IAM Identity Center from its flag or the terminal, checked. */
const readSsoRegion = async (answers: SsoProfileAnswers, prompts: SsoProfilePrompts | undefined) => {
  const ssoRegion =
    answers.ssoRegion ??
    (await prompts?.select({
      message: 'Which region is your IAM Identity Center in?',
      options: SUPPORTED_AWS_REGIONS.map((region) => ({ label: region, value: region })),
      defaultValue: 'us-east-1'
    }));
  if (ssoRegion === undefined) throw missingFlag('--sso-region', 'the region of your IAM Identity Center');
  if (!/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(ssoRegion)) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_SSO_REGION_INVALID',
      message: `"${ssoRegion}" isn't an AWS region. It looks like eu-west-1.`
    });
  }
  return ssoRegion;
};

/** The account from its flag, the only one, or the terminal; one the sign-in can use. */
const chooseAccount = async (
  answers: SsoProfileAnswers,
  prompts: SsoProfilePrompts | undefined,
  accounts: SsoAccount[]
) => {
  if (accounts.length === 0) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_SSO_NO_ACCOUNTS',
      message: "Your sign-in works, but it can't use any AWS account.",
      hints: ['Ask whoever manages your AWS access to assign you to an account.']
    });
  }
  const accountId =
    answers.accountId ??
    (accounts.length === 1
      ? accounts[0]?.accountId
      : await prompts?.select({
          message: 'Which AWS account?',
          options: accounts.map((account) => ({
            label:
              account.accountName === undefined ? account.accountId : `${account.accountName} (${account.accountId})`,
            value: account.accountId
          }))
        }));
  if (accountId === undefined) throw missingFlag('--sso-account-id', 'the ID of the AWS account');
  const account = accounts.find((candidate) => candidate.accountId === accountId);
  if (account === undefined) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_SSO_ACCOUNT_NOT_AVAILABLE',
      message: `Your sign-in can't use AWS account ${accountId}.`,
      hints: [`It can use: ${accounts.map((candidate) => candidate.accountId).join(', ')}.`]
    });
  }
  return account;
};

/** The role from its flag, the only one, or the terminal; one the person has in the account. */
const chooseRole = async (
  answers: SsoProfileAnswers,
  prompts: SsoProfilePrompts | undefined,
  roles: string[],
  accountId: string
) => {
  if (roles.length === 0) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_SSO_NO_ROLES',
      message: `You have no role in AWS account ${accountId}.`,
      hints: ['Ask whoever manages your AWS access to give you a permission set in it.']
    });
  }
  const roleName =
    answers.roleName ??
    (roles.length === 1
      ? roles[0]
      : await prompts?.select({
          message: 'Which role?',
          options: roles.map((role) => ({ label: role, value: role })),
          ...(roles.includes('AdministratorAccess') ? { defaultValue: 'AdministratorAccess' } : {})
        }));
  if (roleName === undefined) throw missingFlag('--sso-role-name', 'the role to use');
  if (!roles.includes(roleName)) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'AWS_SSO_ROLE_NOT_AVAILABLE',
      message: `You have no role "${roleName}" in AWS account ${accountId}.`,
      hints: [`Your roles there: ${roles.join(', ')}.`]
    });
  }
  return roleName;
};

export const setUpSsoProfile = async ({
  profile,
  answers,
  prompts,
  terminal,
  endpoints
}: {
  profile: string;
  answers: SsoProfileAnswers;
  prompts: SsoProfilePrompts | undefined;
  terminal: AwsSignInTerminal;
  endpoints?: SsoEndpoints;
}) => {
  const startUrl = await readStartUrl(answers, prompts);
  const ssoRegion = await readSsoRegion(answers, prompts);

  const session = await ssoSessionForStartUrl({ startUrl, region: ssoRegion });
  const { sessionName } = session;
  // Someone signed in to the same portal already, from here or with the AWS CLI, does not sign in again.
  if (!(await refreshSsoSession(session, endpoints === undefined ? {} : { endpoints }))) {
    await signInWithBrowser({
      session,
      terminal,
      endpoints,
      intro: `Sign in to ${startUrl} in your browser.`,
      retry: 'stacktape aws-profile create'
    });
  }
  const options = endpoints === undefined ? {} : { endpoints };

  const account = await chooseAccount(answers, prompts, await listSsoAccounts(session, options));
  const { accountId } = account;
  const roleName = await chooseRole(
    answers,
    prompts,
    await listSsoAccountRoles(session, accountId, options),
    accountId
  );

  await writeSsoProfile({
    profile,
    sessionName,
    startUrl,
    ssoRegion,
    accountId,
    roleName,
    ...(answers.region === undefined ? {} : { region: answers.region })
  });
  return { profile, accountId, accountName: account.accountName, roleName, sessionName };
};
