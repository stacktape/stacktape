/**
 * Where a sign-in window comes back to, and the page it shows there.
 *
 * The Console sends the window here with a one-time code. The wizard's own page knows by then that the sign-in went on,
 * so this one has nothing left to do but close. A browser may refuse that, for example when a provider's page cut the
 * window off from the page that opened it, and then one line says that the window can be closed.
 */

import type { IncomingMessage } from 'node:http';
import { createHash } from 'node:crypto';
import { isOwnHost } from './security';

/** The only path the Stacktape API sends a sign-in to. */
export const SIGN_IN_RETURN_PATH = '/sign-in/return';

/**
 * The address a window can come back to, or undefined when the page is not open on this machine's own address. A page
 * that came through a tunnel has another origin, and the person's browser would look for the server on their computer.
 */
export const signInReturnAddress = (request: IncomingMessage, port: number): string | undefined => {
  const host = /^http:\/\/([^/]+)$/.exec(request.headers.origin ?? '')?.[1] ?? null;
  return isOwnHost(host, port) ? `http://${host}${SIGN_IN_RETURN_PATH}` : undefined;
};

/** The wizard's background, text colour and font, so the window does not flash white before it closes. */
const STYLE =
  ':root{color-scheme:dark}body{margin:0;display:grid;min-height:100vh;place-items:center;background:#141919;color:#d2d8d8;font:400 15px/1.5 Inter,system-ui,sans-serif}p{margin:0;padding:24px;text-align:center;text-wrap:balance}';
/** The code leaves the address bar and the history at once, although it has been used by now. */
const CLEAN_ADDRESS = "history.replaceState(null,'',location.pathname);";
/** The line appears only if the window is still there after it was told to close. */
const CLOSE = "window.close();setTimeout(()=>{document.querySelector('p').hidden=false},400)";

const sourceHash = (source: string) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`;

export const SIGN_IN_RETURN_PAGE_POLICY = [
  "default-src 'none'",
  `script-src ${sourceHash(CLEAN_ADDRESS + CLOSE)} ${sourceHash(CLEAN_ADDRESS)}`,
  `style-src ${sourceHash(STYLE)}`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ');

/** `isExpected`: the wizard was waiting for this window. Otherwise the window stays, so that the person reads why. */
export const signInReturnPage = ({ isExpected }: { isExpected: boolean }) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Stacktape</title><style>${STYLE}</style></head>
<body><p${isExpected ? ' hidden' : ''}>${
  isExpected
    ? 'You can close this window. The setup continues in the other one.'
    : 'This sign-in is over. Close this window and start again in the setup.'
}</p><script>${isExpected ? CLEAN_ADDRESS + CLOSE : CLEAN_ADDRESS}</script></body>
</html>
`;
