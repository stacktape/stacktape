import type { Socket } from 'node:net';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CONNECTION_IDLE_TIMEOUT_MS,
  decodeFrame,
  encodeFrame,
  encodeWindow,
  GATEWAY_CONNECT_PATH,
  GATEWAY_TICKET_HEADER,
  type GatewayEvent,
  type GatewayRequestHead,
  type GatewayTicket,
  KEEPALIVE_INTERVAL_MS,
  MAX_DATA_BYTES,
  MUX,
  STREAM_WINDOW_BYTES
} from './gateway-protocol';
import {
  createLocalApp,
  describeLocalFailure,
  type LocalApp,
  localFailureResponse,
  type LocalRequest,
  type LocalTarget,
  notRunningResponse,
  readLimited,
  toHeaderPairs,
  type TunnelRequestLog
} from './local-app';
import { toPublicResponseHeaders, type TunnelAnswer, type TunnelLease } from './protocol';
import { openWebSocket, type WebSocketConnection, type WebSocketMessage } from './websocket';

/**
 * The client of a `--websockets` tunnel: one WebSocket to the gateway on the dev box, through the tunnel's CloudFront
 * distribution, which carries every visitor connection as a stream (see `gateway-protocol.ts`). A request is passed to
 * the app as it arrives, body included, and the response streams back as the app writes it. A WebSocket handshake the
 * app accepts turns its stream into a raw byte stream both ways.
 *
 * The connection is kept alive with pings. When it drops, the client connects again with backoff under the same
 * session. The gateway numbers the streams of each connection from 1, so a stream belongs to the connection it arrived
 * on: its frames go only there, and when that connection drops, its requests to the app are cancelled. It ends when another session takes the tunnel over, or when it finds the
 * tunnel served by another session on reconnecting.
 */

export type RelaySessionEnd = { reason: 'stopped' } | { reason: 'taken-over'; holder?: TunnelLease };

export type RelayTunnelClientOptions = {
  /** The tunnel's public address, `https://<distribution>.cloudfront.net`. */
  url: string;
  name: string;
  /** For tests that reach the gateway without CloudFront: where to connect, with `url`'s host as the `Host` header. */
  connectUrl?: string;
  port: number | (() => LocalTarget | undefined);
  password?: string;
  identity: { session: string; label: string };
  takeOver: boolean;
  /** Signs a ticket for this tunnel with the gateway key (see `signGatewayTicket`). */
  signTicket: (claims: Omit<GatewayTicket, 'v' | 'exp'>) => Promise<string>;
  onRequest?: (log: TunnelRequestLog) => void;
  onWarning?: (message: string) => void;
  /** Called once the connection is back after it dropped. */
  onReconnected?: () => void;
  /** Called after each failed attempt to connect again, for instance to start a dev box that stopped. */
  onReconnectFailed?: (error: Error) => Promise<void>;
  /** For tests. */
  keepAliveIntervalMs?: number;
  idleTimeoutMs?: number;
  maxBackoffMs?: number;
};

export type RelayTunnelClient = {
  /** Resolves when the session ends: after `stop()`, or when another session took the tunnel over. */
  ended: Promise<RelaySessionEnd>;
  stop: () => Promise<void>;
  /** For tests: streams open, and whether the connection to the gateway stands. */
  stats: () => { streams: number; connected: boolean };
  /** For tests: drops the connection to the gateway as a network failure would. */
  dropConnection: () => void;
};

/** One connection to the gateway and the streams it carries. */
type Link = { socket: WebSocketConnection; streams: Map<number, Stream> };

type Stream = {
  id: number;
  link: Link;
  /** Cancels the request to the app while it has not answered. */
  abort: AbortController;
  /** Body bytes this side may still send. */
  credit: number;
  creditWaiters: Array<() => void>;
  failed: boolean;
  /** The request body as it arrives; for an upgraded stream, the visitor's bytes. */
  onData: (data: Buffer) => void;
  onEnd: () => void;
  onReset: () => void;
};

/** The request body of a stream as a readable stream; bytes are granted back to the gateway as they are read. */
class IncomingBody extends Readable {
  #ungranted = 0;
  #discarding = false;
  readonly #grant: (bytes: number) => void;

  constructor(grant: (bytes: number) => void) {
    super({ highWaterMark: 64 * 1024 });
    this.#grant = grant;
  }

  feed(chunk: Buffer) {
    if (this.#discarding) {
      this.#grant(chunk.length);
      return;
    }
    this.#ungranted += chunk.length;
    this.push(chunk);
  }

  /** The app answered without reading all of it: the rest is dropped as it arrives, and granted. */
  discard() {
    this.#discarding = true;
    if (this.#ungranted) this.#grant(this.#ungranted);
    this.#ungranted = 0;
    this.resume();
  }

  override _read() {
    if (!this.#ungranted) return;
    this.#grant(this.#ungranted);
    this.#ungranted = 0;
  }
}

const HOP_BY_HOP_OF_UPGRADE = new Set(['transfer-encoding', 'keep-alive', 'proxy-connection']);

const parseHolder = (body: string): TunnelLease | undefined => {
  try {
    const holder = (JSON.parse(body) as { holder?: { label?: unknown; since?: unknown } }).holder;
    if (holder && typeof holder.label === 'string') {
      return {
        session: '',
        label: holder.label,
        since: typeof holder.since === 'number' ? holder.since : Date.now(),
        expiresAt: Number.POSITIVE_INFINITY
      };
    }
  } catch {
    // A body that is not JSON names no holder.
  }
  return undefined;
};

const gatewayUnavailableError = (status: number, body: string) =>
  new Error(
    status === 403
      ? `the gateway refused the ticket of this session${body ? `: ${body.slice(0, 200)}` : ''}`
      : `the gateway answered ${status}${body ? `: ${body.slice(0, 200)}` : ''}`
  );

export const startRelayTunnelClient = async (
  options: RelayTunnelClientOptions
): Promise<{ started: true; client: RelayTunnelClient } | { started: false; holder: TunnelLease }> => {
  const { identity, name } = options;
  const host = new URL(options.url).host;
  const warn = options.onWarning ?? (() => {});
  const keepAliveMs = options.keepAliveIntervalMs ?? KEEPALIVE_INTERVAL_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? CONNECTION_IDLE_TIMEOUT_MS;
  const maxBackoffMs = options.maxBackoffMs ?? 15_000;
  const local: LocalApp = createLocalApp({ port: options.port, password: options.password });
  let connection: Link | undefined;
  let stopping = false;
  let resolveEnded!: (end: RelaySessionEnd) => void;
  const ended = new Promise<RelaySessionEnd>((resolve) => (resolveEnded = resolve));

  /** One connection attempt: a connection that said `ready`, the holder of the tunnel, or an error. */
  const connect = async (
    takeOver: boolean
  ): Promise<{ holder: TunnelLease } | { socket: WebSocketConnection; early: WebSocketMessage[] }> => {
    const ticket = await options.signTicket({
      purpose: 'serve',
      host,
      name,
      session: identity.session,
      label: identity.label,
      takeOver
    });
    const opened = await openWebSocket({
      url: `${options.connectUrl ?? options.url}${GATEWAY_CONNECT_PATH}`,
      hostHeader: options.connectUrl ? host : undefined,
      headers: { [GATEWAY_TICKET_HEADER]: ticket }
    });
    if (!('connection' in opened)) {
      if (opened.status === 409) {
        const holder = parseHolder(opened.body);
        if (holder) return { holder } as const;
      }
      throw gatewayUnavailableError(opened.status, opened.body);
    }
    const socket = opened.connection;
    // What arrives after `ready` and before the session handles the connection: visitors may already be waiting.
    const early: WebSocketMessage[] = [];
    let confirmed = false;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy('no answer');
        reject(new Error('the gateway did not confirm the session within 10 s'));
      }, 10_000);
      socket.onMessage = (message) => {
        if (confirmed) {
          early.push(message);
          return;
        }
        if (message.binary) return;
        const event = JSON.parse(message.data.toString('utf8')) as GatewayEvent;
        if (event.type === 'ready') {
          confirmed = true;
          clearTimeout(timer);
          resolve();
        }
      };
      socket.onClose = (reason) => {
        clearTimeout(timer);
        reject(
          new Error(
            `the gateway connection closed before the gateway confirmed the session: ${reason || 'no reason given'}`
          )
        );
      };
    });
    return { socket, early } as const;
  };

  /** Ends every stream of a connection that closed or is being left. */
  const resetStreams = (link: Link) => {
    for (const stream of link.streams.values()) stream.onReset();
    link.streams.clear();
  };

  const finish = (end: RelaySessionEnd) => {
    if (stopping) return;
    stopping = true;
    clearInterval(keepAlive);
    if (connection) {
      resetStreams(connection);
      connection.socket.close();
    }
    resolveEnded(end);
  };

  /** A frame on the connection the stream arrived on, never on a later one, where its id may be another stream's. */
  const send = (link: Link, frame: Buffer) => {
    if (link.socket.closed || connection !== link)
      return Promise.reject(new Error('the connection to the gateway closed'));
    return link.socket.send(frame);
  };

  const sendData = async (stream: Stream, data: Buffer) => {
    let offset = 0;
    while (offset < data.length) {
      while (stream.credit <= 0) {
        if (stream.failed) throw new Error('the visitor went away');
        await new Promise<void>((resolve) => stream.creditWaiters.push(resolve));
      }
      if (stream.failed) throw new Error('the visitor went away');
      const size = Math.min(stream.credit, MAX_DATA_BYTES, data.length - offset);
      stream.credit -= size;
      await send(stream.link, encodeFrame(MUX.data, stream.id, data.subarray(offset, offset + size)));
      offset += size;
    }
  };

  const sendHead = (stream: Stream, status: number, headers: Array<[string, string]>) => {
    if (stream.failed) return Promise.reject(new Error('the visitor went away'));
    return send(stream.link, encodeFrame(MUX.head, stream.id, Buffer.from(JSON.stringify({ s: status, h: headers }))));
  };

  const sendEnd = (stream: Stream) => send(stream.link, encodeFrame(MUX.end, stream.id));

  /** Tells the gateway the stream failed on this side, unless the gateway ended it first. */
  const sendReset = async (stream: Stream) => {
    if (stream.failed) return;
    stream.failed = true;
    releaseCredit(stream);
    await send(stream.link, encodeFrame(MUX.reset, stream.id)).catch(() => {});
  };

  const sendAnswer = async (stream: Stream, { status, headers, body }: TunnelAnswer, method: string) => {
    await sendHead(stream, status, headers);
    if (method !== 'HEAD' && body.length) await sendData(stream, body);
    await sendEnd(stream);
  };

  const releaseCredit = (stream: Stream) => {
    for (const waiter of stream.creditWaiters.splice(0)) waiter();
  };

  const handleStream = async (link: Link, id: number, head: GatewayRequestHead) => {
    const startedAt = Date.now();
    const request: LocalRequest = { method: head.m, url: head.u, headers: head.h, ip: head.ip, host: head.host };
    const grant = (bytes: number) => void send(link, encodeWindow(id, bytes)).catch(() => {});
    const body = new IncomingBody(grant);
    // A reset destroys the body with an error at any time, also before anything reads it, or never will (an upgrade).
    body.on('error', () => {});
    const stream: Stream = {
      id,
      link,
      abort: new AbortController(),
      credit: STREAM_WINDOW_BYTES,
      creditWaiters: [],
      failed: false,
      onData: (data) => body.feed(data),
      onEnd: () => body.push(null),
      onReset: () => {
        stream.failed = true;
        releaseCredit(stream);
        stream.abort.abort();
        body.destroy(new Error('the visitor went away'));
      }
    };
    link.streams.set(id, stream);
    const path = request.url.split('?')[0];
    const log = (status: number, error?: string) =>
      options.onRequest?.({
        method: request.method,
        path,
        status,
        durationMs: Date.now() - startedAt,
        ...(error ? { error } : {})
      });
    const answer = async (response: TunnelAnswer, error?: string) => {
      body.discard();
      await sendAnswer(stream, response, request.method);
      log(response.status, error);
    };
    try {
      const refusal = await local.check(request, () => readLimited(body));
      if (refusal) return await answer(refusal);
      const target = local.target();
      if (!target) return await answer(notRunningResponse(), 'the app does not run');
      let result: Awaited<ReturnType<LocalApp['forward']>>;
      try {
        result = await local.forward({
          request,
          body: head.up ? Buffer.alloc(0) : body,
          target,
          upgrade: Boolean(head.up),
          signal: stream.abort.signal
        });
      } catch (error) {
        if (stream.failed) return;
        const reason = describeLocalFailure(error, target.port);
        return await answer(localFailureResponse(reason), reason);
      }
      if (stream.failed) {
        // The connection dropped or the visitor left while the app answered.
        if (result.upgraded) result.socket.destroy();
        else result.response.destroy();
        return;
      }
      if (result.upgraded) {
        await pipeUpgraded(stream, result.socket, result.head, toHeaderPairs(result.response.rawHeaders));
        log(101);
        return;
      }
      const { response } = result;
      const status = response.statusCode ?? 502;
      stream.onReset = () => {
        stream.failed = true;
        releaseCredit(stream);
        stream.abort.abort();
        body.destroy(new Error('the visitor went away'));
        response.destroy();
      };
      await sendHead(stream, status, toPublicResponseHeaders(response.rawHeaders, { compressed: false }));
      try {
        for await (const chunk of response) await sendData(stream, chunk as Buffer);
        await sendEnd(stream);
        log(status);
      } catch (error) {
        response.destroy();
        await sendReset(stream);
        log(status, `the response was cut off: ${(error as Error).message}`);
      }
      body.discard();
    } catch (error) {
      if (!stream.failed) {
        warn(`A request failed in the tunnel: ${(error as Error).message}`);
        await sendReset(stream);
      }
    } finally {
      // Only this stream: a later stream of the same id is another connection's.
      if (link.streams.get(id) === stream) link.streams.delete(id);
    }
  };

  /** A WebSocket (or other upgrade) the app accepted: its bytes travel both ways until either side closes. */
  const pipeUpgraded = async (stream: Stream, socket: Socket, head: Buffer, headers: Array<[string, string]>) => {
    let closed = false;
    const done = new Promise<void>((resolve) => {
      const close = () => {
        if (closed) return;
        closed = true;
        resolve();
      };
      stream.onData = (data) =>
        socket.write(data, () => void send(stream.link, encodeWindow(stream.id, data.length)).catch(() => {}));
      stream.onEnd = () => socket.end();
      stream.onReset = () => {
        stream.failed = true;
        releaseCredit(stream);
        socket.destroy();
        close();
      };
      socket.on('close', close);
      // An abnormal close of the app's side reaches the visitor as a reset, so the gateway closes the connection.
      socket.on('error', () => {
        void sendReset(stream);
        socket.destroy();
      });
    });
    await sendHead(
      stream,
      101,
      headers.filter(([headerName]) => !HOP_BY_HOP_OF_UPGRADE.has(headerName.toLowerCase()))
    );
    if (head.length) await sendData(stream, head);
    const upstream = (async () => {
      try {
        for await (const chunk of socket) await sendData(stream, chunk as Buffer);
        if (!stream.failed) await sendEnd(stream);
      } catch {
        await sendReset(stream);
        socket.destroy();
      }
    })();
    await done;
    await upstream;
  };

  const onMessage = (link: Link, { binary, data }: { binary: boolean; data: Buffer }) => {
    if (!binary) {
      let event: GatewayEvent | undefined;
      try {
        event = JSON.parse(data.toString('utf8'));
      } catch {
        // A message that is not JSON is not an event.
      }
      if (event?.type === 'taken-over') {
        finish({
          reason: 'taken-over',
          holder: { session: '', label: event.label, since: Date.now(), expiresAt: Number.POSITIVE_INFINITY }
        });
      }
      return;
    }
    const frame = decodeFrame(data);
    if (!frame) return;
    if (frame.type === MUX.open) {
      let head: GatewayRequestHead;
      try {
        head = JSON.parse(frame.payload.toString('utf8'));
      } catch {
        return;
      }
      void handleStream(link, frame.stream, head);
      return;
    }
    const stream = link.streams.get(frame.stream);
    if (!stream) {
      // Body bytes of a stream that already ended: granted, so the gateway can finish reading the request.
      if (frame.type === MUX.data) void send(link, encodeWindow(frame.stream, frame.payload.length)).catch(() => {});
      return;
    }
    if (frame.type === MUX.data) stream.onData(Buffer.from(frame.payload));
    else if (frame.type === MUX.end) stream.onEnd();
    else if (frame.type === MUX.reset) {
      link.streams.delete(stream.id);
      stream.onReset();
    } else if (frame.type === MUX.window && frame.payload.length === 4) {
      stream.credit += frame.payload.readUInt32BE(0);
      releaseCredit(stream);
    }
  };

  const attach = (socket: WebSocketConnection, early: WebSocketMessage[]) => {
    const link: Link = { socket, streams: new Map() };
    connection = link;
    for (const message of early) onMessage(link, message);
    socket.onMessage = (message) => onMessage(link, message);
    socket.onClose = (reason) => {
      // Its streams end with it: requests the app still works on are cancelled, and nothing of them reaches a later
      // connection.
      resetStreams(link);
      if (connection !== link) return;
      connection = undefined;
      if (!stopping) void reconnect(reason);
    };
  };

  const reconnect = async (reason: string) => {
    warn(`Lost the connection to the tunnel gateway (${reason}). Reconnecting; visitors get errors until it is back.`);
    let backoffMs = 1000;
    for (;;) {
      await delay(backoffMs);
      if (stopping) return;
      try {
        const result = await connect(false);
        if (stopping) {
          if ('socket' in result) result.socket.close();
          return;
        }
        if ('holder' in result) {
          // Another session serves the tunnel now: it started while this one was away.
          finish({ reason: 'taken-over', holder: result.holder });
          return;
        }
        attach(result.socket, result.early);
        options.onReconnected?.();
        return;
      } catch (error) {
        backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
        if (backoffMs >= maxBackoffMs) warn(`Still cannot reach the tunnel gateway (${(error as Error).message}).`);
        await options.onReconnectFailed?.(error as Error).catch(() => {});
      }
    }
  };

  const keepAlive = setInterval(() => {
    const current = connection?.socket;
    if (!current || current.closed) return;
    if (Date.now() - current.lastReceivedAt > idleTimeoutMs) {
      current.destroy(`no answer from the gateway for ${Math.round(idleTimeoutMs / 1000)} s`);
      return;
    }
    void current.ping().catch(() => {});
  }, keepAliveMs);

  let first: Awaited<ReturnType<typeof connect>>;
  try {
    first = await connect(options.takeOver);
  } catch (error) {
    clearInterval(keepAlive);
    local.destroy();
    throw error;
  }
  if ('holder' in first) {
    clearInterval(keepAlive);
    local.destroy();
    return { started: false, holder: first.holder };
  }
  attach(first.socket, first.early);

  return {
    started: true,
    client: {
      ended: ended.then((end) => {
        local.destroy();
        return end;
      }),
      stop: async () => {
        finish({ reason: 'stopped' });
        await ended;
      },
      stats: () => ({
        streams: connection?.streams.size ?? 0,
        connected: Boolean(connection && !connection.socket.closed)
      }),
      dropConnection: () => connection?.socket.destroy('dropped for a test')
    }
  };
};
