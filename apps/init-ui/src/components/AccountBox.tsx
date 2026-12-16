import { Button } from '@stacktape/ui-react/button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BiCheck } from 'react-icons/bi';
import { FaGithub } from 'react-icons/fa';
import { FcGoogle } from 'react-icons/fc';
import {
  SessionError,
  type AccountBoxScreen,
  type SignInProvider,
  type SignInRequest,
  type WizardSignIn,
  type WizardState
} from '../session';
import { organizationLabel } from '../sign-in';
import { signInThroughWindow, useSignInWindow } from '../sign-in-window';
import { useMediaQuery } from '../workspace/use-media-query';
import { Field } from './Field';
import { InfoTip } from './InfoTip';
import { CLI_UNREACHABLE, SignInPanel } from './SignInPanel';
import { PROVIDER_LABEL, WindowLine, WindowStep } from './WindowStep';
import './account-box.css';

export type AccountActions = {
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  onRecheck: () => void;
  /** Tells the CLI the box is on the screen. */
  onShown: (screen: AccountBoxScreen) => void;
};

/** The project whose page showed the offer, so that signing up leaves a line on the failed-deploy card and nowhere else. */
let shownFor: string | undefined;

/** The modal before the first deploy showed the offer for this project. */
export const markOfferShown = (projectName: string | undefined) => {
  shownFor = projectName;
};

const TITLE = 'Stacktape account';

/**
 * The offer of a Stacktape account, with the sign-up in it, as a card after a failed deploy. Before the first deploy
 * the same offer opens as a modal from the Deploy button (`AccountModal`).
 *
 * It is an offer only: nothing on the page waits for it, and every deploy control works the same beside it. The form
 * asks for an email and a password, then for the code Stacktape emails. Google, GitHub and accounts that need more than
 * a password sign in in a small window that comes back on its own. Where a sign-in has got to is the CLI's to say, so
 * this renders that step; what is typed here goes to the CLI and is forgotten.
 */
export function AccountBox({
  state,
  isLocked,
  busy,
  onSignIn,
  onRecheck,
  onShown
}: AccountActions & {
  state: WizardState;
  /** The CLI does not answer, or a deploy is starting. */
  isLocked: boolean;
  busy: string | undefined;
}) {
  const [hasAccount, setHasAccount] = useState(false);
  /** No room for the link beside the title. */
  const isNarrow = useMediaQuery('(max-width: 760px)');
  const account = state.stacktapeAccount;
  const isShown = account?.signedIn === false;
  useEffect(() => {
    if (!isShown) return;
    shownFor = state.projectName;
    onShown('deploy_failed');
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- said once each time the box appears.
  }, [isShown]);

  if (account === undefined) return null;
  if (account.signedIn) return shownFor === state.projectName ? <SignedInLine account={account} /> : null;

  const isAtForm = state.signIn?.step === 'signed-out';
  const switchLink = isAtForm && (
    <button className="w-link w-small" onClick={() => setHasAccount(!hasAccount)} type="button">
      {hasAccount ? 'Create an account' : 'I already have an account'}
    </button>
  );
  return (
    <section aria-label={TITLE} className="w-card w-account is-card">
      <div className="w-account-head">
        <h2 className="w-check-title">
          {TITLE}
          <InfoTip about="the Stacktape account">
            Stacktape is free up to $200/month of managed AWS spend. You can also fix this and deploy again without an
            account.
          </InfoTip>
        </h2>
        {!isNarrow && <span className="w-check-aside">{switchLink}</span>}
      </div>
      <p className="w-check-meta">{FAILED_PITCH}</p>
      <SignInSteps
        hasAccount={hasAccount}
        isLocked={isLocked}
        isRechecking={busy === 'recheck'}
        layout="row"
        onRecheck={onRecheck}
        onSignIn={onSignIn}
        signIn={state.signIn}
        switchLink={isNarrow && switchLink}
      />
    </section>
  );
}

const FAILED_PITCH =
  "Sign in or create a free account if you'd like Stacktape to see failed deploy errors and email you to help.";

/**
 * A sign-up begun in the box, on the screens after it: while the app deploys, and once it is live. Only for the step
 * that asks for the emailed code and the ones after it, so whoever pressed Deploy first can still finish.
 */
export function UnfinishedSignUp({
  state,
  isRechecking,
  onSignIn,
  onRecheck
}: Pick<AccountActions, 'onSignIn' | 'onRecheck'> & { state: WizardState; isRechecking: boolean }) {
  const account = state.stacktapeAccount;
  const isUnfinished = isSignUpUnfinished(state);
  const [wasUnfinished, setWasUnfinished] = useState(false);
  if (isUnfinished && !wasUnfinished) setWasUnfinished(true);
  if (wasUnfinished && account?.signedIn === true) {
    return (
      <div className="w-account-after">
        <SignedInLine account={account} />
      </div>
    );
  }
  if (!isUnfinished && !(wasUnfinished && state.signIn !== undefined)) return null;
  return (
    <section aria-label={TITLE} className="w-account w-account-after">
      <SignInSteps
        hasAccount={false}
        isLocked={false}
        isRechecking={isRechecking}
        layout="steps"
        onRecheck={onRecheck}
        onSignIn={onSignIn}
        signIn={state.signIn}
      />
    </section>
  );
}

/** The emailed code was not entered yet, or its sign-in is not done. */
export const isSignUpUnfinished = ({ stacktapeAccount, signIn }: WizardState): boolean =>
  stacktapeAccount?.signedIn === false &&
  (signIn?.step === 'confirm-code' || signIn?.step === 'finishing' || signIn?.step === 'needs-organization');

/** What is left of the box once the person has signed up: who they are, in one line. */
function SignedInLine({ account }: { account: NonNullable<WizardState['stacktapeAccount']> }) {
  const { email } = account;
  const organization = account.organization === undefined ? undefined : organizationLabel(account.organization);
  return (
    <output className="w-account-done">
      <BiCheck aria-hidden size={16} />
      <span>
        Signed in{email === undefined ? ' to Stacktape' : ` as ${email}`}
        {organization === undefined
          ? '.'
          : account.deploysThroughConsole === false
            ? // Until the AWS account is connected, the Console does not record its deploys.
              ` in ${organization}.`
            : `. Deploys are recorded for ${organization}.`}
      </span>
    </output>
  );
}

/** One row of fields, one field at a time where there is no room for that, or the fields under each other in the modal. */
type FormLayout = 'row' | 'steps' | 'modal';

/**
 * In the modal, what goes on once the person has done their part, said by the main button. The step they finished stays
 * on the screen under it, dimmed, until the deploy's own screen takes over.
 */
export type ModalProgress = 'signing-in' | 'starting' | undefined;

const PROGRESS_LABEL = { 'signing-in': 'Signing in', starting: 'Starting deploy' } as const;

type Send = (label: string, request: SignInRequest) => Promise<WizardSignIn | undefined>;

/**
 * The step the CLI says the sign-in is at.
 *
 * While the sign-in window is open the form stays in place, unseen, under the waiting state: nothing around it moves,
 * and what was typed is there again if the person comes back without signing in.
 */
export function SignInSteps({
  signIn,
  layout,
  hasAccount,
  switchLink,
  actionSlot = null,
  stage = '',
  progress,
  isLocked,
  isRechecking,
  onSignIn,
  onRecheck
}: Pick<AccountActions, 'onSignIn' | 'onRecheck'> & {
  signIn: WizardSignIn | undefined;
  layout: FormLayout;
  /** The form signs in instead of up. */
  hasAccount: boolean;
  /** Switches between the two, where it is in the form. */
  switchLink?: ReactNode;
  /** In the modal: the stage its buttons deploy to. */
  stage?: string;
  /** In the modal: the step in `signIn` is done and this is what follows. */
  progress?: ModalProgress;
  /** In the modal: where the step's main button goes, under the cards. Null: nowhere, the step is not chosen. */
  actionSlot?: HTMLElement | null;
  isLocked: boolean;
  isRechecking: boolean;
}) {
  /** Which control has a request in flight, so only that one shows it and the rest wait. */
  const [pending, setPending] = useState<string | undefined>();
  /** A request that never produced a step: the CLI is gone, or refused it outright. */
  const [requestFailure, setRequestFailure] = useState<string | undefined>();
  const [email, setEmail] = useState('');
  const windowStatus = useSignInWindow();
  const step = signIn?.step;
  /** The sign-in went on from the window, so "finishing" takes the place of the waiting state and not of the form. */
  const [cameFromWindow, setCameFromWindow] = useState(false);
  if (step === 'window' ? !cameFromWindow : cameFromWindow && step !== 'finishing') setCameFromWindow(!cameFromWindow);
  /** The steps follow clicks made here, so each one may take the cursor. Not after a reload. */
  const hasActed = useRef(false);

  const send: Send = async (label, request) => {
    hasActed.current = true;
    setPending(label);
    setRequestFailure(undefined);
    try {
      return (await onSignIn(request)).signIn;
    } catch (error) {
      setRequestFailure(error instanceof SessionError ? error.message : CLI_UNREACHABLE);
      return undefined;
    } finally {
      setPending(undefined);
    }
  };

  const isModal = layout === 'modal';
  const isAway =
    progress === undefined &&
    ((signIn?.step === 'window' && windowStatus !== 'closed') || (step === 'finishing' && cameFromWindow));
  /** The step is done: out of reach, with its place kept. */
  const done = progress === undefined ? {} : ({ 'data-done': true, inert: true } as const);
  if (signIn?.step === 'signed-out' || signIn?.step === 'window' || isAway) {
    return (
      <div className="w-account-stack" {...done}>
        <EmailForm
          actionSlot={actionSlot}
          email={email}
          hasAccount={hasAccount}
          isAway={isAway}
          isLocked={isLocked}
          layout={layout}
          onEmail={setEmail}
          onWindow={(provider) =>
            signInThroughWindow(PROVIDER_LABEL[provider], () => send(provider, { route: 'start', provider }))
          }
          pending={pending}
          problem={requestFailure}
          progress={progress}
          refused={signIn?.step === 'signed-out' ? signIn.error : undefined}
          send={send}
          stage={stage}
          switchLink={switchLink}
          windowLine={isAway && signIn?.step === 'window' && <WindowLine onSignIn={onSignIn} signIn={signIn} />}
          windowOf={isAway && signIn?.step === 'window' && windowStatus !== 'blocked' ? signIn.provider : undefined}
        />
        {isAway && !isModal && (
          <div className="w-account-away">
            {signIn?.step === 'window' ? <WindowStep onSignIn={onSignIn} signIn={signIn} /> : <SigningIn />}
          </div>
        )}
      </div>
    );
  }
  if (signIn?.step === 'confirm-code') {
    const form = (
      <CodeForm
        actionSlot={actionSlot}
        // The modal shows the code step in place of the form, as a new step that takes the cursor.
        isFocused={hasActed.current || isModal}
        isLocked={isLocked}
        layout={layout}
        pending={pending}
        problem={requestFailure}
        progress={progress}
        send={send}
        signIn={signIn}
        stage={stage}
      />
    );
    return isModal ? (
      <div className="w-account-stack" {...done}>
        {form}
      </div>
    ) : (
      form
    );
  }
  if (signIn?.step === 'finishing') return <SigningIn />;
  return (
    <div className="w-account-step" {...done}>
      <SignInPanel
        connectsAws={false}
        hasFocus={hasActed.current}
        isFramed={false}
        isRechecking={isRechecking}
        isTitled={!isModal}
        onRecheck={onRecheck}
        onSignIn={onSignIn}
        signIn={signIn}
      />
      {progress !== undefined &&
        actionSlot !== null &&
        createPortal(
          <Button isLoading variant="primary">
            {PROGRESS_LABEL[progress]}
          </Button>,
          actionSlot
        )}
    </div>
  );
}

function SigningIn() {
  return (
    <p aria-busy className="w-account-busy">
      <Spinner />
      Signing in
    </p>
  );
}

/** The modal's main button: what it does to the account, and the deploy that follows. */
const deployLabel = (hasAccount: boolean, stage: string) =>
  hasAccount ? `Sign in and deploy to ${stage}` : `Create account and deploy to ${stage}`;

const alertOf = (text: string | undefined): ReactNode =>
  text === undefined ? null : (
    <p className="w-error-text" role="alert">
      {text}
    </p>
  );

/** The message of a field, as `Field` takes it. */
const messageOf = (message: string | undefined) =>
  message === undefined ? {} : { message, messageTone: 'error' as const };

/** The API's own rule. It also refuses easy guesses and passwords from known data breaches, and says so. */
const MIN_PASSWORD_LENGTH = 12;

const PROVIDERS = [
  ['google', 'Google', FcGoogle],
  ['github', 'GitHub', FaGithub]
] as const;

/** Why the sign-in window came back without a sign-in: said beside the buttons that open it. */
const WINDOW_PROBLEMS = new Set(['window-denied', 'window-expired', 'email-unverified']);

/** The CLI's end of the `not-confirmed` sentence, which names a "Check again" button of the sign-in panel. */
const RECHECK_ENDING = ' Click "Check again", or sign in again.';

/** A refusal as the form says it: the form has no "Check again" button, so its sentence ends at signing in again. */
const withoutRecheck = ({ code, message }: { code: string; message: string }) =>
  code === 'not-confirmed' && message.endsWith(RECHECK_ENDING)
    ? `${message.slice(0, -RECHECK_ENDING.length)} Sign in again.`
    : message;

function EmailForm({
  actionSlot,
  email,
  hasAccount,
  isAway,
  layout,
  switchLink,
  stage,
  refused,
  problem,
  pending,
  progress,
  windowOf,
  windowLine,
  isLocked,
  onEmail,
  onWindow,
  send
}: {
  actionSlot: HTMLElement | null;
  email: string;
  hasAccount: boolean;
  /** The person is in the sign-in window: the form keeps its place and what was typed, unseen. */
  isAway: boolean;
  layout: FormLayout;
  switchLink: ReactNode;
  stage: string;
  /** Why the last attempt was refused. */
  refused: { code: string; message: string } | undefined;
  problem: string | undefined;
  pending: string | undefined;
  progress: ModalProgress;
  /** In the modal, the form stays in view while the person is in the window: whose window it is, for its button. */
  windowOf: SignInProvider | undefined;
  /** In the modal: the ways out of the window. */
  windowLine: ReactNode;
  isLocked: boolean;
  onEmail: (email: string) => void;
  /** Signs in in the small window, started from this click. */
  onWindow: (provider: SignInProvider) => Promise<void>;
  send: Send;
}) {
  const [password, setPassword] = useState('');
  const [problems, setProblems] = useState<{ email?: string; password?: string }>({});
  /** What was refused has changed since, so the refusal is about something else. */
  const [wasEdited, setWasEdited] = useState(false);
  /** Asking for one thing at a time: which one. */
  const [asksFor, setAsksFor] = useState<'email' | 'password'>('email');
  const [filledFor, setFilledFor] = useState(hasAccount);
  if (filledFor !== hasAccount) {
    // Signing up and signing in refuse different things.
    setFilledFor(hasAccount);
    setProblems({});
    setWasEdited(true);
  }
  const field = useRef<HTMLInputElement>(null);
  const isFieldNew = useRef(false);
  const problemId = useId();
  const formId = useId();
  useEffect(() => {
    if (isFieldNew.current) field.current?.focus();
    isFieldNew.current = false;
  }, [asksFor]);
  const askFor = (next: 'email' | 'password') => {
    isFieldNew.current = next !== asksFor;
    setAsksFor(next);
  };

  /** The control that opened the window takes the cursor back when the person returns without signing in. */
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    if (isAway) return;
    if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
    opener.current = null;
  }, [isAway]);
  const goToWindow = async (provider: SignInProvider) => {
    const pressed = document.activeElement;
    await onWindow(provider);
    opener.current = pressed;
    // Whatever was refused now is about this attempt.
    setWasEdited(false);
  };

  const isBusy = pending !== undefined;
  const refusal = wasEdited ? undefined : refused;
  const emailProblem = problems.email ?? (refusal?.code === 'email-refused' ? refusal.message : undefined);
  const passwordProblem = problems.password ?? (refusal?.code === 'password-refused' ? refusal.message : undefined);
  const otherProblem =
    refusal !== undefined && refusal.code !== 'email-refused' && refusal.code !== 'password-refused'
      ? withoutRecheck(refusal)
      : undefined;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy || isLocked) return;
    const isAskingEmail = layout === 'steps' && asksFor === 'email';
    const typed = email.trim();
    const found = {
      ...(typed === ''
        ? { email: 'Enter your email address.' }
        : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)
          ? {}
          : { email: 'Enter an email address like name@example.com.' }),
      ...(isAskingEmail
        ? {}
        : password === ''
          ? { password: hasAccount ? 'Enter your password.' : 'Choose a password.' }
          : !hasAccount && password.length < MIN_PASSWORD_LENGTH
            ? { password: `Use at least ${MIN_PASSWORD_LENGTH} characters.` }
            : {})
    };
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    if (isAskingEmail) {
      askFor('password');
      return;
    }
    const next = await send('submit', {
      route: hasAccount ? 'sign-in' : 'sign-up',
      email: typed,
      password
    });
    setWasEdited(false);
    if (next?.step === 'signed-out' && next.error?.code === 'email-refused') askFor('email');
  };

  const emailProps = {
    inputMode: 'email',
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      onEmail(event.target.value);
      setWasEdited(true);
      setProblems(({ password: kept }) => (kept === undefined ? {} : { password: kept }));
    },
    readOnly: isBusy,
    reserveMessageSpace: false,
    value: email
  } as const;
  const passwordProps = {
    isConcealed: true,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      setPassword(event.target.value);
      setWasEdited(true);
      setProblems(({ email: kept }) => (kept === undefined ? {} : { email: kept }));
    },
    readOnly: isBusy,
    reserveMessageSpace: false,
    value: password
  } as const;
  const button = (
    <Button
      className="w-account-submit"
      disabled={isLocked || (isBusy && pending !== 'submit')}
      isLoading={pending === 'submit'}
      type="submit"
      variant="secondary"
    >
      {hasAccount ? 'Sign in' : 'Create account'}
    </Button>
  );
  /** Unseen and out of reach, with its size kept. */
  const away = isAway ? ({ 'data-away': true, inert: true } as const) : {};
  const continueInConsole = refusal?.code === 'needs-browser' && (
    <Button
      disabled={isLocked || isBusy}
      isLoading={pending === 'console'}
      onClick={() => void goToWindow('console')}
      variant="secondary"
    >
      Continue in the Console
    </Button>
  );
  const ways = continueInConsole || (
    <span className="w-account-or">
      <span>or</span>
      {PROVIDERS.map(([provider, name, Icon]) => (
        <button
          aria-busy={pending === provider || undefined}
          aria-label={`Continue with ${name}`}
          className="w-account-way"
          disabled={isLocked || isBusy}
          key={provider}
          onClick={() => void goToWindow(provider)}
          type="button"
        >
          <Icon aria-hidden size={15} />
          <span className="w-link w-small">{name}</span>
        </button>
      ))}
    </span>
  );

  if (layout === 'modal') {
    const isWindowProblem = refusal !== undefined && WINDOW_PROBLEMS.has(refusal.code);
    const opening = windowOf ?? pending;
    /** The rest of the form while the person is in the window: in view, out of reach. */
    const rest = isAway ? ({ 'data-done': true, inert: true } as const) : {};
    return (
      <form className="w-account-step is-modal" id={formId} noValidate onSubmit={(event) => void submit(event)}>
        <div className="w-account-providers">
          {PROVIDERS.map(([provider, name, Icon]) => (
            <Button
              disabled={isLocked || isAway || isBusy}
              icon={<Icon aria-hidden size={18} />}
              isLoading={opening === provider}
              key={provider}
              onClick={() => void goToWindow(provider)}
              variant="secondary"
            >
              {opening === provider ? `Waiting for ${name}` : `Continue with ${name}`}
            </Button>
          ))}
        </div>
        {isWindowProblem && alertOf(otherProblem)}
        {windowLine || <div className="w-account-divider">or</div>}
        <div className="w-account-rest" {...rest}>
          <Field label="Email" {...emailProps} {...messageOf(emailProblem)} />
          <Field
            label="Password"
            {...passwordProps}
            {...(passwordProblem === undefined && !hasAccount
              ? { message: `At least ${MIN_PASSWORD_LENGTH} characters` }
              : messageOf(passwordProblem))}
          />
          {alertOf(problem ?? (isWindowProblem ? undefined : otherProblem))}
          {continueInConsole}
          <div className="w-account-ways">
            {switchLink}
            {hasAccount && !continueInConsole && (
              <button
                className="w-link w-small"
                disabled={isLocked || isBusy}
                onClick={() => void goToWindow('console')}
                type="button"
              >
                Use SSO or a passkey
              </button>
            )}
          </div>
          {!hasAccount && <Terms isShort />}
        </div>
        {actionSlot !== null &&
          createPortal(
            <Button
              className="w-account-submit"
              disabled={isLocked || isAway || (isBusy && pending !== 'submit')}
              form={formId}
              isLoading={progress !== undefined || pending === 'submit' || opening === 'console'}
              type="submit"
              variant="primary"
            >
              {progress !== undefined
                ? PROGRESS_LABEL[progress]
                : opening === 'console'
                  ? 'Waiting for the Console'
                  : deployLabel(hasAccount, stage)}
            </Button>,
            actionSlot
          )}
      </form>
    );
  }

  if (layout === 'steps') {
    const fieldProblem = asksFor === 'email' ? emailProblem : passwordProblem;
    const described =
      fieldProblem === undefined ? {} : ({ 'aria-invalid': true, 'aria-describedby': problemId } as const);
    const passwordLabel = hasAccount ? 'Password' : 'Choose a password';
    return (
      <form {...away} className="w-account-step" noValidate onSubmit={(event) => void submit(event)}>
        <div className="w-account-field">
          {asksFor === 'email' ? (
            <Field aria-label="Email" placeholder="Email" ref={field} {...emailProps} {...described} />
          ) : (
            <>
              <Field
                aria-label={passwordLabel}
                placeholder={passwordLabel}
                ref={field}
                {...passwordProps}
                {...described}
              />
            </>
          )}
          {button}
        </div>
        <div id={problemId}>{alertOf(problem ?? fieldProblem ?? otherProblem)}</div>
        <div className="w-account-ways">
          {ways}
          {asksFor === 'email' ? (
            switchLink
          ) : (
            <button className="w-link w-small" disabled={isBusy} onClick={() => askFor('email')} type="button">
              Use a different email
            </button>
          )}
        </div>
        <Terms />
      </form>
    );
  }

  return (
    <form {...away} className="w-account-step" noValidate onSubmit={(event) => void submit(event)}>
      <div className="w-account-fields">
        <Field label="Email" {...emailProps} {...messageOf(emailProblem)} />
        <Field label="Password" {...passwordProps} {...messageOf(passwordProblem)} />
        {button}
      </div>
      {alertOf(problem ?? otherProblem)}
      <div className="w-account-ways">
        {ways}
        {switchLink}
      </div>
      <Terms />
    </form>
  );
}

function Terms({ isShort = false }: { /** One line in the modal's narrow column. */ isShort?: boolean }) {
  return (
    <p className="w-account-terms">
      {isShort ? 'By signing up, you agree to the' : 'By continuing, you agree to the'}{' '}
      <a className="w-link" href="https://stacktape.com/terms-of-use/" rel="noreferrer" target="_blank">
        {isShort ? 'Terms' : 'Terms of use'}
      </a>{' '}
      and{' '}
      <a className="w-link" href="https://stacktape.com/privacy-policy/" rel="noreferrer" target="_blank">
        Privacy policy
      </a>
      .
    </p>
  );
}

/** Failures after which the code in the field can never work. */
const NEEDS_NEW_CODE = new Set(['code-expired', 'too-many-codes']);

function CodeForm({
  actionSlot,
  signIn,
  layout,
  stage,
  problem,
  pending,
  progress,
  isLocked,
  isFocused,
  send
}: {
  actionSlot: HTMLElement | null;
  signIn: Extract<WizardSignIn, { step: 'confirm-code' }>;
  layout: FormLayout;
  stage: string;
  problem: string | undefined;
  pending: string | undefined;
  progress: ModalProgress;
  isLocked: boolean;
  /** The cursor goes to the field as it appears. */
  isFocused: boolean;
  send: Send;
}) {
  const [code, setCode] = useState('');
  const [wasEdited, setWasEdited] = useState(false);
  const [isShort, setIsShort] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const formId = useId();
  const isBusy = pending !== undefined;
  const { email, codesSent, error } = signIn;
  const refusal = wasEdited ? undefined : error;

  useEffect(() => {
    if (isFocused) field.current?.focus();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- as it appears.
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy || isLocked) return;
    if (code.length !== 6) {
      setIsShort(true);
      return;
    }
    const next = await send('code', { route: 'code', code });
    setWasEdited(false);
    if (next?.step === 'confirm-code') field.current?.focus();
  };
  const resend = async () => {
    const next = await send('resend', { route: 'resend' });
    setWasEdited(false);
    // The old code stops working, so it does not stay in the field.
    if (next?.step === 'confirm-code' && next.error === undefined) setCode('');
    field.current?.focus();
  };
  const isFieldProblem = refusal !== undefined && (refusal.code === 'wrong-code' || NEEDS_NEW_CODE.has(refusal.code));
  const isModal = layout === 'modal';
  const codeField = (
    <Field
      id={labelId}
      inputMode="numeric"
      {...(isModal ? { label: '6-digit code' } : {})}
      maxLength={6}
      readOnly={isBusy}
      onChange={(event) => {
        setCode(event.target.value.replaceAll(/\D/g, ''));
        setWasEdited(true);
        setIsShort(false);
      }}
      ref={field}
      reserveMessageSpace={false}
      value={code}
      {...(isShort || isFieldProblem ? { 'aria-invalid': true, 'aria-describedby': `${labelId}-problem` } : {})}
    />
  );
  const confirm = (
    <Button
      disabled={isLocked || (isBusy && pending !== 'code')}
      form={formId}
      isLoading={progress !== undefined || pending === 'code'}
      type="submit"
      variant={isModal ? 'primary' : 'secondary'}
    >
      {progress !== undefined ? PROGRESS_LABEL[progress] : isModal ? `Confirm and deploy to ${stage}` : 'Confirm'}
    </Button>
  );
  const problemLine = (
    <div id={`${labelId}-problem`}>{alertOf(isShort ? 'Enter the 6-digit code.' : (problem ?? refusal?.message))}</div>
  );
  const others = (
    <div className="w-account-ways">
      <button className="w-link w-small" disabled={isLocked || isBusy} onClick={() => void resend()} type="button">
        Send a new code
      </button>
      <button
        className="w-link w-small"
        disabled={isLocked || isBusy}
        onClick={() => void send('cancel', { route: 'cancel' })}
        type="button"
      >
        Use a different email
      </button>
      <output className="w-quiet">{codesSent > 1 && refusal === undefined ? 'New code sent.' : ''}</output>
    </div>
  );

  if (isModal) {
    return (
      <form className="w-account-step is-modal" id={formId} noValidate onSubmit={(event) => void submit(event)}>
        <p className="w-account-sent">
          We sent a 6-digit code to <strong>{email}</strong>.
        </p>
        {codeField}
        {problemLine}
        {others}
        {actionSlot !== null && createPortal(confirm, actionSlot)}
      </form>
    );
  }

  return (
    <form className="w-account-step" id={formId} noValidate onSubmit={(event) => void submit(event)}>
      <label className="w-account-code-label" htmlFor={labelId}>
        Enter the 6-digit code we sent to <strong>{email}</strong>
      </label>
      <div className="w-account-code">
        {codeField}
        {confirm}
      </div>
      {problemLine}
      {others}
    </form>
  );
}
