/**
 * A local stand-in for AWS Sign-In's developer-tool endpoints (`/v1/authorize`, `/v1/token`), for tests of
 * `login-sign-in.ts` and of the AWS SDK refreshing what it wrote. It checks what the real service is documented to
 * check: the PKCE verifier against the challenge, the redirect URI and client ID the code was issued for, and a DPoP
 * proof signed by the key the session is bound to. Nothing here contacts AWS.
 */

import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';

export type FakeSignInBehaviour = {
  /** What the authorize page does once the person "signs in". */
  authorize?: 'approve' | 'deny' | 'wrong-state' | 'hold';
  /** What the token endpoint answers to the code. */
  token?: 'ok' | 'insufficient-permissions';
  /** What it answers to a refresh. */
  refresh?: 'ok' | 'expired';
  principalArn?: string;
};

export type FakeSignIn = {
  url: string;
  behaviour: FakeSignInBehaviour;
  /** Every request, in order: path, User-Agent, and for the token endpoint the grant. Never a token. */
  requests: Array<{ path: string; userAgent: string; grantType?: string; clientId?: string; redirectUri?: string }>;
  /** Problems found in requests: a wrong verifier, a DPoP proof that fails. Empty when every check passed. */
  problems: string[];
  /** The code the cross-device page shows for the last authorize request. */
  confirmationCode?: string;
  /** Everything the fake handed out, so tests can look for it where it must not be. */
  issued: string[];
  /** The JWK thumbprints of the DPoP keys that exchanged a code, and that refreshed. */
  thumbprints: { exchange: string[]; refresh: string[] };
  stop: () => void;
};

const thumbprintOf = (jwk: Record<string, unknown>) =>
  createHash('sha256')
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
    .digest('base64url');

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => resolve(body));
  });

export const startFakeSignIn = async (behaviour: FakeSignInBehaviour = {}): Promise<FakeSignIn> => {
  const codes = new Map<string, { challenge: string; redirectUri: string; clientId: string }>();
  const refreshTokens = new Map<string, string>();
  const usedJti = new Set<string>();
  const fake: FakeSignIn = {
    url: '',
    behaviour,
    requests: [],
    problems: [],
    issued: [],
    thumbprints: { exchange: [], refresh: [] },
    stop: () => {}
  };
  const principal = () => behaviour.principalArn ?? 'arn:aws:iam::111122223333:user/alice';
  const issue = (prefix: string) => {
    const value = `${prefix}${randomUUID().replace(/-/g, '')}`;
    fake.issued.push(value);
    return value;
  };

  /** Checks a DPoP proof as RFC 9449 says, and returns its key's thumbprint. */
  const checkDpop = (proof: string | undefined, url: string): string | undefined => {
    if (proof === undefined) {
      fake.problems.push('no DPoP header');
      return undefined;
    }
    const [headerPart, payloadPart, signaturePart] = proof.split('.');
    if (headerPart === undefined || payloadPart === undefined || signaturePart === undefined) {
      fake.problems.push('DPoP is not a JWT');
      return undefined;
    }
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as Record<string, any>;
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as Record<string, any>;
    if (header.typ !== 'dpop+jwt' || header.alg !== 'ES256' || header.jwk?.crv !== 'P-256') {
      fake.problems.push(`DPoP header ${JSON.stringify({ typ: header.typ, alg: header.alg })}`);
    }
    const key = createPublicKey({ key: header.jwk, format: 'jwk' });
    const isValid = verify(
      'sha256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signaturePart, 'base64url')
    );
    if (!isValid) fake.problems.push('DPoP signature does not verify');
    if (payload.htm !== 'POST') fake.problems.push(`DPoP htm ${payload.htm}`);
    if (payload.htu !== url) fake.problems.push(`DPoP htu ${payload.htu} for ${url}`);
    if (typeof payload.iat !== 'number' || Math.abs(Date.now() / 1000 - payload.iat) > 60) {
      fake.problems.push('DPoP iat is not now');
    }
    if (typeof payload.jti !== 'string' || usedJti.has(payload.jti)) fake.problems.push('DPoP jti reused');
    usedJti.add(payload.jti);
    return thumbprintOf(header.jwk);
  };

  const credentials = () => ({
    accessKeyId: issue('ASIAFAKE'),
    secretAccessKey: issue('secret-'),
    sessionToken: issue('session-')
  });
  const idToken = () => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'ES384', typ: 'JWT' })}.${encode({ sub: principal(), aws_home_region: 'eu-west-1' })}.c2ln`;
  };

  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', fake.url);
    const userAgent = request.headers['user-agent'] ?? '';
    if (url.pathname === '/v1/authorize' && request.method === 'GET') {
      fake.requests.push({ path: url.pathname, userAgent: String(userAgent) });
      const query = url.searchParams;
      const clientId = query.get('client_id') ?? '';
      const redirectUri = query.get('redirect_uri') ?? '';
      const state = query.get('state') ?? '';
      const challenge = query.get('code_challenge') ?? '';
      const crossDevice = clientId === 'arn:aws:signin:::devtools/cross-device';
      if (
        query.get('response_type') !== 'code' ||
        query.get('scope') !== 'openid' ||
        query.get('code_challenge_method') !== 'SHA-256' ||
        !/^[\w-]{43}$/.test(challenge) ||
        state === ''
      ) {
        fake.problems.push(`authorize parameters ${query.toString()}`);
      }
      if (
        crossDevice
          ? redirectUri !== `${fake.url}/v1/sessions/confirmation`
          : clientId !== 'arn:aws:signin:::devtools/same-device' ||
            !/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/.test(redirectUri)
      ) {
        fake.problems.push(`redirect ${clientId} ${redirectUri}`);
      }
      const mode = behaviour.authorize ?? 'approve';
      if (mode === 'hold') {
        response.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Sign in</p>');
        return;
      }
      if (mode === 'deny') {
        response
          .writeHead(302, { Location: `${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}` })
          .end();
        return;
      }
      const code = issue('code-');
      codes.set(code, { challenge, redirectUri, clientId });
      const returnedState = mode === 'wrong-state' ? randomUUID() : state;
      if (crossDevice) {
        fake.confirmationCode = Buffer.from(`state=${returnedState}&code=${code}`).toString('base64');
        response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<p>${fake.confirmationCode}</p>`);
        return;
      }
      response
        .writeHead(302, {
          Location: `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(returnedState)}`
        })
        .end();
      return;
    }
    if (url.pathname === '/v1/token' && request.method === 'POST') {
      const body = JSON.parse(await readBody(request)) as Record<string, string>;
      fake.requests.push({
        path: url.pathname,
        userAgent: String(userAgent),
        grantType: body.grantType ?? '',
        clientId: body.clientId ?? '',
        ...(body.redirectUri === undefined ? {} : { redirectUri: body.redirectUri })
      });
      const thumbprint = checkDpop(request.headers.dpop?.toString(), `${fake.url}/v1/token`);
      const refuse = (type: string, error: string, message: string, status = 400) =>
        response
          .writeHead(status, { 'Content-Type': 'application/json', 'x-amzn-errortype': type })
          .end(JSON.stringify({ error, message }));
      if (body.grantType === 'authorization_code') {
        const issued = codes.get(body.code ?? '');
        codes.delete(body.code ?? '');
        if (issued === undefined) return refuse('ValidationException', 'invalid_grant', 'Unknown code.');
        const challenge = createHash('sha256')
          .update(body.codeVerifier ?? '')
          .digest('base64url');
        if (challenge !== issued.challenge) fake.problems.push('PKCE verifier does not match the challenge');
        if (body.redirectUri !== issued.redirectUri) fake.problems.push('redirectUri differs from the authorize one');
        if (body.clientId !== issued.clientId) fake.problems.push('clientId differs from the authorize one');
        if (behaviour.token === 'insufficient-permissions') {
          return refuse(
            'AccessDeniedException',
            'INSUFFICIENT_PERMISSIONS',
            'User is not authorized to perform signin:CreateOAuth2Token.'
          );
        }
        if (thumbprint !== undefined) fake.thumbprints.exchange.push(thumbprint);
        const refreshToken = issue('refresh-');
        if (thumbprint !== undefined) refreshTokens.set(refreshToken, thumbprint);
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            accessToken: credentials(),
            tokenType: 'aws_sigv4',
            expiresIn: 900,
            refreshToken,
            idToken: idToken()
          })
        );
        return;
      }
      if (body.grantType === 'refresh_token') {
        const boundTo = refreshTokens.get(body.refreshToken ?? '');
        // Refresh tokens are single use.
        refreshTokens.delete(body.refreshToken ?? '');
        if (boundTo === undefined || behaviour.refresh === 'expired') {
          return refuse('AccessDeniedException', 'TOKEN_EXPIRED', 'The session expired.');
        }
        if (boundTo !== thumbprint) fake.problems.push('refresh signed with another DPoP key');
        if (thumbprint !== undefined) fake.thumbprints.refresh.push(thumbprint);
        const refreshToken = issue('refresh-');
        refreshTokens.set(refreshToken, boundTo);
        response
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ accessToken: credentials(), tokenType: 'aws_sigv4', expiresIn: 900, refreshToken }));
        return;
      }
      return refuse('ValidationException', 'unsupported_grant_type', 'Unsupported grant type.');
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  fake.url = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  fake.stop = () => {
    server.closeAllConnections?.();
    server.close();
  };
  return fake;
};

/**
 * The person's browser: opens the authorize address and follows AWS's redirect to the callback, as a browser would.
 * Answers with the page the callback showed, or the authorize page when there was no redirect.
 */
export const browse = async (url: string): Promise<string> => {
  const authorize = await fetch(url, { redirect: 'manual' });
  const location = authorize.headers.get('location');
  if (location === null) return authorize.text();
  return (await fetch(location)).text();
};
