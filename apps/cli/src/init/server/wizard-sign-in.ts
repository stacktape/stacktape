import { isRecord } from '@utils/misc';
/**
 * Signing in to Stacktape from inside the wizard.
 *
 * Deploying is the first thing in the wizard that needs an account, and for most people it is also the first time
 * they meet one. Sending them to a terminal for it loses them, so the page offers it and this module drives the steps.
 * There are two ways in. One is a small browser window that goes straight to Google or GitHub, or to the Console's
 * sign-in page, and returns to this server on its own. The other is the page's own form: an email and a password, and
 * for a new account the code Stacktape emails. Both end with an organization choice when the account has several.
 *
 * The window can only return to a page on a loopback address, and needs a Console that knows the flow. Without either,
 * the sign-in is the one `stacktape login` uses: the Console's `/device` page, where the person approves a code.
 *
 * Two kinds of state live here and they never mix. `WizardSignIn` is what the page renders, and is pushed to it like
 * the rest of the wizard state: which step, the code to compare and what went wrong. Everything that authenticates (the
 * device code, the window's one-time code, the password while its emailed code is awaited, that code, the session token while an organization is
 * chosen, the API key) stays in this closure or in the dependencies, and is dropped on success, on cancel and when the
 * session ends. None of it is ever part of an error.
 *
 * The Stacktape API is reached only through `WizardSignInDependencies`, so the flow runs end to end over the real HTTP
 * server against a loopback stand-in for the API.
 *
 * Results are told apart with `ok === false` rather than `!ok` throughout: the CLI compiles without strict null checks,
 * where only the explicit comparison narrows a union.
 */

export type WizardSignInErrorCode =
  | 'expired'
  | 'denied'
  | 'unsupported'
  | 'window-expired'
  | 'window-denied'
  | 'email-unverified'
  | 'network'
  | 'failed'
  | 'exchange-failed'
  | 'save-failed'
  | 'not-confirmed'
  | 'password-refused'
  | 'email-refused'
  | 'wrong-credentials'
  | 'needs-browser'
  | 'wrong-code'
  | 'code-expired'
  | 'too-many-codes'
  | 'newer-sign-up'
  | 'rate-limited'
  | 'unknown';

/** What went wrong at the current step. `code` lets the page offer the matching way out, or mark the field. */
export type WizardSignInError = { code: WizardSignInErrorCode; message: string };

export type WizardSignInOrganization = { id: string; name: string };

/** Where the sign-in window goes: straight to a provider, or to the Console's sign-in page with every method. */
export type WindowProvider = 'google' | 'github' | 'console';

/** One step at a time, as the page renders it. Serialised as-is, so nothing here may be a secret. */
export type WizardSignIn =
  | { step: 'signed-out'; error?: WizardSignInError }
  /**
   * Waiting for the person to approve the code in the Console tab. The user code is meant to be shown; it cannot sign
   * anyone in by itself. The addresses are kept so the page can open the tab again, also after a reload.
   */
  | {
      step: 'waiting';
      userCode: string;
      verificationUri: string;
      verificationUriComplete: string;
      /** Milliseconds since the epoch. */
      expiresAt: number;
    }
  /** Waiting for the sign-in window to return. The address is kept so the page can open the window again. */
  | {
      step: 'window';
      provider: WindowProvider;
      address: string;
      /** Milliseconds since the epoch. */
      expiresAt: number;
    }
  /** Waiting for the code emailed to an address that is not confirmed yet. `codesSent` counts them, from 1. */
  | { step: 'confirm-code'; email: string; codesSent: number; error?: WizardSignInError }
  | { step: 'needs-organization'; organizations: WizardSignInOrganization[]; error?: WizardSignInError }
  /** Signed in; the key is being issued, saved and checked. */
  | { step: 'finishing' };

export type WizardSignInAction =
  /**
   * Without `window`, the device flow. `returnAddress` is where this server answers the page, and absent when that is
   * not a loopback address, because the window could not return there.
   */
  | { kind: 'start'; window?: { provider: WindowProvider; returnAddress?: string } }
  | { kind: 'sign-up' | 'sign-in'; email: string; password: string }
  | { kind: 'code'; code: string }
  | { kind: 'resend' }
  | { kind: 'organization'; organizationId: string }
  | { kind: 'cancel' };

export type SignInFailure = { ok: false; code: WizardSignInErrorCode; detail?: string };

type EmailCredentials = { email: string; password: string };
type EmailOutcome = { ok: true; sessionToken: string } | { ok: true; codeSent: true } | SignInFailure;

type ApiKeyIssued = { ok: true; apiKey: string };

export type WizardSignInDependencies = {
  /** Asks the Stacktape API for a device code and starts polling for its approval. */
  start: () => Promise<
    | {
        ok: true;
        userCode: string;
        verificationUri: string;
        verificationUriComplete: string;
        expiresAt: number;
        /** Settles once the code is approved, denied or expired. Never settles after `cancel`. */
        completed: Promise<{ ok: true; sessionToken: string } | SignInFailure>;
        cancel: () => void;
      }
    | SignInFailure
  >;
  /** Asks the Stacktape API for the address of a sign-in window. Fails with `unsupported` on an API without it. */
  startWindow?: (input: { provider: WindowProvider; returnAddress: string }) => Promise<
    | {
        ok: true;
        address: string;
        expiresAt: number;
        /** Takes what a window brought back. False when it is not the window this attempt waits for. */
        receive: (returned: URLSearchParams) => boolean;
        /** Settles once the window returned or its time ran out. Never settles after `cancel`. */
        completed: Promise<{ ok: true; sessionToken: string } | SignInFailure>;
        cancel: () => void;
      }
    | SignInFailure
  >;
  /** Signing up and signing in with an email and a password. Absent: only the Console tab. */
  email?: {
    signUp: (credentials: EmailCredentials) => Promise<EmailOutcome>;
    signIn: (credentials: EmailCredentials) => Promise<EmailOutcome>;
    /** Confirms the address with the emailed code, which also signs in. */
    confirm: (
      input: EmailCredentials & { code: string }
    ) => Promise<{ ok: true; sessionToken: string } | SignInFailure>;
    sendCode: (email: string) => Promise<{ ok: true } | SignInFailure>;
  };
  /** Exchanges the session token for the API key, or reports which organizations the user must pick from. */
  exchange: (sessionToken: string) => Promise<
    | ApiKeyIssued
    | {
        ok: true;
        organizations: WizardSignInOrganization[];
        choose: (organizationId: string) => Promise<ApiKeyIssued | SignInFailure>;
      }
    | SignInFailure
  >;
  /** Stores the key where `stacktape login` stores it, so the deploy child finds it. */
  saveApiKey: (apiKey: string) => Promise<void>;
};

const withDetail = (detail: string | undefined, format: (detail: string) => string, otherwise = ''): string => {
  const trimmed = detail?.trim().slice(0, 200) ?? '';
  return trimmed === '' ? otherwise : format(trimmed.replace(/[.\s]+$/, ''));
};

const reasonAfter = (detail: string | undefined) => withDetail(detail, (reason) => `: ${reason}`);

/** Every sentence the sign-in panel shows for a failure: what happened, then what to do next. */
const SIGN_IN_ERROR_MESSAGES: Record<WizardSignInErrorCode, (detail: string | undefined) => string> = {
  expired: () => 'The sign-in code expired. Sign in again to get a new one.',
  denied: () => 'Sign-in was denied in the Console. Sign in again if you still want to use your account.',
  'window-expired': () => 'The sign-in window was open too long. Try again.',
  'window-denied': () => 'Sign-in was cancelled. Try again, or use your email.',
  'email-unverified': () =>
    "That account's email address isn't confirmed yet. Confirm it with Google or GitHub, or sign up with your email here.",
  network: () => "Couldn't reach Stacktape. Check your internet connection and try again.",
  failed: (detail) => `Couldn't finish sign-in${reasonAfter(detail)}. Try again.`,
  'exchange-failed': (detail) =>
    `You're signed in, but Stacktape couldn't create an API key for this computer${reasonAfter(detail)}. Try again.`,
  'save-failed': (detail) =>
    `You're signed in, but the wizard couldn't save the API key on this computer${reasonAfter(detail)}. Check that your home folder is writable, then try again.`,
  'not-confirmed': (detail) =>
    `You're signed in, but the wizard couldn't verify your account${reasonAfter(detail)}. Click "Check again", or sign in again.`,
  'password-refused': (detail) => detail ?? "Stacktape didn't accept that password. Choose a different one.",
  'email-refused': () => 'Enter an email address like name@example.com.',
  'wrong-credentials': () => 'Incorrect email or password. Try Google or GitHub if you signed up that way.',
  'needs-browser': () => 'This account needs more than a password to sign in. Continue in the Console.',
  'wrong-code': () => "That code isn't correct. Use the code from the most recent email.",
  'code-expired': () => 'This code has expired. Send a new code.',
  'too-many-codes': () => 'Too many attempts with this code. Send a new code.',
  'newer-sign-up': () =>
    'A newer sign-up changed the password for this email, so this code no longer works. Sign up again for a new code.',
  'rate-limited': () => 'Too many attempts. Wait a few minutes and try again.',
  unsupported: (detail) => `Couldn't sign in${reasonAfter(detail)}. Try again.`,
  unknown: (detail) => `Couldn't sign in${reasonAfter(detail)}. Try again.`
};

export const signInErrorMessage = ({ code, detail }: { code: WizardSignInErrorCode; detail?: string }): string =>
  SIGN_IN_ERROR_MESSAGES[code](detail);

const MAX_ORGANIZATION_ID_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
/** Above the API's own limit of 128, which answers with a sentence for the person. */
const MAX_PASSWORD_LENGTH = 1000;

/**
 * Reads one sign-in request at the HTTP boundary: the route names the action, the body carries its fields. Returns
 * undefined for anything that is not exactly one of the supported shapes.
 */
const parseStart = (fields: Record<string, unknown>): WizardSignInAction | undefined => {
  const { provider } = fields;
  if (provider === undefined) return { kind: 'start' };
  return provider === 'google' || provider === 'github' || provider === 'console'
    ? { kind: 'start', window: { provider } }
    : undefined;
};

const parseCredentials = (
  kind: 'sign-up' | 'sign-in',
  fields: Record<string, unknown>
): WizardSignInAction | undefined => {
  const { email, password } = fields;
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email) || email.length > MAX_EMAIL_LENGTH)
    return undefined;
  if (typeof password !== 'string' || password === '' || password.length > MAX_PASSWORD_LENGTH) return undefined;
  return { kind, email, password };
};

const parseOrganization = (fields: Record<string, unknown>): WizardSignInAction | undefined => {
  const { organizationId } = fields;
  if (typeof organizationId !== 'string') return undefined;
  if (organizationId.length === 0 || organizationId.length > MAX_ORGANIZATION_ID_LENGTH) return undefined;
  return { kind: 'organization', organizationId };
};

export const parseSignInAction = (route: string, body: unknown): WizardSignInAction | undefined => {
  const fields = isRecord(body) ? body : {};

  switch (route) {
    case 'start':
      return parseStart(fields);
    case 'cancel':
      return { kind: 'cancel' };
    case 'sign-up':
    case 'sign-in':
      return parseCredentials(route, fields);
    case 'code': {
      const { code } = fields;
      return typeof code === 'string' && /^\d{6}$/.test(code) ? { kind: 'code', code } : undefined;
    }
    case 'resend':
      return { kind: 'resend' };
    case 'organization':
      return parseOrganization(fields);
    default:
      return undefined;
  }
};

/** Held in memory between two requests of one attempt. Never serialised. */
type Pending =
  | { kind: 'waiting'; cancel: () => void; receive?: (returned: URLSearchParams) => boolean }
  | { kind: 'code'; email: string; password: string }
  | {
      kind: 'organization';
      organizations: WizardSignInOrganization[];
      choose: (organizationId: string) => Promise<ApiKeyIssued | SignInFailure>;
    };

export type WizardSignInFlow = {
  /** The step the page should render now. */
  state: () => WizardSignIn;
  /**
   * Applies one action and resolves when the step it leads to is known.
   *
   * Throws only for a request the page could not have produced, such as an organization that was not offered.
   * Everything a user can cause is reported in the state instead.
   */
  handle: (action: WizardSignInAction) => Promise<void>;
  /**
   * Takes what a sign-in window brought back to this server. False when no attempt here waits for it: it is from an
   * earlier attempt, or not from a sign-in at all.
   */
  receiveWindow: (returned: URLSearchParams) => boolean;
  /** Abandons the attempt in progress and forgets everything held for it. */
  reset: () => void;
};

/** How a person signed in, for counting: which way in, and whether it confirmed a new account. */
export type WizardSignInMethod = {
  method: 'email' | 'google' | 'github' | 'console_window' | 'browser_tab';
  isNewAccount: boolean;
};

export const createWizardSignIn = ({
  dependencies,
  onChange,
  onSignedIn,
  confirmAccount
}: {
  dependencies: WizardSignInDependencies;
  /** Called when the step changes with no request in flight to report it: the approval arriving. */
  onChange: () => void;
  /** Called once the account check has confirmed a sign-in made here. */
  onSignedIn?: (how: WizardSignInMethod) => void;
  /** Re-runs the session's account check once the key is saved, and reports what it found. */
  confirmAccount: () => Promise<{ signedIn: boolean; detail: string }>;
}): WizardSignInFlow => {
  let current: WizardSignIn = { step: 'signed-out' };
  let pending: Pending | undefined;
  /** Incremented by every action and every reset, so work that was overtaken can tell and stop. */
  let generation = 0;
  let workingOn: number | undefined;
  let how: WizardSignInMethod = { method: 'browser_tab', isNewAccount: false };

  const describe = (failure: SignInFailure): WizardSignInError => ({
    code: failure.code,
    message: signInErrorMessage(failure)
  });

  const dropPending = () => {
    if (pending?.kind === 'waiting') pending.cancel();
    pending = undefined;
  };

  const signedOutWith = (failure: SignInFailure) => {
    dropPending();
    current = { step: 'signed-out', error: describe(failure) };
  };

  /** A dependency that throws is a failure like any other, not a reason to drop the request. */
  const attempt = async <Result extends { ok: true }>(
    call: () => Promise<Result | SignInFailure>
  ): Promise<Result | SignInFailure> => {
    try {
      return await call();
    } catch (error) {
      return { ok: false, code: 'unknown', ...(error instanceof Error ? { detail: error.message } : {}) };
    }
  };

  const persist = async (apiKey: string, isCurrent: () => boolean): Promise<void> => {
    try {
      await dependencies.saveApiKey(apiKey);
    } catch (error) {
      signedOutWith({ ok: false, code: 'save-failed', ...(error instanceof Error ? { detail: error.message } : {}) });
      return;
    }
    dropPending();
    const account = await confirmAccount();
    if (account.signedIn) {
      onSignedIn?.(how);
      // The check has reset the flow already, and the page has nothing left to show for it.
      current = { step: 'signed-out' };
    } else if (isCurrent()) {
      current = { step: 'signed-out', error: describe({ ok: false, code: 'not-confirmed', detail: account.detail }) };
    }
  };

  const finish = async (sessionToken: string, isCurrent: () => boolean): Promise<void> => {
    dropPending();
    current = { step: 'finishing' };
    onChange();
    const exchanged = await attempt(() => dependencies.exchange(sessionToken));
    if (!isCurrent()) return;
    if (exchanged.ok === false) {
      signedOutWith(exchanged);
      return;
    }
    if ('organizations' in exchanged) {
      pending = { kind: 'organization', organizations: exchanged.organizations, choose: exchanged.choose };
      current = { step: 'needs-organization', organizations: exchanged.organizations };
      return;
    }
    await persist(exchanged.apiKey, isCurrent);
  };

  /** Not awaited by the request: the person finishes in the other tab or window, up to minutes later. */
  const continueAfter = (
    completed: Promise<{ ok: true; sessionToken: string } | SignInFailure>,
    isCurrent: () => boolean
  ) => {
    void completed
      .then(
        async (outcome) => {
          if (!isCurrent()) return;
          if (outcome.ok === false) signedOutWith(outcome);
          else await finish(outcome.sessionToken, isCurrent);
        },
        () => {
          if (isCurrent()) signedOutWith({ ok: false, code: 'failed' });
        }
      )
      .then(onChange);
  };

  /** Starts a window sign-in. False when it is not possible here, which leaves the device flow. */
  const openWindow = async (
    { provider, returnAddress }: { provider: WindowProvider; returnAddress?: string },
    isCurrent: () => boolean
  ): Promise<boolean> => {
    const { startWindow } = dependencies;
    if (startWindow === undefined || returnAddress === undefined) return false;
    const started = await attempt(() => startWindow({ provider, returnAddress }));
    if (!isCurrent()) {
      if (started.ok !== false) started.cancel();
      return true;
    }
    if (started.ok === false) {
      if (started.code === 'unsupported') return false;
      signedOutWith(started);
      return true;
    }
    how = { method: provider === 'console' ? 'console_window' : provider, isNewAccount: false };
    pending = { kind: 'waiting', cancel: started.cancel, receive: started.receive };
    current = { step: 'window', provider, address: started.address, expiresAt: started.expiresAt };
    continueAfter(started.completed, isCurrent);
    return true;
  };

  /** Email sign-in. A flow without it fails like any dependency that throws. */
  const emailDependency = () => {
    if (dependencies.email === undefined) throw new TypeError("Email sign-in isn't available here.");
    return dependencies.email;
  };

  const signUpOrIn = async (
    { kind, email, password }: Extract<WizardSignInAction, { kind: 'sign-up' | 'sign-in' }>,
    isCurrent: () => boolean
  ): Promise<void> => {
    how = { method: 'email', isNewAccount: false };
    dropPending();
    const outcome = await attempt(() =>
      kind === 'sign-up' ? emailDependency().signUp({ email, password }) : emailDependency().signIn({ email, password })
    );
    if (!isCurrent()) return;
    if (outcome.ok === false) {
      signedOutWith(outcome);
      return;
    }
    if ('codeSent' in outcome) {
      pending = { kind: 'code', email, password };
      current = { step: 'confirm-code', email, codesSent: 1 };
      return;
    }
    await finish(outcome.sessionToken, isCurrent);
  };

  const confirmEmail = async (
    action: Extract<WizardSignInAction, { kind: 'code' | 'resend' }>,
    isCurrent: () => boolean
  ): Promise<void> => {
    if (pending?.kind !== 'code' || current.step !== 'confirm-code') return;
    const { email, password } = pending;
    const { codesSent } = current;
    if (action.kind === 'resend') {
      const sent = await attempt(() => emailDependency().sendCode(email));
      if (!isCurrent()) return;
      current =
        sent.ok === false
          ? { step: 'confirm-code', email, codesSent, error: describe(sent) }
          : { step: 'confirm-code', email, codesSent: codesSent + 1 };
      return;
    }
    const { code } = action;
    const confirmed = await attempt(() => emailDependency().confirm({ email, password, code }));
    if (!isCurrent()) return;
    if (confirmed.ok === false) {
      // The code belongs to another sign-up, so no code will ever match this one.
      if (confirmed.code === 'newer-sign-up') signedOutWith(confirmed);
      else current = { step: 'confirm-code', email, codesSent, error: describe(confirmed) };
      return;
    }
    how = { method: 'email', isNewAccount: true };
    await finish(confirmed.sessionToken, isCurrent);
  };

  const perform = async (
    action: Exclude<WizardSignInAction, { kind: 'cancel' }>,
    isCurrent: () => boolean
  ): Promise<void> => {
    if (action.kind === 'sign-up' || action.kind === 'sign-in') return signUpOrIn(action, isCurrent);
    if (action.kind === 'code' || action.kind === 'resend') return confirmEmail(action, isCurrent);

    if (action.kind === 'start') {
      dropPending();
      if (action.window !== undefined && (await openWindow(action.window, isCurrent))) return;
      how = { method: 'browser_tab', isNewAccount: false };
      const started = await attempt(() => dependencies.start());
      if (!isCurrent()) {
        if (started.ok !== false) started.cancel();
        return;
      }
      if (started.ok === false) {
        signedOutWith(started);
        return;
      }
      pending = { kind: 'waiting', cancel: started.cancel };
      current = {
        step: 'waiting',
        userCode: started.userCode,
        verificationUri: started.verificationUri,
        verificationUriComplete: started.verificationUriComplete,
        expiresAt: started.expiresAt
      };
      continueAfter(started.completed, isCurrent);
      return;
    }

    if (action.kind !== 'organization' || pending?.kind !== 'organization') return;
    const { organizations, choose } = pending;
    // Checked again after the choice: a cancel or a new start while it ran makes its result irrelevant.
    const chosen = await attempt(() => choose(action.organizationId));
    if (!isCurrent()) return;
    if (chosen.ok === false) {
      current = { step: 'needs-organization', organizations, error: describe(chosen) };
      return;
    }
    current = { step: 'finishing' };
    onChange();
    await persist(chosen.apiKey, isCurrent);
  };

  const reset = () => {
    generation += 1;
    workingOn = undefined;
    dropPending();
    current = { step: 'signed-out' };
  };

  return {
    state: () => current,
    reset,
    receiveWindow: (returned) => {
      if (pending?.kind !== 'waiting' || pending.receive?.(returned) !== true) return false;
      // The page moves on at once: the window may close before the API has answered.
      if (returned.has('code')) current = { step: 'finishing' };
      onChange();
      return true;
    },
    handle: async (action) => {
      if (action.kind === 'cancel') {
        reset();
        return;
      }
      if ((action.kind === 'sign-up' || action.kind === 'sign-in') && dependencies.email === undefined) return;
      if (action.kind === 'organization') {
        // A choice from a stale tab must not overtake the approval this flow is waiting for.
        if (pending?.kind !== 'organization') return;
        // The id is looked up in the list this flow published; an unknown one is a rejected request.
        if (!pending.organizations.some((organization) => organization.id === action.organizationId)) {
          throw new Error("Couldn't select that organization. Pick one from the list.");
        }
      }
      // A double click, or a second tab, must not run the same step twice.
      if (workingOn !== undefined) return;

      const mine = (generation += 1);
      workingOn = mine;
      try {
        await perform(action, () => generation === mine);
      } finally {
        if (workingOn === mine) workingOn = undefined;
      }
    }
  };
};
