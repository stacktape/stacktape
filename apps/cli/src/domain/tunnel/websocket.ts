import type { Socket } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';

/**
 * A WebSocket client (RFC 6455) for the CLI's connection to the tunnel gateway. Node's built-in `WebSocket` gives no
 * signal when the socket's buffer is full; this one resolves `send()` only once the socket takes more, so a slow
 * visitor slows the app's response instead of filling memory.
 */

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OPCODE = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;

const mask = (payload: Buffer, key: Buffer) => {
  const masked = Buffer.allocUnsafe(payload.length);
  const words = payload.length >>> 2;
  const keyWord = key.readUInt32LE(0);
  for (let index = 0; index < words; index++)
    masked.writeUInt32LE((payload.readUInt32LE(index * 4) ^ keyWord) >>> 0, index * 4);
  for (let index = words * 4; index < payload.length; index++) masked[index] = payload[index] ^ key[index & 3];
  return masked;
};

/** A client frame: always masked, as the protocol requires. */
export const encodeClientFrame = (opcode: number, payload: Buffer) => {
  const key = randomBytes(4);
  const length = payload.length;
  const head =
    length < 126
      ? Buffer.from([0x80 | opcode, 0x80 | length])
      : length < 65_536
        ? Buffer.from([0x80 | opcode, 0x80 | 126, length >> 8, length & 255])
        : (() => {
            const extended = Buffer.alloc(10);
            extended[0] = 0x80 | opcode;
            extended[1] = 0x80 | 127;
            extended.writeBigUInt64BE(BigInt(length), 2);
            return extended;
          })();
  return Buffer.concat([head, key, mask(payload, key)]);
};

export type WebSocketMessage = { binary: boolean; data: Buffer };

export class WebSocketConnection {
  readonly #socket: Socket;
  #buffer: Buffer = Buffer.alloc(0);
  #fragments: Buffer[] = [];
  #fragmentOpcode = 0;
  #closed = false;
  /** When the server sent anything last, for the keep-alive check. */
  lastReceivedAt = Date.now();
  // Messages and the close that arrive before their handler is set, for instance in the same read as the handshake
  // response, wait for it instead of being lost.
  #onMessage?: (message: WebSocketMessage) => void;
  #pending: WebSocketMessage[] = [];
  #onClose?: (reason: string) => void;
  #closeReason?: string;

  set onMessage(handler: (message: WebSocketMessage) => void) {
    this.#onMessage = handler;
    while (this.#pending.length && this.#onMessage === handler) handler(this.#pending.shift()!);
  }

  set onClose(handler: (reason: string) => void) {
    this.#onClose = handler;
    if (this.#closeReason !== undefined) handler(this.#closeReason);
  }

  constructor(socket: Socket, head: Buffer) {
    this.#socket = socket;
    socket.setNoDelay(true);
    socket.on('data', (chunk: Buffer) => this.#receive(chunk));
    socket.on('close', () => this.#finish('the connection closed'));
    socket.on('error', (error: NodeJS.ErrnoException) =>
      this.#finish(error.message || `${error.name || 'Error'}${error.code ? ` (${error.code})` : ''} without a message`)
    );
    if (head.length) this.#receive(head);
  }

  get closed() {
    return this.#closed;
  }

  /** Resolves once the socket takes more data. */
  send(data: Buffer | string) {
    const binary = typeof data !== 'string';
    return this.#write(encodeClientFrame(binary ? OPCODE.binary : OPCODE.text, binary ? data : Buffer.from(data)));
  }

  ping() {
    return this.#write(encodeClientFrame(OPCODE.ping, Buffer.alloc(0)));
  }

  close(code = 1000) {
    if (this.#closed) return;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    this.#socket.end(encodeClientFrame(OPCODE.close, payload));
    // A server that does not answer the close does not keep the process waiting.
    setTimeout(() => this.#socket.destroy(), 2000).unref();
  }

  /** Drops the connection at once, for a server that stopped answering. */
  destroy(reason: string) {
    this.#socket.destroy();
    this.#finish(reason);
  }

  #write(frame: Buffer) {
    if (this.#closed) return Promise.reject(new Error('the connection to the gateway closed'));
    if (this.#socket.write(frame)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        this.#socket.off('close', onClose);
        resolve();
      };
      const onClose = () => {
        this.#socket.off('drain', onDrain);
        reject(new Error('the connection to the gateway closed'));
      };
      this.#socket.once('drain', onDrain);
      this.#socket.once('close', onClose);
    });
  }

  #finish(reason: string) {
    if (this.#closed) return;
    this.#closed = true;
    this.#closeReason = reason;
    this.#onClose?.(reason);
  }

  #receive(chunk: Buffer) {
    this.lastReceivedAt = Date.now();
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
    for (;;) {
      if (this.#buffer.length < 2) return;
      const first = this.#buffer[0];
      const second = this.#buffer[1];
      let length = second & 127;
      let offset = 2;
      if (length === 126) {
        if (this.#buffer.length < 4) return;
        length = this.#buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.#buffer.length < 10) return;
        length = Number(this.#buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (length > MAX_MESSAGE_BYTES) return this.destroy('the gateway sent a message that is too large');
      const masked = (second & 128) !== 0;
      const start = offset + (masked ? 4 : 0);
      if (this.#buffer.length < start + length) return;
      let payload = this.#buffer.subarray(start, start + length);
      if (masked) payload = mask(payload, this.#buffer.subarray(offset, offset + 4));
      this.#buffer = this.#buffer.subarray(start + length);
      this.#frame((first & 128) !== 0, first & 15, payload);
    }
  }

  #frame(fin: boolean, opcode: number, payload: Buffer) {
    if (opcode === OPCODE.ping) {
      void this.#write(encodeClientFrame(OPCODE.pong, payload)).catch(() => {});
      return;
    }
    if (opcode === OPCODE.pong) return;
    if (opcode === OPCODE.close) {
      if (!this.#closed) this.#socket.end(encodeClientFrame(OPCODE.close, payload.subarray(0, 2)));
      this.#finish(payload.length >= 2 ? `the gateway closed the connection (${payload.readUInt16BE(0)})` : 'closed');
      return;
    }
    if (opcode !== OPCODE.continuation) {
      this.#fragmentOpcode = opcode;
      this.#fragments = [];
    }
    this.#fragments.push(Buffer.from(payload));
    if (!fin) return;
    const data = this.#fragments.length === 1 ? this.#fragments[0] : Buffer.concat(this.#fragments);
    this.#fragments = [];
    const message = { binary: this.#fragmentOpcode === OPCODE.binary, data };
    if (this.#onMessage) this.#onMessage(message);
    else this.#pending.push(message);
  }
}

export type WebSocketOpenResult =
  | { opened: true; connection: WebSocketConnection }
  /** The server answered without upgrading: its status, headers and body. */
  | { opened: false; status: number; headers: IncomingHttpHeaders; body: string };

/**
 * Opens a WebSocket. `url` is `https://` (or `http://` for tests); `hostHeader` overrides the `Host` header, for tests
 * that reach the gateway without CloudFront.
 */
export const openWebSocket = ({
  url,
  headers = {},
  hostHeader,
  timeoutMs = 20_000
}: {
  url: string;
  headers?: Record<string, string>;
  hostHeader?: string;
  timeoutMs?: number;
}) =>
  new Promise<WebSocketOpenResult>((resolve, reject) => {
    const key = randomBytes(16).toString('base64');
    const target = new URL(url);
    const request = (target.protocol === 'https:' ? httpsRequest : httpRequest)({
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      agent: false,
      headers: {
        ...headers,
        ...(hostHeader ? { host: hostHeader } : {}),
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': key
      },
      timeout: timeoutMs
    });
    request.on('timeout', () => request.destroy(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`)));
    request.on('error', reject);
    request.on('upgrade', (response, socket, head) => {
      const expected = createHash('sha1').update(`${key}${GUID}`).digest('base64');
      if (response.headers['sec-websocket-accept'] !== expected) {
        socket.destroy();
        reject(new Error('the gateway answered the WebSocket handshake wrongly'));
        return;
      }
      socket.setTimeout(0);
      resolve({ opened: true, connection: new WebSocketConnection(socket as Socket, head) });
    });
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          opened: false,
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8')
        })
      );
      response.on('error', reject);
    });
    request.end();
  });
