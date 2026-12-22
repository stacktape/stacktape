import { Button, ButtonLink } from '@stacktape/ui-react/button';
import { LinkButton } from '@stacktape/ui-react/link-button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { SignInRequest, WizardSignIn } from '../session';
import { signInAddressOf } from '../sign-in';
import { closeSignInWindow, forgetBlockedWindow, reopenSignInWindow, useSignInWindow } from '../sign-in-window';

type WindowSignIn = Extract<WizardSignIn, { step: 'window' }>;

/** How the person would name where the window goes. */
export const PROVIDER_LABEL = {
  google: 'Google',
  github: 'GitHub',
  console: 'the Console'
} as const;

/** Closes the window and tells the CLI the person changed their mind. */
const useCancel = (onSignIn: (request: SignInRequest) => Promise<unknown>) => {
  const [isCancelling, setIsCancelling] = useState(false);
  const cancel = async () => {
    setIsCancelling(true);
    closeSignInWindow();
    await onSignIn({ route: 'cancel' }).catch(() => {});
    setIsCancelling(false);
  };
  return { isCancelling, cancel };
};

/**
 * The same while the form stays on the screen (the account modal): the button that opened the window says what it waits
 * for, and this one line beside it has the two ways out.
 */
export function WindowLine({
  signIn,
  onSignIn
}: {
  signIn: WindowSignIn;
  onSignIn: (request: SignInRequest) => Promise<unknown>;
}) {
  const isBlocked = useSignInWindow() === 'blocked';
  const { isCancelling, cancel } = useCancel(onSignIn);
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    line.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true });
  }, []);
  const address = signInAddressOf(signIn);
  return (
    <div className="w-window-line" ref={line}>
      <output>
        {isBlocked ? (
          'Your browser blocked the window.'
        ) : (
          <>
            <span className="sr-only">{`Waiting for ${PROVIDER_LABEL[signIn.provider]}.`}</span>
            {"Can't see the window?"}
          </>
        )}
      </output>
      {address !== undefined &&
        (isBlocked ? (
          <a className="w-link" href={address} onClick={forgetBlockedWindow} rel="noreferrer" target="_blank">
            Open sign-in
          </a>
        ) : (
          <LinkButton onClick={() => reopenSignInWindow(address)}>Open it again</LinkButton>
        ))}
      <LinkButton disabled={isCancelling} onClick={() => void cancel()}>
        Cancel
      </LinkButton>
    </div>
  );
}

/**
 * While a person signs in in the small window. It needs nothing from them here: the window comes back on its own. The
 * two ways out are for a window that got lost behind another one, and for a change of mind.
 */
export function WindowStep({
  signIn,
  hasFocus = true,
  onSignIn
}: {
  signIn: WindowSignIn;
  /** Takes the cursor as it appears. */
  hasFocus?: boolean;
  onSignIn: (request: SignInRequest) => Promise<unknown>;
}) {
  const status = useSignInWindow();
  const { isCancelling, cancel } = useCancel(onSignIn);
  const first = useRef<HTMLDivElement>(null);
  const focusIfAsked = useEffectEvent(() => {
    if (hasFocus) first.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true });
  });
  // As it appears.
  useEffect(() => {
    focusIfAsked();
  }, []);

  const address = signInAddressOf(signIn);
  const isBlocked = status === 'blocked';
  const isClosed = status === 'closed';

  return (
    <div className="w-window-step">
      <output className="w-window-title">
        {!isBlocked && !isClosed && <Spinner />}
        {isBlocked
          ? 'Your browser blocked the sign-in window'
          : isClosed
            ? 'The sign-in window was closed'
            : `Waiting for ${PROVIDER_LABEL[signIn.provider]}`}
      </output>
      {!isBlocked && (
        <p className="w-quiet">{isClosed ? "You're not signed in yet." : 'Finish in the window that opened.'}</p>
      )}
      <div className="w-window-ways" ref={first}>
        {address !== undefined &&
          (isBlocked ? (
            <ButtonLink href={address} onClick={forgetBlockedWindow} rel="noreferrer" target="_blank" variant="primary">
              Open sign-in
            </ButtonLink>
          ) : (
            <Button onClick={() => reopenSignInWindow(address)} variant="secondary">
              Open it again
            </Button>
          ))}
        <Button isLoading={isCancelling} onClick={() => void cancel()} variant="plain">
          Cancel
        </Button>
      </div>
    </div>
  );
}
