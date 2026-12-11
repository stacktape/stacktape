import { Button } from '@stacktape/ui-react/button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { TextField } from '@stacktape/ui-react/text-field';
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { BiCheck } from 'react-icons/bi';
import { FaGithub } from 'react-icons/fa';
import { FcGoogle } from 'react-icons/fc';
import {
  SessionError,
  type AccountBoxScreen,
  type SignInRequest,
  type WizardSignIn,
  type WizardState
} from '../session';
import { organizationLabel } from '../sign-in';
import { Section } from '../steps/deploy/Section';
import { useMediaQuery } from '../workspace/use-media-query';
import { InfoTip } from './InfoTip';
import { CLI_UNREACHABLE, SignInPanel, startSignInInNewTab } from './SignInPanel';
import './account-box.css';

export type AccountActions = {
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  onRecheck: () => void;
  /** Tells the CLI the box is on the screen. */
  onShown: (screen: AccountBoxScreen) => void;
};

/** The two versions of the offer on the Deploy step: the last row of its checklist, or under its Deploy button. */
export type AccountVersion = 'a' | 'b';

/** Which version this browser shows. For choosing between the two; goes away with the one that loses. */
export const accountVersion = (): AccountVersion => {
  try {
    return localStorage.getItem('stacktape-review-account') === 'b' ? 'b' : 'a';
  } catch {
    return 'a';
  }
};

/** The project whose page showed the box, so that signing up leaves a line in its place and nowhere else. */
let shownFor: string | undefined;

const TITLE = 'Stacktape account';

/**
 * The offer of a Stacktape account, with the sign-up in it: on the Deploy step (a row of the checklist, or the end of
 * the summary), and as a card after a failed deploy.
 *
 * It is an offer only: nothing on the page waits for it, and every deploy control works the same beside it. The form
 * asks for an email and a password, then for the code Stacktape emails. Google, GitHub and accounts that need more than
 * a password sign in on the Console's page in a new tab. Where a sign-in has got to is the CLI's to say, so this renders
 * that step; what is typed here goes to the CLI and is forgotten.
 */
export function AccountBox({
  state,
  place,
  isLocked,
  busy,
  onDeployWithout,
  onSignIn,
  onRecheck,
  onShown
}: AccountActions & {
  state: WizardState;
  place: 'checklist' | 'summary' | 'failed';
  /** The CLI does not answer, or a deploy is starting. */
  isLocked: boolean;
  busy: string | undefined;
  /** Deploys as the page's own button does. Absent where that button is beside the box. */
  onDeployWithout?: () => void;
}) {
  const [hasAccount, setHasAccount] = useState(false);
  /** No room for the link beside the title. */
  const isNarrow = useMediaQuery('(max-width: 760px)');
  const account = state.stacktapeAccount;
  const isShown = account?.signedIn === false;
  const screen: AccountBoxScreen = place === 'failed' ? 'deploy_failed' : 'deploy';
  useEffect(() => {
    if (!isShown) return;
    shownFor = state.projectName;
    onShown(screen);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- said once each time the box appears.
  }, [isShown, screen]);

  if (account === undefined) return null;
  if (account.signedIn) {
    if (shownFor !== state.projectName) return null;
    const line = <SignedInLine account={account} hasMark={place !== 'checklist'} />;
    if (place === 'failed') return line;
    if (place === 'summary') return <div className="w-summary-account">{line}</div>;
    return <Section id="account" isOpen={false} label={TITLE} state="ready" summary={line} title={TITLE} />;
  }

  const isAtForm = state.signIn?.step === 'signed-out';
  const switchLink = isAtForm && (
    <button className="w-link w-small" onClick={() => setHasAccount(!hasAccount)} type="button">
      {hasAccount ? 'Create an account' : 'I already have an account'}
    </button>
  );
  const isSwitchInTitle = place !== 'summary' && !isNarrow;
  const help = (
    <InfoTip about="the Stacktape account">
      Free up to $200/month of Stacktape-managed AWS spend. You can add the account later, after the deploy.
    </InfoTip>
  );
  const optional = <span className="w-account-optional">Optional</span>;
  const form = (
    <SignInSteps
      hasAccount={hasAccount}
      isLocked={isLocked}
      isRechecking={busy === 'recheck'}
      layout={place === 'summary' ? 'steps' : 'row'}
      onRecheck={onRecheck}
      onSignIn={onSignIn}
      signIn={state.signIn}
      skip={
        onDeployWithout !== undefined && (
          <button className="w-link w-small w-account-skip" disabled={isLocked} onClick={onDeployWithout} type="button">
            Deploy without an account
          </button>
        )
      }
      switchLink={!isSwitchInTitle && switchLink}
    />
  );

  if (place === 'checklist') {
    return (
      <Section
        aside={isSwitchInTitle && switchLink}
        className="w-account"
        id="account"
        isOpen
        label={TITLE}
        state="optional"
        title={
          <>
            {TITLE}
            {optional}
            {help}
          </>
        }
      >
        <p className="w-check-meta">{PITCH}</p>
        {form}
      </Section>
    );
  }
  if (place === 'summary') {
    return (
      <section aria-label={TITLE} className="w-account w-summary-account">
        <h2 className="w-check-title">
          {TITLE}
          {optional}
          {help}
        </h2>
        <p className="w-account-pitch">{PITCH}</p>
        {form}
      </section>
    );
  }
  return (
    <section aria-label={TITLE} className="w-card w-account is-card">
      <div className="w-account-head">
        <h2 className="w-check-title">
          {TITLE}
          {help}
        </h2>
        {isSwitchInTitle && <span className="w-check-aside">{switchLink}</span>}
      </div>
      <p className="w-check-meta">{FAILED_PITCH}</p>
      {form}
    </section>
  );
}

const PITCH = "Without one, there's no Console for this app, and we can't see a failed deploy to help with it.";
const FAILED_PITCH = "We can't tell whose deploy this was. With an account we can see what failed and help.";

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
        <SignedInLine account={account} hasMark />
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
function SignedInLine({
  account,
  hasMark
}: {
  account: NonNullable<WizardState['stacktapeAccount']>;
  /** Its own check mark: the checklist's row has one already. */
  hasMark: boolean;
}) {
  const { email } = account;
  const organization = account.organization === undefined ? undefined : organizationLabel(account.organization);
  return (
    <output className={`w-account-done${hasMark ? '' : ' w-check-meta'}`}>
      {hasMark && <BiCheck aria-hidden size={16} />}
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

/** One row of fields, or one field at a time where there is no room for that. */
type FormLayout = 'row' | 'steps';

type Send = (label: string, request: SignInRequest) => Promise<WizardSignIn | undefined>;

/** The step the CLI says the sign-in is at. */
function SignInSteps({
  signIn,
  layout,
  hasAccount,
  switchLink,
  skip,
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
  /** At the right of the last line of each step. */
  skip?: ReactNode;
  isLocked: boolean;
  isRechecking: boolean;
}) {
  /** Which control has a request in flight, so only that one shows it and the rest wait. */
  const [pending, setPending] = useState<string | undefined>();
  /** A request that never produced a step: the CLI is gone, or refused it outright. */
  const [requestFailure, setRequestFailure] = useState<string | undefined>();
  const [wasTabBlocked, setWasTabBlocked] = useState(false);
  const [email, setEmail] = useState('');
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

  if (signIn?.step === 'signed-out') {
    return (
      <EmailForm
        email={email}
        hasAccount={hasAccount}
        isLocked={isLocked}
        layout={layout}
        onEmail={setEmail}
        onTab={(label) => setWasTabBlocked(startSignInInNewTab(() => send(label, { route: 'start' })))}
        pending={pending}
        problem={requestFailure}
        refused={signIn.error}
        send={send}
        skip={skip}
        switchLink={switchLink}
      />
    );
  }
  if (signIn?.step === 'confirm-code') {
    return (
      <CodeForm
        isFocused={hasActed.current}
        isLocked={isLocked}
        pending={pending}
        problem={requestFailure}
        send={send}
        signIn={signIn}
        skip={skip}
      />
    );
  }
  if (signIn?.step === 'finishing') {
    return (
      <p aria-busy className="w-account-busy">
        <Spinner />
        Signing in
      </p>
    );
  }
  return (
    <div className="w-account-step">
      <SignInPanel
        connectsAws={false}
        isFramed={false}
        isRechecking={isRechecking}
        onRecheck={onRecheck}
        onSignIn={onSignIn}
        signIn={signIn}
        wasTabBlockedAtStart={wasTabBlocked}
      />
      {skip}
    </div>
  );
}

const alertOf = (text: string | undefined): ReactNode =>
  text === undefined ? null : (
    <p className="w-error-text" role="alert">
      {text}
    </p>
  );

/** The message of a field, as `TextField` takes it. */
const messageOf = (message: string | undefined) =>
  message === undefined ? {} : { message, messageTone: 'error' as const };

const MIN_PASSWORD_LENGTH = 8;

function EmailForm({
  email,
  hasAccount,
  layout,
  switchLink,
  skip,
  refused,
  problem,
  pending,
  isLocked,
  onEmail,
  onTab,
  send
}: {
  email: string;
  hasAccount: boolean;
  layout: FormLayout;
  switchLink: ReactNode;
  skip: ReactNode;
  /** Why the last attempt was refused. */
  refused: { code: string; message: string } | undefined;
  problem: string | undefined;
  pending: string | undefined;
  isLocked: boolean;
  onEmail: (email: string) => void;
  /** Signs in on the Console's page in a new tab, started from this click. */
  onTab: (label: string) => void;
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
  useEffect(() => {
    if (isFieldNew.current) field.current?.focus();
    isFieldNew.current = false;
  }, [asksFor]);
  const askFor = (next: 'email' | 'password') => {
    isFieldNew.current = next !== asksFor;
    setAsksFor(next);
  };

  const isBusy = pending !== undefined;
  const refusal = wasEdited ? undefined : refused;
  const emailProblem = problems.email ?? (refusal?.code === 'email-refused' ? refusal.message : undefined);
  const passwordProblem = problems.password ?? (refusal?.code === 'password-refused' ? refusal.message : undefined);
  const otherProblem =
    refusal !== undefined && refusal.code !== 'email-refused' && refusal.code !== 'password-refused'
      ? refusal.message
      : undefined;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy || isLocked) return;
    const isAskingEmail = layout === 'steps' && asksFor === 'email';
    const typed = email.trim();
    const found = {
      ...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed) ? {} : { email: 'Enter a valid email address.' }),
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
    const next = await send('submit', { route: hasAccount ? 'sign-in' : 'sign-up', email: typed, password });
    setWasEdited(false);
    if (next?.step === 'signed-out' && next.error?.code === 'email-refused') askFor('email');
  };

  const emailProps = {
    autoComplete: 'email',
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      onEmail(event.target.value);
      setWasEdited(true);
      setProblems(({ password: kept }) => (kept === undefined ? {} : { password: kept }));
    },
    readOnly: isBusy,
    reserveMessageSpace: false,
    spellCheck: false,
    type: 'email',
    value: email
  } as const;
  const passwordProps = {
    autoComplete: hasAccount ? 'current-password' : 'new-password',
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      setPassword(event.target.value);
      setWasEdited(true);
      setProblems(({ email: kept }) => (kept === undefined ? {} : { email: kept }));
    },
    readOnly: isBusy,
    reserveMessageSpace: false,
    type: 'password',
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
  const ways =
    refusal?.code === 'needs-browser' ? (
      <Button disabled={isLocked || isBusy} onClick={() => onTab('browser')} variant="secondary">
        Continue in the Console
      </Button>
    ) : (
      <span className="w-account-or">
        <span>or</span>
        {(
          [
            ['Google', <FcGoogle aria-hidden key="google" size={15} />],
            ['GitHub', <FaGithub aria-hidden key="github" size={15} />]
          ] as const
        ).map(([name, icon]) => (
          <button
            aria-busy={pending === name || undefined}
            aria-label={`Continue with ${name}`}
            className="w-account-way"
            disabled={isLocked || isBusy}
            key={name}
            onClick={() => onTab(name)}
            type="button"
          >
            {icon}
            <span className="w-link w-small">{name}</span>
          </button>
        ))}
      </span>
    );

  if (layout === 'steps') {
    const fieldProblem = asksFor === 'email' ? emailProblem : passwordProblem;
    const described =
      fieldProblem === undefined ? {} : ({ 'aria-invalid': true, 'aria-describedby': problemId } as const);
    const passwordLabel = hasAccount ? 'Password' : 'Choose a password';
    return (
      <form className="w-account-step" noValidate onSubmit={(event) => void submit(event)}>
        <div className="w-account-field">
          {asksFor === 'email' ? (
            <TextField aria-label="Email" placeholder="Email" ref={field} {...emailProps} {...described} />
          ) : (
            <>
              {/* For password managers: whose password it is. */}
              <input autoComplete="username" hidden readOnly type="email" value={email} />
              <TextField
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
    <form className="w-account-step" noValidate onSubmit={(event) => void submit(event)}>
      <div className="w-account-fields">
        <TextField label="Email" {...emailProps} {...messageOf(emailProblem)} />
        <TextField label="Password" {...passwordProps} {...messageOf(passwordProblem)} />
        {button}
      </div>
      {alertOf(problem ?? otherProblem)}
      <div className="w-account-ways">
        {ways}
        {switchLink}
      </div>
      <div className="w-account-last">
        <Terms />
        {skip}
      </div>
    </form>
  );
}

function Terms() {
  return (
    <p className="w-account-terms">
      By continuing, you agree to the{' '}
      <a className="w-link" href="https://stacktape.com/terms-of-use/" rel="noreferrer" target="_blank">
        Terms of use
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
  signIn,
  problem,
  pending,
  isLocked,
  isFocused,
  skip,
  send
}: {
  signIn: Extract<WizardSignIn, { step: 'confirm-code' }>;
  problem: string | undefined;
  pending: string | undefined;
  isLocked: boolean;
  /** The cursor goes to the field as it appears. */
  isFocused: boolean;
  skip: ReactNode;
  send: Send;
}) {
  const [code, setCode] = useState('');
  const [wasEdited, setWasEdited] = useState(false);
  const [isShort, setIsShort] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const labelId = useId();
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

  return (
    <form className="w-account-step" noValidate onSubmit={(event) => void submit(event)}>
      <label className="w-account-code-label" htmlFor={labelId}>
        Enter the 6-digit code we sent to <strong>{email}</strong>
      </label>
      <div className="w-account-code">
        <TextField
          autoComplete="one-time-code"
          id={labelId}
          inputMode="numeric"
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
        <Button
          disabled={isLocked || (isBusy && pending !== 'code')}
          isLoading={pending === 'code'}
          type="submit"
          variant="secondary"
        >
          Confirm
        </Button>
      </div>
      <div id={`${labelId}-problem`}>
        {alertOf(isShort ? 'Enter the 6-digit code.' : (problem ?? refusal?.message))}
      </div>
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
        {skip}
      </div>
    </form>
  );
}
