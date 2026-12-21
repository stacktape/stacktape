import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { CreateTableCommand, DynamoDBClient, GetItemCommand, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { CreateQueueCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { startMiniStack, type MiniStack } from '@stacktape/ministack/fixture';
import { startTunnelClient, type TunnelClient } from '../../src/domain/tunnel/client';
import type { LocalTarget, TunnelRequestLog } from '../../src/domain/tunnel/local-app';
import { loadIngress, serveFunctionUrl, type IngressModule } from '../../src/domain/tunnel/ingress-harness';
import { createLeaseStore, trackAwsClock } from '../../src/domain/tunnel/lease';
import { MESSAGE_VISIBILITY_SECONDS, RESPONSE_CHUNK_BYTES, responseItemKey } from '../../src/domain/tunnel/protocol';

/** What the test application's `/echo` route answers with: the request as the application received it. */
type EchoedRequest = { method: string; url: string; headers: Record<string, string>; body: string };

/**
 * The tunnel end to end without AWS: the real ingress source behind a local stand-in for its function URL, the real
 * client, and the AWS SDK of both against MiniStack's SQS and DynamoDB. A local HTTP server plays the developer's app.
 */

let ministack: MiniStack;
let ingress: IngressModule;
let cleanupIngress: () => Promise<void>;
let publicUrl: string;
let closeFunctionUrl: () => Promise<void>;
let app: Server;
let appPort: number;
let sqs: SQSClient;
let dynamo: DynamoDBClient;
let now: () => number;
let queueUrl: string;
let tableName: string;
const hits = new Map<string, number>();
const seenAuthorization: Array<string | undefined> = [];
const logs: TunnelRequestLog[] = [];
let endlessStreamClosed = false;

const bigBinary = randomBytes(700 * 1024);
const bigText = Array.from({ length: 30_000 }, (_, index) => `line ${index}: the quick brown fox\n`).join('');

const startApp = async () => {
  app = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
    seenAuthorization.push(request.headers.authorization);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    switch (url.pathname) {
      case '/echo':
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            method: request.method,
            url: request.url,
            headers: request.headers,
            rawHeaders: request.rawHeaders,
            body: body.toString('utf8'),
            bodySha256: createHash('sha256').update(body).digest('hex'),
            bodyLength: body.length
          })
        );
        return;
      case '/binary':
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bigBinary.length });
        response.end(bigBinary);
        return;
      case '/text':
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        response.end(bigText);
        return;
      case '/events':
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        for (let index = 0; index < 3; index++) {
          response.write(`data: event ${index} at ${Date.now()}\n\n`);
          await delay(700);
        }
        response.end();
        return;
      case '/cookies':
        response.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/; HttpOnly']);
        response.setHeader('x-multi', ['one', 'two']);
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('cookies');
        return;
      case '/redirect':
        response.writeHead(302, { location: '/echo' });
        response.end();
        return;
      case '/empty':
        response.writeHead(204);
        response.end();
        return;
      case '/not-modified':
        response.writeHead(304, { etag: '"x"' });
        response.end();
        return;
      case '/endless-events':
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.on('close', () => (endlessStreamClosed = true));
        while (!response.destroyed) {
          response.write(`data: ${Date.now()}\n\n`);
          await delay(200);
        }
        return;
      case '/cut-off-text':
        // Compressible text that the app stops sending halfway, as when it crashes.
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        response.write(bigText.slice(0, 64 * 1024));
        await delay(200);
        request.socket.destroy();
        return;
      case '/slow':
        await delay(Number(url.searchParams.get('ms') ?? 100));
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end(`slow ${url.searchParams.get('id')}`);
        return;
      default:
        response.writeHead(404);
        response.end('not found');
    }
  });
  // Like Vite: listening on the IPv6 loopback only, which a client that tries only 127.0.0.1 would miss.
  await new Promise<void>((resolve) => app.listen(0, '::1', resolve));
  appPort = (app.address() as { port: number }).port;
};

const startClient = async ({
  password,
  takeOver = false,
  label = 'Tester (laptop, ~/app)',
  responseTimeLimitMs
}: { password?: string; takeOver?: boolean; label?: string; responseTimeLimitMs?: number } = {}) => {
  const started = await startTunnelClient({
    sqs,
    dynamo,
    endpoint: { queueUrl, tableName },
    port: appPort,
    password,
    identity: { session: randomUUID(), label },
    takeOver,
    now,
    responseTimeLimitMs,
    onRequest: (log) => logs.push(log),
    onWebSocketRefused: () => websocketRefusals++
  });
  return started;
};

/** How often a client reported a refused WebSocket handshake, from which the command prints its hint once. */
let websocketRefusals = 0;

const mustStart = async (options?: Parameters<typeof startClient>[0]): Promise<TunnelClient> => {
  const started = await startClient(options);
  if (!('client' in started)) throw new Error(`refused: ${JSON.stringify(started.holder)}`);
  return started.client;
};

const call = (path: string, init?: RequestInit) => fetch(`${publicUrl}${path}`, { redirect: 'manual', ...init });

/** A raw request, for headers that `fetch` does not send or merges. */
const rawCall = (path: string, headers: Record<string, string | string[]>, method = 'GET') =>
  new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>(
    (resolve, reject) => {
      const url = new URL(publicUrl);
      const request = httpRequest({ host: url.hostname, port: url.port, path, method, headers }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString() })
        );
      });
      request.on('error', reject);
      request.end();
    }
  );

beforeAll(async () => {
  ministack = await startMiniStack({ label: 'tunnel' });
  const account = ministack.account();
  const clientConfig = ministack.clientConfig(account);
  sqs = new SQSClient(clientConfig);
  dynamo = new DynamoDBClient(clientConfig);
  now = trackAwsClock(dynamo).now;
  tableName = `tunnel-${randomUUID().slice(0, 8)}`;
  // The endpoint's table and queue, as the template creates them.
  await dynamo.send(
    new CreateTableCommand({
      TableName: tableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }]
    })
  );
  await waitUntilTableExists({ client: dynamo, maxWaitTime: 60 }, { TableName: tableName });
  queueUrl = (
    await sqs.send(
      new CreateQueueCommand({
        QueueName: `tunnel-${randomUUID().slice(0, 8)}`,
        Attributes: { MessageRetentionPeriod: '60', VisibilityTimeout: '3', ReceiveMessageWaitTimeSeconds: '20' }
      })
    )
  ).QueueUrl!;
  // The ingress creates its clients from the environment, as in Lambda; the test preload ignores endpoint variables,
  // which the MiniStack environment turns back on. The preload's session token is not MiniStack's.
  ({ ingress, cleanup: cleanupIngress } = await loadIngress({
    ...ministack.childEnvironment(account),
    AWS_SESSION_TOKEN: '',
    TUNNEL_TABLE: tableName,
    TUNNEL_QUEUE_URL: queueUrl
  }));
  ({ url: publicUrl, close: closeFunctionUrl } = await serveFunctionUrl({ ingress }));
  await startApp();
}, 180_000);

afterAll(async () => {
  await closeFunctionUrl?.();
  app?.closeAllConnections();
  app?.close();
  await cleanupIngress?.();
  await ministack?.stop();
});

describe('a tunnel through the real ingress and client', () => {
  test('without a session, a visitor gets the offline page at once', async () => {
    const started = Date.now();
    const response = await call('/echo');
    expect(response.status).toBe(503);
    expect(response.headers.get('x-stacktape-tunnel')).toBe('offline');
    const page = await response.text();
    expect(page).toContain('Nobody is serving this address');
    // The same endpoint serves `stacktape tunnel` and `stacktape dev --public`: the page names neither.
    expect(page).not.toContain('stacktape tunnel');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  describe('with a running session', () => {
    let client: TunnelClient;
    beforeAll(async () => {
      client = await mustStart();
    });
    afterAll(async () => {
      await client?.stop();
    });

    test('GET passes the method, path, query and visitor, with the local host name', async () => {
      const response = await call('/echo?a=1&a=2&b=%20x', { headers: { 'x-custom': 'yes' } });
      expect(response.status).toBe(200);
      const echoed = (await response.json()) as EchoedRequest;
      expect(echoed.method).toBe('GET');
      expect(echoed.url).toBe('/echo?a=1&a=2&b=%20x');
      expect(echoed.headers.host).toBe(`localhost:${appPort}`);
      expect(echoed.headers['x-forwarded-host']).toBe('abcdefghijklmnop.lambda-url.eu-west-1.on.aws');
      expect(echoed.headers['x-forwarded-proto']).toBe('https');
      expect(echoed.headers['x-forwarded-for']).toBe('203.0.113.7');
      expect(echoed.headers['x-custom']).toBe('yes');
      expect(echoed.headers.connection).not.toBe('upgrade');
    });

    test('POST passes a JSON body, and repeated request headers and cookies arrive', async () => {
      const response = await rawCall('/echo', { 'x-repeat': ['1', '2'], cookie: 'one=1; two=2' }, 'POST');
      const echoed = JSON.parse(response.body);
      expect(echoed.headers['x-repeat']).toBe('1,2');
      expect(echoed.headers.cookie).toBe('one=1; two=2');
      const post = await call('/echo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hello: 'world' })
      });
      const posted = (await post.json()) as EchoedRequest;
      expect(posted.method).toBe('POST');
      expect(JSON.parse(posted.body)).toEqual({ hello: 'world' });
      expect(posted.headers['content-type']).toBe('application/json');
    });

    test('a request body larger than one message arrives whole', async () => {
      // Random bytes do not compress, so this takes several queue messages.
      const upload = randomBytes(600 * 1024);
      const response = await call('/echo', { method: 'PUT', body: upload });
      const echoed = (await response.json()) as Record<string, unknown>;
      expect(echoed.bodyLength).toBe(upload.length);
      expect(echoed.bodySha256).toBe(createHash('sha256').update(upload).digest('hex'));
    });

    test('a response larger than one chunk arrives whole, binary and compressed text', async () => {
      expect(bigBinary.length).toBeGreaterThan(2 * RESPONSE_CHUNK_BYTES);
      const binary = Buffer.from(await (await call('/binary')).arrayBuffer());
      expect(createHash('sha256').update(binary).digest('hex')).toBe(
        createHash('sha256').update(bigBinary).digest('hex')
      );
      const text = await rawCall('/text', { 'accept-encoding': 'gzip' });
      expect(text.headers['content-encoding']).toBe('gzip');
      const plain = await new Promise<Buffer>((resolve, reject) => {
        const url = new URL(publicUrl);
        httpRequest(
          { host: url.hostname, port: url.port, path: '/text', headers: { 'accept-encoding': 'gzip' } },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => resolve(gunzipSync(Buffer.concat(chunks))));
          }
        )
          .on('error', reject)
          .end();
      });
      expect(plain.toString()).toBe(bigText);
      const identity = await rawCall('/text', { 'accept-encoding': 'identity' });
      expect(identity.headers['content-encoding']).toBeUndefined();
      expect(identity.body).toBe(bigText);
    });

    test('server-sent events reach the visitor as they are written', async () => {
      const response = await call('/events');
      expect(response.headers.get('content-type')).toBe('text/event-stream');
      const reader = response.body!.getReader();
      const arrivals: number[] = [];
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
        arrivals.push(Date.now());
      }
      expect(text.match(/data: event \d/g)).toEqual(['data: event 0', 'data: event 1', 'data: event 2']);
      // The events are 700 ms apart; a response delivered at its end would arrive in one piece.
      expect(arrivals.length).toBeGreaterThanOrEqual(3);
      expect(arrivals.at(-1)! - arrivals[0]).toBeGreaterThan(1000);
    });

    test('several Set-Cookie headers, repeated headers, redirects, HEAD, 204 and 304 pass through', async () => {
      const cookies = await rawCall('/cookies', {});
      expect(cookies.headers['set-cookie']).toEqual(['a=1; Path=/', 'b=2; Path=/; HttpOnly']);
      expect(cookies.headers['x-multi']).toBe('one, two');
      const redirect = await call('/redirect');
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get('location')).toBe('/echo');
      const head = await call('/echo', { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
      expect((await call('/empty')).status).toBe(204);
      expect((await call('/not-modified')).status).toBe(304);
      expect((await call('/missing')).status).toBe(404);
    });

    test('a WebSocket upgrade gets a clear refusal instead of hanging, and the session hears of it', async () => {
      const refusalsBefore = websocketRefusals;
      const response = await rawCall('/socket', {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64')
      });
      expect(response.status).toBe(501);
      expect(response.body).toContain('WebSockets are not supported');
      expect(response.body).toContain('--websockets');
      expect(websocketRefusals).toBe(refusalsBefore + 1);
    });

    test('100 concurrent requests all get their own answer', async () => {
      const results = await Promise.all(
        Array.from({ length: 100 }, (_, index) =>
          call(`/slow?ms=200&id=${index}`).then(async (response) => ({
            status: response.status,
            text: await response.text()
          }))
        )
      );
      expect(results.filter(({ status }) => status !== 200)).toEqual([]);
      expect(results.map(({ text }) => text)).toEqual(Array.from({ length: 100 }, (_, index) => `slow ${index}`));
    }, 60_000);

    test('a request SQS delivers twice runs once', async () => {
      const id = randomUUID();
      const path = `/echo-duplicate-${id}`;
      const holder = await createLeaseStore({ dynamo, tableName, now }).read();
      const [message] = ingress.encodeRequestMessages({
        id,
        session: holder!.session,
        queuedAt: now(),
        meta: { m: 'GET', u: path, h: [], ip: '203.0.113.9', host: 'example.on.aws' },
        body: Buffer.alloc(0)
      });
      await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: message }));
      await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: message }));
      const deadline = Date.now() + 10_000;
      let head;
      while (!head && Date.now() < deadline) {
        head = (
          await dynamo.send(
            new GetItemCommand({
              TableName: tableName,
              Key: { pk: { S: responseItemKey(id, 0) } },
              ConsistentRead: true
            })
          )
        ).Item;
        await delay(100);
      }
      expect(head?.st?.N).toBe('404');
      await delay(2000);
      expect(hits.get(path)).toBe(1);
    });

    test('a request queued for an earlier session is removed without running', async () => {
      const id = randomUUID();
      const path = `/echo-earlier-session-${id}`;
      const [message] = ingress.encodeRequestMessages({
        id,
        session: randomUUID(),
        queuedAt: now(),
        meta: { m: 'POST', u: path, h: [], ip: '203.0.113.9', host: 'example.on.aws' },
        body: Buffer.alloc(0)
      });
      await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: message }));
      // The session takes it off the queue at once; the next request shows it still serves.
      await delay(2000);
      expect((await call('/echo')).status).toBe(200);
      expect(hits.get(path)).toBeUndefined();
      const head = await dynamo.send(
        new GetItemCommand({ TableName: tableName, Key: { pk: { S: responseItemKey(id, 0) } }, ConsistentRead: true })
      );
      expect(head.Item).toBeUndefined();
    });

    test('a compressed response that the app cuts off ends instead of hanging', async () => {
      logs.length = 0;
      const response = await rawCall('/cut-off-text', { 'accept-encoding': 'gzip' });
      expect(response.status).toBe(200);
      expect(response.headers['content-encoding']).toBe('gzip');
      expect(logs.find((log) => log.path === '/cut-off-text')?.error).toContain('the response was cut off');
    }, 15_000);

    test('a second session is refused and told who holds the tunnel', async () => {
      const second = await startClient({ label: 'Other (desktop, ~/app)' });
      expect('holder' in second && second.holder.label).toBe('Tester (laptop, ~/app)');
    });
  });

  // The tests below start a session soon after another one stopped. Its first request may wait a few seconds for
  // the stopped session's long polls (see the first test), hence the longer timeouts.
  test('stopping the session takes the tunnel offline at once', async () => {
    const client = await mustStart();
    const first = await call('/echo');
    expect(first.status).toBe(200);
    await client.stop();
    const response = await call('/echo');
    expect(response.status).toBe(503);
    // A session started right after. SQS may still hand the next request to a long poll of a stopped session, and the
    // request then waits out the visibility timeout: here at most twice for each of the two sessions stopped just
    // before (this one and the shared one above), each keeping two lasting polls.
    const next = await mustStart();
    const started = Date.now();
    expect((await call('/echo')).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(4 * MESSAGE_VISIBILITY_SECONDS * 1000 + 3000);
    await next.stop();
  }, 30_000);

  test('a session that stopped renewing loses the tunnel; the next one takes it without --take-over', async () => {
    const identity = { session: randomUUID(), label: 'Crashed (laptop, ~/app)' };
    const leases = createLeaseStore({ dynamo, tableName, now });
    expect((await leases.acquire({ identity, takeOver: false })).acquired).toBe(true);
    // The crash: the lease is never renewed, and its time runs out.
    await leases.expire(identity);
    expect((await call('/echo')).status).toBe(503);
    const client = await mustStart();
    try {
      expect((await call('/echo')).status).toBe(200);
    } finally {
      await client.stop();
    }
  }, 30_000);

  test('a request waiting for a session that was taken over gets the offline page at once', async () => {
    const leases = createLeaseStore({ dynamo, tableName, now });
    // A session that runs no client: its request waits for a response head nobody writes.
    const replaced = { session: randomUUID(), label: 'Replaced (laptop, ~/app)' };
    expect((await leases.acquire({ identity: replaced, takeOver: false })).acquired).toBe(true);
    const startedAt = Date.now();
    const waiting = call('/echo');
    await delay(500);
    const next = { session: randomUUID(), label: 'Next (desktop, ~/app)' };
    expect((await leases.acquire({ identity: next, takeOver: true })).acquired).toBe(true);
    try {
      const response = await waiting;
      expect(response.status).toBe(503);
      expect(await response.text()).toContain('went offline');
      expect(Date.now() - startedAt).toBeLessThan(5000);
    } finally {
      await leases.release(next);
    }
  }, 15_000);

  test('a response that runs into the time limit ends, and the local connection closes', async () => {
    const client = await mustStart({ responseTimeLimitMs: 3000 });
    try {
      logs.length = 0;
      endlessStreamClosed = false;
      // The limit counts from when the request was queued, so a first request that waited in the queue ends sooner.
      const response = await call('/endless-events');
      expect(response.status).toBe(200);
      const headersAt = Date.now();
      await response.text();
      expect(Date.now() - headersAt).toBeLessThan(8000);
      await delay(200);
      expect(endlessStreamClosed).toBe(true);
      expect(logs.find((log) => log.path === '/endless-events')?.error).toContain('time limit');
    } finally {
      await client.stop();
    }
  }, 30_000);

  test('--take-over moves the tunnel and ends the first session', async () => {
    const first = await mustStart({ label: 'First (laptop, ~/app)' });
    const second = await mustStart({ takeOver: true, label: 'Second (desktop, ~/app)' });
    // The next request is queued for the second session; if the first one receives it, it hands it back and stops.
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => call('/echo').then((response) => response.status))
    );
    expect(responses).toEqual([200, 200, 200, 200, 200]);
    const end = await Promise.race([first.ended, delay(15_000).then(() => 'still running' as const)]);
    expect(end).toEqual({
      reason: 'taken-over',
      holder: expect.objectContaining({ label: 'Second (desktop, ~/app)' })
    });
    // The first session must not release the second one's lease.
    expect((await call('/echo')).status).toBe(200);
    await second.stop();
    expect((await call('/echo')).status).toBe(503);
  }, 30_000);

  test('--password: requests without it are refused before they reach the app', async () => {
    const client = await mustStart({ password: 's3cret' });
    try {
      seenAuthorization.length = 0;
      const refused = await call('/echo');
      expect(refused.status).toBe(401);
      expect(refused.headers.get('www-authenticate')).toBe('Basic realm="Stacktape tunnel", charset="UTF-8"');
      const wrong = await call('/echo', {
        headers: { authorization: `Basic ${Buffer.from('user:nope').toString('base64')}` }
      });
      expect(wrong.status).toBe(401);
      expect(seenAuthorization).toEqual([]);
      const allowed = await call('/echo', {
        headers: { authorization: `Basic ${Buffer.from('anyone:s3cret').toString('base64')}` }
      });
      expect(allowed.status).toBe(200);
      // The tunnel's own credentials stay out of the app.
      expect(seenAuthorization).toEqual([undefined]);

      // A browser: function URLs rename WWW-Authenticate, so it gets a sign-in form, and then a cookie.
      const page = await call('/echo?from=browser', { headers: { accept: 'text/html' } });
      expect(page.status).toBe(401);
      expect(await page.text()).toContain('name="next" value="/echo?from=browser"');
      const signIn = await call('/__stacktape_tunnel/sign-in', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'password=s3cret&next=%2Fecho%3Ffrom%3Dbrowser'
      });
      expect(signIn.status).toBe(303);
      expect(signIn.headers.get('location')).toBe('/echo?from=browser');
      const cookie = signIn.headers.getSetCookie()[0].split(';')[0];
      const signedIn = await call('/echo?from=browser', { headers: { cookie: `${cookie}; app=1` } });
      expect(signedIn.status).toBe(200);
      // The app sees its own cookie only.
      expect(((await signedIn.json()) as { headers: Record<string, string> }).headers.cookie).toBe('app=1');
    } finally {
      await client.stop();
    }
  }, 30_000);

  test('a request to an app that is not running gets a 502 that says so', async () => {
    const { port } = app.address() as { port: number };
    const client = await startTunnelClient({
      sqs,
      dynamo,
      endpoint: { queueUrl, tableName },
      // A port nobody listens on.
      port: port === 1 ? 2 : 1,
      identity: { session: randomUUID(), label: 'Tester (laptop, ~/app)' },
      takeOver: false,
      now
    });
    if (!('client' in client)) throw new Error('refused');
    try {
      const response = await call('/echo');
      expect(response.status).toBe(502);
      expect(await response.text()).toContain('Nothing answers on localhost:');
    } finally {
      await client.client.stop();
    }
  }, 30_000);

  /** A `stacktape dev` session: where its app listens is asked for each request. */
  const startDevClient = async (target: () => LocalTarget | undefined) => {
    const started = await startTunnelClient({
      sqs,
      dynamo,
      endpoint: { queueUrl, tableName },
      port: target,
      identity: { session: randomUUID(), label: 'Tester (laptop, ~/app)' },
      takeOver: false,
      now
    });
    if (!('client' in started)) throw new Error('refused');
    return started.client;
  };

  test('while the app of a dev session does not run, a visitor gets a page that says so', async () => {
    let target: LocalTarget | undefined;
    const client = await startDevClient(() => target);
    try {
      const before = hits.get('/echo') ?? 0;
      const response = await call('/echo');
      expect(response.status).toBe(503);
      expect(response.headers.get('x-stacktape-tunnel')).toBe('not-running');
      expect(await response.text()).toContain('The app is not running');
      expect(hits.get('/echo') ?? 0).toBe(before);
      target = { port: appPort, host: '::1' };
      expect((await call('/echo')).status).toBe(200);
    } finally {
      await client.stop();
    }
  }, 30_000);

  test('a target with a host is reached on that address only', async () => {
    // The app listens on ::1 only; another program could own 127.0.0.1 on the same port.
    const client = await startDevClient(() => ({ port: appPort, host: '127.0.0.1' }));
    try {
      const before = hits.get('/echo') ?? 0;
      const response = await call('/echo');
      expect(response.status).toBe(502);
      expect(hits.get('/echo') ?? 0).toBe(before);
    } finally {
      await client.stop();
    }
  }, 30_000);
});
