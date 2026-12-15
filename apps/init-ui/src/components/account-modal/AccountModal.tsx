import { Button } from '@stacktape/ui-react/button';
import { Dialog } from '@stacktape/ui-react/dialog';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import { useEffect, useState } from 'react';
import { GoQuestion } from 'react-icons/go';
import type { WizardState } from '../../session';
import { markOfferShown, SignInSteps, type AccountActions } from '../AccountBox';
import '../account-box.css';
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
  onClose: () => void;
  /** Starts the deploy. `withoutAccount`: the person chose to deploy before an account was ready. */
  onDeploy: (withoutAccount: boolean) => void;
};

const SKIP_TIP =
  'Deploys the same app and AWS resources with your local credentials. Stacktape gets no access to your AWS account, and you can add an account later without redeploying.';

/**
 * What a person who is not signed in to Stacktape sees when they press the Deploy step's button: the offer of an
 * optional account. Two columns: on the left what the account gives, as a table beside the way without one; on the
 * right the title, the sign-up (or sign-in) form, its main button and a quiet way to deploy without an account. The
 * table stays on every step, so the modal does not jump. Whichever way the sign-in finishes, it deploys. Closing it
 * starts nothing.
 */
export function AccountModal(props: AccountModalProps) {
  const { state, stage, isOpen, isLocked, busy, onShown, onDeploy, onSignIn, onRecheck } = props;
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
  // However the sign-in finished (the form, the Console's page in another tab, an organization chosen), it deploys.
  useEffect(() => {
    if (isOpen && isSignedIn) onDeploy(false);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, as the sign-in completes.
  }, [isOpen, isSignedIn]);

  const step = state.signIn?.step;
  const isAtForm = step === 'signed-out';
  const isAtCode = step === 'confirm-code';
  const title = isAtCode
    ? 'Confirm your email'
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
      <Comparison />
      <div className="w-modal-main">
        {/* The sign-in's step: the form, the code, the Console's page in a new tab, an organization to pick. */}
        <SignInSteps
          actionSlot={actionSlot}
          hasAccount={hasAccount}
          isLocked={isLocked}
          isRechecking={busy === 'recheck'}
          layout="modal"
          onRecheck={onRecheck}
          onSignIn={onSignIn}
          signIn={state.signIn}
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
          <div className="w-account-modal-slot" ref={setActionSlot} />
          {isAtCode ? (
            <Button disabled={isLocked} onClick={() => onDeploy(true)} variant="secondary">
              {`Deploy to ${stage} and enter the code later`}
            </Button>
          ) : (
            !isAtForm && (
              // Past the form (the Console's page in a new tab, finishing): the account's button, waiting, since the
              // deploy starts by itself once the sign-in is done.
              <Button disabled isLoading={step === 'finishing'} variant="primary">
                {hasAccount ? `Sign in and deploy to ${stage}` : `Create account and deploy to ${stage}`}
              </Button>
            )
          )}
          {!isAtCode && (
            // Deploys without an account, one click away and quieter than the main button; what it means is in its
            // help mark.
            <span className="w-modal-skip">
              <button className="w-link" disabled={isLocked} onClick={() => onDeploy(true)} type="button">
                Deploy without an account
              </button>
              <Tooltip content={SKIP_TIP} maxWidth={320} placement="top">
                <button aria-label="About deploying without an account" className="w-info" type="button">
                  <GoQuestion aria-hidden size={14} />
                </button>
              </Tooltip>
            </span>
          )}
        </div>
      </div>
    </Dialog>
  );
}
