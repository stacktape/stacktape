import { FIRST_BYTE_TIMEOUT_MS, LEASE_KEY, MESSAGE_MAX_BYTES, TUNNEL_PROTOCOL_VERSION } from './protocol';

/** How often the ingress looks for the next response item while it waits; DynamoDB answers in a few milliseconds. */
export const INGRESS_POLL_MS = 20;
/** A stream with no new bytes for 3 s (an idle server-sent events connection) is polled less often. */
export const INGRESS_IDLE_POLL_MS = 100;
/** How many response items one read asks for while a large response arrives. */
export const INGRESS_PREFETCH = 8;

/**
 * The ingress function of a tunnel endpoint, deployed inline (`Code.ZipFile`, as `index.js`) on the Node.js runtime,
 * whose bundled AWS SDK it uses. The function URL in front of it is the tunnel's public address. For each request it:
 *
 * 1. reads the lease with one consistent read; with no live session it answers 503 with the offline page;
 * 2. queues the request for the session the lease names, in several messages when the body does not fit in one;
 * 3. reads the response items as the client writes them and streams them to the visitor: a response that is written
 *    slowly, such as server-sent events, reaches the visitor as it is written. No response head within
 *    `FIRST_BYTE_TIMEOUT_MS` gives 504; a session that ends meanwhile gives 503.
 *
 * WebSocket upgrades are refused at once with 501. Everything else about the request and the response is the client's
 * work: the ingress copies headers and bytes. The function keeps no state between requests.
 *
 * The module also exports its encoding helpers, for the tests; Lambda calls only `handler`.
 */
export const TUNNEL_INGRESS_SOURCE = `'use strict';
const { DynamoDBClient, GetItemCommand, BatchGetItemCommand } = require('@aws-sdk/client-dynamodb');
const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const TABLE = process.env.TUNNEL_TABLE;
const QUEUE_URL = process.env.TUNNEL_QUEUE_URL;
const VERSION = ${TUNNEL_PROTOCOL_VERSION};
const LEASE_KEY = ${JSON.stringify(LEASE_KEY)};
const MESSAGE_MAX_BYTES = ${MESSAGE_MAX_BYTES};
const FIRST_BYTE_TIMEOUT_MS = ${FIRST_BYTE_TIMEOUT_MS};
const POLL_MS = Number(process.env.TUNNEL_POLL_MS) || ${INGRESS_POLL_MS};
const IDLE_POLL_MS = ${INGRESS_IDLE_POLL_MS};
const PREFETCH = ${INGRESS_PREFETCH};

const dynamo = new DynamoDBClient({});
const sqs = new SQSClient({});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PAGE_STYLE = 'body{font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1rem;color:#222}' +
  'h1{font-size:1.4rem}p{line-height:1.5;color:#555}';
const pageHtml = (title, text) => '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + title + '</title><style>' + PAGE_STYLE +
  '</style></head><body><h1>' + title + '</h1><p>' + text + '</p></body></html>';
const PAGES = {
  offline: [503, 'This tunnel is offline', 'Nobody is running <code>stacktape tunnel</code> for this address right now. It works again as soon as its owner starts it.'],
  ended: [503, 'This tunnel went offline', 'The <code>stacktape tunnel</code> session that served this address ended before it answered. Try again once its owner starts it again.'],
  timeout: [504, 'No answer from the local app', 'The request reached the developer\\'s machine, but the app there did not start answering within 60 seconds.'],
  websocket: [501, 'WebSockets are not supported', 'Stacktape tunnels pass HTTP requests only. WebSocket connections are not supported yet.'],
  tooLarge: [431, 'Request headers too large', 'The request headers do not fit into a tunnel message.'],
  error: [502, 'Tunnel error', 'The tunnel could not pass this request on. Try again.']
};

const readLease = async () => {
  const { Item } = await dynamo.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: LEASE_KEY } }, ConsistentRead: true }));
  if (!Item || !Item.exp || !Item.session || Number(Item.exp.N) <= Date.now()) return undefined;
  return { session: Item.session.S };
};

/** The request as the client needs it, from a function URL event (payload format 2.0). */
const toRequest = (event) => {
  const http = event.requestContext.http;
  const headers = [];
  for (const name of Object.keys(event.headers || {})) headers.push([name, String(event.headers[name])]);
  if (event.cookies && event.cookies.length) headers.push(['cookie', event.cookies.join('; ')]);
  let body = event.body ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8') : Buffer.alloc(0);
  let z;
  // SQS bills each started 64 KB of a message: a compressible body travels compressed and the client inflates it.
  if (body.length > 1024 && !(event.headers && event.headers['content-encoding'])) {
    const gzipped = zlib.gzipSync(body, { level: 1 });
    if (gzipped.length < body.length * 0.9) {
      body = gzipped;
      z = 'gzip';
    }
  }
  const meta = { m: http.method, u: (event.rawPath || '/') + (event.rawQueryString ? '?' + event.rawQueryString : ''), h: headers, ip: http.sourceIp || '', host: event.requestContext.domainName || '' };
  if (z) meta.z = z;
  return { meta, body };
};

/** The SQS message bodies of one request; the first carries the metadata. Throws when the metadata alone is too large. */
const encodeRequestMessages = ({ id, session, queuedAt, meta, body }) => {
  const parts = [];
  let offset = 0;
  do {
    const envelope = { v: VERSION, id: id, s: session, t: queuedAt, p: parts.length, n: 0 };
    if (parts.length === 0) envelope.r = meta;
    // Base64 turns 3 bytes into 4; 32 bytes cover the part count and index that are filled in below.
    const room = Math.floor(((MESSAGE_MAX_BYTES - Buffer.byteLength(JSON.stringify(envelope)) - 32) * 3) / 4 / 3) * 3;
    if (room < 3072) throw Object.assign(new Error('The request headers are too large.'), { tooLarge: true });
    const slice = body.subarray(offset, offset + room);
    parts.push(Object.assign(envelope, { b: slice.toString('base64') }));
    offset += slice.length;
  } while (offset < body.length);
  return parts.map((part) => JSON.stringify(Object.assign(part, { n: parts.length })));
};

/** Status, headers and cookies of the response head item. Repeated headers are joined; each Set-Cookie stays apart. */
const toMetadata = (item) => {
  const headers = {};
  const cookies = [];
  for (const pair of JSON.parse(item.h.S)) {
    const name = pair[0].toLowerCase();
    if (name === 'set-cookie') cookies.push(pair[1]);
    else headers[name] = headers[name] === undefined ? pair[1] : headers[name] + ', ' + pair[1];
  }
  return { statusCode: Number(item.st.N), headers: headers, cookies: cookies };
};

const itemKey = (id, sequence) => ({ pk: { S: id + '.' + sequence } });

const readItems = async (id, from, count) => {
  if (count === 1) {
    const { Item } = await dynamo.send(new GetItemCommand({ TableName: TABLE, Key: itemKey(id, from), ConsistentRead: true }));
    return Item ? [Item] : [];
  }
  const Keys = [];
  for (let index = 0; index < count; index++) Keys.push(itemKey(id, from + index));
  const result = await dynamo.send(new BatchGetItemCommand({ RequestItems: { [TABLE]: { Keys: Keys, ConsistentRead: true } } }));
  // Unprocessed keys are read again by the next poll.
  return (result.Responses && result.Responses[TABLE]) || [];
};

const serve = async (event, responseStream) => {
  let out;
  const open = (metadata) => {
    out = awslambda.HttpResponseStream.from(responseStream, metadata);
    // The runtime sends the status and headers with the first write() call; end(data) and end() skip it, and the
    // function URL then answers 502. A response without a body (HEAD, 204, 304) needs this write too.
    out.write('');
    return out;
  };
  const page = (key) => {
    const [statusCode, title, text] = PAGES[key];
    open({ statusCode: statusCode, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-stacktape-tunnel': key } });
    out.write(pageHtml(title, text));
    out.end();
  };
  try {
    // The function URL drops Upgrade and Connection; every WebSocket handshake also carries Sec-WebSocket-Key.
    const headers = event.headers || {};
    if (headers['sec-websocket-key'] || (headers.upgrade && /websocket/i.test(headers.upgrade))) return page('websocket');
    const lease = await readLease();
    if (!lease) return page('offline');
    const id = crypto.randomUUID();
    const start = Date.now();
    const request = toRequest(event);
    let messages;
    try {
      messages = encodeRequestMessages({ id: id, session: lease.session, queuedAt: start, meta: request.meta, body: request.body });
    } catch (error) {
      if (error.tooLarge) return page('tooLarge');
      throw error;
    }
    await Promise.all(messages.map((MessageBody) => sqs.send(new SendMessageCommand({ QueueUrl: QUEUE_URL, MessageBody: MessageBody }))));
    let next = 0;
    let lastData = start;
    let lastLeaseCheck = start;
    let receiving = false;
    for (;;) {
      const items = await readItems(id, next, receiving ? PREFETCH : 1);
      items.sort((left, right) => Number(left.pk.S.slice(id.length + 1)) - Number(right.pk.S.slice(id.length + 1)));
      receiving = false;
      for (const item of items) {
        if (Number(item.pk.S.slice(id.length + 1)) !== next) break;
        if (next === 0) open(toMetadata(item));
        if (item.b && item.b.B && item.b.B.length) {
          if (!out.write(Buffer.from(item.b.B))) await new Promise((resolve) => out.once('drain', resolve));
        }
        next++;
        receiving = true;
        if (item.e && item.e.BOOL) {
          out.end();
          return;
        }
      }
      const now = Date.now();
      if (receiving) {
        lastData = now;
        continue;
      }
      if (next === 0 && now - start > FIRST_BYTE_TIMEOUT_MS) return page('timeout');
      if (now - lastLeaseCheck > (next === 0 ? 1000 : 5000)) {
        lastLeaseCheck = now;
        const current = await readLease();
        // The session ended (Ctrl-C, a crash), or another one took over: the new session never runs a request queued
        // for the old one, so a response that has not started never comes. One that has started may still finish.
        if (
          !current ||
          (current.session !== lease.session && (next === 0 || now - lastData > 10000))
        ) {
          if (next === 0) return page('ended');
          out.end();
          return;
        }
      }
      await sleep(next > 0 && now - lastData > 3000 ? IDLE_POLL_MS : POLL_MS);
    }
  } catch (error) {
    console.error(error);
    if (!out) return page('error');
    out.end();
  }
};

exports.handler = awslambda.streamifyResponse(serve);
exports.toRequest = toRequest;
exports.encodeRequestMessages = encodeRequestMessages;
exports.toMetadata = toMetadata;
`;
