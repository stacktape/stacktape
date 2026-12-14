import { explainFailure } from '@stacktape/console-api/failure-explanations';
import { Button } from '@stacktape/ui-react/button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { TextField } from '@stacktape/ui-react/text-field';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { BiChevronRight, BiLinkExternal } from 'react-icons/bi';
import { ChoiceCard } from '../../components/ChoiceCard';
import { Expand } from '../../components/Expand';
import { FailureExplanationText } from '../../components/FailureExplanation';
import type { AwsSignInAction, AwsSsoRequest, WizardState } from '../../session';
import { awsProblemOf, keyProblems, keyRefusal, keysProfile, profileKind, type AwsProblem } from './aws-login';
import { CompanySignIn, SigningIn } from './CompanySignIn';
import { FIELD } from './deploy-readiness';

type AwsPath = 'browser' | 'sso' | 'keys';

type OnSignIn = (action: AwsSignInAction) => void;

/** The card that opens with the page, when a sign-in from it is already under way. */
const pathUnderWay = (state: WizardState): AwsPath | undefined =>
  state.awsSso !== undefined ? 'sso' : state.awsSignIn?.way === 'browser' ? 'browser' : undefined;

/** "Checked at 14:32: …" beside a check button, so a check that finds nothing new still answers. */
export type LastCheck = { at: Date };

const clock = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const STILL: Record<AwsProblem, string> = {
  missing: 'still not signed in to AWS on this machine.',
  expired: 'AWS still says the session is expired.',
  invalid: "AWS still doesn't recognize this access key.",
  denied: 'AWS still denies access for this profile.',
  unknown: "AWS still doesn't accept these credentials."
};

/**
 * Getting a working AWS login, by what is wrong with the one there is: nothing yet, a session that ran out, a key AWS
 * does not know, or a login without the permission. The way that fixes it leads; other logins wait behind a link.
 */
export function AwsConnect({
  state,
  identity,
  busy,
  isLocked,
  failure,
  lastCheck,
  onAwsKeys,
  onAwsSso,
  onProfile,
  onRecheck,
  onSignIn
}: {
  state: WizardState;
  identity: Extract<NonNullable<WizardState['awsIdentity']>, { available: false }>;
  busy: string | undefined;
  isLocked: boolean;
  /** Why the keys could not be saved, from the last attempt. */
  failure: string | undefined;
  lastCheck: LastCheck | undefined;
  onAwsKeys: (accessKeyId: string, secretAccessKey: string) => void;
  onAwsSso: (request: AwsSsoRequest) => void;
  onProfile: (profile: string) => void;
  onRecheck: () => void;
  onSignIn: OnSignIn;
}) {
  const problem = awsProblemOf(identity);
  const kind = profileKind(state, identity);
  const [path, setPath] = useState<AwsPath | undefined>(pathUnderWay(state));
  const [otherLogin, setOtherLogin] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  // Kept here: the form moves when the key was saved and AWS refused it, and what was typed must not be lost then.
  const [typedKey, setTypedKey] = useState<TypedKey>({ id: '', secret: '' });
  const signInFirst = problem === 'expired' && (kind === 'sso' || kind === 'login');
  // Keys that expire are temporary: whatever wrote them to ~/.aws (a company's sign-in tool) writes the next ones too.
  const refreshFirst = problem === 'expired' && kind === 'keys';
  const keysFirst = problem === 'invalid' && kind === 'keys';
  /** The key AWS refuses is the one that was just pasted here. */
  const isKeyRefused = state.awsKeys?.status === 'saved' && identity.profile === state.awsKeys.profile;
  const profileName = identity.profile ?? 'default';
  const profile = <span className="w-code">{profileName}</span>;
  const others = (state.awsProfiles?.available ?? []).filter((other) => other.name !== profileName).slice(0, 3);
  const explained = problem === 'unknown' ? explainFailure(identity.detail) : [];

  const check = (variant: 'primary' | 'secondary') => (
    <div className="w-check-again">
      <Button disabled={isLocked} isLoading={busy === 'recheck'} onClick={onRecheck} variant={variant}>
        Check again
      </Button>
      <span aria-live="polite" className="w-quiet">
        {lastCheck === undefined || busy === 'recheck' ? '' : `Checked at ${clock(lastCheck.at)}: ${STILL[problem]}`}
      </span>
    </div>
  );
  const keys = (
    <KeysForm
      busy={busy}
      failure={failure}
      isLocked={isLocked}
      onAwsKeys={onAwsKeys}
      onType={setTypedKey}
      refused={isKeyRefused ? keyRefusal(identity.detail) : undefined}
      state={state}
      typed={typedKey}
    />
  );
  const companySignIn = (
    <CompanySignIn busy={busy} failure={failure} isLocked={isLocked} onAwsSso={onAwsSso} state={state} />
  );
  const browserSignIn = <BrowserSignIn isLocked={isLocked} onSignIn={onSignIn} state={state} />;
  const otherWays = (
    <AwsLoginChoices
      browserSignIn={browserSignIn}
      companySignIn={companySignIn}
      isLocked={isLocked}
      onPath={setPath}
      path={path}
    />
  );
  const choices = (
    <AwsLoginChoices
      browserSignIn={browserSignIn}
      companySignIn={companySignIn}
      id={problem === 'missing' ? FIELD.aws : undefined}
      isLocked={isLocked}
      keys={keys}
      onPath={setPath}
      path={path}
    />
  );

  return (
    <>
      <p className="w-check-meta">
        {problem === 'missing' ? (
          "Use an account with permission to create resources (AdministratorAccess on a personal account). Your credentials stay on this machine and aren't sent to Stacktape."
        ) : problem === 'expired' ? (
          <>
            Your AWS session for profile {profile} expired.
            {refreshFirst && ' Refresh these temporary keys in the tool that created them, then check again.'}
          </>
        ) : problem === 'invalid' && isKeyRefused ? (
          <>AWS rejected this access key. Check the fields below.</>
        ) : problem === 'invalid' ? (
          <>AWS rejected the access key for profile {profile}. It may be wrong, disabled, or deleted.</>
        ) : problem === 'denied' ? (
          <>
            AWS denied access for profile {profile}. Ask whoever manages this AWS account for permission to create
            resources, or sign in with another account.
          </>
        ) : explained.length > 0 ? (
          <FailureExplanationText explanations={explained} />
        ) : (
          <>AWS rejected the credentials for profile {profile}.</>
        )}
      </p>

      {signInFirst ? (
        <SignIn isLocked={isLocked} kind={kind === 'login' ? 'login' : 'sso'} onSignIn={onSignIn} state={state}>
          {check('secondary')}
        </SignIn>
      ) : keysFirst ? (
        <div id={FIELD.aws}>{keys}</div>
      ) : problem === 'missing' ? (
        choices
      ) : (
        <div id={FIELD.aws}>{check('primary')}</div>
      )}

      {problem !== 'missing' && others.length > 0 && (
        <p className="w-check-meta">
          Or switch profile:{' '}
          {others.map((other, index) => (
            <Fragment key={other.name}>
              {index > 0 && ', '}
              <button className="w-link" disabled={isLocked} onClick={() => onProfile(other.name)} type="button">
                {other.name}
              </button>
            </Fragment>
          ))}
        </p>
      )}

      {problem !== 'missing' && (
        <>
          <Disclosure
            id="aws-other-login"
            isOpen={otherLogin}
            label={keysFirst ? 'Sign in another way' : 'Use another AWS account'}
            onToggle={() => setOtherLogin(!otherLogin)}
          >
            {/* With the access key form already on the page, the other two ways are what is left. */}
            <div className="w-aws-other">{keysFirst ? otherWays : choices}</div>
          </Disclosure>
          <Disclosure
            id="aws-detail"
            isOpen={showDetail}
            label="Show AWS error"
            onToggle={() => setShowDetail(!showDetail)}
          >
            <p className="w-log">{identity.detail}</p>
          </Disclosure>
        </>
      )}

      {problem === 'missing' && (
        <NoAccount
          onUseBrowser={() => {
            setPath('browser');
            requestAnimationFrame(() =>
              document.getElementById(FIELD.aws)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
            );
          }}
        />
      )}
    </>
  );
}

/**
 * The three ways to sign in from this page, none chosen: AWS's own sign-in page for a root or IAM user, a company's IAM
 * Identity Center, or an access key.
 */
function AwsLoginChoices({
  id,
  legend = 'How do you sign in to AWS?',
  path,
  onPath,
  isLocked,
  browserSignIn,
  companySignIn,
  keys,
  name = 'aws-path'
}: {
  id?: string | undefined;
  legend?: string;
  path: AwsPath | undefined;
  onPath: (path: AwsPath) => void;
  isLocked: boolean;
  browserSignIn: ReactNode;
  companySignIn: ReactNode;
  /** Left out when the access key form is already on the page. */
  keys?: ReactNode;
  name?: string;
}) {
  return (
    <fieldset className="w-choice-cards" id={id}>
      <legend>{legend}</legend>
      <ChoiceCard
        description="Open AWS's sign-in page (root or IAM user) to get temporary credentials on this machine."
        isChecked={path === 'browser'}
        isDisabled={isLocked}
        label="Sign in with your browser"
        name={name}
        onSelect={() => onPath('browser')}
        value="browser"
      >
        {browserSignIn}
      </ChoiceCard>
      <ChoiceCard
        description="Sign in with AWS IAM Identity Center (SSO) using your company's start URL."
        isChecked={path === 'sso'}
        isDisabled={isLocked}
        label="Through my company"
        name={name}
        onSelect={() => onPath('sso')}
        value="sso"
      >
        {companySignIn}
      </ChoiceCard>
      {keys !== undefined && (
        <ChoiceCard
          description="Paste an access key ID and secret from your AWS account."
          isChecked={path === 'keys'}
          isDisabled={isLocked}
          label="With an access key"
          name={name}
          onSelect={() => onPath('keys')}
          value="keys"
        >
          {keys}
        </ChoiceCard>
      )}
    </fieldset>
  );
}

/**
 * Adding another AWS login while one works: the same three ways, saved as a profile beside the others. The page then
 * deploys with the new one.
 */
export function AnotherAwsLogin({
  state,
  busy,
  isLocked,
  failure,
  onAwsKeys,
  onAwsSso,
  onSignIn
}: {
  state: WizardState;
  busy: string | undefined;
  isLocked: boolean;
  failure: string | undefined;
  onAwsKeys: (accessKeyId: string, secretAccessKey: string) => void;
  onAwsSso: (request: AwsSsoRequest) => void;
  onSignIn: OnSignIn;
}) {
  const [path, setPath] = useState<AwsPath | undefined>(pathUnderWay(state));
  const [typedKey, setTypedKey] = useState<TypedKey>({ id: '', secret: '' });
  return (
    <>
      <AwsLoginChoices
        browserSignIn={<BrowserSignIn isLocked={isLocked} onSignIn={onSignIn} state={state} />}
        companySignIn={
          <CompanySignIn busy={busy} failure={failure} isLocked={isLocked} onAwsSso={onAwsSso} state={state} />
        }
        isLocked={isLocked}
        keys={
          <KeysForm
            busy={busy}
            failure={failure}
            isLocked={isLocked}
            onAwsKeys={onAwsKeys}
            onType={setTypedKey}
            refused={undefined}
            state={state}
            typed={typedKey}
          />
        }
        legend="Sign in to another AWS account"
        name="aws-another-path"
        onPath={setPath}
        path={path}
      />
      <p className="w-check-meta">Credentials stay on this machine and aren't sent to Stacktape.</p>
    </>
  );
}

/**
 * Signing in again with the profile's own login, from here: its company's sign-in page or AWS's, in the browser, and
 * this page waits for it.
 */
export function SignIn({
  state,
  kind,
  isLocked,
  onSignIn,
  children
}: {
  state: WizardState;
  /** How the profile signs in: through a company's IAM Identity Center, or on AWS's own sign-in page. */
  kind: 'sso' | 'login';
  isLocked: boolean;
  onSignIn: OnSignIn;
  /** The check, after a sign-in that failed. */
  children?: ReactNode;
}) {
  const signIn = state.awsSignIn?.way === 'browser' ? undefined : state.awsSignIn;
  const running = signIn?.status === 'running' ? signIn : undefined;
  return (
    <div className="w-relogin" id={FIELD.aws}>
      {signIn?.status === 'failed' && (
        <p className="w-error-text" role="alert">
          {signIn.detail}
        </p>
      )}
      <div className="w-same-place">
        <div className={`w-check-again${running === undefined ? '' : ' is-hidden'}`} inert={running !== undefined}>
          <Button disabled={isLocked} onClick={() => onSignIn('start')} variant="primary">
            Sign in to AWS
          </Button>
          <span className="w-quiet">{kind === 'login' ? BROWSER_HELPER : "Opens your company's sign-in page."}</span>
        </div>
        {running !== undefined &&
          (kind === 'login' ? (
            <BrowserWaitingLine onSignIn={onSignIn} signIn={running} />
          ) : (
            <SigningIn onCancel={() => onSignIn('cancel')} sso={running} />
          ))}
      </div>
      {running !== undefined && kind === 'login' && running.url !== undefined && running.needsCode === true && (
        <CodeForm isLocked={isLocked} onSignIn={onSignIn} problem={running.codeProblem} />
      )}
      {signIn?.status === 'failed' && children}
    </div>
  );
}

const BROWSER_HELPER = "Opens AWS's sign-in page. Temporary credentials renew for up to 12 hours.";

type BrowserSignInState = Extract<NonNullable<WizardState['awsSignIn']>, { status: 'failed' }>;

const browserFailure = (failed: BrowserSignInState): string =>
  failed.reason === 'denied'
    ? 'AWS sign-in was denied or canceled. Sign in again to continue.'
    : failed.reason === 'timeout'
      ? 'AWS sign-in timed out before you finished. Sign in again to get a new link.'
      : failed.reason === 'permission'
        ? "This IAM user doesn't have permission for browser sign-in (AdministratorAccess includes it). Ask your AWS admin to grant it, or choose another sign-in method below."
        : failed.detail;

/**
 * Signing in as a root or IAM user on AWS's own sign-in page. The CLI opens it and hears the answer; with the browser
 * on another computer, AWS shows a code to paste here instead. The credentials are saved as a profile on this machine.
 */
function BrowserSignIn({ state, isLocked, onSignIn }: { state: WizardState; isLocked: boolean; onSignIn: OnSignIn }) {
  const signIn = state.awsSignIn?.way === 'browser' ? state.awsSignIn : undefined;
  const running = signIn?.status === 'running' ? signIn : undefined;
  return (
    <div className="w-path-body">
      {signIn?.status === 'failed' && (
        <p className="w-error-text" role="alert">
          {browserFailure(signIn)}
        </p>
      )}
      <div className="w-same-place">
        <div className={`w-check-again${running === undefined ? '' : ' is-hidden'}`} inert={running !== undefined}>
          <Button className="w-steady" disabled={isLocked} onClick={() => onSignIn('browser')} variant="primary">
            Sign in to AWS
          </Button>
          <span className="w-quiet">{BROWSER_HELPER}</span>
        </div>
        {running !== undefined && <BrowserWaitingLine onSignIn={onSignIn} signIn={running} />}
      </div>
      {running?.url !== undefined && running.needsCode === true && (
        <CodeForm isLocked={isLocked} onSignIn={onSignIn} problem={running.codeProblem} />
      )}
    </div>
  );
}

type RunningSignIn = Extract<NonNullable<WizardState['awsSignIn']>, { status: 'running' }>;

/** The line while AWS's sign-in page waits: where it is, and a way to stop. */
function BrowserWaitingLine({ signIn, onSignIn }: { signIn: RunningSignIn; onSignIn: OnSignIn }) {
  const link = (text: string) => (
    <a className="w-link inline-flex items-center gap-1" href={signIn.url} rel="noreferrer" target="_blank">
      {text} <BiLinkExternal aria-hidden size={12} />
    </a>
  );
  return (
    <div className="w-check-again">
      <Spinner />
      <output>
        {signIn.url === undefined ? (
          "Opening AWS's sign-in page…"
        ) : signIn.needsCode === true ? (
          <>Finish signing in on the {link('sign-in page')}.</>
        ) : (
          <>Finish signing in on AWS. {link('Open sign-in page again')}</>
        )}
      </output>
      <button className="w-link w-small" onClick={() => onSignIn('cancel')} type="button">
        Cancel
      </button>
    </div>
  );
}

/** The code AWS shows when the browser is on another computer than this CLI. It finishes the sign-in. */
function CodeForm({
  problem,
  isLocked,
  onSignIn
}: {
  problem: string | undefined;
  isLocked: boolean;
  onSignIn: OnSignIn;
}) {
  const [code, setCode] = useState('');
  const [isEdited, setEdited] = useState(false);
  /** What the page found wrong before sending; what the CLI said stands until something is typed. */
  const [typedProblem, setTypedProblem] = useState<string | undefined>();
  const shown = typedProblem ?? (isEdited ? undefined : problem);
  return (
    <form
      className="w-keys"
      onSubmit={(event) => {
        event.preventDefault();
        if (code.trim() === '') return;
        // The same rule the CLI applies, so a half-copied code is caught before it is sent.
        if (!/^[A-Za-z0-9+/=_-]{8,4096}$/.test(code.trim())) {
          setTypedProblem("That isn't the code AWS showed. Copy all of it.");
          return;
        }
        setEdited(false);
        onSignIn({ code: code.trim() });
      }}
    >
      <TextField
        autoComplete="off"
        disabled={isLocked}
        label="Paste the code the AWS page shows"
        onChange={(event) => {
          setCode(event.target.value);
          setTypedProblem(undefined);
          setEdited(true);
        }}
        reserveMessageSpace={false}
        rootClassName={shown === undefined ? '' : 'is-wrong'}
        spellCheck={false}
        value={code}
        {...(shown === undefined ? {} : { message: shown, messageTone: 'error' as const })}
      />
      <div className="w-check-again">
        <Button
          className="w-steady"
          disabled={isLocked || code.trim() === ''}
          type="submit"
          variant={code.trim() === '' ? 'secondary' : 'primary'}
        >
          Use this code
        </Button>
      </div>
    </form>
  );
}

type TypedKey = { id: string; secret: string };

/**
 * An access key, checked as it is sent and saved as a profile on this machine. A problem shows under its field, and
 * what was typed stays until AWS accepts it.
 */
function KeysForm({
  state,
  typed,
  refused,
  busy,
  isLocked,
  failure,
  onType,
  onAwsKeys
}: {
  state: WizardState;
  typed: TypedKey;
  /** Why AWS refuses the key that was sent last, under the field it is about. */
  refused: { keyId?: string; secret?: string } | undefined;
  busy: string | undefined;
  isLocked: boolean;
  failure: string | undefined;
  onType: (typed: TypedKey) => void;
  onAwsKeys: (accessKeyId: string, secretAccessKey: string) => void;
}) {
  const { id: keyId, secret } = typed;
  const [problems, setProblems] = useState<{ keyId?: string; secret?: string }>({});
  /** What the last attempt came to stands until something is typed. */
  const [isEdited, setEdited] = useState(false);
  const isSaving = busy === 'aws-keys' || state.awsKeys?.status === 'saving';
  const isSettled = !isEdited && !isSaving;
  const unsaved = isSettled && state.awsKeys?.status !== 'saved' ? (failure ?? state.awsKeys?.detail) : undefined;
  const keyIdProblem = problems.keyId ?? (isSettled ? refused?.keyId : undefined);
  const secretProblem = problems.secret ?? unsaved ?? (isSettled ? refused?.secret : undefined);
  // The page above changes when a key was sent, which can leave the fields and what is wrong with them out of view.
  const form = useRef<HTMLFormElement>(null);
  const hasFailed = unsaved !== undefined || (refused !== undefined && isSettled);
  useEffect(() => {
    if (hasFailed) form.current?.scrollIntoView({ block: 'nearest' });
  }, [hasFailed]);
  return (
    <form
      className="w-path-body"
      ref={form}
      onSubmit={(event) => {
        event.preventDefault();
        const found = keyProblems(keyId.trim(), secret.trim());
        setProblems(found);
        if (found.keyId !== undefined || found.secret !== undefined) return;
        setEdited(false);
        onAwsKeys(keyId.trim(), secret.trim());
      }}
    >
      <div className="w-keys">
        <TextField
          autoComplete="off"
          disabled={isLocked || isSaving}
          label="Access key ID"
          onChange={(event) => {
            onType({ id: event.target.value, secret });
            setEdited(true);
            setProblems((current) => (current.secret === undefined ? {} : { secret: current.secret }));
          }}
          placeholder="AKIA…"
          reserveMessageSpace={false}
          rootClassName={keyIdProblem === undefined ? '' : 'is-wrong'}
          spellCheck={false}
          value={keyId}
          {...(keyIdProblem === undefined ? {} : { message: keyIdProblem, messageTone: 'error' as const })}
        />
        <TextField
          autoComplete="off"
          disabled={isLocked || isSaving}
          label="Secret access key"
          onChange={(event) => {
            onType({ id: keyId, secret: event.target.value });
            setEdited(true);
            setProblems((current) => (current.keyId === undefined ? {} : { keyId: current.keyId }));
          }}
          reserveMessageSpace={false}
          rootClassName={secretProblem === undefined ? '' : 'is-wrong'}
          spellCheck={false}
          type="password"
          value={secret}
          {...(secretProblem === undefined ? {} : { message: secretProblem, messageTone: 'error' as const })}
        />
      </div>
      <p className="w-check-meta">
        Saved in <span className="w-code">~/.aws</span> as profile <span className="w-code">{keysProfile(state)}</span>.
        Your key stays on this machine and isn't sent to Stacktape.{' '}
        <a
          className="w-link inline-flex items-center gap-1"
          href="https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html"
          rel="noreferrer"
          target="_blank"
        >
          How to get an access key <BiLinkExternal aria-hidden size={12} />
        </a>
      </p>
      <div className="w-check-again">
        <Button
          className="w-steady"
          disabled={isLocked || keyId === '' || secret === ''}
          isLoading={isSaving}
          type="submit"
          variant={keyId === '' || secret === '' ? 'secondary' : 'primary'}
        >
          Use this key
        </Button>
      </div>
    </form>
  );
}

/** Someone without an account leaves this page for a while: the way there, and the way back to here. */
function NoAccount({ onUseBrowser }: { onUseBrowser: () => void }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <Disclosure id="aws-new" isOpen={isOpen} label="No AWS account yet?" onToggle={() => setOpen(!isOpen)}>
      <ol className="w-steps-list w-aws-other">
        <Step>
          <a
            className="w-link inline-flex items-center gap-1"
            href="https://portal.aws.amazon.com/billing/signup"
            rel="noreferrer"
            target="_blank"
          >
            Create an AWS account <BiLinkExternal aria-hidden size={12} />
          </a>
          . AWS asks for a card, but nothing is billed until you deploy.
        </Step>
        <Step>
          Come back here and choose{' '}
          <button className="w-link" onClick={onUseBrowser} type="button">
            Sign in with your browser
          </button>
          .
        </Step>
      </ol>
    </Disclosure>
  );
}

function Disclosure({
  id,
  label,
  isOpen,
  onToggle,
  children
}: {
  id: string;
  label: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="w-fold">
      <button aria-controls={id} aria-expanded={isOpen} className="w-disclosure" onClick={onToggle} type="button">
        <BiChevronRight aria-hidden className="w-chevron" size={16} />
        {label}
      </button>
      <Expand id={id} isOpen={isOpen}>
        <div className="w-disclosure-body">{children}</div>
      </Expand>
    </div>
  );
}

function Step({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <li>
      <div className="w-step-body">
        <span>{children}</span>
        {extra}
      </div>
    </li>
  );
}
