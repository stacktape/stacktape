import { Button } from '@stacktape/ui-react/button';
import { Dialog } from '@stacktape/ui-react/dialog';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import { useEffect, useState } from 'react';
import { GoQuestion } from 'react-icons/go';
import type { WizardSignIn, WizardState } from '../../session';
import { markOfferShown, SignInSteps, type AccountActions, type ModalProgress } from '../AccountBox';
import '../account-box.css';
import { groupedAccount } from '../TargetFacts';
import './account-modal.css';
import { Comparison } from './Comparison';

/** What the Deploy step gives the modal. */
type AccountModalProps = AccountActions & {
  state: WizardState;
  /** The stage the Deploy button names. */
  stage: string;
  isOpen: boolean;
  /** The CLI does not answer, or a deploy is starting. */
  isLocked: boolean;
  busy: string | undefined;
  /** Whether the deploy that follows the sign-in connects this AWS account to the Stacktape Console first. */
  connection: { isOn: boolean; accountId: string; onToggle: () => void };
  onClose: () => void;
  /** Starts the deploy. `withoutAccount`: the person chose to deploy before an account was ready. */
  onDeploy: (withoutAccount: boolean) => void;
};

const SKIP_TIP =
  'Deploys the same separate AWS stack with your local credentials, leaving existing resources alone. Stacktape gets no AWS access, and you can connect later without redeploying.';

const connectTip = (accountId: string) =>
  `Adds an administrator role to AWS account ${groupedAccount(accountId)} via CloudFormation, because deploys create resources and permissions. Delete that stack anytime to end access. Your apps keep running. Without it, the features in the table stay off.`;

/**
 * What a person who is not signed in to Stacktape sees when they press the Deploy step's button: the offer of an
 * optional account. Two columns: on the left what the account gives, as a table beside the way without one; on the
 * right the title, the sign-up (or sign-in) form, its main button and, under it at the same size, the one that deploys
 * without an account. The table stays on every step, so the modal does not jump. Whichever way the sign-in finishes, it
 * deploys, and the modal stays with the step as it was, its main button saying what goes on, until the deploy's screen
 * takes over. Closing it starts nothing.
 */
export function AccountModal(props: AccountModalProps) {
  const { state, stage, isOpen, isLocked, busy, connection, onShown, onDeploy, onSignIn, onRecheck } = props;
  const [hasAccount, setHasAccount] = useState(false);
  /** Where the form puts its main button. */
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null);
  // Each opening starts at the sign-up.
  if (!isOpen && hasAccount) setHasAccount(false);
  const isSignedIn = state.stacktapeAccount?.signedIn === true;
  useEffect(() => {
    if (!isOpen) return;
    markOfferShown(state.projectName);
    onShown('deploy');
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- said once each time it opens.
  }, [isOpen]);
  // However the sign-in finished (the form, the window, an organization chosen), it deploys.
  useEffect(() => {
    if (isOpen && isSignedIn) onDeploy(false);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, as the sign-in completes.
  }, [isOpen, isSignedIn]);

  /** The last step that asked something of the person: it stays on the screen while what it started finishes. */
  const [lastStep, setLastStep] = useState<WizardSignIn>({ step: 'signed-out' });
  const current = state.signIn;
  const progress: ModalProgress = isSignedIn ? 'starting' : current?.step === 'finishing' ? 'signing-in' : undefined;
  if (current !== undefined && progress === undefined && current !== lastStep) setLastStep(current);
  const isStill = isLocked || progress !== undefined;
  const { step } = lastStep;
  // The form is there under the window step too, so its link keeps its place.
  const isAtForm = step === 'signed-out' || step === 'window';
  const isAtCode = step === 'confirm-code';
  const title = isAtCode
    ? 'Confirm your email'
    : step === 'needs-organization'
      ? 'Choose an organization'
      : hasAccount
        ? 'Sign in to Stacktape'
        : 'Create an optional Stacktape account';
  return (
    <Dialog
      bodyClassName="w-account-modal-body"
      className="w-account w-account-modal"
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      open={isOpen}
      overlayClassName="w-account-modal-overlay"
      title={title}
    >
      <Comparison state={state} />
      <div className="w-modal-main">
        {/* The sign-in's step: the form, the window it waits for, the emailed code, an organization to pick. */}
        <SignInSteps
          actionSlot={actionSlot}
          hasAccount={hasAccount}
          isLocked={isLocked}
          isRechecking={busy === 'recheck'}
          layout="modal"
          onRecheck={onRecheck}
          onSignIn={onSignIn}
          progress={progress}
          signIn={lastStep}
          stage={stage}
          switchLink={
            isAtForm && (
              <button className="w-link w-small" onClick={() => setHasAccount(!hasAccount)} type="button">
                {hasAccount ? 'Create an account' : 'I already have an account'}
              </button>
            )
          }
        />
        <div className="w-modal-actions">
          {/* What creating the account does besides: said before its button, which has the other way right under it. */}
          <p className="w-modal-connects">
            <span>
              {connection.isOn ? 'Also connects your AWS account' : "Won't connect your AWS account"}
              <Tooltip content={connectTip(connection.accountId)} maxWidth={320} placement="top">
                <button aria-label="About connecting your AWS account" className="w-info" type="button">
                  <GoQuestion aria-hidden size={14} />
                </button>
              </Tooltip>
            </span>
            <button className="w-link" disabled={isStill} onClick={connection.onToggle} type="button">
              {connection.isOn ? "Don't connect" : 'Connect'}
            </button>
          </p>
          <div className="w-account-modal-slot" ref={setActionSlot} />
          {isAtCode ? (
            <Button disabled={isStill} onClick={() => onDeploy(true)} variant="secondary">
              {`Deploy to ${stage} and enter the code later`}
            </Button>
          ) : (
            // Deploying without an account is an equal choice: the same size as the main button, in the secondary style.
            // What it means is in its help mark, on the button's end.
            <div className="w-modal-skip">
              <Button disabled={isStill} onClick={() => onDeploy(true)} variant="secondary">
                Deploy without an account
              </Button>
              <Tooltip content={SKIP_TIP} maxWidth={320} placement="top">
                <button aria-label="About deploying without an account" className="w-info" type="button">
                  <GoQuestion aria-hidden size={14} />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
