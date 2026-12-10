import type { Socket } from 'node:net';
import { Agent, request as httpRequest, type IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import {
  checkTunnelPassword,
  toLocalRequestHeaders,
  TUNNEL_SIGN_IN_PATH,
  tunnelPageHtml,
  type TunnelAnswer
} from './protocol';

/**
 * What both tunnel transports share: the checks before a request reaches the app, and the connection to the app on the
 * developer's machine. The transports differ only in how a request arrives and how its response leaves.
 */

/** Where the app of a `stacktape dev` session listens now. With `host`, only that loopback address is contacted. */
export type LocalTarget = { port: number; host?: '127.0.0.1' | '::1' };

/** A visitor's request as a transport delivers it. */
export type LocalRequest = {
  method: string;
  /** Path and query string. */
  url: string;
  headers: Array<[string, string]>;
  /** The visitor's IP address. */
  ip: string;
  /** The tunnel's public host name. */
  host: string;
};

export type TunnelRequestLog = {
  method: string;
  path: string;
  /** 0 when the local app did not answer. */
  status: number;
  durationMs: number;
  /** Why the request failed, for a request the local app did not answer. */
  error?: string;
};

/** The answer while the session's app does not run: it is starting, restarting or stopped on the developer's machine. */
export const notRunningResponse = (): TunnelAnswer => ({
  status: 503,
  headers: [
    ['content-type', 'text/html; charset=utf-8'],
    ['cache-control', 'no-store'],
    ['retry-after', '5'],
    ['x-stacktape-tunnel', 'not-running']
  ],
  body: Buffer.from(
    tunnelPageHtml({
      title: 'The app is not running',
      text: "This address reaches a developer's machine, where the app is starting, restarting or stopped. Try again in a few seconds."
    })
  )
});

export const plainResponse = (
  status: number,
  text: string,
  extraHeaders: Array<[string, string]> = []
): TunnelAnswer => ({
  status,
  headers: [['content-type', 'text/plain; charset=utf-8'], ['cache-control', 'no-store'], ...extraHeaders],
  body: Buffer.from(`${text}\n`)
});

export const htmlResponse = (status: number, page: { title: string; text: string }): TunnelAnswer => ({
  status,
  headers: [
    ['content-type', 'text/html; charset=utf-8'],
    ['cache-control', 'no-store']
  ],
  body: Buffer.from(tunnelPageHtml(page))
});

/** Why the app did not answer, for the visitor's 502 and the request log. */
export const describeLocalFailure = (error: unknown, port: number) =>
  (error as NodeJS.ErrnoException).code === 'ECONNREFUSED'
    ? `Nothing answers on localhost:${port}. Start your app on port ${port}.`
    : `The app on localhost:${port} failed to answer: ${(error as Error).message}`;

/** The answer when the app did not answer. */
export const localFailureResponse = (reason: string) =>
  plainResponse(502, `The tunnel reached the developer's machine, but: ${reason}`);

/** Raw header pairs from Node's flat list. */
export const toHeaderPairs = (rawHeaders: string[]) => {
  const pairs: Array<[string, string]> = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) pairs.push([rawHeaders[index], rawHeaders[index + 1]]);
  return pairs;
};

/** The app's answer: a response, or for a WebSocket handshake it accepted, the upgraded connection. */
export type LocalAnswer =
  | { upgraded: false; response: IncomingMessage }
  | { upgraded: true; response: IncomingMessage; socket: Socket; head: Buffer };

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1'] as const;
/** The app has this long to start answering. */
const LOCAL_TIMEOUT_MS = 120_000;
/** The largest sign-in form body read before the password check. */
const SIGN_IN_BODY_LIMIT = 64 * 1024;

/**
 * The app on the developer's machine. Only `port` on the loopback address is ever contacted: the request path goes into
 * the request line, never into the connection's address, and redirects are passed to the visitor, not followed.
 */
export const createLocalApp = ({
  port,
  password
}: {
  /**
   * The only local port the transport ever connects to (`stacktape tunnel`), or, for `stacktape dev`, a function asked
   * for each request: the session's app moves to another port, or does not run (`undefined`).
   */
  port: number | (() => LocalTarget | undefined);
  /** HTTP Basic password every request must carry; checked here, before the request reaches the app. */
  password?: string;
}) => {
  const agent = new Agent({ keepAlive: true, maxSockets: 64 });
  const target: () => LocalTarget | undefined = typeof port === 'function' ? port : () => ({ port });
  let preferredAddress: (typeof LOOPBACK_ADDRESSES)[number] = LOOPBACK_ADDRESSES[0];

  /**
   * The checks before the app: the request target and the password. An answer means the app is not asked. `readBody`
   * gives the body for the one request whose body the check reads: the sign-in form.
   */
  const check = async (request: LocalRequest, readBody: () => Promise<Buffer>): Promise<TunnelAnswer | undefined> => {
    if (!request.url.startsWith('/')) return plainResponse(400, 'Bad request target.');
    if (password === undefined) return undefined;
    const signsIn = request.method === 'POST' && request.url.split('?')[0] === TUNNEL_SIGN_IN_PATH;
    const result = checkTunnelPassword({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: signsIn ? await readBody() : Buffer.alloc(0),
      password
    });
    return 'answer' in result ? result.answer : undefined;
  };

  const send = ({
    request,
    body,
    address,
    port: targetPort,
    upgrade,
    signal
  }: {
    request: LocalRequest;
    body: Buffer | Readable;
    address: string;
    port: number;
    upgrade: boolean;
    signal?: AbortSignal;
  }) =>
    new Promise<LocalAnswer>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('the request was cancelled'));
        return;
      }
      const headers = toLocalRequestHeaders({
        headers: request.headers,
        port: targetPort,
        ip: request.ip,
        host: request.host,
        password
      });
      if (upgrade) {
        headers.connection = 'Upgrade';
        headers.upgrade = request.headers.find(([name]) => name.toLowerCase() === 'upgrade')?.[1] ?? 'websocket';
      } else if (Buffer.isBuffer(body)) {
        // A whole body has a known length; without it Node would send a chunked body.
        if (body.length || request.headers.some(([name]) => name.toLowerCase() === 'content-length'))
          headers['content-length'] = `${body.length}`;
      }
      const local = httpRequest({
        host: address,
        port: targetPort,
        method: request.method,
        path: request.url,
        headers,
        // An upgraded connection leaves the pool.
        agent: upgrade ? false : agent,
        timeout: LOCAL_TIMEOUT_MS,
        // Cancelled while the app has not answered: the visitor or the transport's connection went away.
        signal
      });
      local.on('response', (response) => resolve({ upgraded: false, response }));
      local.on('upgrade', (response, socket, head) => resolve({ upgraded: true, response, socket, head }));
      local.on('error', reject);
      local.on('timeout', () => local.destroy(new Error('the local app did not answer within 2 minutes')));
      if (Buffer.isBuffer(body)) {
        local.end(body);
        return;
      }
      // A streamed body starts only once the connection stands: a refused connection must leave it unread, so that the
      // other loopback address can still get all of it.
      const start = () => {
        body.on('error', (error) => local.destroy(error));
        body.pipe(local);
      };
      local.once('socket', (socket) => {
        if ((socket as Socket).connecting) socket.once('connect', start);
        else start();
      });
    });

  /**
   * Sends the request to the app on whichever loopback address it listens on: Vite, for example, may listen on `::1`
   * only. A target with a host is reached there only: another program may listen on the other address of the same port.
   */
  const forward = async ({
    request,
    body,
    target: { port: targetPort, host },
    upgrade = false,
    signal
  }: {
    request: LocalRequest;
    body: Buffer | Readable;
    target: LocalTarget;
    upgrade?: boolean;
    signal?: AbortSignal;
  }): Promise<LocalAnswer> => {
    if (host) return send({ request, body, address: host, port: targetPort, upgrade, signal });
    const order = [preferredAddress, ...LOOPBACK_ADDRESSES.filter((address) => address !== preferredAddress)];
    let lastError: unknown;
    for (const address of order) {
      try {
        const answer = await send({ request, body, address, port: targetPort, upgrade, signal });
        preferredAddress = address;
        return answer;
      } catch (error) {
        lastError = error;
        if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') break;
      }
    }
    throw lastError;
  };

  return { check, forward, target, destroy: () => agent.destroy() };
};

export type LocalApp = ReturnType<typeof createLocalApp>;

/** Reads a stream into one buffer, refusing more than `limit` bytes. */
export const readLimited = async (stream: Readable, limit = SIGN_IN_BODY_LIMIT) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('the request body is too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
};
