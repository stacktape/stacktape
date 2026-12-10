import { Button } from '@stacktape/ui-react/button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { TextField } from '@stacktape/ui-react/text-field';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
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
import { CLI_UNREACHABLE, SignInPanel, startSignInInNewTab } from './SignInPanel';
import './account-box.css';

export type AccountActions = {
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  onRecheck: () => void;
  /** Tells the CLI the box is on the screen. */
  onShown: (screen: AccountBoxScreen) => void;
};

/** The project whose page showed the box, so that signing up leaves a line in its place and nowhere else. */
let shownFor: string | undefined;

/**
 * The offer of a Stacktape account on the Deploy step and after a failed deploy, with the sign-up in it.
 *
 * It is an offer only: nothing on the page waits for it, and every deploy control works the same beside it. The form
 * asks for an email and a password, then for the code Stacktape emails. Google, GitHub and accounts that need more than
 * a password sign in on the Console's page in a new tab. Where a sign-in has got to is the CLI's to say, so this renders
 * that step; what is typed here goes to the CLI and is forgotten.
 */
export function AccountBox({
  state,
  screen,
  isLocked,
  busy,
  onDeployWithout,
  onSignIn,
  onRecheck,
  onShown
}: AccountActions & {
  state: WizardState;
  screen: AccountBoxScreen;
  /** The CLI does not answer, or a deploy is starting. */
  isLocked: boolean;
  busy: string | undefined;
  /** Deploys as the page's own button does. Absent where that button is beside the box. */
  onDeployWithout?: () => void;
}) {
  const account = state.stacktapeAccount;
  const isShown = account?.signedIn === false;
  useEffect(() => {
    if (!isShown) return;
    shownFor = state.projectName;
    onShown(screen);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- said once each time the box appears.
  }, [isShown, screen]);

  if (account === undefined) return null;
  if (account.signedIn) {
    return shownFor === state.projectName ? <SignedInLine account={account} /> : null;
  }

  return (
    <section aria-labelledby="account-box-title" className="w-card w-account">
      <div className="w-account-pitch">
        <h2 className="w-account-title" id="account-box-title">
          {screen === 'deploy' ? 'Add a free account before you deploy' : 'Add a free account'}
        </h2>
        {screen === 'deploy' ? (
          <>
            <p className="w-account-lead">The deploy works the same without one. This is what you won't have:</p>
            <ul className="w-account-list">
              <li>The Console: logs, metrics, costs and alerts for this app in the browser.</li>
              <li>Help from us. We can't see a failed deploy or email you about it.</li>
              <li>A place for teammates to see this stage.</li>
            </ul>
            <p className="w-account-free">
              Free up to $200/month of Stacktape-managed AWS spend. You can add the account later, after the deploy.
            </p>
          </>
        ) : (
          <p className="w-account-lead">
            We can't see this failure, because this machine has no Stacktape account. Add one and we can look at it and
            email you.
          </p>
        )}
      </div>

      <div className="w-account-form">
        <SignInSteps
          isLocked={isLocked}
          isRechecking={busy === 'recheck'}
          onRecheck={onRecheck}
          onSignIn={onSignIn}
          signIn={state.signIn}
        />
      </div>

      <div className="w-account-foot">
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
        {onDeployWithout !== undefined && (
          <button className="w-link w-account-skip" disabled={isLocked} onClick={onDeployWithout} type="button">
            Deploy without an account
          </button>
        )}
      </div>
    </section>
  );
}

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

type Send = (label: string, request: SignInRequest) => Promise<WizardSignIn | undefined>;

/** The step the CLI says the sign-in is at. */
function SignInSteps({
  signIn,
  isLocked,
  isRechecking,
  onSignIn,
  onRecheck
}: Pick<AccountActions, 'onSignIn' | 'onRecheck'> & {
  signIn: WizardSignIn | undefined;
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
        isLocked={isLocked}
        onEmail={setEmail}
        onTab={(label) => setWasTabBlocked(startSignInInNewTab(() => send(label, { route: 'start' })))}
        pending={pending}
        problem={requestFailure}
        refused={signIn.error}
        send={send}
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
    <SignInPanel
      connectsAws={false}
      isFramed={false}
      isRechecking={isRechecking}
      onRecheck={onRecheck}
      onSignIn={onSignIn}
      signIn={signIn}
      wasTabBlockedAtStart={wasTabBlocked}
    />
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
  refused,
  problem,
  pending,
  isLocked,
  onEmail,
  onTab,
  send
}: {
  email: string;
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
  const [hasAccount, setHasAccount] = useState(false);
  const [password, setPassword] = useState('');
  const [problems, setProblems] = useState<{ email?: string; password?: string }>({});
  /** What was refused has changed since, so the refusal is about something else. */
  const [wasEdited, setWasEdited] = useState(false);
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
    const typed = email.trim();
    const found = {
      ...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed) ? {} : { email: 'Enter a valid email address.' }),
      ...(password === ''
        ? { password: hasAccount ? 'Enter your password.' : 'Choose a password.' }
        : !hasAccount && password.length < MIN_PASSWORD_LENGTH
          ? { password: `Use at least ${MIN_PASSWORD_LENGTH} characters.` }
          : {})
    };
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    await send('submit', { route: hasAccount ? 'sign-in' : 'sign-up', email: typed, password });
    setWasEdited(false);
  };

  return (
    <form className="w-account-step" noValidate onSubmit={(event) => void submit(event)}>
      <div className="w-account-fields">
        <TextField
          autoComplete="email"
          label="Email"
          onChange={(event) => {
            onEmail(event.target.value);
            setWasEdited(true);
            setProblems(({ password: kept }) => (kept === undefined ? {} : { password: kept }));
          }}
          readOnly={isBusy}
          reserveMessageSpace={false}
          spellCheck={false}
          type="email"
          value={email}
          {...messageOf(emailProblem)}
        />
        <TextField
          autoComplete={hasAccount ? 'current-password' : 'new-password'}
          label="Password"
          onChange={(event) => {
            setPassword(event.target.value);
            setWasEdited(true);
            setProblems(({ email: kept }) => (kept === undefined ? {} : { email: kept }));
          }}
          readOnly={isBusy}
          reserveMessageSpace={false}
          type="password"
          value={password}
          {...messageOf(passwordProblem)}
        />
        <Button
          className="w-account-submit"
          disabled={isLocked || (isBusy && pending !== 'submit')}
          isLoading={pending === 'submit'}
          type="submit"
          variant="secondary"
        >
          {hasAccount ? 'Sign in' : 'Create account'}
        </Button>
      </div>
      {alertOf(problem ?? otherProblem)}
      <div className="w-account-ways">
        {refusal?.code === 'needs-browser' ? (
          <Button disabled={isLocked || isBusy} onClick={() => onTab('browser')} variant="secondary">
            Continue in the Console
          </Button>
        ) : (
          (
            [
              ['Google', <FcGoogle key="google" size={16} />],
              ['GitHub', <FaGithub key="github" size={16} />]
            ] as const
          ).map(([name, icon]) => (
            <Button
              disabled={isLocked || (isBusy && pending !== name)}
              icon={icon}
              isLoading={pending === name}
              key={name}
              onClick={() => onTab(name)}
              variant="secondary"
            >
              Continue with {name}
            </Button>
          ))
        )}
        <button
          className="w-link w-account-switch"
          disabled={isBusy}
          onClick={() => {
            setHasAccount(!hasAccount);
            setProblems({});
            setWasEdited(true);
          }}
          type="button"
        >
          {hasAccount ? 'Create an account' : 'I already have an account'}
        </button>
      </div>
    </form>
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
  send
}: {
  signIn: Extract<WizardSignIn, { step: 'confirm-code' }>;
  problem: string | undefined;
  pending: string | undefined;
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
        <button className="w-link" disabled={isLocked || isBusy} onClick={() => void resend()} type="button">
          Send a new code
        </button>
        <button
          className="w-link"
          disabled={isLocked || isBusy}
          onClick={() => void send('cancel', { route: 'cancel' })}
          type="button"
        >
          Use a different email
        </button>
        <output className="w-quiet">{codesSent > 1 && refusal === undefined ? 'New code sent.' : ''}</output>
      </div>
    </form>
  );
}
