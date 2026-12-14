/**
 * Signing in to AWS IAM Identity Center from the wizard, with the CLI's own sign-in (`src/aws/sso-sign-in.ts`): again for
 * the profile the deploy uses, or for the first time from a start URL and a region, which ends in a new profile. What
 * reaches the page is the address and code to approve, the accounts and the roles: never a token or a client secret.
 */

import { getAwsProfileDescriptions, writeSsoProfile } from '@utils/aws-config';
import {
  listSsoAccountRoles,
  listSsoAccounts,
  normalizeSsoStartUrl,
  readAwsProfileSignIn,
  refreshSsoSession,
  ssoSessionForStartUrl,
  startSsoSignIn,
  type SsoEndpoints,
  type SsoSession,
  type SsoSignInPrompt
} from 'src/aws/sso-sign-in';

export type AwsSsoPrompt = Partial<SsoSignInPrompt>;

type Running<Outcome> = { finished: Promise<Outcome>; cancel: () => void };

const done = <Outcome>(outcome: Outcome): Running<Outcome> => ({
  finished: Promise.resolve(outcome),
  cancel: () => {}
});

/** Signs in again with an IAM Identity Center profile: silently when the refresh token still works. */
export const signInToAwsProfile = ({
  profile,
  onPrompt,
  openBrowser,
  endpoints
}: {
  profile: string;
  onPrompt: (prompt: AwsSsoPrompt) => void;
  openBrowser?: (url: string) => Promise<unknown>;
  endpoints?: SsoEndpoints;
}): Running<{ ok: boolean; detail: string }> => {
  let cancel = () => {};
  let isCancelled = false;
  const finished = (async () => {
    const signIn = await readAwsProfileSignIn(profile);
    if (signIn.kind === 'invalid') return { ok: false, detail: signIn.problem };
    if (signIn.kind !== 'sso') {
      return { ok: false, detail: `Profile ${profile} doesn't sign in through IAM Identity Center.` };
    }
    if (await refreshSsoSession(signIn.session, endpoints === undefined ? {} : { endpoints })) {
      return { ok: true, detail: 'Signed in to AWS.' };
    }
    if (isCancelled) return { ok: false, detail: 'The sign-in was cancelled.' };
    const running = startSsoSignIn({
      session: signIn.session,
      onPrompt,
      ...(openBrowser === undefined ? {} : { openBrowser }),
      ...(endpoints === undefined ? {} : { endpoints })
    });
    cancel = running.cancel;
    const outcome = await running.completed;
    return outcome.ok === false ? { ok: false, detail: outcome.detail } : { ok: true, detail: 'Signed in to AWS.' };
  })();
  return {
    finished,
    cancel: () => {
      isCancelled = true;
      cancel();
    }
  };
};

export type SsoSetupAccount = { id: string; name?: string };
export type SsoSetupField = 'startUrl' | 'region';
export type SsoSetupSignInOutcome =
  | { ok: true; accounts: SsoSetupAccount[] }
  | { ok: false; field?: SsoSetupField; detail: string };

/**
 * Signs in to a company's IAM Identity Center for the first time, from the start URL and region typed on the page, and
 * lists the accounts the sign-in can use.
 */
export const startSsoSetupSignIn = ({
  startUrl: typedStartUrl,
  region,
  onPrompt,
  openBrowser,
  endpoints
}: {
  startUrl: string;
  region: string;
  onPrompt: (prompt: AwsSsoPrompt) => void;
  openBrowser?: (url: string) => Promise<unknown>;
  endpoints?: SsoEndpoints;
}): Running<SsoSetupSignInOutcome> => {
  const startUrl = normalizeSsoStartUrl(typedStartUrl);
  if (startUrl === undefined) {
    return done({
      ok: false,
      field: 'startUrl',
      detail: 'Enter your AWS access portal URL, like https://acme.awsapps.com/start.'
    });
  }
  if (!/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(region)) {
    return done({ ok: false, field: 'region', detail: 'Choose the region your IAM Identity Center is in.' });
  }
  let cancel = () => {};
  let isCancelled = false;
  const options = endpoints === undefined ? {} : { endpoints };
  const finished = (async (): Promise<SsoSetupSignInOutcome> => {
    const session = await ssoSessionForStartUrl({ startUrl, region });
    if (!(await refreshSsoSession(session, options))) {
      if (isCancelled) return { ok: false, detail: 'The sign-in was cancelled.' };
      const running = startSsoSignIn({
        session,
        onPrompt,
        ...(openBrowser === undefined ? {} : { openBrowser }),
        ...options
      });
      cancel = running.cancel;
      const outcome = await running.completed;
      if (outcome.ok === false) {
        // AWS refuses a start URL it does not know, and a region without this IAM Identity Center does not answer it.
        const field: SsoSetupField | undefined = /start URL/.test(outcome.detail)
          ? 'startUrl'
          : /Couldn't reach/.test(outcome.detail)
            ? 'region'
            : undefined;
        return { ok: false, ...(field === undefined ? {} : { field }), detail: outcome.detail };
      }
    }
    try {
      const accounts = await listSsoAccounts(session, options);
      if (accounts.length === 0) {
        return {
          ok: false,
          detail:
            "You're signed in, but you can't use any AWS account. Ask whoever manages your AWS access to add you to one."
        };
      }
      return {
        ok: true,
        accounts: accounts.map((account) => ({
          id: account.accountId,
          ...(account.accountName === undefined ? {} : { name: account.accountName })
        }))
      };
    } catch (error) {
      return {
        ok: false,
        detail: `Couldn't list your AWS accounts: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  })();
  return {
    finished,
    cancel: () => {
      isCancelled = true;
      cancel();
    }
  };
};

const sessionOf = async ({ startUrl, region }: { startUrl: string; region: string }): Promise<SsoSession> =>
  ssoSessionForStartUrl({ startUrl: normalizeSsoStartUrl(startUrl) ?? startUrl, region });

/** The roles the sign-in has in one account. */
export const ssoSetupRoles = async ({
  startUrl,
  region,
  accountId,
  endpoints
}: {
  startUrl: string;
  region: string;
  accountId: string;
  endpoints?: SsoEndpoints;
}) =>
  listSsoAccountRoles(await sessionOf({ startUrl, region }), accountId, endpoints === undefined ? {} : { endpoints });

/**
 * The name of the new profile: `default` on a machine without profiles, which every tool then reads; otherwise one named
 * after the account, beside the others, so nothing existing changes.
 */
export const ssoProfileName = (taken: Set<string>, account: SsoSetupAccount) => {
  if (taken.size === 0) return 'default';
  const base =
    (account.name ?? account.id)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || account.id;
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? base : `${base}-${index}`;
    if (!taken.has(name)) return name;
  }
};

/** Writes the profile in the `sso-session` style and says its name. */
export const saveSsoSetupProfile = async ({
  startUrl,
  region,
  account,
  roleName,
  profileRegion
}: {
  startUrl: string;
  region: string;
  account: SsoSetupAccount;
  roleName: string;
  /** The region the deploy goes to, written as the profile's region. */
  profileRegion?: string;
}) => {
  const session = await sessionOf({ startUrl, region });
  const taken = new Set((await getAwsProfileDescriptions().catch(() => [])).map((entry) => entry.name));
  const profile = ssoProfileName(taken, account);
  await writeSsoProfile({
    profile,
    sessionName: session.sessionName ?? session.cacheKey,
    startUrl: session.startUrl,
    ssoRegion: region,
    accountId: account.id,
    roleName,
    ...(profileRegion === undefined ? {} : { region: profileRegion })
  });
  return profile;
};
