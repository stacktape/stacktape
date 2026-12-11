import { explainFailure } from '@stacktape/console-api/failure-explanations';
import { useState } from 'react';
import { Alert } from '@stacktape/ui-react/alert';
import { Button, ButtonLink } from '@stacktape/ui-react/button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { BiLinkExternal } from 'react-icons/bi';
import { TbLayoutDashboard } from 'react-icons/tb';
import { cli } from '../deploy-commands';
import type { SignInRequest, WizardState } from '../session';
import { organizationLabel } from '../sign-in';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { isSignUpUnfinished, UnfinishedSignUp } from './AccountBox';
import { FailureExplanationText } from './FailureExplanation';
import { InfoTip } from './InfoTip';
import { Row } from './RowList';
import { SignInPanel, startSignInInNewTab } from './SignInPanel';
import { groupedAccount } from './TargetFacts';

const icon = <TbLayoutDashboard size={17} />;
const LABEL = 'Stacktape Console';

/**
 * The Stacktape Console, offered under the live address of a deploy that ran without an account, as a next-step row.
 *
 * It appears only after the deploy worked, never before or instead of it: the app is live either way, and the Console
 * is what someone running it with a team wants next. One button signs in (or creates an account) and connects the AWS
 * account of this machine, so the stage appears as it is, without a redeploy. "Not now" leaves one quiet line with
 * the command for later.
 */
export function ConsoleOfferCard({
  state,
  stage,
  stageUrl,
  onConnect,
  onDismiss,
  onSignIn,
  onRecheck,
  isRechecking,
  isLocked
}: {
  state: WizardState;
  stage: string;
  /** The stage's page in the Console. */
  stageUrl: string;
  /** Accepts the offer. Resolves with the state it led to, which carries the sign-in's first step. */
  onConnect: () => Promise<WizardState | undefined>;
  onDismiss: () => void;
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  onRecheck: () => void;
  isRechecking: boolean;
  /** `stacktape init` has ended: nothing here can be started. */
  isLocked: boolean;
}) {
  const offer = state.consoleConnection;
  const [isStarting, setIsStarting] = useState(false);
  const [wasTabBlocked, setWasTabBlocked] = useState(false);
  // A deploy that ran signed in is in the Console already.
  if (offer === undefined || offer.status === 'linked') return null;

  const identity = state.awsIdentity;
  const account =
    identity?.available === true ? `AWS account ${groupedAccount(identity.accountId)}` : 'your AWS account';
  const organization = state.stacktapeAccount?.organization;
  const inOrganization = organization === undefined ? '' : ` in ${organizationLabel(organization)}`;
  const signedIn = state.stacktapeAccount?.signedIn === true;

  if (offer.status === 'dismissed') {
    return (
      <Row
        description={
          <>
            Run <span className="wizard-code">{cli('connect')}</span> later to connect this AWS account. Nothing is
            redeployed.
          </>
        }
        icon={icon}
        label={LABEL}
        title="Stacktape Console"
      />
    );
  }

  if (offer.status === 'connected') {
    return (
      <Row
        action={
          <ButtonLink
            href={stageUrl}
            icon={<BiLinkExternal size={14} />}
            iconPosition="end"
            rel="noreferrer"
            target="_blank"
            variant="secondary"
          >
            Open the Console
          </ButtonLink>
        }
        description={`${stage} and other Stacktape stacks in ${account} are available${inOrganization}. Nothing was redeployed.`}
        icon={icon}
        isDone
        label={LABEL}
        title="Connected to the Stacktape Console"
      />
    );
  }

  const title = 'Manage stacks in the Stacktape Console';

  if (offer.status === 'connecting') {
    return (
      <Row
        action={
          <span aria-busy className="w-next-busy">
            <Spinner />
            Connecting
          </span>
        }
        description={`Connecting ${account}${inOrganization}. This usually takes a minute or two. Your app isn't touched.`}
        icon={icon}
        label={LABEL}
        title={title}
      />
    );
  }

  const signIn = state.signIn;
  if (offer.status === 'signing-in' && signIn?.step !== 'signed-out') {
    return (
      // The sign-in's own Cancel is the way out of it.
      <Row icon={icon} label={LABEL} title={title}>
        <SignInPanel
          isFramed={false}
          isRechecking={isRechecking}
          onRecheck={onRecheck}
          onSignIn={onSignIn}
          signIn={signIn}
          wasTabBlockedAtStart={wasTabBlocked}
        />
      </Row>
    );
  }

  // Signed up in the box before the deploy, without entering the emailed code: that comes before connecting.
  const isFinishingSignUp = !isLocked && isSignUpUnfinished(state);

  const connect = () => {
    // Signed out, accepting starts the sign-in, which opens the Console in a new tab: opened inside this click.
    if (signedIn || state.signIn === undefined) {
      void onConnect();
      return;
    }
    setIsStarting(true);
    setWasTabBlocked(
      startSignInInNewTab(async () => {
        try {
          return (await onConnect())?.signIn;
        } finally {
          setIsStarting(false);
        }
      })
    );
  };

  const failed = offer.status === 'failed';
  const explained = failed ? explainFailure(offer.detail) : [];
  const signInError = signIn?.step === 'signed-out' ? signIn.error : undefined;
  const needsOrganization = signInError !== undefined && /not a member of any organization/i.test(signInError.message);

  return (
    <Row
      action={
        <span className="w-next-actions">
          {!isFinishingSignUp && (
            <Button disabled={isLocked} isLoading={isStarting && !isLocked} onClick={connect} variant="secondary">
              {failed || signInError !== undefined ? 'Try again' : 'Connect to the Console'}
            </Button>
          )}
          {!isLocked && (
            <button className="w-link w-small text-[var(--w-muted)]" onClick={onDismiss} type="button">
              Not now
            </button>
          )}
        </span>
      }
      description={
        <>
          Git deploys, logs, costs, alerts, and team access are free up to $200/month of Stacktape-managed AWS spend.
          Connecting adds a role to {account} so Stacktape can deploy and manage the whole account.
        </>
      }
      icon={icon}
      label={LABEL}
      title={
        <>
          {title}
          <InfoTip about="the Stacktape Console" placement="bottom">
            {signedIn ? '' : 'This opens a new tab to sign in or create an account. '}The Console shows every Stacktape
            stack in {account}, not only {stage}. Nothing is redeployed. To remove access later, delete the
            CloudFormation stack it creates in eu-west-1.
          </InfoTip>
        </>
      }
    >
      {isFinishingSignUp ? (
        <UnfinishedSignUp isRechecking={isRechecking} onRecheck={onRecheck} onSignIn={onSignIn} state={state} />
      ) : failed ? (
        <>
          <Alert tone="danger" title="Couldn't connect your AWS account. Your app is unaffected.">
            {/* Only why: the advice is about deploying, and the deploy worked. */}
            {explained.length > 0 && <FailureExplanationText explanations={explained} part="cause" />}
            <span className={explained.length > 0 ? 'w-quiet' : undefined}>{offer.detail}</span>
          </Alert>
          {/* In a terminal it would meet the same refusal from AWS. */}
          {explained.length === 0 && (
            <>
              <p className="w-quiet">You can also run this command in your terminal:</p>
              <CommandLine command={cli('connect')} label="Copy connect command" />
            </>
          )}
        </>
      ) : needsOrganization ? (
        <Alert tone="danger" title="Couldn't connect. You don't belong to an organization yet.">
          Create an organization in{' '}
          <a
            className="wizard-link"
            href={state.consoleUrl ?? 'https://console.stacktape.com'}
            rel="noreferrer"
            target="_blank"
          >
            the Console
          </a>
          , then try again.
        </Alert>
      ) : signInError === undefined ? null : (
        <Alert tone="danger">{signInError.message}</Alert>
      )}
    </Row>
  );
}
