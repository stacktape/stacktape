import { explainFailure } from '@stacktape/console-api/failure-explanations';
import { Button } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { Spinner } from '@stacktape/ui-react/spinner';
import { TextField } from '@stacktape/ui-react/text-field';
import { Fragment, useState, type ReactNode } from 'react';
import { BiChevronRight, BiLinkExternal } from 'react-icons/bi';
import { ChoiceCard } from '../../components/ChoiceCard';
import { Expand } from '../../components/Expand';
import { FailureExplanationText } from '../../components/FailureExplanation';
import type { WizardState } from '../../session';
import { awsProblemOf, keyProblems, keysProfile, profileKind, type AwsProblem } from './aws-login';
import { FIELD } from './deploy-readiness';

type AwsPath = 'sso' | 'keys';

/** "Checked 14:32. Still no AWS login." beside a check button, so a check that finds nothing new still answers. */
export type LastCheck = { at: Date };

const clock = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const STILL: Record<AwsProblem, string> = {
  missing: 'still no AWS login on this machine.',
  expired: 'AWS still says the session expired.',
  invalid: 'AWS still does not know this access key.',
  denied: 'AWS still refuses this login.',
  unknown: 'AWS still does not accept this login.'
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
  onProfile: (profile: string) => void;
  onRecheck: () => void;
  onSignIn: (action: 'start' | 'cancel') => void;
}) {
  const problem = awsProblemOf(identity);
  const kind = profileKind(state, identity);
  const [path, setPath] = useState<AwsPath | undefined>();
  const [otherLogin, setOtherLogin] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const signInFirst = problem === 'expired' && kind === 'sso';
  const keysFirst = (problem === 'expired' || problem === 'invalid') && kind === 'keys';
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
        {lastCheck === undefined || busy === 'recheck' ? '' : `Checked ${clock(lastCheck.at)}: ${STILL[problem]}`}
      </span>
    </div>
  );
  const keys = (
    <KeysForm
      busy={busy}
      failure={failure}
      identity={identity}
      isLocked={isLocked}
      onAwsKeys={onAwsKeys}
      state={state}
    />
  );
  const choices = (
    <fieldset className="w-choice-cards" id={problem === 'missing' ? FIELD.aws : undefined}>
      <legend>How do you sign in to AWS?</legend>
      <ChoiceCard
        description="Through a sign-in page (AWS IAM Identity Center, also called SSO)."
        isChecked={path === 'sso'}
        isDisabled={isLocked}
        label="Through my company"
        name="aws-path"
        onSelect={() => setPath('sso')}
        value="sso"
      >
        <ol className="w-steps-list">
          {state.awsCli?.installed === false && (
            <Step>
              <a
                className="w-link inline-flex items-center gap-1"
                href="https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"
                rel="noreferrer"
                target="_blank"
              >
                Install the AWS CLI <BiLinkExternal aria-hidden size={12} />
              </a>
              , which is not on this machine.
            </Step>
          )}
          <Step
            extra={
              <CommandLine
                command={`aws configure sso --profile ${profileName}`}
                fill
                label="Copy the sign-in command"
              />
            }
          >
            Run this in a terminal. It asks for your company’s SSO start URL, then signs you in.
          </Step>
          <Step extra={check('primary')}>Come back here.</Step>
        </ol>
      </ChoiceCard>
      <ChoiceCard
        description="An access key ID and a secret, from an AWS account you can sign in to."
        isChecked={path === 'keys'}
        isDisabled={isLocked}
        label="With an access key"
        name="aws-path"
        onSelect={() => setPath('keys')}
        value="keys"
      >
        {keys}
      </ChoiceCard>
    </fieldset>
  );

  return (
    <>
      <p className="w-check-meta">
        {problem === 'missing' ? (
          'No AWS login on this machine yet. Use one that may create resources: on a personal account, AdministratorAccess.'
        ) : problem === 'expired' ? (
          <>The AWS session of the profile {profile} expired.</>
        ) : problem === 'invalid' ? (
          <>AWS does not know the access key of the profile {profile}. It may have been deleted or replaced.</>
        ) : problem === 'denied' ? (
          <>
            AWS knows the login of the profile {profile}, but does not let it in. Ask whoever manages the AWS account,
            or use another login.
          </>
        ) : explained.length > 0 ? (
          <FailureExplanationText explanations={explained} />
        ) : (
          <>AWS did not accept the login of the profile {profile}.</>
        )}
      </p>

      {signInFirst ? (
        <SignIn isLocked={isLocked} onSignIn={onSignIn} profileName={profileName} state={state}>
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
          Or use another profile of this machine:{' '}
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
            label="Use another AWS login"
            onToggle={() => setOtherLogin(!otherLogin)}
          >
            <div className="w-aws-other">{choices}</div>
          </Disclosure>
          <Disclosure
            id="aws-detail"
            isOpen={showDetail}
            label="What AWS said"
            onToggle={() => setShowDetail(!showDetail)}
          >
            <p className="w-log">{identity.detail}</p>
          </Disclosure>
        </>
      )}

      {problem === 'missing' && (
        <NoAccount
          onUseKeys={() => {
            setPath('keys');
            requestAnimationFrame(() =>
              document.getElementById(FIELD.aws)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
            );
          }}
        />
      )}
    </>
  );
}

/** Signing in again with the profile's own SSO login, from here: the browser opens, and this page waits for it. */
function SignIn({
  state,
  profileName,
  isLocked,
  onSignIn,
  children
}: {
  state: WizardState;
  profileName: string;
  isLocked: boolean;
  onSignIn: (action: 'start' | 'cancel') => void;
  /** The check, for someone who signs in from a terminal instead. */
  children: ReactNode;
}) {
  const signIn = state.awsSignIn;
  const command = (
    <CommandLine command={`aws sso login --profile ${profileName}`} fill label="Copy the sign-in command" />
  );
  if (state.awsCli?.installed === false) {
    return (
      <div className="w-relogin" id={FIELD.aws}>
        <p className="w-check-meta">Run this where the AWS CLI is installed. It is not on this machine.</p>
        {command}
        {children}
      </div>
    );
  }
  return (
    <div className="w-relogin" id={FIELD.aws}>
      {signIn?.status === 'running' ? (
        <div className="w-check-again">
          <Spinner />
          <span>
            {signIn.url === undefined ? (
              'Opening the sign-in page…'
            ) : (
              <>
                Finish on the{' '}
                <a className="w-link inline-flex items-center gap-1" href={signIn.url} rel="noreferrer" target="_blank">
                  sign-in page <BiLinkExternal aria-hidden size={12} />
                </a>
                {signIn.code !== undefined && (
                  <>
                    {' '}
                    with the code <span className="w-code">{signIn.code}</span>
                  </>
                )}
                .
              </>
            )}
          </span>
          <button className="w-link w-small" onClick={() => onSignIn('cancel')} type="button">
            Cancel
          </button>
        </div>
      ) : (
        <>
          {signIn?.status === 'failed' && (
            <p className="w-error-text" role="alert">
              {signIn.detail}
            </p>
          )}
          <div className="w-check-again">
            <Button disabled={isLocked} onClick={() => onSignIn('start')} variant="primary">
              Sign in to AWS
            </Button>
            <span className="w-quiet">Opens your company’s sign-in page.</span>
          </div>
          {signIn?.status === 'failed' && (
            <>
              <p className="w-check-meta">Or sign in from a terminal:</p>
              {command}
              {children}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** An access key, checked as it is sent and saved as a profile on this machine. A problem shows under its field. */
function KeysForm({
  state,
  identity,
  busy,
  isLocked,
  failure,
  onAwsKeys
}: {
  state: WizardState;
  identity: Extract<NonNullable<WizardState['awsIdentity']>, { available: false }>;
  busy: string | undefined;
  isLocked: boolean;
  failure: string | undefined;
  onAwsKeys: (accessKeyId: string, secretAccessKey: string) => void;
}) {
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [problems, setProblems] = useState<{ keyId?: string; secret?: string }>({});
  /** What the last attempt came to stands until something is typed. */
  const [isEdited, setEdited] = useState(false);
  const isSaving = busy === 'aws-keys' || state.awsKeys?.status === 'saving';
  const refused =
    state.awsKeys?.status === 'saved' && identity.reason === 'rejected' && identity.profile === state.awsKeys.profile
      ? `The key is saved on this machine, but AWS does not accept it. Check in IAM that it is active.`
      : undefined;
  const attempt = isEdited || isSaving ? undefined : (failure ?? state.awsKeys?.detail ?? refused);
  const secretProblem = problems.secret ?? attempt;
  return (
    <form
      className="w-path-body"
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
            setKeyId(event.target.value);
            setEdited(true);
            setProblems((current) => (current.secret === undefined ? {} : { secret: current.secret }));
          }}
          placeholder="AKIA…"
          reserveMessageSpace={false}
          rootClassName={problems.keyId === undefined ? '' : 'is-wrong'}
          spellCheck={false}
          value={keyId}
          {...(problems.keyId === undefined ? {} : { message: problems.keyId, messageTone: 'error' as const })}
        />
        <TextField
          autoComplete="off"
          disabled={isLocked || isSaving}
          label="Secret access key"
          onChange={(event) => {
            setSecret(event.target.value);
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
        Saved on this machine as the AWS profile <span className="w-code">{keysProfile(state)}</span>, never sent to
        Stacktape.{' '}
        <a
          className="w-link inline-flex items-center gap-1"
          href="https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html"
          rel="noreferrer"
          target="_blank"
        >
          How to get a key <BiLinkExternal aria-hidden size={12} />
        </a>
      </p>
      <div className="w-check-again">
        <Button
          className="w-steady"
          disabled={isLocked || keyId === '' || secret === ''}
          isLoading={isSaving}
          type="submit"
          variant="primary"
        >
          Use this key
        </Button>
      </div>
    </form>
  );
}

/** Someone without an account leaves this page for a while: the way there, and the way back to here. */
function NoAccount({ onUseKeys }: { onUseKeys: () => void }) {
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
          . It asks for a card; nothing is charged until you deploy.
        </Step>
        <Step>
          <a
            className="w-link inline-flex items-center gap-1"
            href="https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html"
            rel="noreferrer"
            target="_blank"
          >
            Create an access key <BiLinkExternal aria-hidden size={12} />
          </a>{' '}
          for a user with AdministratorAccess.
        </Step>
        <Step>
          Paste it here, under{' '}
          <button className="w-link" onClick={onUseKeys} type="button">
            With an access key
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
