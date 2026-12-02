import { PutItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  ChangeMessageVisibilityBatchCommand,
  DeleteMessageBatchCommand,
  ReceiveMessageCommand,
  type Message,
  type SQSClient
} from '@aws-sdk/client-sqs';
import { Agent, request as httpRequest, type IncomingMessage } from 'node:http';
import { pipeline } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createGzip, gunzipSync, constants as zlibConstants } from 'node:zlib';
import { createLeaseStore, type LeaseIdentity } from './lease';
import {
  checkTunnelPassword,
  isLeaseLive,
  isWebSocketUpgrade,
  LEASE_RENEW_MS,
  MESSAGE_VISIBILITY_SECONDS,
  parseRequestMessage,
  REQUEST_MAX_AGE_MS,
  RequestAssembler,
  RESPONSE_CHUNK_BYTES,
  RESPONSE_FLUSH_MS,
  RESPONSE_TIME_LIMIT_MS,
  RESPONSE_TTL_SECONDS,
  responseItemKey,
  shouldCompressResponse,
  toLocalRequestHeaders,
  toPublicResponseHeaders,
  type TunnelAnswer,
  type TunnelLease,
  type TunnelRequest
} from './protocol';

/** What the client needs of a deployed endpoint: its stack outputs. */
export type TunnelEndpoint = { url: string; queueUrl: string; tableName: string };

export type TunnelRequestLog = {
  method: string;
  path: string;
  /** 0 when the local app did not answer. */
  status: number;
  durationMs: number;
  /** Why the request failed, for a request the local app did not answer. */
  error?: string;
};

/** Where the app of a `stacktape dev` session listens now. With `host`, only that loopback address is contacted. */
export type LocalTarget = { port: number; host?: '127.0.0.1' | '::1' };

export type TunnelSessionEnd =
  | { reason: 'stopped' }
  /** Another session took the endpoint over (`--take-over`). */
  | { reason: 'taken-over'; holder?: TunnelLease };

export type TunnelClientOptions = {
  sqs: SQSClient;
  dynamo: DynamoDBClient;
  endpoint: Pick<TunnelEndpoint, 'queueUrl' | 'tableName'>;
  /**
   * The only local port the client ever connects to, on this machine's loopback address (`stacktape tunnel`), or, for
   * `stacktape dev`, a function asked for each request: the session's app moves to another port, or does not run
   * (`undefined`), without a new lease. A request while it does not run gets a page that says so.
   */
  port: number | (() => LocalTarget | undefined);
  /** HTTP Basic password every request must carry; checked here, before the request reaches the app. */
  password?: string;
  identity: LeaseIdentity;
  takeOver: boolean;
  /** AWS time in milliseconds (see `trackAwsClock`). */
  now: () => number;
  onRequest?: (log: TunnelRequestLog) => void;
  onWarning?: (message: string) => void;
  /** Long polls kept open while idle, and at most under load. */
  minPollers?: number;
  maxPollers?: number;
  /** For tests: how often the lease is renewed, and how long after it was queued a response is cut off. */
  leaseRenewMs?: number;
  responseTimeLimitMs?: number;
};

export type TunnelClient = {
  lease: TunnelLease;
  /** Resolves when the session ends: after `stop()`, or when another session took the endpoint over. */
  ended: Promise<TunnelSessionEnd>;
  /** Stops taking requests, waits briefly for running ones, and releases the lease so visitors see the offline page. */
  stop: () => Promise<void>;
  /** For tests: requests in flight and long polls open. */
  stats: () => { inFlight: number; pollers: number };
};

const MIN_POLLERS = 2;
const MAX_POLLERS = 10;
/**
 * SQS may still hand a request to a long poll whose session stopped, and the request then waits for the visibility
 * timeout. The two lasting polls wait up to 20 s for requests; the extra ones under load ask only briefly, so few
 * such polls outlive a session.
 */
const LASTING_POLL_SECONDS = 20;
const EXTRA_POLL_SECONDS = 2;
/** Response item writes in flight per request; the local response is paused beyond it. */
const MAX_WRITES_IN_FLIGHT = 4;
/** How long `stop()` lets running requests finish. */
const STOP_GRACE_MS = 5_000;

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1'] as const;

/** The answer while the session's app does not run: it is starting, restarting or stopped on the developer's machine. */
const notRunningResponse = () => ({
  status: 503,
  headers: [
    ['content-type', 'text/html; charset=utf-8'],
    ['cache-control', 'no-store'],
    ['retry-after', '5'],
    ['x-stacktape-tunnel', 'not-running']
  ] as Array<[string, string]>,
  body: Buffer.from(
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>The app is not running</title><style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;' +
      'padding:0 1rem;color:#222}h1{font-size:1.4rem}p{line-height:1.5;color:#555}</style></head><body>' +
      "<h1>The app is not running</h1><p>This address reaches a developer's machine, where the app is starting, " +
      'restarting or stopped. Try again in a few seconds.</p></body></html>'
  )
});

const plainResponse = (status: number, text: string, extraHeaders: Array<[string, string]> = []) => ({
  status,
  headers: [['content-type', 'text/plain; charset=utf-8'], ['cache-control', 'no-store'], ...extraHeaders] as Array<
    [string, string]
  >,
  body: Buffer.from(`${text}\n`)
});

/**
 * Writes one response as DynamoDB items for the ingress to stream: the head (status, headers, the first bytes), then
 * body chunks. Bytes are batched for `RESPONSE_FLUSH_MS` or up to `RESPONSE_CHUNK_BYTES`, so a quick response is one
 * item and a slow one (server-sent events) reaches the visitor as it is written. Items are written in parallel; the
 * ingress reads them in sequence order.
 */
class ResponseWriter {
  readonly #dynamo: DynamoDBClient;
  readonly #tableName: string;
  readonly #requestId: string;
  readonly #now: () => number;
  #sequence = 0;
  #head?: { status: number; headers: Array<[string, string]> };
  #buffer: Buffer[] = [];
  #buffered = 0;
  #timer?: NodeJS.Timeout;
  #inFlight = new Set<Promise<void>>();
  #failed?: Error;
  #ended = false;

  constructor({
    dynamo,
    tableName,
    requestId,
    now
  }: {
    dynamo: DynamoDBClient;
    tableName: string;
    requestId: string;
    now: () => number;
  }) {
    this.#dynamo = dynamo;
    this.#tableName = tableName;
    this.#requestId = requestId;
    this.#now = now;
  }

  get started() {
    return this.#head !== undefined;
  }

  get failed() {
    return this.#failed;
  }

  get writesInFlight() {
    return this.#inFlight.size;
  }

  start(status: number, headers: Array<[string, string]>) {
    this.#head = { status, headers };
    this.#schedule();
  }

  write(chunk: Buffer) {
    if (!chunk.length) return;
    this.#buffer.push(chunk);
    this.#buffered += chunk.length;
    while (this.#buffered >= RESPONSE_CHUNK_BYTES) this.#flush(false, RESPONSE_CHUNK_BYTES);
    this.#schedule();
  }

  /** Resolves once fewer than `MAX_WRITES_IN_FLIGHT` writes run. */
  async whenWritable() {
    while (this.#inFlight.size >= MAX_WRITES_IN_FLIGHT) await Promise.race(this.#inFlight);
  }

  async end() {
    if (this.#ended) return;
    this.#ended = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#flush(true);
    while (this.#inFlight.size) await Promise.all(this.#inFlight);
    if (this.#failed) throw this.#failed;
  }

  /** A whole response at once, as one item when it fits. */
  async respond({ status, headers, body }: { status: number; headers: Array<[string, string]>; body: Buffer }) {
    this.start(status, headers);
    this.write(body);
    await this.end();
  }

  #schedule() {
    if (this.#timer || this.#ended) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#buffered || this.#sequence === 0) this.#flush(false);
    }, RESPONSE_FLUSH_MS);
  }

  #flush(end: boolean, maxBytes = Number.POSITIVE_INFINITY) {
    const all = this.#buffer.length === 1 ? this.#buffer[0] : Buffer.concat(this.#buffer);
    const body = all.subarray(0, Math.min(all.length, maxBytes));
    const rest = all.subarray(body.length);
    this.#buffer = rest.length ? [rest] : [];
    this.#buffered = rest.length;
    // An end with nothing left after a written chunk still needs an item that says so.
    const sequence = this.#sequence++;
    const item: Record<string, any> = {
      pk: { S: responseItemKey(this.#requestId, sequence) },
      ttl: { N: `${Math.floor(this.#now() / 1000) + RESPONSE_TTL_SECONDS}` }
    };
    if (sequence === 0) {
      const head = this.#head ?? { status: 502, headers: [] };
      item.st = { N: `${head.status}` };
      item.h = { S: JSON.stringify(head.headers) };
    }
    if (body.length) item.b = { B: body };
    if (end && !rest.length) item.e = { BOOL: true };
    const write = this.#dynamo
      .send(new PutItemCommand({ TableName: this.#tableName, Item: item }))
      .then(
        () => undefined,
        (error: Error) => {
          this.#failed ??= error;
        }
      )
      .finally(() => this.#inFlight.delete(write));
    this.#inFlight.add(write);
    if (end && rest.length) this.#flush(true, maxBytes);
  }
}

/**
 * The client of one tunnel endpoint: it holds the endpoint's lease, takes requests from the queue, passes each to
 * `localhost:<port>` and writes the response for the ingress. A module of its own, so `stacktape dev` can run it too.
 *
 * - Two long polls stay open while idle (about 6 SQS requests a minute); under load brief extra polls open, up to ten.
 * - Each request runs once: messages are deleted as soon as they arrive, and a request id already handled is skipped
 *   when SQS delivers it again.
 * - A request queued for another session is never run. When that session holds the lease, it took the endpoint over:
 *   the message is handed back to the queue at once and this session ends, without releasing the other's lease.
 *   Otherwise the request was queued for an earlier session, and it is only removed.
 * - Only `port` on the loopback address is ever contacted. The request path goes into the request line, never into
 *   the connection's address, and redirects are passed to the visitor, not followed.
 */
export const startTunnelClient = async (
  options: TunnelClientOptions
): Promise<{ started: true; client: TunnelClient } | { started: false; holder: TunnelLease }> => {
  const { sqs, dynamo, endpoint, password, identity, now } = options;
  const localTarget: () => LocalTarget | undefined =
    typeof options.port === 'function' ? options.port : () => ({ port: options.port as number });
  const minPollers = options.minPollers ?? MIN_POLLERS;
  const maxPollers = options.maxPollers ?? MAX_POLLERS;
  const warn = options.onWarning ?? (() => {});
  const leases = createLeaseStore({ dynamo, tableName: endpoint.tableName, now });
  const acquired = await leases.acquire({ identity, takeOver: options.takeOver });
  if ('holder' in acquired) return { started: false, holder: acquired.holder };
  const lease = acquired.lease;

  const assembler = new RequestAssembler();
  const abort = new AbortController();
  const agent = new Agent({ keepAlive: true, maxSockets: 64 });
  const inFlight = new Set<Promise<void>>();
  let pollers = 0;
  let stopping = false;
  let preferredAddress: (typeof LOOPBACK_ADDRESSES)[number] = LOOPBACK_ADDRESSES[0];
  let resolveEnded!: (end: TunnelSessionEnd) => void;
  const ended = new Promise<TunnelSessionEnd>((resolve) => (resolveEnded = resolve));

  const sendLocal = (request: TunnelRequest, body: Buffer, address: string, port: number) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const local = httpRequest({
        host: address,
        port,
        method: request.method,
        path: request.url,
        headers: {
          ...toLocalRequestHeaders({
            headers: request.headers,
            port,
            ip: request.ip,
            host: request.host,
            password
          }),
          // The body arrives whole, so its length is known; without it Node would send a chunked body.
          ...(body.length || request.headers.some(([name]) => name.toLowerCase() === 'content-length')
            ? { 'content-length': `${body.length}` }
            : {})
        },
        agent,
        timeout: 120_000
      });
      local.on('response', resolve);
      local.on('error', reject);
      local.on('timeout', () => local.destroy(new Error('the local app did not answer within 2 minutes')));
      local.end(body);
    });

  /**
   * Connects to the app on whichever loopback address it listens on: Vite, for example, may listen on `::1` only. A
   * target with a host is reached there only: another program may listen on the other address of the same port.
   */
  const forward = async (request: TunnelRequest, body: Buffer, { port, host }: LocalTarget) => {
    if (host) return sendLocal(request, body, host, port);
    const order = [preferredAddress, ...LOOPBACK_ADDRESSES.filter((address) => address !== preferredAddress)];
    let lastError: unknown;
    for (const address of order) {
      try {
        const response = await sendLocal(request, body, address, port);
        preferredAddress = address;
        return response;
      } catch (error) {
        lastError = error;
        if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') break;
      }
    }
    throw lastError;
  };

  const handleRequest = async (request: TunnelRequest) => {
    const startedAt = Date.now();
    const writer = new ResponseWriter({ dynamo, tableName: endpoint.tableName, requestId: request.id, now });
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
      await writer.respond(response);
      log(response.status, error);
    };
    if (!request.url.startsWith('/')) return answer(plainResponse(400, 'Bad request target.'));
    if (isWebSocketUpgrade(request.headers)) {
      return answer(plainResponse(501, 'WebSocket connections are not supported through Stacktape tunnels yet.'));
    }
    const body = request.bodyEncoding === 'gzip' ? gunzipSync(request.body) : request.body;
    if (password !== undefined) {
      const check = checkTunnelPassword({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body,
        password
      });
      if ('answer' in check) return answer(check.answer);
    }
    let response: IncomingMessage;
    const target = localTarget();
    if (!target) return answer(notRunningResponse(), 'the app does not run');
    const { port } = target;
    try {
      response = await forward(request, body, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const reason =
        code === 'ECONNREFUSED'
          ? `Nothing answers on localhost:${port}. Start your app on port ${port}.`
          : `The app on localhost:${port} failed to answer: ${(error as Error).message}`;
      return answer(plainResponse(502, `The tunnel reached the developer's machine, but: ${reason}`), reason);
    }
    const status = response.statusCode ?? 502;
    const compressed = shouldCompressResponse({
      method: request.method,
      status,
      requestHeaders: request.headers,
      responseHeaders: (() => {
        const pairs: Array<[string, string]> = [];
        for (let index = 0; index + 1 < response.rawHeaders.length; index += 2)
          pairs.push([response.rawHeaders[index], response.rawHeaders[index + 1]]);
        return pairs;
      })()
    });
    writer.start(status, toPublicResponseHeaders(response.rawHeaders, { compressed }));
    const gzip = compressed ? createGzip({ level: 6, flush: zlibConstants.Z_SYNC_FLUSH }) : undefined;
    // `pipeline`, not `pipe`: a response the app cuts off must end the compressed stream too, with the error.
    if (gzip) pipeline(response, gzip, () => {});
    const source: NodeJS.ReadableStream = gzip ?? response;
    // The ingress stops at its timeout, and the visitor's connection with it. A response still running then (an
    // endless event stream) is ended here: the local connection is closed and the end item written.
    const timeLimitMs = options.responseTimeLimitMs ?? RESPONSE_TIME_LIMIT_MS;
    const deadline = setTimeout(
      () =>
        response.destroy(
          new Error(`it reached the time limit of a tunnel response (${Math.round(timeLimitMs / 1000)} s)`)
        ),
      Math.max(0, request.queuedAt + timeLimitMs - now())
    );
    try {
      for await (const chunk of source) {
        writer.write(chunk as Buffer);
        if (writer.writesInFlight >= MAX_WRITES_IN_FLIGHT) await writer.whenWritable();
        if (writer.failed) throw writer.failed;
      }
      await writer.end();
      log(status);
    } catch (error) {
      response.destroy();
      // The visitor gets what was written so far; the end item stops the ingress from waiting for more.
      await writer.end().catch(() => {});
      log(status, `the response was cut off: ${(error as Error).message}`);
    } finally {
      clearTimeout(deadline);
    }
  };

  const run = (request: TunnelRequest) => {
    const task = handleRequest(request)
      .catch((error: Error) => warn(`A request failed in the tunnel: ${error.message}`))
      .finally(() => inFlight.delete(task));
    inFlight.add(task);
  };

  const finish = (end: TunnelSessionEnd) => {
    if (stopping) return;
    stopping = true;
    abort.abort();
    clearInterval(renewTimer);
    resolveEnded(end);
  };

  /** Hands messages back to the queue at once, for the session that holds the endpoint now. */
  const handBack = async (messages: Message[]) => {
    if (!messages.length) return;
    await sqs
      .send(
        new ChangeMessageVisibilityBatchCommand({
          QueueUrl: endpoint.queueUrl,
          Entries: messages.map((message, index) => ({
            Id: `${index}`,
            ReceiptHandle: message.ReceiptHandle!,
            VisibilityTimeout: 0
          }))
        })
      )
      .catch(() => {});
  };

  const handleMessages = async (messages: Message[]) => {
    const parsed = messages.map((message) => ({ message, body: parseRequestMessage(message.Body) }));
    const foreign = parsed.filter(({ body }) => body && body.s !== identity.session);
    if (foreign.length) {
      // A request queued for another session: from a session before this one, or from one that took the endpoint
      // over. Only in the second case does it go back to the queue.
      const holder = await leases.read().catch(() => undefined);
      if (isLeaseLive(holder, now()) && holder.session !== identity.session) {
        await handBack(messages);
        finish({ reason: 'taken-over', holder });
        return;
      }
    }
    await sqs
      .send(
        new DeleteMessageBatchCommand({
          QueueUrl: endpoint.queueUrl,
          Entries: messages.map((message, index) => ({ Id: `${index}`, ReceiptHandle: message.ReceiptHandle! }))
        })
      )
      .catch((error: Error) => warn(`Could not remove handled requests from the queue: ${error.message}`));
    const at = now();
    for (const { body } of parsed) {
      // A request for an earlier session is never run: its visitor already got the offline page, and a request that
      // reached the app twice (a POST, a webhook) would do its work twice.
      if (!body || body.s !== identity.session || assembler.isDone(body.id)) continue;
      // The visitor got a 504 already, or will before this could answer.
      if (at - body.t > REQUEST_MAX_AGE_MS) {
        assembler.markDone(body.id);
        continue;
      }
      const request = assembler.add(body);
      if (request) run(request);
    }
  };

  let receiveErrorReported = false;
  const poll = async (lasting: boolean) => {
    // `finish()` sets `stopping` and aborts together.
    while (!abort.signal.aborted) {
      let messages: Message[];
      try {
        messages =
          (
            await sqs.send(
              new ReceiveMessageCommand({
                QueueUrl: endpoint.queueUrl,
                MaxNumberOfMessages: 10,
                WaitTimeSeconds: lasting ? LASTING_POLL_SECONDS : EXTRA_POLL_SECONDS,
                VisibilityTimeout: MESSAGE_VISIBILITY_SECONDS
              }),
              { abortSignal: abort.signal }
            )
          ).Messages ?? [];
        receiveErrorReported = false;
      } catch (error) {
        if (stopping) return;
        if (!receiveErrorReported) {
          receiveErrorReported = true;
          warn(`Cannot read requests from AWS (${(error as Error).message}). Retrying.`);
        }
        await delay(1000);
        continue;
      }
      if (stopping) {
        await handBack(messages);
        return;
      }
      if (!messages.length) {
        if (!lasting) return;
        continue;
      }
      if (messages.length >= 5 && pollers < maxPollers) startPoller();
      await handleMessages(messages);
    }
  };
  const startPoller = () => {
    pollers++;
    void poll(pollers <= minPollers).finally(() => pollers--);
  };

  let renewFailures = 0;
  // The renewal in flight: `stop()` waits for it, or it could write the lease again after the release.
  let renewing: Promise<void> | undefined;
  const renew = async () => {
    try {
      const renewed = await leases.renew(identity, lease.since);
      renewFailures = 0;
      if (renewed.lost) finish({ reason: 'taken-over', holder: renewed.holder });
    } catch (error) {
      renewFailures++;
      if (renewFailures === 3) {
        warn(
          `Cannot reach AWS to keep this tunnel (${(error as Error).message}). Visitors see the offline page until the connection is back.`
        );
      }
    }
  };
  const renewTimer = setInterval(() => {
    if (stopping || renewing) return;
    renewing = renew().finally(() => (renewing = undefined));
  }, options.leaseRenewMs ?? LEASE_RENEW_MS);

  for (let index = 0; index < minPollers; index++) startPoller();

  const settleRequests = async () => {
    await Promise.race([Promise.allSettled([...inFlight]), delay(STOP_GRACE_MS)]);
    agent.destroy();
  };

  return {
    started: true,
    client: {
      lease,
      ended: ended.then(async (end) => {
        await settleRequests();
        return end;
      }),
      stop: async () => {
        finish({ reason: 'stopped' });
        const requestsSettled = settleRequests();
        if (renewing) await Promise.race([renewing, delay(STOP_GRACE_MS)]);
        await Promise.allSettled([leases.release(identity), requestsSettled]);
      },
      stats: () => ({ inFlight: inFlight.size, pollers })
    }
  };
};
