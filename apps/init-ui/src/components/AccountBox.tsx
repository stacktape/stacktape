import { Button } from '@stacktape/ui-react/button';
import { Dialog } from '@stacktape/ui-react/dialog';
import { Spinner } from '@stacktape/ui-react/spinner';
import { TextField } from '@stacktape/ui-react/text-field';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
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
import { ChoiceCard } from './ChoiceCard';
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

/** The project whose page showed the offer, so that signing up leaves a line on the failed-deploy card and nowhere else. */
let shownFor: string | undefined;

const TITLE = 'Stacktape account';

/**
 * The offer of a Stacktape account, with the sign-up in it, as a card after a failed deploy. Before the first deploy
 * the same offer opens as a modal from the Deploy button (`AccountModal`).
 *
 * It is an offer only: nothing on the page waits for it, and every deploy control works the same beside it. The form
 * asks for an email and a password, then for the code Stacktape emails. Google, GitHub and accounts that need more than
 * a password sign in on the Console's page in a new tab. Where a sign-in has got to is the CLI's to say, so this renders
 * that step; what is typed here goes to the CLI and is forgotten.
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

/** The two ways to deploy the modal offers. */
type DeployWay = 'account' | 'no-account';

/**
 * The choice a person who is not signed in makes when they press the Deploy step's button: deploy with a Stacktape
 * account or without one. The two are equal: same cards, neither chosen at first. The account card holds the sign-up
 * (or sign-in) form; the other holds nothing more. One button at the bottom deploys the way chosen, after the sign-up
 * or sign-in where that is the way. Closing it starts nothing.
 */
export function AccountModal({
  state,
  stage,
  isOpen,
  isLocked,
  busy,
  onClose,
  onDeploy,
  onSignIn,
  onRecheck,
  onShown
}: AccountActions & {
  state: WizardState;
  /** The stage the Deploy button names. */
  stage: string;
  isOpen: boolean;
  /** The CLI does not answer, or a deploy is starting. */
  isLocked: boolean;
  busy: string | undefined;
  onClose: () => void;
  /** Starts the deploy. `withoutAccount`: the person chose to deploy before an account was ready. */
  onDeploy: (withoutAccount: boolean) => void;
}) {
  const [hasAccount, setHasAccount] = useState(false);
  const [way, setWay] = useState<DeployWay | undefined>();
  /** Where the form puts its button: at the bottom of the modal, under both cards. */
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null);
  // Each opening starts with nothing chosen.
  if (!isOpen && (hasAccount || way !== undefined)) {
    setHasAccount(false);
    setWay(undefined);
  }
  const isSignedIn = state.stacktapeAccount?.signedIn === true;
  useEffect(() => {
    if (!isOpen) return;
    shownFor = state.projectName;
    onShown('deploy');
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- said once each time it opens.
  }, [isOpen]);
  // However the sign-in finished (the form, the Console's page in another tab, an organization chosen), it deploys.
  useEffect(() => {
    if (isOpen && isSignedIn) onDeploy(false);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, as the sign-in completes.
  }, [isOpen, isSignedIn]);

  const step = state.signIn?.step;
  const isAtCode = step === 'confirm-code';
  // The two cards are the same height: the shorter description gets the room of the longer one, at every width.
  const waysRef = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const ways = waysRef.current;
    if (!isOpen || ways === null || typeof ResizeObserver === 'undefined') return undefined;
    const texts = [...ways.querySelectorAll<HTMLElement>('.w-way-text')];
    const even = () =>
      ways.style.setProperty('--w-way-text', `${Math.max(...texts.map((text) => text.offsetHeight))}px`);
    const observer = new ResizeObserver(even);
    for (const text of texts) observer.observe(text);
    return () => observer.disconnect();
  }, [isOpen, isAtCode]);
  // A sign-in past the form (the Console's page in a new tab, an organization to choose) is the account's way.
  const chosen = way ?? (step !== undefined && step !== 'signed-out' && !isAtCode ? 'account' : undefined);
  const steps = (slot: HTMLDivElement | null) => (
    <SignInSteps
      actionSlot={slot}
      hasAccount={hasAccount}
      isLocked={isLocked}
      isRechecking={busy === 'recheck'}
      layout="modal"
      onRecheck={onRecheck}
      onSignIn={onSignIn}
      signIn={state.signIn}
      stage={stage}
      switchLink={
        step === 'signed-out' && (
          <button className="w-link w-small" onClick={() => setHasAccount(!hasAccount)} type="button">
            {hasAccount ? 'Create an account' : 'I already have an account'}
          </button>
        )
      }
    />
  );
  // The form's own button goes in the slot; the others are the modal's.
  const ownAction = isAtCode ? (
    <Button disabled={isLocked} onClick={() => onDeploy(true)} variant="secondary">
      {`Deploy to ${stage} and enter the code later`}
    </Button>
  ) : chosen === 'no-account' ? (
    <Button disabled={isLocked} onClick={() => onDeploy(true)} variant="primary">
      {`Deploy to ${stage} without an account`}
    </Button>
  ) : chosen === undefined ? (
    <Button disabled variant="primary">{`Deploy to ${stage}`}</Button>
  ) : step === 'signed-out' ? null : (
    // Signing in on the Console's page, or finishing: the deploy starts by itself once it is done.
    <Button disabled isLoading={step === 'finishing'} variant="primary">
      {hasAccount ? `Sign in and deploy to ${stage}` : `Create account and deploy to ${stage}`}
    </Button>
  );
  return (
    <Dialog
      actions={
        <>
          <div className="w-account-modal-slot" ref={setActionSlot} />
          {ownAction}
        </>
      }
      bodyClassName="w-account-modal-body"
      className="w-account w-account-modal"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open={isOpen}
      overlayClassName="w-account-modal-overlay"
      title={isAtCode ? 'Confirm your email' : 'How do you want to deploy?'}
    >
      {isAtCode ? (
        steps(actionSlot)
      ) : (
        <fieldset className="w-choice-cards w-account-ways-choice" ref={waysRef}>
          <legend className="sr-only">How do you want to deploy?</legend>
          <ChoiceCard
            description={
              <span className="w-way-text">
                Use the Stacktape Console for logs, metrics, costs, deploy history, and Git-push deploys, and get email
                help if a deploy fails. Stacktape is free up to $200/month of managed AWS spend, and this deploy
                connects your AWS account by adding one IAM role.
              </span>
            }
            isChecked={chosen === 'account'}
            isDisabled={isLocked}
            label="With a Stacktape account"
            name="deploy-way"
            onSelect={() => setWay('account')}
            value="account"
          >
            {steps(chosen === 'account' ? actionSlot : null)}
          </ChoiceCard>
          <ChoiceCard
            description={
              <span className="w-way-text">
                Deploy from this machine with your own AWS credentials to create the same app and AWS resources.
                Stacktape gets no access to your AWS account, and you can add an account later without redeploying.
              </span>
            }
            isChecked={chosen === 'no-account'}
            isDisabled={isLocked}
            label="Without a Stacktape account"
            name="deploy-way"
            onSelect={() => setWay('no-account')}
            value="no-account"
          />
        </fieldset>
      )}
    </Dialog>
  );
}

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

type Send = (label: string, request: SignInRequest) => Promise<WizardSignIn | undefined>;

/** The step the CLI says the sign-in is at. */
function SignInSteps({
  signIn,
  layout,
  hasAccount,
  switchLink,
  actionSlot = null,
  stage = '',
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
  /** In the modal: where the step's main button goes, under the cards. Null: nowhere, the step is not chosen. */
  actionSlot?: HTMLElement | null;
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
        actionSlot={actionSlot}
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
        stage={stage}
        switchLink={switchLink}
      />
    );
  }
  if (signIn?.step === 'confirm-code') {
    return (
      <CodeForm
        actionSlot={actionSlot}
        // The modal shows the code step in place of the form, as a new step that takes the cursor.
        isFocused={hasActed.current || layout === 'modal'}
        isLocked={isLocked}
        layout={layout}
        pending={pending}
        problem={requestFailure}
        send={send}
        signIn={signIn}
        stage={stage}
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
  actionSlot,
  email,
  hasAccount,
  layout,
  switchLink,
  stage,
  refused,
  problem,
  pending,
  isLocked,
  onEmail,
  onTab,
  send
}: {
  actionSlot: HTMLElement | null;
  email: string;
  hasAccount: boolean;
  layout: FormLayout;
  switchLink: ReactNode;
  stage: string;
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
  const formId = useId();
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
        <span>{layout === 'modal' ? 'Or continue in a new tab:' : 'or'}</span>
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

  if (layout === 'modal') {
    return (
      <form className="w-account-step is-modal" id={formId} noValidate onSubmit={(event) => void submit(event)}>
        <TextField label="Email" {...emailProps} {...messageOf(emailProblem)} />
        <TextField
          label="Password"
          {...passwordProps}
          {...(passwordProblem === undefined && !hasAccount
            ? { message: `At least ${MIN_PASSWORD_LENGTH} characters` }
            : messageOf(passwordProblem))}
        />
        {alertOf(problem ?? otherProblem)}
        <div className="w-account-ways">{ways}</div>
        {switchLink}
        {!hasAccount && <Terms lead="By creating an account, you agree to the" />}
        {actionSlot !== null &&
          createPortal(
            <Button
              className="w-account-submit"
              disabled={isLocked || (isBusy && pending !== 'submit')}
              form={formId}
              isLoading={pending === 'submit'}
              type="submit"
              variant="primary"
            >
              {hasAccount ? `Sign in and deploy to ${stage}` : `Create account and deploy to ${stage}`}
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
      <Terms />
    </form>
  );
}

function Terms({ lead = 'By continuing, you agree to the' }: { lead?: string }) {
  return (
    <p className="w-account-terms">
      {lead}{' '}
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
  actionSlot,
  signIn,
  layout,
  stage,
  problem,
  pending,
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
    <TextField
      autoComplete="one-time-code"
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
      isLoading={pending === 'code'}
      type="submit"
      variant={isModal ? 'primary' : 'secondary'}
    >
      {isModal ? `Confirm and deploy to ${stage}` : 'Confirm'}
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
