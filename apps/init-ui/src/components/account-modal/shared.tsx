import { Button } from '@stacktape/ui-react/button';
import { Dialog } from '@stacktape/ui-react/dialog';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import { useState, type ReactNode } from 'react';
import { GoQuestion } from 'react-icons/go';
import type { WizardState } from '../../session';
import { SignInSteps, type AccountActions } from '../AccountBox';

/** What the Deploy step gives the modal, whichever version draws it. */
export type AccountModalProps = AccountActions & {
  state: WizardState;
  /** The stage the Deploy button names. */
  stage: string;
  /** Where the stage deploys, for the Console's picture. */
  region: string;
  isOpen: boolean;
  /** The CLI does not answer, or a deploy is starting. */
  isLocked: boolean;
  busy: string | undefined;
  onClose: () => void;
  /** Starts the deploy. `withoutAccount`: the person chose to deploy before an account was ready. */
  onDeploy: (withoutAccount: boolean) => void;
};

export const FINE_PRINT =
  'Free up to $200/month of managed AWS spend. This deploy connects your AWS account by adding one IAM role.';

const SKIP_TIP =
  'Deploys the same app and AWS resources with your local credentials. Stacktape gets no access to your AWS account, and you can add an account later without redeploying.';

/**
 * The state every version shares: signing up or in, where the form puts its main button, and the step the CLI says the
 * sign-in is at. Each opening starts at the sign-up.
 */
export function useModalParts({ state, stage, isOpen, isLocked, busy, onSignIn, onRecheck }: AccountModalProps) {
  const [hasAccount, setHasAccount] = useState(false);
  /** Where the form puts its main button. */
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null);
  if (!isOpen && hasAccount) setHasAccount(false);
  const step = state.signIn?.step;
  const isAtForm = step === 'signed-out';
  const isAtCode = step === 'confirm-code';
  const switchLink = isAtForm && (
    <button className="w-link w-small" onClick={() => setHasAccount(!hasAccount)} type="button">
      {hasAccount ? 'Create an account' : 'I already have an account'}
    </button>
  );
  /** The sign-in's step: the form, the code, the Console's page in a new tab, an organization to pick. */
  const steps = (slot: HTMLElement | null) => (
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
      switchLink={switchLink}
    />
  );
  /** The title of the versions that ask for the account. */
  const askTitle = isAtCode
    ? 'Confirm your email'
    : hasAccount
      ? 'Sign in to Stacktape'
      : 'Create a free Stacktape account';
  return { hasAccount, actionSlot, setActionSlot, step, isAtForm, isAtCode, steps, askTitle };
}

export type ModalParts = ReturnType<typeof useModalParts>;

/** The dialog every version is drawn in. Closing it starts nothing. */
export function ModalFrame({
  props,
  version,
  title,
  actions,
  children
}: {
  props: AccountModalProps;
  version: string;
  title: ReactNode;
  /** The row under the body, staying in view while it scrolls. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog
      actions={actions}
      bodyClassName="w-account-modal-body"
      className={`w-account w-account-modal is-${version}`}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      open={props.isOpen}
      overlayClassName="w-account-modal-overlay"
      title={title}
    >
      {children}
    </Dialog>
  );
}

/** Where the form puts its main button. */
export function ActionSlot({ parts }: { parts: ModalParts }) {
  return <div className="w-account-modal-slot" ref={parts.setActionSlot} />;
}

/** Deploys without an account, one click away and quieter than the main button; what it means is in its help mark. */
export function SkipLink({ props }: { props: AccountModalProps }) {
  return (
    <span className="w-modal-skip">
      <button className="w-link" disabled={props.isLocked} onClick={() => props.onDeploy(true)} type="button">
        Deploy without an account
      </button>
      <Tooltip content={SKIP_TIP} maxWidth={320} placement="top">
        <button aria-label="About deploying without an account" className="w-info" type="button">
          <GoQuestion aria-hidden size={14} />
        </button>
      </Tooltip>
    </span>
  );
}

/**
 * The main button where the form does not put one: on the code step, the deploy that leaves the code for later; past
 * the form (the Console's page in a new tab, finishing), the account's button, waiting, since the deploy starts by
 * itself once the sign-in is done.
 */
export function StepButtons({ props, parts }: { props: AccountModalProps; parts: ModalParts }) {
  const { stage, isLocked, onDeploy } = props;
  if (parts.isAtCode) {
    return (
      <Button disabled={isLocked} onClick={() => onDeploy(true)} variant="secondary">
        {`Deploy to ${stage} and enter the code later`}
      </Button>
    );
  }
  if (parts.isAtForm) return null;
  return (
    <Button disabled isLoading={parts.step === 'finishing'} variant="primary">
      {parts.hasAccount ? `Sign in and deploy to ${stage}` : `Create account and deploy to ${stage}`}
    </Button>
  );
}

/** The bottom row of the versions that ask for the account: the main button, then the quiet way without one. */
export function AskActions({ props, parts }: { props: AccountModalProps; parts: ModalParts }) {
  return (
    <>
      <ActionSlot parts={parts} />
      <StepButtons parts={parts} props={props} />
      {!parts.isAtCode && <SkipLink props={props} />}
    </>
  );
}
