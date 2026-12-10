import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { loadIngress, type IngressModule } from './ingress-harness';
import { MESSAGE_MAX_BYTES, parseRequestMessage, RequestAssembler } from './protocol';

// The ingress's own encoding, loaded from the exact source the endpoint deploys, against the client's decoding. The
// module creates AWS clients when it loads but calls nothing here.
let ingress: IngressModule;
let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ ingress, cleanup } = await loadIngress({
    AWS_REGION: 'eu-west-1',
    AWS_ACCESS_KEY_ID: 'unused',
    AWS_SECRET_ACCESS_KEY: 'unused',
    TUNNEL_TABLE: 'unused',
    TUNNEL_QUEUE_URL: 'http://127.0.0.1:9/unused'
  }));
});
afterAll(() => cleanup?.());

const event = (overrides: Record<string, unknown> = {}) => ({
  version: '2.0',
  rawPath: '/api/items',
  rawQueryString: 'a=1&a=2',
  headers: { host: 'abc.lambda-url.eu-west-1.on.aws', 'content-type': 'application/json', 'x-repeat': 'a,b' },
  cookies: ['one=1', 'two=2'],
  requestContext: {
    domainName: 'abc.lambda-url.eu-west-1.on.aws',
    http: { method: 'POST', path: '/api/items', sourceIp: '198.51.100.7' }
  },
  ...overrides
});

const roundTrip = (body: Buffer, overrides: Record<string, unknown> = {}) => {
  const request = ingress.toRequest(event({ body: body.toString('base64'), isBase64Encoded: true, ...overrides }));
  const messages = ingress.encodeRequestMessages({ id: 'r1', session: 's1', queuedAt: 5, ...request });
  const assembler = new RequestAssembler();
  // Delivered in reverse order.
  const results = [...messages].reverse().map((message) => {
    expect(Buffer.byteLength(message)).toBeLessThanOrEqual(MESSAGE_MAX_BYTES);
    return assembler.add(parseRequestMessage(message)!, 10);
  });
  return { messages, request: results.at(-1)! };
};

describe('requests from the ingress to the client', () => {
  test('method, path, query, headers, cookies and the visitor arrive', () => {
    const { messages, request } = roundTrip(Buffer.from('{"a":1}'));
    expect(messages).toHaveLength(1);
    expect(request).toMatchObject({
      id: 'r1',
      session: 's1',
      queuedAt: 5,
      method: 'POST',
      url: '/api/items?a=1&a=2',
      ip: '198.51.100.7',
      host: 'abc.lambda-url.eu-west-1.on.aws'
    });
    expect(request.headers).toContainEqual(['x-repeat', 'a,b']);
    expect(request.headers).toContainEqual(['cookie', 'one=1; two=2']);
    expect(request.body.toString()).toBe('{"a":1}');
  });

  test('a binary body larger than one message is split and put back together', () => {
    const body = randomBytes(1024 * 1024);
    const { messages, request } = roundTrip(body);
    expect(messages.length).toBeGreaterThan(4);
    expect(request.bodyEncoding).toBeUndefined();
    expect(request.body.equals(body)).toBe(true);
  });

  test('a compressible body travels gzipped; one the visitor encoded already does not', () => {
    const body = Buffer.from('x'.repeat(500_000));
    const { messages, request } = roundTrip(body);
    expect(messages).toHaveLength(1);
    expect(request.bodyEncoding).toBe('gzip');
    const encoded = gzipSync(body);
    const passed = roundTrip(encoded, {
      headers: { 'content-encoding': 'gzip', host: 'abc.lambda-url.eu-west-1.on.aws' }
    }).request;
    expect(passed.bodyEncoding).toBeUndefined();
    expect(passed.body.equals(encoded)).toBe(true);
  });

  test('a text body (not base64) and an empty body', () => {
    const text = ingress.toRequest(event({ body: 'plain text', isBase64Encoded: false }));
    expect(text.body.toString()).toBe('plain text');
    const empty = ingress.toRequest(event({ rawQueryString: '' }));
    expect(empty.body.length).toBe(0);
    expect(empty.meta.u).toBe('/api/items');
    expect(ingress.encodeRequestMessages({ id: 'r', session: 's', queuedAt: 0, ...empty })).toHaveLength(1);
  });

  test('headers too large for a message are refused', () => {
    const request = ingress.toRequest(event({ headers: { 'x-huge': 'x'.repeat(MESSAGE_MAX_BYTES) } }));
    expect(() => ingress.encodeRequestMessages({ id: 'r', session: 's', queuedAt: 0, ...request })).toThrow(
      'too large'
    );
  });
});

test('the response head: repeated headers are joined, each Set-Cookie stays apart', () => {
  const metadata = ingress.toMetadata({
    st: { N: '201' },
    h: {
      S: JSON.stringify([
        ['Content-Type', 'text/html'],
        ['Set-Cookie', 'a=1'],
        ['set-cookie', 'b=2'],
        ['X-Multi', 'one'],
        ['x-multi', 'two']
      ])
    }
  });
  expect(metadata).toEqual({
    statusCode: 201,
    headers: { 'content-type': 'text/html', 'x-multi': 'one, two' },
    cookies: ['a=1', 'b=2']
  });
});
