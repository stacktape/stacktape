import type { WizardAwsProfile, WizardState } from '../../session';

type Identity = NonNullable<WizardState['awsIdentity']>;

/**
 * Why AWS is not usable from this machine, by what fixes it: no login at all, one that ran out, an access key AWS does
 * not know, a login that may not do this, or anything else AWS said.
 */
export type AwsProblem = 'missing' | 'expired' | 'invalid' | 'denied' | 'unknown';

export const awsProblemOf = (identity: Extract<Identity, { available: false }>): AwsProblem => {
  if (identity.reason === 'no-credentials') return 'missing';
  const detail = identity.detail;
  if (/expired|sso session|token is not valid|refresh/i.test(detail)) return 'expired';
  if (
    /InvalidClientTokenId|UnrecognizedClient|SignatureDoesNotMatch|security token included in the request is invalid/i.test(
      detail
    )
  ) {
    return 'invalid';
  }
  if (/AccessDenied|not authorized|explicit deny|service control policy/i.test(detail)) return 'denied';
  return 'unknown';
};

/** How the profile in use signs in, when the machine's AWS files say. */
export const profileKind = (state: WizardState, identity: Identity): WizardAwsProfile['kind'] | undefined =>
  state.awsProfiles?.available.find((profile) => profile.name === (identity.profile ?? 'default'))?.kind;

/**
 * Where pasted keys are saved: a machine without any profile gets `default`; otherwise nothing existing changes. A
 * second try replaces the first one.
 */
export const keysProfile = (state: WizardState): string =>
  state.awsKeys?.profile ?? ((state.awsProfiles?.available.length ?? 0) === 0 ? 'default' : 'stacktape');

/**
 * What to check about a key AWS refuses, by field. AWS tells a wrong secret (`SignatureDoesNotMatch`) from a key it
 * does not know; a deactivated key is one it does not know.
 */
export const keyRefusal = (detail: string): { keyId?: string; secret?: string } =>
  /SignatureDoesNotMatch/i.test(detail)
    ? { secret: "This secret doesn't match the key ID. Check that you copied it completely." }
    : { keyId: "AWS didn't recognize this key ID. Check that you copied all of it and that it's still active in AWS." };

/** What is wrong with a pasted access key, by field, before it is sent anywhere. */
export const keyProblems = (keyId: string, secret: string): { keyId?: string; secret?: string } => ({
  ...(/^[A-Z0-9]{16,128}$/.test(keyId)
    ? {}
    : { keyId: 'Access key IDs have 16+ uppercase letters and digits (for example, AKIA…).' }),
  ...(/^[A-Za-z0-9/+=]{16,128}$/.test(secret)
    ? {}
    : { secret: 'Secret access keys are 40 characters (letters, digits, + and /) with no spaces.' })
});

/** The stack in the AWS console. */
export const stackConsoleUrl = (region: string, stackName: string, stackId: string | undefined): string => {
  const base = `https://${region}.console.aws.amazon.com/cloudformation/home?region=${region}#/stacks`;
  return stackId === undefined
    ? `${base}?filteringText=${encodeURIComponent(stackName)}`
    : `${base}/stackinfo?stackId=${encodeURIComponent(stackId)}`;
};

/** What is wrong with a typed AWS access portal URL, before it is sent: it needs a host such as acme.awsapps.com. */
export const ssoStartUrlProblem = (typed: string): string | undefined => {
  const trimmed = typed.trim();
  if (trimmed === '') return 'Enter your AWS access portal URL.';
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (url.protocol === 'https:' && url.hostname.includes('.')) return undefined;
  } catch {
    // Not a URL at all: the same answer as one without a host.
  }
  return 'Enter the whole address, like https://acme.awsapps.com/start.';
};
