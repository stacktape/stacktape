import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { isRecord } from '@utils/misc';

/**
 * What the sign-in window shows in a scripted wizard: the Console's window routes (`/auth/cli/*`), and one small page in
 * the wizard's own look in place of Google, GitHub and the Console's sign-in page. It says what it stands in for and
 * has a button per way a sign-in can end, so the window, its return and everything after it are the real ones.
 */

/** How the person's sign-in ends. `organizations` is an account with three of them. */
const TEST_SIGN_IN_OUTCOMES = ['one', 'organizations', 'denied', 'network'] as const;
export type TestSignInOutcome = (typeof TEST_SIGN_IN_OUTCOMES)[number];

const PLACE = { google: 'Google', github: 'GitHub' } as Record<string, string>;

const page = ({ body, close = false }: { body: string; close?: boolean }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Test sign-in</title><style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#141919;color:#d2d8d8;font:400 14px/22px Inter,system-ui,sans-serif}
main{width:100%;max-width:400px;padding:28px;background:rgb(31,37,37);border:1px solid rgba(255,255,255,.07);border-radius:3px}
h1{margin:0 0 8px;color:rgba(255,255,255,.95);font-size:20px;line-height:28px;font-weight:700}
p{margin:0 0 20px;color:rgb(180,186,186)}
form{display:grid;gap:10px;margin:0}
button{height:40px;padding:0 14px;border:1px solid rgba(255,255,255,.13);border-radius:3px;background:rgb(38,45,45);color:rgba(255,255,255,.95);font:inherit;font-weight:600;text-align:left;cursor:pointer}
button:hover{background:rgb(46,54,54)}
button:focus-visible{outline:2px solid rgba(255,255,255,.6);outline-offset:2px}
h2{margin:12px 0 0;color:rgb(150,158,158);font-size:12px;line-height:16px;font-weight:500}
</style></head><body><main>${body}</main>${close ? '<script>window.close()</script>' : ''}</body></html>`;

export const createTestSignIn = ({
  isCutOff = false,
  sessionToken,
  onOutcome
}: {
  /** The page cuts the window off from the wizard's, as a provider's page may (`Cross-Origin-Opener-Policy`). */
  isCutOff?: boolean;
  /** What the code is exchanged for. */
  sessionToken: (outcome: TestSignInOutcome) => string;
  onOutcome?: (outcome: TestSignInOutcome) => void;
}) => {
  let asked: Record<string, unknown> | undefined;
  let grant: { code: string; outcome: TestSignInOutcome } | undefined;
  let count = 0;

  const returnAddress = (outcome: TestSignInOutcome) => {
    const result: Record<string, string> =
      outcome === 'denied' ? { error: 'access_denied' } : { code: `fixture-code-${(count += 1)}` };
    if (result.code !== undefined) grant = { code: result.code, outcome };
    onOutcome?.(outcome);
    const state = asked?.state;
    return `${String(asked?.redirect_uri)}?${new URLSearchParams({ ...result, state: typeof state === 'string' ? state : '' })}`;
  };

  /** Whether a token request carries the code `given` was granted with, and the verifier of the challenge asked with. */
  const isGrantedCode = (body: string, given: { code: string }) => {
    const parsed: unknown = JSON.parse(body);
    const code = isRecord(parsed) ? parsed.code : undefined;
    const verifier = isRecord(parsed) ? parsed.code_verifier : undefined;
    return (
      given.code === code &&
      typeof verifier === 'string' &&
      createHash('sha256').update(verifier).digest('base64url') === asked?.code_challenge
    );
  };

  /** Answers the request when it is one of the window's. `body` is the request's text. */
  return (request: IncomingMessage, response: ServerResponse, body: string): boolean => {
    const origin = `http://${request.headers.host}`;
    const url = new URL(request.url ?? '/', origin);
    const json = (status: number, answer: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer));
    };
    const html = (text: string) => {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        ...(isCutOff ? { 'cross-origin-opener-policy': 'same-origin' } : {})
      });
      response.end(text);
    };

    if (url.pathname === '/auth/cli/authorize') {
      const parsed: unknown = JSON.parse(body);
      asked = isRecord(parsed) ? parsed : {};
      json(200, { url: `${origin}/test-sign-in`, expires_in: 600 });
      return true;
    }
    if (url.pathname === '/auth/cli/token') {
      const given = grant;
      grant = undefined;
      if (given?.outcome === 'network') {
        request.socket.destroy();
        return true;
      }
      const isRight = given !== undefined && isGrantedCode(body, given);
      json(
        isRight ? 200 : 400,
        isRight
          ? { access_token: sessionToken(given.outcome), token_type: 'Bearer', expires_in: 600 }
          : { error: 'invalid_grant', error_description: 'This sign-in is no longer available.' }
      );
      return true;
    }
    if (url.pathname !== '/test-sign-in') return false;

    const requested = url.searchParams.get('outcome');
    const chosen = requested === 'close' ? 'close' : TEST_SIGN_IN_OUTCOMES.find((outcome) => outcome === requested);
    if (chosen === 'close') {
      html(page({ body: '<h1>Test sign-in</h1><p>You can close this window.</p>', close: true }));
      return true;
    }
    if (chosen !== undefined) {
      response.writeHead(302, { location: returnAddress(chosen) });
      response.end();
      return true;
    }
    const provider = asked?.provider;
    const place = typeof provider === 'string' ? PLACE[provider] : undefined;
    const button = (outcome: string, label: string) => `<button name="outcome" value="${outcome}">${label}</button>`;
    html(
      page({
        body: `<h1>Test sign-in</h1><p>The real window shows ${
          place === undefined ? "the Console's sign-in page" : place
        } here. Choose how it ends.</p><form>${[
          button('one', 'Signed in, one organization'),
          button('organizations', 'Signed in, three organizations'),
          '<h2>Without signing in</h2>',
          button('close', 'Close the window'),
          button('denied', 'Say no to Stacktape'),
          button('network', 'Lose the connection')
        ].join('')}</form>`
      })
    );
    return true;
  };
};
