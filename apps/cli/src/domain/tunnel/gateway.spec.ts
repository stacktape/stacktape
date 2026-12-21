import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { createConnection, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DEV_BOX_RELAY_SOURCE } from '../dev-network/relay-source';
import {
  GATEWAY_CONNECT_PATH,
  GATEWAY_HEALTH_PATH,
  GATEWAY_STATUS_PATH,
  GATEWAY_TICKET_HEADER,
  type GatewayTicket,
  signGatewayTicket
} from './gateway-protocol';
import { packGatewaySource } from './gateway-install';
import { TUNNEL_GATEWAY_SOURCE, TUNNEL_GATEWAY_VERSION } from './gateway-source';
import { TUNNEL_SIGN_IN_PATH } from './protocol';
import { startRelayTunnelClient, type RelayTunnelClient } from './relay-client';
import { openWebSocket, type WebSocketConnection } from './websocket';

// Real processes and 50 MB bodies: a busy machine (CI, parallel lanes) needs more than the default 5 s.
setDefaultTimeout(60_000);

/**
 * The tunnel gateway the dev box runs, under this machine's Python (3.9 when installed, the box's version), next to the
 * real relay, driven by the CLI's real relay client and visited the way CloudFront visits it: plain HTTP/1.1 with the
 * tunnel's host in `Host`. The app is a local Node server with an HTTP API and a WebSocket echo.
 */

const PYTHON = spawnSync('python3.9', ['--version']).status === 0 ? 'python3.9' : 'python3';
const KEY = 'test-gateway-key';
const HOST = 'd111111abcdef8.cloudfront.net';
const OTHER_HOST = 'd222222abcdef8.cloudfront.net';

const waitFor = async (description: string, ready: () => boolean | Promise<boolean>, timeout = 10_000) => {
  const deadline = Date.now() + timeout;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await delay(25);
  }
};

const freePort = async () => {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
};

let directory: string;
let gatewayPort: number;
let relayPort: number;
let appPort: number;
let app: Server;
let gateway: ChildProcess;
let relay: ChildProcess;
let output = '';
const appRequests: Array<{ method: string; url: string; headers: IncomingMessage['headers'] }> = [];
/** Requests and handshakes whose visitor side went away before the app answered: `id` or path. */
const appCancelled: string[] = [];
const clients: RelayTunnelClient[] = [];

const startGateway = async (env: Record<string, string> = {}) => {
  gateway = spawn(PYTHON, [join(directory, 'gateway.py'), '127.0.0.1', '/unused'], {
    env: {
      PATH: process.env.PATH,
      STACKTAPE_GATEWAY_KEY: KEY,
      STACKTAPE_GATEWAY_PORT: String(gatewayPort),
      STACKTAPE_RELAY_CONTROL_PORT: String(relayPort),
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group: something on a busy machine signals the test's group, and a gateway that dies then
    // fails every later test.
    detached: true
  });
  gateway.stdout!.on('data', (chunk) => (output += String(chunk)));
  gateway.stderr!.on('data', (chunk) => (output += String(chunk)));
  gateway.on('exit', (code, signal) => (output += `gateway exited: ${code} ${signal}\n`));
  await waitFor('the gateway to answer', () =>
    visit({ path: GATEWAY_HEALTH_PATH }).then(
      ({ status }) => status === 200,
      () => false
    )
  );
};

const stopGateway = async () => {
  if (gateway.exitCode !== null || gateway.signalCode !== null) return;
  const exited = new Promise((resolve) => gateway.once('exit', resolve));
  gateway.kill('SIGKILL');
  await exited;
};

/** A WebSocket echo for the app: text and binary messages come back as sent; a close comes back with its code. */
const echoWebSocket = (socket: Socket, head: Buffer) => {
  let buffer = head;
  const frame = (opcode: number, payload: Buffer) => {
    const length = payload.length;
    const header =
      length < 126
        ? Buffer.from([0x80 | opcode, length])
        : length < 65_536
          ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255])
          : Buffer.concat([
              Buffer.from([0x80 | opcode, 127]),
              Buffer.from(BigInt(length).toString(16).padStart(16, '0'), 'hex')
            ]);
    return Buffer.concat([header, payload]);
  };
  const parse = () => {
    for (;;) {
      if (buffer.length < 2) return;
      let length = buffer[1] & 127;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3];
      const opcode = buffer[0] & 15;
      buffer = buffer.subarray(offset + 4 + length);
      if (opcode === 8) {
        socket.end(frame(8, payload.subarray(0, 2)));
        return;
      }
      if (opcode === 1 && payload.toString() === 'whoami') socket.write(frame(1, Buffer.from('app')));
      else socket.write(frame(opcode, payload));
    }
  };
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    parse();
  });
  parse();
};

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'stacktape-gateway-'));
  // Packed, as the box runs it.
  await writeFile(join(directory, 'gateway.py'), packGatewaySource(TUNNEL_GATEWAY_SOURCE));
  await writeFile(join(directory, 'relay.py'), DEV_BOX_RELAY_SOURCE);
  [gatewayPort, relayPort] = [await freePort(), await freePort()];
  relay = spawn(PYTHON, [join(directory, 'relay.py'), '127.0.0.1'], {
    env: {
      PATH: process.env.PATH,
      STACKTAPE_RELAY_CONTROL_PORT: String(relayPort),
      STACKTAPE_RELAY_IDLE_SECONDS: '3600',
      STACKTAPE_RELAY_SHUTDOWN_COMMAND: 'true'
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  });
  relay.stdout!.on('data', (chunk) => (output += String(chunk)));
  app = createServer(async (request, response) => {
    appRequests.push({ method: request.method!, url: request.url!, headers: request.headers });
    const url = new URL(request.url!, 'http://local');
    if (url.pathname === '/echo') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'x-body-sha256': createHash('sha256').update(body).digest('hex'),
        'x-body-length': String(body.length)
      });
      response.end(body);
      return;
    }
    if (url.pathname === '/big') {
      const size = Number(url.searchParams.get('size'));
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(size) });
      const chunk = Buffer.alloc(256 * 1024, 7);
      let sent = 0;
      while (sent < size) {
        const part = chunk.subarray(0, Math.min(chunk.length, size - sent));
        sent += part.length;
        if (!response.write(part)) await new Promise((resolve) => response.once('drain', resolve));
      }
      response.end();
      return;
    }
    if (url.pathname === '/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      for (let index = 0; index < 3; index++) {
        response.write(`data: ${index}\n\n`);
        await delay(300);
      }
      response.end();
      return;
    }
    if (url.pathname === '/slow') {
      response.on('close', () => {
        if (!response.writableFinished) appCancelled.push(url.searchParams.get('id') ?? '');
      });
      await delay(Number(url.searchParams.get('ms') ?? 100));
      if (!response.destroyed) response.end(`slow ${url.searchParams.get('id')}`);
      return;
    }
    if (url.pathname === '/wait-body') {
      // Answers only once the whole body arrived, as many upload handlers do.
      response.on('close', () => {
        if (!response.writableFinished) appCancelled.push('wait-body');
      });
      let size = 0;
      try {
        for await (const chunk of request) size += (chunk as Buffer).length;
      } catch {
        return;
      }
      response.end(`got ${size}`);
      return;
    }
    if (url.pathname === '/cookies') {
      response.writeHead(302, { location: '/echo', 'set-cookie': ['a=1; Path=/', 'b=2; Path=/'] });
      response.end();
      return;
    }
    if (url.pathname === '/empty') {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end(`hello from ${request.headers.host}`);
  });
  app.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    appRequests.push({ method: request.method!, url: request.url!, headers: request.headers });
    if (request.url === '/refuse') {
      socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 4\r\nconnection: close\r\n\r\nnope');
      return;
    }
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const switching = `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`;
    if (request.url === '/slow-socket') {
      // Takes its time to accept the handshake.
      socket.on('close', () => appCancelled.push('slow-socket'));
      setTimeout(() => {
        if (!socket.destroyed) socket.write(switching);
      }, 1500);
      return;
    }
    socket.write(switching);
    if (request.url === '/reset-socket') {
      // Accepts, then fails abnormally on the first message: a TCP reset, not a close.
      socket.once('data', () => (socket as Socket).resetAndDestroy());
      return;
    }
    echoWebSocket(socket as Socket, head);
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  appPort = (app.address() as AddressInfo).port;
  await startGateway();
});

afterAll(async () => {
  if (process.env.STACKTAPE_TEST_DEBUG) console.log(output);
  for (const client of clients) await client.stop().catch(() => {});
  await stopGateway();
  relay.kill('SIGKILL');
  app.closeAllConnections();
  app.close();
  await rm(directory, { recursive: true, force: true });
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.stop().catch(() => {});
  await waitFor('the sessions to end', async () => {
    const { body } = await visit({ path: GATEWAY_STATUS_PATH, ticket: ticket({ purpose: 'status' }) });
    return JSON.parse(body).session === null;
  });
});

const ticket = (claims: Partial<Omit<GatewayTicket, 'v' | 'exp'>> = {}, now = Date.now(), ttlSeconds?: number) =>
  signGatewayTicket({
    key: KEY,
    now,
    ttlSeconds,
    claims: {
      purpose: 'serve',
      host: HOST,
      name: 'shop',
      session: 'session-a',
      label: 'Alice',
      takeOver: false,
      ...claims
    }
  });

/** A request as CloudFront sends it to the gateway. */
const visit = ({
  path,
  method = 'GET',
  host = HOST,
  headers = {},
  body,
  ticket: gatewayTicket
}: {
  path: string;
  method?: string;
  host?: string;
  headers?: Record<string, string | string[]>;
  body?: Buffer | string;
  ticket?: string;
}) =>
  new Promise<{ status: number; headers: IncomingMessage['headers']; body: string; raw: Buffer }>((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port: gatewayPort,
      path,
      method,
      agent: false,
      headers: {
        host,
        'x-forwarded-for': '198.51.100.7',
        ...(gatewayTicket ? { [GATEWAY_TICKET_HEADER]: gatewayTicket } : {}),
        ...headers
      }
    });
    request.on('error', reject);
    request.on('response', async (response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of response) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks);
      resolve({ status: response.statusCode!, headers: response.headers, body: raw.toString('utf8'), raw });
    });
    request.end(body);
  });

const visitWithTicket = (path: string, value: string, host = HOST) =>
  visit({ path, host, headers: { [GATEWAY_TICKET_HEADER]: value } });

const serve = async ({
  session = 'session-a',
  label = 'Alice',
  takeOver = false,
  password,
  onWarning,
  idleTimeoutMs
}: {
  session?: string;
  label?: string;
  takeOver?: boolean;
  password?: string;
  onWarning?: (message: string) => void;
  idleTimeoutMs?: number;
} = {}) => {
  const started = await startRelayTunnelClient({
    url: `https://${HOST}`,
    connectUrl: `http://127.0.0.1:${gatewayPort}`,
    name: 'shop',
    port: appPort,
    password,
    identity: { session, label },
    takeOver,
    signTicket: async (claims) => signGatewayTicket({ key: KEY, claims, now: Date.now() }),
    onWarning,
    keepAliveIntervalMs: 200,
    idleTimeoutMs,
    maxBackoffMs: 500
  });
  if (started.started) clients.push(started.client);
  return started;
};

const serveOrFail = async (options?: Parameters<typeof serve>[0]) => {
  const started = await serve(options);
  if ('holder' in started) throw new Error(`refused: held by ${started.holder.label}`);
  return started.client;
};

/** A visitor's WebSocket to the app through the gateway. */
const visitWebSocket = async (path = '/socket', headers: Record<string, string> = {}) => {
  const opened = await openWebSocket({
    url: `http://127.0.0.1:${gatewayPort}${path}`,
    hostHeader: HOST,
    headers: { 'x-forwarded-for': '198.51.100.7', ...headers }
  });
  return opened;
};

const messages = (socket: WebSocketConnection) => {
  const received: Array<{ binary: boolean; data: Buffer }> = [];
  socket.onMessage = (message) => received.push(message);
  return received;
};

describe('the tunnel gateway', () => {
  test('answers its version, and the offline page while no session serves the address', async () => {
    const health = await visit({ path: GATEWAY_HEALTH_PATH });
    expect(JSON.parse(health.body)).toEqual({ version: TUNNEL_GATEWAY_VERSION });
    const offline = await visit({ path: '/' });
    expect(offline.status).toBe(503);
    expect(offline.body).toContain('This address is offline');
    const socket = await visitWebSocket();
    expect('status' in socket && socket.status).toBe(503);
  });

  test('refuses a session without a valid ticket: none, a wrong key, an expired one, another host, a status ticket', async () => {
    const refused = async (value?: string) => {
      const opened = await openWebSocket({
        url: `http://127.0.0.1:${gatewayPort}${GATEWAY_CONNECT_PATH}`,
        hostHeader: HOST,
        headers: value === undefined ? {} : { [GATEWAY_TICKET_HEADER]: value }
      });
      return 'status' in opened ? opened.status : 101;
    };
    expect(await refused()).toBe(403);
    expect(
      await refused(
        signGatewayTicket({
          key: 'another-key',
          now: Date.now(),
          claims: { purpose: 'serve', host: HOST, name: 'shop', session: 's', label: 'x', takeOver: false }
        })
      )
    ).toBe(403);
    expect(await refused(ticket({}, Date.now() - 120_000))).toBe(403);
    expect(await refused(ticket({}, Date.now(), 3600))).toBe(403);
    expect(await refused(ticket({ host: OTHER_HOST }))).toBe(403);
    expect(await refused(ticket({ purpose: 'status' }))).toBe(403);
    expect(await refused(`${ticket()}x`)).toBe(403);
    // A status read needs a ticket too: it names who serves the address.
    expect((await visitWithTicket(GATEWAY_STATUS_PATH, ticket())).status).toBe(403);
    expect((await visit({ path: GATEWAY_STATUS_PATH })).status).toBe(403);
  });

  test('passes requests and responses unchanged both ways, with the headers the app expects', async () => {
    await serveOrFail();
    const plain = await visit({ path: '/hello?x=1', headers: { cookie: 'c=1', 'x-custom': 'yes' } });
    expect(plain.status).toBe(200);
    expect(plain.body).toBe(`hello from localhost:${appPort}`);
    const seen = appRequests.at(-1)!;
    expect(seen.url).toBe('/hello?x=1');
    expect(seen.headers['x-forwarded-host']).toBe(HOST);
    expect(seen.headers['x-forwarded-proto']).toBe('https');
    expect(seen.headers['x-forwarded-for']).toBe('198.51.100.7');
    expect(seen.headers.cookie).toBe('c=1');
    expect(seen.headers['x-custom']).toBe('yes');

    const upload = randomBytes(5 * 1024 * 1024 + 17);
    const echoed = await visit({ path: '/echo', method: 'POST', body: upload });
    expect(echoed.status).toBe(200);
    expect(echoed.headers['x-body-length']).toBe(String(upload.length));
    expect(echoed.raw.equals(upload)).toBe(true);

    const chunked = await new Promise<string>((resolve, reject) => {
      const request = httpRequest({
        host: '127.0.0.1',
        port: gatewayPort,
        path: '/echo',
        method: 'POST',
        headers: { host: HOST, 'transfer-encoding': 'chunked' }
      });
      request.on('response', async (response) => {
        let text = '';
        for await (const chunk of response) text += String(chunk);
        resolve(text);
      });
      request.on('error', reject);
      request.write('first,');
      setTimeout(() => request.end('second'), 100);
    });
    expect(chunked).toBe('first,second');

    const cookies = await visit({ path: '/cookies' });
    expect(cookies.status).toBe(302);
    expect(cookies.headers.location).toBe('/echo');
    expect(cookies.headers['set-cookie']).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect((await visit({ path: '/empty' })).status).toBe(204);
    const head = await visit({ path: '/hello', method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
  });

  test('streams a response as the app writes it, and 50 MB to a slow reader without holding it all', async () => {
    await serveOrFail();
    const arrivals: number[] = [];
    const endedAt = await new Promise<number>((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: gatewayPort, path: '/events', headers: { host: HOST } });
      request.on('response', (response) => {
        response.on('data', () => arrivals.push(Date.now()));
        response.on('end', () => resolve(Date.now()));
      });
      request.on('error', reject);
      request.end();
    });
    // The first event arrives while the app still writes the others (600 ms); a busy machine may merge later ones.
    expect(endedAt - arrivals[0]).toBeGreaterThan(400);

    // Four 50 MB downloads at once to slow readers, with the gateway's memory sampled throughout: the app must wait,
    // not the gateway's memory grow.
    const size = 50 * 1024 * 1024;
    const rss = async () =>
      Number((await new Response(Bun.spawn(['ps', '-o', 'rss=', '-p', String(gateway.pid)]).stdout).text()).trim());
    const before = await rss();
    let peak = before;
    const sampling = { on: true };
    const sampler = (async () => {
      while (sampling.on) {
        peak = Math.max(peak, await rss());
        await delay(50);
      }
    })();
    const download = () =>
      new Promise<number>((resolve, reject) => {
        const request = httpRequest({
          host: '127.0.0.1',
          port: gatewayPort,
          path: `/big?size=${size}`,
          headers: { host: HOST }
        });
        request.on('response', async (response) => {
          let total = 0;
          let paused = false;
          for await (const chunk of response) {
            total += (chunk as Buffer).length;
            if (!paused && total > 2 * 1024 * 1024) {
              paused = true;
              await delay(1500);
            }
          }
          resolve(total);
        });
        request.on('error', reject);
        request.end();
      });
    const received = await Promise.all(Array.from({ length: 4 }, download));
    sampling.on = false;
    await sampler;
    expect(received).toEqual([size, size, size, size]);
    // Each stream holds about one window and its buffers (under 0.5 MB), not its 50 MB.
    expect(peak - before).toBeLessThan(16 * 1024);
  });

  test('carries a WebSocket to the app: text, binary and the close code', async () => {
    await serveOrFail();
    const opened = await visitWebSocket('/socket');
    if (!('connection' in opened)) throw new Error(`the handshake got ${opened.status}`);
    const socket = opened.connection;
    const received = messages(socket);
    const closed = new Promise<string>((resolve) => (socket.onClose = resolve));
    await socket.send('hello');
    await socket.send('whoami');
    const binary = randomBytes(200_000);
    await socket.send(binary);
    await waitFor('three echoes', () => received.length === 3);
    expect(received[0]).toEqual({ binary: false, data: Buffer.from('hello') });
    expect(received[1].data.toString()).toBe('app');
    expect(received[2].binary).toBe(true);
    expect(received[2].data.equals(binary)).toBe(true);
    socket.close(4001);
    expect(await closed).toContain('4001');
    const handshake = appRequests.filter(({ url }) => url === '/socket').at(-1)!;
    expect(handshake.headers.host).toBe(`localhost:${appPort}`);
    expect(handshake.headers['x-forwarded-host']).toBe(HOST);
    const refused = await visitWebSocket('/refuse');
    expect('status' in refused && refused.status).toBe(403);
  });

  test('serves 100 requests and 20 WebSockets at once', async () => {
    await serveOrFail();
    const requests = Array.from({ length: 100 }, (_, index) => visit({ path: `/slow?ms=200&id=${index}` }));
    const sockets = await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        const opened = await visitWebSocket(`/socket?n=${index}`);
        if (!('connection' in opened)) throw new Error(`the handshake got ${opened.status}`);
        const received = messages(opened.connection);
        await opened.connection.send(`message ${index}`);
        await waitFor(`the echo of ${index}`, () => received.length === 1);
        opened.connection.close();
        return received[0].data.toString();
      })
    );
    const results = await Promise.all(requests);
    expect(results.map(({ body }) => body)).toEqual(Array.from({ length: 100 }, (_, index) => `slow ${index}`));
    expect(sockets).toEqual(Array.from({ length: 20 }, (_, index) => `message ${index}`));
  });

  test('a password protects pages, scripts and WebSocket handshakes', async () => {
    await serveOrFail({ password: 'secret' });
    const page = await visit({ path: '/hello', headers: { accept: 'text/html' } });
    expect(page.status).toBe(401);
    expect(page.body).toContain(TUNNEL_SIGN_IN_PATH);
    expect(page.headers['www-authenticate']).toBeUndefined();
    const script = await visit({ path: '/hello' });
    expect(script.status).toBe(401);
    expect(script.headers['www-authenticate']).toStartWith('Basic');
    const basic = await visit({
      path: '/hello',
      headers: { authorization: `Basic ${Buffer.from('any:secret').toString('base64')}` }
    });
    expect(basic.status).toBe(200);
    expect(appRequests.at(-1)!.headers.authorization).toBeUndefined();
    const signIn = await visit({
      path: TUNNEL_SIGN_IN_PATH,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'password=secret&next=%2Fsocket'
    });
    expect(signIn.status).toBe(303);
    const cookie = String(signIn.headers['set-cookie']).split(';')[0];
    const refused = await visitWebSocket('/socket');
    expect('status' in refused && refused.status).toBe(401);
    const accepted = await visitWebSocket('/socket', { cookie });
    expect('connection' in accepted).toBe(true);
    if ('connection' in accepted) accepted.connection.close();
    expect(appRequests.at(-1)!.headers.cookie).toBeUndefined();
  });

  test('one session per address: a second is refused and named, a take-over ends the first and says who', async () => {
    const first = await serveOrFail({ session: 'session-a', label: 'Alice (alice-laptop, ~/shop)' });
    const refused = await serve({ session: 'session-b', label: 'Bob' });
    expect(refused.started).toBe(false);
    if ('holder' in refused) {
      expect(refused.holder.label).toBe('Alice (alice-laptop, ~/shop)');
      expect(refused.holder.since).toBeGreaterThan(Date.now() - 60_000);
    }
    const status = await visitWithTicket(GATEWAY_STATUS_PATH, ticket({ purpose: 'status' }));
    expect(JSON.parse(status.body).session.label).toBe('Alice (alice-laptop, ~/shop)');
    // The relay sees a presence for the session, so the box keeps running, and `dev network delete` names it.
    const sessions = await relaySessions();
    expect(sessions).toContainEqual(
      expect.objectContaining({ stack: 'stacktape-tunnel-shop', label: 'Alice (alice-laptop, ~/shop)' })
    );
    await serveOrFail({ session: 'session-b', label: 'Bob', takeOver: true });
    const end = await first.ended;
    expect(end).toEqual({ reason: 'taken-over', holder: expect.objectContaining({ label: 'Bob' }) });
    expect((await visit({ path: '/hello' })).status).toBe(200);
  });

  test('a session whose connection drops connects again and serves the same address', async () => {
    const warnings: string[] = [];
    const client = await serveOrFail({ onWarning: (message) => warnings.push(message) });
    client.dropConnection();
    await waitFor('the reconnection', () => client.stats().connected, 10_000);
    expect(warnings.join('\n')).toContain('Reconnecting');
    expect((await visit({ path: '/hello' })).status).toBe(200);
  });

  test('a session survives a restart of the gateway', async () => {
    const client = await serveOrFail();
    await stopGateway();
    await startGateway();
    await waitFor('the reconnection', () => client.stats().connected, 15_000);
    await waitFor('the session to serve again', async () => (await visit({ path: '/hello' })).status === 200, 5000);
  });

  test('a session that stops is gone at once: visitors get the offline page', async () => {
    const client = await serveOrFail();
    await client.stop();
    await waitFor('the offline page', async () => (await visit({ path: '/hello' })).status === 503, 3000);
  });

  // Review of #633: the gateway numbers the streams of each connection from 1. A request of the dropped connection
  // that the app answered later went out on the new connection, to a visitor's stream with the same id.
  test("a request of a dropped connection is cancelled and never answers a later connection's stream", async () => {
    const client = await serveOrFail();
    // Stream 1 of the first connection.
    const first = visit({ path: '/slow?ms=1500&id=old' });
    await waitFor('the app to have the request', () => appRequests.some(({ url }) => url === '/slow?ms=1500&id=old'));
    client.dropConnection();
    expect((await first).status).toBe(502);
    await waitFor('the reconnection', () => client.stats().connected, 10_000);
    // Stream 1 of the new connection, still open when the app would have answered the old request.
    const second = await visit({ path: '/slow?ms=2500&id=new' });
    expect({ status: second.status, body: second.body }).toEqual({ status: 200, body: 'slow new' });
    expect(appCancelled).toContain('old');
    expect(client.stats().streams).toBe(0);
  });

  test('a connection that drops during a WebSocket handshake cancels it, and the session goes on', async () => {
    const client = await serveOrFail();
    const opening = visitWebSocket('/slow-socket');
    await waitFor('the app to have the handshake', () => appRequests.some(({ url }) => url === '/slow-socket'));
    client.dropConnection();
    const opened = await opening;
    expect('status' in opened && opened.status).toBe(502);
    await waitFor('the handshake to the app to be cancelled', () => appCancelled.includes('slow-socket'));
    await waitFor('the reconnection', () => client.stats().connected, 10_000);
    expect((await visit({ path: '/hello' })).status).toBe(200);
  });

  test('a visitor who leaves in the middle of an upload ends the request at the app', async () => {
    const client = await serveOrFail();
    const visitor = createConnection({ host: '127.0.0.1', port: gatewayPort });
    await new Promise((resolve) => visitor.once('connect', resolve));
    visitor.write(`POST /wait-body HTTP/1.1\r\nhost: ${HOST}\r\ncontent-length: 1000000\r\n\r\n`);
    visitor.write(Buffer.alloc(100_000, 1));
    await waitFor('the app to have the request', () => appRequests.some(({ url }) => url === '/wait-body'));
    visitor.destroy();
    await waitFor('the app request to be cancelled', () => appCancelled.includes('wait-body'));
    await waitFor('the stream to end on the CLI', () => client.stats().streams === 0);
  });

  test("an abnormal close of the app's WebSocket closes the visitor's", async () => {
    await serveOrFail();
    const opened = await visitWebSocket('/reset-socket');
    if (!('connection' in opened)) throw new Error(`the handshake got ${opened.status}`);
    const closed = new Promise<string>((resolve) => (opened.connection.onClose = resolve));
    await opened.connection.send('hello');
    expect(await Promise.race([closed.then(() => 'closed'), delay(5000).then(() => 'still open')])).toBe('closed');
  });

  test('answers 503 beyond its limit of connections, and serves again below it', async () => {
    await stopGateway();
    await startGateway({ STACKTAPE_GATEWAY_MAX_STREAMS: '2' });
    try {
      await serveOrFail();
      const held = [visit({ path: '/slow?ms=1500&id=a' }), visit({ path: '/slow?ms=1500&id=b' })];
      await waitFor('the app to have both', () =>
        ['a', 'b'].every((id) => appRequests.some(({ url }) => url === `/slow?ms=1500&id=${id}`))
      );
      const refused = await visit({ path: '/hello' });
      expect(refused.status).toBe(503);
      expect(refused.headers['retry-after']).toBe('5');
      expect((await Promise.all(held)).map(({ status }) => status)).toEqual([200, 200]);
      expect((await visit({ path: '/hello' })).status).toBe(200);
    } finally {
      for (const client of clients.splice(0)) await client.stop().catch(() => {});
      await stopGateway();
      await startGateway();
    }
  });

  // Live canary 3 Dec 2026: a take-over took 24 s. The gateway closed the old session before it confirmed the new one,
  // and an old connection that does not read made that wait for its write timeouts.
  test('a take-over is confirmed at once, also when the old connection does not read', async () => {
    const old = createConnection({ host: '127.0.0.1', port: gatewayPort });
    await new Promise((resolve) => old.once('connect', resolve));
    old.write(
      [
        `GET ${GATEWAY_CONNECT_PATH} HTTP/1.1`,
        `host: ${HOST}`,
        'upgrade: websocket',
        'connection: Upgrade',
        `sec-websocket-key: ${randomBytes(16).toString('base64')}`,
        'sec-websocket-version: 13',
        `${GATEWAY_TICKET_HEADER}: ${ticket({ session: 'stuck', label: 'Stuck' })}`,
        '',
        ''
      ].join('\r\n')
    );
    await new Promise((resolve) => old.once('data', resolve));
    // A visitor uploads to the old session, which grants it plenty but never reads: the gateway's writes back up.
    const upload = httpRequest({
      host: '127.0.0.1',
      port: gatewayPort,
      path: '/echo',
      method: 'POST',
      headers: { host: HOST, 'content-length': String(64 * 1024 * 1024) }
    });
    upload.on('error', () => {});
    const chunk = Buffer.alloc(1024 * 1024, 1);
    for (let index = 0; index < 64; index++) upload.write(chunk);
    old.pause();
    await delay(300);
    const grant = Buffer.alloc(9);
    grant[0] = 6;
    grant.writeUInt32BE(1, 1);
    grant.writeUInt32BE(1024 * 1024 * 1024, 5);
    old.write(Buffer.concat([Buffer.from([0x82, grant.length]), grant]));
    await delay(1000);
    const startedAt = Date.now();
    const taken = await serve({ session: 'session-b', label: 'Bob', takeOver: true });
    expect(taken.started).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(3000);
    upload.destroy();
    old.destroy();
  });
});

const relaySessions = () =>
  new Promise<Array<{ stack: string; label: string }>>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: relayPort });
    let data = '';
    socket.on('connect', () => socket.write(`${JSON.stringify({ Sessions: { stack: '' } })}\0`));
    socket.on('data', (chunk) => (data += String(chunk)));
    socket.on('end', () => resolve(JSON.parse(data.split('\0')[0]).Sessions));
    socket.on('error', reject);
  });
