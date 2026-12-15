import { Button, ButtonLink } from '@stacktape/ui-react/button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { useEffect, useRef, useState } from 'react';
import type { SignInRequest, WizardSignIn } from '../session';
import { signInAddressOf } from '../sign-in';
import { closeSignInWindow, forgetBlockedWindow, reopenSignInWindow, useSignInWindow } from '../sign-in-window';

/** How the person would name where the window goes. */
export const PROVIDER_LABEL = { google: 'Google', github: 'GitHub', console: 'the Console' } as const;

/**
 * While a person signs in in the small window. It needs nothing from them here: the window comes back on its own. The
 * two ways out are for a window that got lost behind another one, and for a change of mind.
 */
export function WindowStep({
  signIn,
  hasFocus = true,
  onSignIn
}: {
  signIn: Extract<WizardSignIn, { step: 'window' }>;
  /** Takes the cursor as it appears. */
  hasFocus?: boolean;
  onSignIn: (request: SignInRequest) => Promise<unknown>;
}) {
  const status = useSignInWindow();
  const [isCancelling, setIsCancelling] = useState(false);
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (hasFocus) first.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- as it appears.
  }, []);

  const address = signInAddressOf(signIn);
  const isBlocked = status === 'blocked';
  const isClosed = status === 'closed';
  const cancel = async () => {
    setIsCancelling(true);
    closeSignInWindow();
    await onSignIn({ route: 'cancel' }).catch(() => {});
    setIsCancelling(false);
  };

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
