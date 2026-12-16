import { useSyncExternalStore } from 'react';
import type { WizardSignIn } from './session';
import { isOpenableSignInAddress, signInAddressOf } from './sign-in';

/**
 * The small browser window a person signs in to Stacktape in. There is at most one.
 *
 * The CLI knows where the sign-in has got to; this only knows about the window, and can be wrong about it: a provider's
 * page may cut the window off from this one, and then it looks closed while it is open. So nothing here ends an
 * attempt. "Closed" brings the form back, and a sign-in that finishes in that window still goes through.
 *
 * The window keeps its link to this page (`opener`), because without it a browser lets this page neither close the
 * window on Cancel nor bring it back with "Open it again".
 */

export type SignInWindowStatus = 'open' | 'blocked' | 'closed' | undefined;

const NAME = 'stacktape-sign-in';
const WIDTH = 500;
const HEIGHT = 680;
const CHECK_EVERY_MS = 300;

let opened: Window | null = null;
let status: SignInWindowStatus;
let checks: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

const setStatus = (next: SignInWindowStatus) => {
  if (status === next) return;
  status = next;
  for (const listener of listeners) listener();
};

/** In the middle of this window. A browser without room for it, as on a phone, opens a tab. */
const features = () => {
  const left = Math.round(window.screenX + Math.max(0, (window.outerWidth - WIDTH) / 2));
  const top = Math.round(window.screenY + Math.max(0, (window.outerHeight - HEIGHT) / 2));
  return `popup,width=${WIDTH},height=${HEIGHT},left=${left},top=${top}`;
};

const watch = () => {
  clearInterval(checks);
  let seenClosed = 0;
  checks = setInterval(() => {
    // A window that only looks closed has the person's attention, so it counts once they are back on this page. Twice,
    // because the CLI's news that the sign-in went on can arrive just after the window closed itself.
    seenClosed = opened?.closed === true && document.hasFocus() ? seenClosed + 1 : 0;
    if (seenClosed < 2) return;
    clearInterval(checks);
    setStatus('closed');
  }, CHECK_EVERY_MS);
};

const open = (address: string) => {
  opened = window.open(address, NAME, features());
  if (opened === null) {
    clearInterval(checks);
    setStatus('blocked');
    return;
  }
  setStatus('open');
  watch();
};

/**
 * What the window shows until the CLI has the address: the wizard's background, font and waiting dots, so it reads as a
 * part of the setup and not as an empty window.
 */
const showOpening = ({ document: page }: Window, destination: string) => {
  page.title = 'Stacktape';
  const style = page.createElement('style');
  style.textContent = `:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;gap:12px;background:#141919;color:#d2d8d8;font:500 15px/24px Montserrat,Inter,system-ui,sans-serif}
i{width:5px;height:5px;margin-right:-7px;border-radius:50%;background:currentColor;animation:wait 750ms ease-in-out infinite both}
i:nth-of-type(2){animation-delay:120ms}i:nth-of-type(3){animation-delay:240ms;margin-right:0}
@keyframes wait{0%,80%,100%{opacity:.35;transform:scale(.75)}40%{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){i{animation:none;opacity:.7}}`;
  page.head.replaceChildren(style);
  const dots = [1, 2, 3].map(() => page.createElement('i'));
  page.body.replaceChildren(...dots, `Opening ${destination}`);
};

/** Closes the window, when there is one this page may close, and forgets it. */
export const closeSignInWindow = () => {
  clearInterval(checks);
  opened?.close();
  opened = null;
  setStatus(undefined);
};

/**
 * Starts a sign-in from a click and shows it in the window. The window opens inside the click, because a browser allows
 * it only there, says where it is going, and goes there once the CLI has the address.
 */
export const signInThroughWindow = async (
  destination: string,
  request: () => Promise<WizardSignIn | undefined>
): Promise<void> => {
  open('');
  try {
    if (opened !== null) showOpening(opened, destination);
  } catch {
    // The window of an earlier attempt, which is on another site already. It goes on to the new address.
  }
  const address = signInAddressOf(await request());
  if (address === undefined) closeSignInWindow();
  else if (opened !== null) opened.location.href = address;
};

/** Brings the window back at the address it is for: the same one if it is still there, otherwise a new one. */
export const reopenSignInWindow = (address: string) => {
  if (!isOpenableSignInAddress(address)) return;
  open(address);
  opened?.focus();
};

/** The window was opened with a link, which a browser never blocks. */
export const forgetBlockedWindow = () => setStatus(undefined);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useSignInWindow = (): SignInWindowStatus => useSyncExternalStore(subscribe, () => status);
