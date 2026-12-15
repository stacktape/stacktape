import type { WizardSignIn } from './session';

/**
 * The rules of the sign-in panel that are not about rendering, kept apart from the component so each can be checked
 * with a table.
 */

/**
 * An organization as a person would name it.
 *
 * Every account starts with one organization of its own, stored under a generated name ending in `-personal-org`.
 * `stacktape login` prints that one as "Personal organization", as the Console does, and so does the wizard.
 */
export const organizationLabel = (name: string): string =>
  name.endsWith('-personal-org') ? 'Personal organization' : name;

/**
 * Whether an address the CLI handed over may be opened in a window: Stacktape's over https, or a loopback stand-in for it over http. Anything else (a `javascript:` URL, another scheme) is never opened.
 */
export const isOpenableSignInAddress = (address: string): boolean => {
  try {
    const url = new URL(address);
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
};

/** The address the person has to visit at this step, when there is one and it may be opened. */
export const signInAddressOf = (signIn: WizardSignIn | undefined): string | undefined => {
  const address =
    signIn?.step === 'window'
      ? signIn.address
      : signIn?.step === 'waiting'
        ? signIn.verificationUriComplete
        : undefined;
  return address !== undefined && isOpenableSignInAddress(address) ? address : undefined;
};
