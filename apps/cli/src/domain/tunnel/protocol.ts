import type { OutgoingHttpHeaders } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The wire contract between a tunnel endpoint's ingress function (`ingress-source.ts`) and the client on the developer's
 * machine (`client.ts`). The ingress interpolates these values, so both sides always agree.
 *
 * Requests travel to the client as SQS messages: a JSON body of at most `MESSAGE_MAX_BYTES`, the request's body split
 * across several indexed messages when it does not fit in one. Responses travel back as DynamoDB items keyed
 * `<request id>.<sequence>`: sequence 0 is the head (status and headers, and the first body bytes), the next ones carry
 * body chunks in order, and the last one is marked `e`. Separate keys spread a large response across partitions; one
 * key per response would cap it at about 1 MB per second.
 */
export const TUNNEL_PROTOCOL_VERSION = 1;
/** The DynamoDB key of the lease: the session that serves the endpoint. */
export const LEASE_KEY = 'lease';
/** A session that stops renewing its lease (a crash, a closed laptop) loses it after this long. */
export const LEASE_DURATION_MS = 45_000;
export const LEASE_RENEW_MS = 10_000;
/** An SQS message body; below SQS's 256 KiB limit with room for the message's own attributes. */
export const MESSAGE_MAX_BYTES = 240 * 1024;
/** The ingress answers 504 when a request has no response head after this long; older requests are not run. */
export const FIRST_BYTE_TIMEOUT_MS = 60_000;
export const REQUEST_MAX_AGE_MS = FIRST_BYTE_TIMEOUT_MS - 5_000;
/** The ingress function's timeout: Lambda stops it, and the visitor's connection with it, after this long. */
export const INGRESS_TIMEOUT_SECONDS = 900;
/** The client ends a response this long after the ingress queued its request, just before the ingress stops. */
export const RESPONSE_TIME_LIMIT_MS = (INGRESS_TIMEOUT_SECONDS - 20) * 1000;
/** Body bytes in one response item. DynamoDB items hold 400 KB; writes cost the same per KB at any size. */
/**
 * How long a received request message stays hidden from other polls. The client deletes each message as it arrives
 * and skips a request it has seen, so this only matters for a long poll the client gave up on (Ctrl+C, a crash): SQS
 * may still hand that poll the next request, which then waits this long before a running session can receive it.
 */
export const MESSAGE_VISIBILITY_SECONDS = 3;
export const RESPONSE_CHUNK_BYTES = 256 * 1024;
/** How long response bytes wait to be batched into one item: short enough that server-sent events stream. */
export const RESPONSE_FLUSH_MS = 20;
/** Response items expire after an hour; DynamoDB deletes expired items without charge. */
export const RESPONSE_TTL_SECONDS = 3600;

export const responseItemKey = (requestId: string, sequence: number) => `${requestId}.${sequence}`;

/** Request metadata, in the first message of a request. */
export type TunnelRequestMeta = {
  /** Method. */
  m: string;
  /** Raw path and query string, as the visitor sent them. */
  u: string;
  /** Headers as received, cookies joined into one `cookie` header. */
  h: Array<[string, string]>;
  /** The visitor's IP address, from the function URL. */
  ip: string;
  /** The endpoint's public host name. */
  host: string;
  /** `gzip` when the ingress compressed the body. */
  z?: 'gzip';
};

export type TunnelRequestMessage = {
  v: number;
  /** Request id. */
  id: string;
  /** The session the lease named when the ingress queued the request. */
  s: string;
  /** When the ingress queued the request, in milliseconds since the epoch (AWS time). */
  t: number;
  /** Part index and count. */
  p: number;
  n: number;
  /** Only in part 0. */
  r?: TunnelRequestMeta;
  /** This part's body bytes, base64. */
  b: string;
};

export type TunnelRequest = {
  id: string;
  session: string;
  queuedAt: number;
  method: string;
  url: string;
  headers: Array<[string, string]>;
  ip: string;
  host: string;
  body: Buffer;
  bodyEncoding?: 'gzip';
};

const isString = (value: unknown): value is string => typeof value === 'string';

/** A message body as the ingress writes it, or `undefined` for anything else. */
export const parseRequestMessage = (body: string | undefined): TunnelRequestMessage | undefined => {
  if (!body) return undefined;
  let message: Partial<TunnelRequestMessage>;
  try {
    message = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (
    message?.v !== TUNNEL_PROTOCOL_VERSION ||
    !isString(message.id) ||
    !isString(message.s) ||
    typeof message.t !== 'number' ||
    typeof message.p !== 'number' ||
    typeof message.n !== 'number' ||
    message.n < 1 ||
    message.p < 0 ||
    message.p >= message.n ||
    !isString(message.b)
  ) {
    return undefined;
  }
  if (message.p === 0) {
    const meta = message.r;
    if (
      !meta ||
      !isString(meta.m) ||
      !isString(meta.u) ||
      !Array.isArray(meta.h) ||
      !meta.h.every((pair) => Array.isArray(pair) && isString(pair[0]) && isString(pair[1])) ||
      !isString(meta.ip) ||
      !isString(meta.host)
    ) {
      return undefined;
    }
  }
  return message as TunnelRequestMessage;
};

/**
 * Puts requests back together from their messages and makes sure each runs once. SQS may deliver a message twice, and
 * the parts of one request may arrive in any order and through different polls. A request id that completed or expired
 * is remembered for `rememberMs`, longer than SQS keeps a message, so a late duplicate is dropped.
 */
export class RequestAssembler {
  readonly #pending = new Map<string, { parts: Map<number, TunnelRequestMessage>; firstSeenAt: number }>();
  readonly #done = new Map<string, number>();
  readonly #rememberMs: number;

  constructor({ rememberMs = 5 * 60_000 }: { rememberMs?: number } = {}) {
    this.#rememberMs = rememberMs;
  }

  /** The complete request once its last part arrives; `undefined` for a duplicate or a part still waiting for others. */
  add(message: TunnelRequestMessage, now = Date.now()): TunnelRequest | undefined {
    this.#prune(now);
    if (this.#done.has(message.id)) return undefined;
    const pending = this.#pending.get(message.id) ?? { parts: new Map(), firstSeenAt: now };
    this.#pending.set(message.id, pending);
    if (pending.parts.has(message.p)) return undefined;
    pending.parts.set(message.p, message);
    if (pending.parts.size < message.n) return undefined;
    this.#pending.delete(message.id);
    this.#done.set(message.id, now);
    const parts = [...pending.parts.values()].sort((left, right) => left.p - right.p);
    const meta = parts[0].r!;
    return {
      id: message.id,
      session: parts[0].s,
      queuedAt: parts[0].t,
      method: meta.m,
      url: meta.u,
      headers: meta.h,
      ip: meta.ip,
      host: meta.host,
      body: Buffer.concat(parts.map((part) => Buffer.from(part.b, 'base64'))),
      ...(meta.z ? { bodyEncoding: meta.z } : {})
    };
  }

  /** Whether the request already ran (or was dropped), so a duplicate need not be looked at. */
  isDone(requestId: string) {
    return this.#done.has(requestId);
  }

  /** Marks a request as handled without running it, for example one that was too old. */
  markDone(requestId: string, now = Date.now()) {
    this.#pending.delete(requestId);
    this.#done.set(requestId, now);
  }

  get pendingCount() {
    return this.#pending.size;
  }

  #prune(now: number) {
    for (const [id, pending] of this.#pending) {
      if (now - pending.firstSeenAt > REQUEST_MAX_AGE_MS) {
        this.#pending.delete(id);
        this.#done.set(id, now);
      }
    }
    for (const [id, at] of this.#done) {
      if (now - at > this.#rememberMs) this.#done.delete(id);
    }
  }
}

/** Headers that describe one connection, not the request or response: a proxy never passes them on. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'http2-settings',
  // The body arrives whole; the local app must not wait for a `100 Continue` that nobody reads.
  'expect'
]);

/** Headers the function URL adds about its own connection to the visitor; they mean nothing to the local app. */
const FUNCTION_URL_HEADERS = new Set([
  'x-amzn-trace-id',
  'x-amzn-tls-version',
  'x-amzn-tls-cipher-suite',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-forwarded-host'
]);

const connectionTokens = (headers: Array<[string, string]>) =>
  new Set(
    headers
      .filter(([name]) => name.toLowerCase() === 'connection')
      .flatMap(([, value]) => value.split(','))
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean)
  );

/**
 * The headers the local app receives. `Host` names the local port, because dev servers such as Vite and Next.js refuse
 * requests for host names they do not know; the public host is in `X-Forwarded-Host`.
 */
export const toLocalRequestHeaders = ({
  headers,
  port,
  ip,
  host,
  password
}: {
  headers: Array<[string, string]>;
  port: number;
  ip: string;
  host: string;
  /** The tunnel's password: its credentials (Basic authorization, the sign-in cookie) are the tunnel's, not the app's. */
  password?: string;
}): OutgoingHttpHeaders => {
  const named = connectionTokens(headers);
  const result: Record<string, string | string[]> = {};
  for (const [rawName, rawValue] of headers) {
    const name = rawName.toLowerCase();
    let value = rawValue;
    if (HOP_BY_HOP.has(name) || named.has(name) || FUNCTION_URL_HEADERS.has(name) || name === 'host') continue;
    if (password !== undefined && name === 'authorization' && hasTunnelPassword([[name, value]], password)) continue;
    if (password !== undefined && name === 'cookie') {
      value = parseCookies(value)
        .filter(([cookie]) => cookie !== TUNNEL_AUTH_COOKIE)
        .map(([cookie, cookieValue]) => `${cookie}=${cookieValue}`)
        .join('; ');
      if (!value) continue;
    }
    const existing = result[name];
    if (existing === undefined) result[name] = value;
    else result[name] = Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return {
    ...result,
    host: `localhost:${port}`,
    'x-forwarded-host': host,
    'x-forwarded-proto': 'https',
    'x-forwarded-port': '443',
    'x-forwarded-for': ip
  };
};

/** Content types worth compressing: text formats, not images, video or archives that are compressed already. */
const isCompressibleType = (contentType: string | undefined) => {
  const type = contentType?.split(';')[0].trim().toLowerCase();
  if (!type) return false;
  if (type === 'text/event-stream') return false;
  return (
    type.startsWith('text/') ||
    /[+/](json|xml|javascript|ecmascript)$/.test(type) ||
    type === 'application/wasm' ||
    type === 'image/svg+xml' ||
    type === 'application/x-ndjson' ||
    type === 'application/manifest+json'
  );
};

const acceptsGzip = (acceptEncoding: string | undefined) =>
  Boolean(
    acceptEncoding
      ?.split(',')
      .map((part) => part.trim().split(';'))
      .some(
        ([coding, ...parameters]) =>
          coding.trim().toLowerCase() === 'gzip' &&
          !parameters.some((parameter) => /^\s*q=0(\.0*)?\s*$/.test(parameter))
      )
  );

/**
 * Whether the client compresses a response before it stores it: DynamoDB bills writes by size. Only when the visitor
 * accepts gzip, because the ingress passes the bytes through; never for server-sent events, which must arrive as
 * written.
 */
export const shouldCompressResponse = ({
  method,
  status,
  requestHeaders,
  responseHeaders
}: {
  method: string;
  status: number;
  requestHeaders: Array<[string, string]>;
  responseHeaders: Array<[string, string]>;
}) => {
  if (method === 'HEAD' || status === 204 || status === 304 || status < 200) return false;
  const response = (name: string) =>
    responseHeaders.find(([headerName]) => headerName.toLowerCase() === name)?.[1] ?? undefined;
  const request = (name: string) =>
    requestHeaders.find(([headerName]) => headerName.toLowerCase() === name)?.[1] ?? undefined;
  if (response('content-encoding')) return false;
  const length = Number(response('content-length'));
  if (Number.isFinite(length) && length < 1024) return false;
  if (/no-transform/i.test(response('cache-control') ?? '')) return false;
  return acceptsGzip(request('accept-encoding')) && isCompressibleType(response('content-type'));
};

/**
 * The response headers the visitor receives, from Node's raw header list: hop-by-hop headers removed, every
 * `Set-Cookie` kept. With compression the length is no longer known and the encoding is set.
 */
export const toPublicResponseHeaders = (rawHeaders: string[], { compressed }: { compressed: boolean }) => {
  const pairs: Array<[string, string]> = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) pairs.push([rawHeaders[index], rawHeaders[index + 1]]);
  const named = connectionTokens(pairs);
  const result = pairs.filter(([rawName]) => {
    const name = rawName.toLowerCase();
    // The function URL streams the body in chunks; a stated length could disagree with what arrives.
    return !HOP_BY_HOP.has(name) && !named.has(name) && name !== 'content-length';
  });
  if (compressed) {
    result.push(['content-encoding', 'gzip']);
    const vary = result.find(([name]) => name.toLowerCase() === 'vary');
    if (!vary) result.push(['vary', 'Accept-Encoding']);
    else if (!/accept-encoding|\*/i.test(vary[1])) vary[1] = `${vary[1]}, Accept-Encoding`;
  }
  return result;
};

/** Whether a request carries the tunnel's password as HTTP Basic credentials; any user name is accepted. */
export const hasTunnelPassword = (headers: Array<[string, string]>, password: string) => {
  const authorization = headers.find(([name]) => name.toLowerCase() === 'authorization')?.[1];
  const match = authorization && /^\s*basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(authorization);
  if (!match) return false;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  if (separator < 0) return false;
  const given = Buffer.from(decoded.slice(separator + 1), 'utf8');
  const expected = Buffer.from(password, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
};

/** The cookie a browser gets from the tunnel's sign-in form; the app never sees it. */
export const TUNNEL_AUTH_COOKIE = '__stacktape_tunnel';
/** Where the sign-in form posts. Requests to it never reach the app. */
export const TUNNEL_SIGN_IN_PATH = '/__stacktape_tunnel/sign-in';

/** The cookie value for a password: it changes with the password, and it does not reveal it. */
export const tunnelAuthToken = (password: string) =>
  createHmac('sha256', password).update('stacktape-tunnel-sign-in-v1').digest('base64url');

const parseCookies = (header: string) =>
  header
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part): [string, string] => {
      const separator = part.indexOf('=');
      return separator < 0 ? [part, ''] : [part.slice(0, separator), part.slice(separator + 1)];
    });

const hasAuthCookie = (headers: Array<[string, string]>, password: string) => {
  const expected = Buffer.from(tunnelAuthToken(password));
  return headers
    .filter(([name]) => name.toLowerCase() === 'cookie')
    .flatMap(([, value]) => parseCookies(value))
    .some(([name, value]) => {
      const given = Buffer.from(value);
      return name === TUNNEL_AUTH_COOKIE && given.length === expected.length && timingSafeEqual(given, expected);
    });
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const PAGE_STYLE =
  'body{font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1rem;color:#222}' +
  'h1{font-size:1.4rem}p{line-height:1.5;color:#555}code{font-size:.95em}';

/** A page the tunnel shows instead of the app. `text` is HTML. */
export const tunnelPageHtml = ({ title, text }: { title: string; text: string }) =>
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  `<title>${title}</title><style>${PAGE_STYLE}</style></head><body><h1>${title}</h1><p>${text}</p></body></html>`;

/** What visitors see while no session serves the address. The ingress function has its own copy of this text. */
export const TUNNEL_OFFLINE_PAGE = {
  title: 'This address is offline',
  text: 'Nobody is serving this address right now. It works again as soon as its owner starts the session that serves it on their machine.'
};

/**
 * What visitors of a `--websockets` tunnel see when CloudFront cannot reach the dev box (it stopped after the last
 * session ended), or when the app took longer than CloudFront waits for an answer: CloudFront answers both with a 504,
 * which the distribution replaces with this page.
 */
export const TUNNEL_UNREACHABLE_PAGE = {
  title: 'This address is offline',
  text: 'Nobody is serving this address right now, or the app behind it did not answer within 60 seconds. It works again as soon as its owner starts the session that serves it on their machine.'
};

/** What a WebSocket handshake gets from a tunnel that cannot carry WebSockets. */
export const TUNNEL_WEBSOCKET_REFUSED_PAGE = {
  title: 'WebSockets are not supported on this address',
  text: 'This address passes HTTP requests only. Its owner can serve the app with <code>stacktape tunnel --websockets</code> to carry WebSockets too; that gives it a new address.'
};

/** A path on this tunnel to return to after signing in; anything else (another site, `//host`) goes to `/`. */
const safeReturnPath = (target: string | null) =>
  target && target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/\\') ? target : '/';

const signInPage = ({ returnTo, wrong }: { returnTo: string; wrong: boolean }) =>
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Password required</title><style>body{font-family:system-ui,sans-serif;max-width:24rem;margin:15vh auto;' +
  'padding:0 1rem;color:#222}h1{font-size:1.3rem}p{color:#555;line-height:1.5}input,button{font:inherit;' +
  'padding:.5rem;width:100%;box-sizing:border-box;margin-top:.5rem}.wrong{color:#b00}</style></head><body>' +
  '<h1>Password required</h1><p>The owner of this tunnel protected it with a password.</p>' +
  (wrong ? '<p class="wrong">That password is not right.</p>' : '') +
  `<form method="post" action="${TUNNEL_SIGN_IN_PATH}"><input type="hidden" name="next" value="${escapeHtml(returnTo)}">` +
  '<input type="password" name="password" autocomplete="current-password" autofocus required aria-label="Password">' +
  '<button type="submit">Continue</button></form></body></html>';

export type TunnelAnswer = { status: number; headers: Array<[string, string]>; body: Buffer };

/**
 * The password check of a tunnel, before a request reaches the app. A request passes with the password as HTTP Basic
 * credentials (any user name), for scripts and webhooks, or with the cookie of the sign-in form. A visitor whose browser
 * asks for HTML gets the sign-in form, which posts to `TUNNEL_SIGN_IN_PATH` and sets the cookie, instead of the
 * browser's own password prompt. Browsers send the cookie with WebSocket handshakes too.
 */
export const checkTunnelPassword = ({
  method,
  url,
  headers,
  body,
  password
}: {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body: Buffer;
  password: string;
}): { allowed: true } | { allowed: false; answer: TunnelAnswer } => {
  const [path] = url.split('?');
  const noStore: Array<[string, string]> = [['cache-control', 'no-store']];
  if (path === TUNNEL_SIGN_IN_PATH && method === 'POST') {
    const form = new URLSearchParams(body.toString('utf8'));
    const given = Buffer.from(form.get('password') ?? '', 'utf8');
    const expected = Buffer.from(password, 'utf8');
    const returnTo = safeReturnPath(form.get('next'));
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return {
        allowed: false,
        answer: {
          status: 303,
          headers: [
            ['location', returnTo],
            [
              'set-cookie',
              `${TUNNEL_AUTH_COOKIE}=${tunnelAuthToken(password)}; Path=/; HttpOnly; Secure; SameSite=Lax`
            ],
            ...noStore
          ],
          body: Buffer.alloc(0)
        }
      };
    }
    return {
      allowed: false,
      answer: {
        status: 401,
        headers: [['content-type', 'text/html; charset=utf-8'], ...noStore],
        body: Buffer.from(signInPage({ returnTo, wrong: true }))
      }
    };
  }
  if (hasTunnelPassword(headers, password) || hasAuthCookie(headers, password)) return { allowed: true };
  const accept = headers.find(([name]) => name.toLowerCase() === 'accept')?.[1] ?? '';
  const wantsPage = method === 'GET' && /text\/html/i.test(accept);
  return {
    allowed: false,
    answer: {
      status: 401,
      headers: [
        ['content-type', wantsPage ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8'],
        // Scripts learn the scheme from it. A browser that got it would show its own password prompt instead of the
        // sign-in page, so a page goes without it. (Function URLs rename it to `x-amzn-Remapped-WWW-Authenticate`.)
        ...(wantsPage
          ? []
          : ([['www-authenticate', 'Basic realm="Stacktape tunnel", charset="UTF-8"']] as Array<[string, string]>)),
        ...noStore
      ],
      body: Buffer.from(
        wantsPage
          ? signInPage({ returnTo: safeReturnPath(url), wrong: false })
          : 'This tunnel needs a password: send it as HTTP Basic credentials, with any user name.\n'
      )
    }
  };
};

/**
 * Whether a request opens a WebSocket. Function URLs drop the `Upgrade` and `Connection` headers before the ingress sees
 * them; `Sec-WebSocket-Key`, which every WebSocket handshake carries, arrives.
 */
export const isWebSocketUpgrade = (headers: Array<[string, string]>) =>
  headers.some(
    ([name, value]) =>
      name.toLowerCase() === 'sec-websocket-key' || (name.toLowerCase() === 'upgrade' && /websocket/i.test(value))
  );

export type TunnelLease = {
  session: string;
  /** Who runs the session: user, host and directory. */
  label: string;
  /** When the session took the endpoint, in milliseconds since the epoch. */
  since: number;
  /** When the lease ends unless renewed (AWS time). */
  expiresAt: number;
};

export const isLeaseLive = (lease: TunnelLease | undefined, now: number): lease is TunnelLease =>
  Boolean(lease && lease.expiresAt > now);

/**
 * The tunnel's name: lowercase letters, digits and hyphens, at most 40 characters, so that its stack and function names
 * stay within AWS limits. A name derived from a directory is made to fit; a name given with `--name` must already fit.
 */
export const TUNNEL_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const sanitizeTunnelName = (raw: string) =>
  raw
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
