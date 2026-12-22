import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert } from '@stacktape/ui-react/alert';
import { Button } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { Spinner } from '@stacktape/ui-react/spinner';
import { cli } from '../deploy-commands';
import { SessionError, type SignInRequest, type WizardSignIn, type WizardState } from '../session';
import { organizationLabel } from '../sign-in';
import { reopenSignInWindow, signInThroughWindow, useSignInWindow } from '../sign-in-window';
import { PROVIDER_LABEL, WindowStep } from './WindowStep';

/**
 * Signing in to Stacktape, on the page that needs it.
 *
 * Nothing in the wizard needs an account; this appears only when the person accepts the Console after a deploy, or
 * picks a way to sign in that the sign-up box cannot ask for itself (`AccountBox.tsx`). "Sign in" opens a small window,
 * where the person signs in with any method (or creates an account), and which comes back on its own. Where that is not
 * possible, the window shows the Console's device page, and the person approves the code shown here. The CLI holds
 * where the attempt has got to, so a reload lands on the same step; this component only renders that step.
 */

/** A quiet inline control that reads as a link and behaves as the button it is. */
function QuietAction({
  children,
  onClick,
  disabled = false
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button className="wizard-disclosure" disabled={disabled} onClick={onClick} type="button">
      {children}
    </button>
  );
}

/** What the CLI refused, and a request that never reached it. */
function Problems({ error, requestFailure }: { error: string | undefined; requestFailure: string | undefined }) {
  return (
    <>
      {error !== undefined && <Alert tone="danger">{error}</Alert>}
      {requestFailure !== undefined && <Alert tone="danger">{requestFailure}</Alert>}
    </>
  );
}

/** What the waiting step says and offers, when the browser let the window open and when it blocked it. */
const waitingWords = (wasBlocked: boolean) =>
  wasBlocked
    ? {
        hint: 'Your browser blocked the window. Open it below, sign in, and approve this code if it matches.',
        open: 'Open the Console',
        variant: 'primary' as const
      }
    : {
        hint: 'Sign in or create an account in the Console, then approve this code if it matches.',
        open: 'Open it again',
        variant: 'secondary' as const
      };

/** Above the organizations: that one is to be chosen, and what choosing it does. */
function OrganizationsHeading({ isTitled, connectsAws }: { isTitled: boolean; connectsAws: boolean }) {
  return (
    <div>
      {isTitled && <strong className="font-semibold">Choose an organization</strong>}
      <p className={isTitled ? 'w-quiet mt-1' : 'w-quiet'}>
        {connectsAws && 'Your AWS account will connect to the organization you choose. '}You can switch later with{' '}
        <span className="wizard-code">{cli('login')}</span>.
      </p>
    </div>
  );
}

export const CLI_UNREACHABLE = "Couldn't reach the Stacktape CLI. Check that it's still running in your terminal.";

export function SignInPanel({
  signIn,
  onSignIn,
  onRecheck,
  isRechecking,
  isFramed = true,
  connectsAws = true,
  isTitled = true,
  hasFocus = false
}: {
  /** The step to render. Absent when this CLI cannot sign in from the page, which leaves the terminal. */
  signIn: WizardSignIn | undefined;
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  /** Asks the CLI to look again, for someone who signed in with `stacktape login` meanwhile. */
  onRecheck: () => void;
  isRechecking: boolean;
  /** Draws its own panel. Off inside a card that already is one. */
  isFramed?: boolean;
  /** The AWS account is connected as soon as the sign-in is done. */
  connectsAws?: boolean;
  /** Says above the organizations that one is to be chosen. Off where the title around it says so. */
  isTitled?: boolean;
  /** The panel is the next step of something the person just did, so it takes the cursor as it appears. */
  hasFocus?: boolean;
}) {
  /** Which control has a request in flight, so only that one shows it and the rest wait. */
  const [busy, setBusy] = useState<string | undefined>();
  /** A request that never produced a step: the CLI is gone, or refused it outright. */
  const [requestFailure, setRequestFailure] = useState<string | undefined>();
  const wasBlocked = useSignInWindow() === 'blocked';
  const frame = isFramed ? 'w-card wizard-signin p-5' : 'wizard-signin';

  const startButton = useRef<HTMLButtonElement>(null);
  const firstOrganization = useRef<HTMLButtonElement>(null);
  const reopenButton = useRef<HTMLButtonElement>(null);

  const step = signIn?.step;
  const previousStep = useRef(hasFocus ? undefined : step);

  // Focus follows the step, so a keyboard user lands on the thing the new step asks for. Not on the first render unless
  // it was asked for: the panel appearing must not pull the page away from what is being read.
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    if (step === 'needs-organization') firstOrganization.current?.focus();
    else if (step === 'waiting') reopenButton.current?.focus();
    else if (step === 'signed-out') startButton.current?.focus();
  }, [step]);

  /** The panel goes away by itself once the check finds an account, so an answer here is always "not yet". */
  const [wasRechecked, setWasRechecked] = useState(false);
  const recheck = () => {
    setWasRechecked(true);
    onRecheck();
  };
  const recheckAnswer = wasRechecked && !isRechecking && <output>Not signed in yet</output>;

  const apiKeyRoute = (
    <p className="wizard-signin-footnote">
      To use an API key, run <span className="wizard-code whitespace-nowrap">{cli('login')}</span> in a terminal, then{' '}
      <QuietAction disabled={isRechecking} onClick={recheck}>
        {isRechecking ? 'checking...' : 'check again'}
      </QuietAction>
      . {recheckAnswer}
    </p>
  );

  if (signIn === undefined) {
    return (
      <div className={frame}>
        <p className="w-quiet">Run this command in a terminal to sign in, then come back here.</p>
        <CommandLine command={cli('login')} label="Copy sign-in command" />
        <div className="flex flex-wrap items-center gap-3">
          <Button isLoading={isRechecking} onClick={recheck} variant="secondary">
            Check again
          </Button>
          {recheckAnswer}
        </div>
      </div>
    );
  }

  const send = async (label: string, request: SignInRequest): Promise<WizardSignIn | undefined> => {
    setBusy(label);
    setRequestFailure(undefined);
    try {
      return (await onSignIn(request)).signIn;
    } catch (error) {
      setRequestFailure(error instanceof SessionError ? error.message : CLI_UNREACHABLE);
      return undefined;
    } finally {
      setBusy(undefined);
    }
  };

  const isBusy = busy !== undefined;
  const error = 'error' in signIn ? signIn.error : undefined;

  const start = () =>
    void signInThroughWindow(PROVIDER_LABEL.console, () => send('start', { route: 'start', provider: 'console' }));

  const cancel = () => void send('cancel', { route: 'cancel' });

  const problem = <Problems error={error?.message} requestFailure={requestFailure} />;

  if (signIn.step === 'window') {
    return (
      <div className={frame}>
        <WindowStep hasFocus={hasFocus} onSignIn={onSignIn} signIn={signIn} />
      </div>
    );
  }

  if (signIn.step === 'waiting') {
    const expiresAt = new Date(signIn.expiresAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    const words = waitingWords(wasBlocked);
    return (
      <div className={frame}>
        <div className="flex items-center gap-3">
          <Spinner />
          <strong className="font-semibold">Waiting for approval in the Console</strong>
        </div>
        <p className="w-quiet">{words.hint}</p>
        <output aria-label="Sign-in code" className="wizard-signin-code">
          {signIn.userCode}
        </output>
        <p className="w-quiet">This code expires at {expiresAt}. This page updates on its own after you approve.</p>
        {problem}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={() => reopenSignInWindow(signIn.verificationUriComplete)}
            ref={reopenButton}
            variant={words.variant}
          >
            {words.open}
          </Button>
          <Button isLoading={busy === 'cancel'} onClick={cancel} variant="plain">
            Cancel
          </Button>
        </div>
        <p className="wizard-signin-footnote">
          To sign in on another device, open{' '}
          <span className="wizard-code [overflow-wrap:anywhere]">{signIn.verificationUri}</span> and enter this code.
          Never approve a code someone else sent you.
        </p>
      </div>
    );
  }

  if (signIn.step === 'finishing') {
    return (
      <div className={frame}>
        <div aria-busy className="flex items-center gap-3">
          <Spinner />
          <strong className="font-semibold">Signing in</strong>
        </div>
      </div>
    );
  }

  if (signIn.step === 'needs-organization') {
    return (
      <div className={frame}>
        <OrganizationsHeading connectsAws={connectsAws} isTitled={isTitled} />
        <ul className="wizard-organizations">
          {signIn.organizations.map((organization, index) => (
            <li className="flex flex-col" key={organization.id}>
              <Button
                className="w-full justify-start"
                disabled={isBusy && busy !== `organization-${organization.id}`}
                isLoading={busy === `organization-${organization.id}`}
                onClick={() =>
                  void send(`organization-${organization.id}`, {
                    route: 'organization',
                    organizationId: organization.id
                  })
                }
                variant="secondary"
                {...(index === 0 ? { ref: firstOrganization } : {})}
              >
                {organizationLabel(organization.name)}
              </Button>
            </li>
          ))}
        </ul>
        {problem}
        <div>
          <QuietAction disabled={isBusy} onClick={cancel}>
            Use a different account
          </QuietAction>
        </div>
      </div>
    );
  }

  return (
    <div className={frame}>
      <p className="w-quiet">Sign in or create an account in a small window. This page goes on by itself.</p>
      {problem}
      <Button
        className="self-start"
        disabled={isBusy && busy !== 'start'}
        isLoading={busy === 'start'}
        onClick={start}
        ref={startButton}
        variant="primary"
      >
        Sign in
      </Button>
      {apiKeyRoute}
    </div>
  );
}
