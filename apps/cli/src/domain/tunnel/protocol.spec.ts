import { describe, expect, test } from 'bun:test';
import {
  checkTunnelPassword,
  hasTunnelPassword,
  TUNNEL_AUTH_COOKIE,
  TUNNEL_SIGN_IN_PATH,
  tunnelAuthToken,
  isLeaseLive,
  isWebSocketUpgrade,
  REQUEST_MAX_AGE_MS,
  RequestAssembler,
  sanitizeTunnelName,
  shouldCompressResponse,
  toLocalRequestHeaders,
  toPublicResponseHeaders,
  TUNNEL_NAME_PATTERN,
  type TunnelRequestMessage
} from './protocol';

const part = (overrides: Partial<TunnelRequestMessage>): TunnelRequestMessage => ({
  v: 1,
  id: 'r1',
  s: 'session-1',
  t: 1_000,
  p: 0,
  n: 1,
  b: '',
  r: { m: 'GET', u: '/', h: [], ip: '203.0.113.1', host: 'x.on.aws' },
  ...overrides
});

describe('request reassembly', () => {
  test('parts arriving out of order make one request, once', () => {
    const assembler = new RequestAssembler();
    const body = Buffer.from('hello world, in three parts');
    const pieces = [body.subarray(0, 5), body.subarray(5, 12), body.subarray(12)];
    const parts = pieces.map((piece, index) =>
      part({ p: index, n: 3, b: piece.toString('base64'), ...(index ? { r: undefined } : {}) })
    );
    expect(assembler.add(parts[2], 1_000)).toBeUndefined();
    expect(assembler.add(parts[0], 1_000)).toBeUndefined();
    // SQS delivered the same part again.
    expect(assembler.add(parts[0], 1_000)).toBeUndefined();
    const request = assembler.add(parts[1], 1_000);
    expect(request?.body.toString()).toBe(body.toString());
    expect(request?.method).toBe('GET');
    expect(request?.session).toBe('session-1');
    // A duplicate of any part after the request ran is dropped.
    expect(assembler.add(parts[1], 2_000)).toBeUndefined();
    expect(assembler.add(parts[0], 2_000)).toBeUndefined();
    expect(assembler.pendingCount).toBe(0);
  });

  test('a single-part request delivered twice runs once', () => {
    const assembler = new RequestAssembler();
    expect(assembler.add(part({}), 0)).toBeDefined();
    expect(assembler.add(part({}), 10)).toBeUndefined();
  });

  test('an incomplete request is dropped once a visitor stopped waiting, and its late parts too', () => {
    const assembler = new RequestAssembler();
    expect(assembler.add(part({ n: 2 }), 0)).toBeUndefined();
    expect(assembler.add(part({ id: 'other' }), REQUEST_MAX_AGE_MS + 1)).toBeDefined();
    expect(assembler.pendingCount).toBe(0);
    expect(assembler.add(part({ p: 1, n: 2, r: undefined }), REQUEST_MAX_AGE_MS + 2)).toBeUndefined();
  });

  test('ids are forgotten after the remembering window, which is longer than SQS keeps a message', () => {
    const assembler = new RequestAssembler({ rememberMs: 1_000 });
    expect(assembler.add(part({}), 0)).toBeDefined();
    expect(assembler.isDone('r1')).toBe(true);
    assembler.add(part({ id: 'r2' }), 2_000);
    expect(assembler.isDone('r1')).toBe(false);
  });
});

describe('headers for the local app', () => {
  test('Host names the local port; the public host, scheme and visitor are forwarded; hop-by-hop headers go', () => {
    const headers = toLocalRequestHeaders({
      headers: [
        ['Host', 'abc.lambda-url.eu-west-1.on.aws'],
        ['connection', 'keep-alive, x-private'],
        ['x-private', 'drop me'],
        ['keep-alive', 'timeout=5'],
        ['transfer-encoding', 'chunked'],
        ['upgrade', 'h2c'],
        ['expect', '100-continue'],
        ['x-forwarded-for', '10.0.0.1'],
        ['x-amzn-trace-id', 'Root=1'],
        ['accept', 'text/html'],
        ['x-repeat', 'a'],
        ['X-Repeat', 'b'],
        ['authorization', 'Bearer app-token']
      ],
      port: 5173,
      ip: '198.51.100.4',
      host: 'abc.lambda-url.eu-west-1.on.aws'
    });
    expect(headers).toEqual({
      accept: 'text/html',
      'x-repeat': ['a', 'b'],
      authorization: 'Bearer app-token',
      host: 'localhost:5173',
      'x-forwarded-host': 'abc.lambda-url.eu-west-1.on.aws',
      'x-forwarded-proto': 'https',
      'x-forwarded-port': '443',
      'x-forwarded-for': '198.51.100.4'
    });
  });

  test("the tunnel's credentials do not reach the app; the app's own do", () => {
    const basic = `Basic ${Buffer.from('x:secret').toString('base64')}`;
    const headers = toLocalRequestHeaders({
      headers: [
        ['authorization', basic],
        ['cookie', `theme=dark; ${TUNNEL_AUTH_COOKIE}=${tunnelAuthToken('secret')}; session=abc`]
      ],
      port: 3000,
      ip: '1.2.3.4',
      host: 'h',
      password: 'secret'
    });
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBe('theme=dark; session=abc');
    const own = toLocalRequestHeaders({
      headers: [
        ['authorization', 'Bearer app-token'],
        ['cookie', `${TUNNEL_AUTH_COOKIE}=x`]
      ],
      port: 3000,
      ip: '1.2.3.4',
      host: 'h',
      password: 'secret'
    });
    expect(own.authorization).toBe('Bearer app-token');
    expect(own.cookie).toBeUndefined();
  });
});

describe('response headers for the visitor', () => {
  test('every Set-Cookie stays, hop-by-hop headers and the length go', () => {
    expect(
      toPublicResponseHeaders(
        [
          'Set-Cookie',
          'a=1',
          'Set-Cookie',
          'b=2',
          'Content-Length',
          '10',
          'Connection',
          'close',
          'Transfer-Encoding',
          'chunked',
          'Content-Type',
          'text/html'
        ],
        { compressed: false }
      )
    ).toEqual([
      ['Set-Cookie', 'a=1'],
      ['Set-Cookie', 'b=2'],
      ['Content-Type', 'text/html']
    ]);
  });

  test('a compressed response says so and varies by Accept-Encoding', () => {
    expect(toPublicResponseHeaders(['Content-Type', 'text/html'], { compressed: true })).toEqual([
      ['Content-Type', 'text/html'],
      ['content-encoding', 'gzip'],
      ['vary', 'Accept-Encoding']
    ]);
    expect(toPublicResponseHeaders(['Vary', 'Origin'], { compressed: true })).toContainEqual([
      'Vary',
      'Origin, Accept-Encoding'
    ]);
  });
});

describe('compression between the machine and the ingress', () => {
  const decide = (
    requestHeaders: Array<[string, string]>,
    responseHeaders: Array<[string, string]>,
    { method = 'GET', status = 200 } = {}
  ) => shouldCompressResponse({ method, status, requestHeaders, responseHeaders });
  const accepts: Array<[string, string]> = [['accept-encoding', 'gzip, deflate, br']];

  test.each([
    ['HTML for a browser that accepts gzip', accepts, [['content-type', 'text/html']], {}, true],
    ['JSON', accepts, [['content-type', 'application/json; charset=utf-8']], {}, true],
    ['JavaScript', accepts, [['content-type', 'text/javascript']], {}, true],
    ['SVG', accepts, [['content-type', 'image/svg+xml']], {}, true],
    ['a visitor without gzip', [['accept-encoding', 'br']], [['content-type', 'text/html']], {}, false],
    ['gzip refused with q=0', [['accept-encoding', 'gzip;q=0, br']], [['content-type', 'text/html']], {}, false],
    ['no Accept-Encoding', [], [['content-type', 'text/html']], {}, false],
    ['server-sent events', accepts, [['content-type', 'text/event-stream']], {}, false],
    ['an image', accepts, [['content-type', 'image/png']], {}, false],
    [
      'already encoded',
      accepts,
      [
        ['content-type', 'text/html'],
        ['content-encoding', 'br']
      ],
      {},
      false
    ],
    [
      'a small body',
      accepts,
      [
        ['content-type', 'text/html'],
        ['content-length', '200']
      ],
      {},
      false
    ],
    [
      'no-transform',
      accepts,
      [
        ['content-type', 'text/html'],
        ['cache-control', 'no-transform']
      ],
      {},
      false
    ],
    ['HEAD', accepts, [['content-type', 'text/html']], { method: 'HEAD' }, false],
    ['304', accepts, [['content-type', 'text/html']], { status: 304 }, false],
    ['204', accepts, [['content-type', 'text/html']], { status: 204 }, false]
  ] as const)('%s', (_, request, response, options, expected) => {
    expect(decide(request as Array<[string, string]>, response as unknown as Array<[string, string]>, options)).toBe(
      expected
    );
  });
});

describe('the tunnel password', () => {
  const basic = (credentials: string) =>
    [['Authorization', `Basic ${Buffer.from(credentials).toString('base64')}`]] as Array<[string, string]>;
  test.each([
    ['any user with the password', basic('anyone:p@ss:word'), true],
    ['an empty user', basic(':p@ss:word'), true],
    ['a wrong password', basic('anyone:p@ss'), false],
    ['no colon', basic('p@ss:word'.replace(':', '')), false],
    ['no header', [], false],
    ['a bearer token', [['authorization', 'Bearer p@ss:word']], false]
  ] as const)('%s', (_, headers, expected) => {
    expect(hasTunnelPassword(headers as Array<[string, string]>, 'p@ss:word')).toBe(expected);
  });
});

describe('the password check before the app', () => {
  const check = (input: { method?: string; url?: string; headers?: Array<[string, string]>; body?: string }) =>
    checkTunnelPassword({
      method: input.method ?? 'GET',
      url: input.url ?? '/',
      headers: input.headers ?? [],
      body: Buffer.from(input.body ?? ''),
      password: 'secret'
    });
  const refused = (result: ReturnType<typeof check>) => {
    if (!('answer' in result)) throw new Error('allowed');
    return {
      ...result.answer,
      text: result.answer.body.toString(),
      header: (name: string) => result.answer.headers.find(([key]) => key === name)?.[1]
    };
  };

  test('Basic credentials or the sign-in cookie pass', () => {
    expect(check({ headers: [['authorization', `Basic ${Buffer.from('a:secret').toString('base64')}`]] })).toEqual({
      allowed: true
    });
    expect(check({ headers: [['cookie', `a=1; ${TUNNEL_AUTH_COOKIE}=${tunnelAuthToken('secret')}`]] })).toEqual({
      allowed: true
    });
    expect(check({ headers: [['cookie', `${TUNNEL_AUTH_COOKIE}=${tunnelAuthToken('other')}`]] }).allowed).toBe(false);
  });

  test('a browser gets a sign-in form that returns to the page it asked for', () => {
    const answer = refused(check({ url: '/admin?tab=1', headers: [['accept', 'text/html,application/xhtml+xml']] }));
    expect(answer.status).toBe(401);
    expect(answer.header('content-type')).toBe('text/html; charset=utf-8');
    expect(answer.text).toContain(`action="${TUNNEL_SIGN_IN_PATH}"`);
    expect(answer.text).toContain('name="next" value="/admin?tab=1"');
    // A browser that got the challenge would show its own prompt instead of the page.
    expect(answer.header('www-authenticate')).toBeUndefined();
  });

  test('a script gets a plain 401 that names the scheme', () => {
    const answer = refused(check({ headers: [['accept', '*/*']] }));
    expect(answer.status).toBe(401);
    expect(answer.header('www-authenticate')).toStartWith('Basic');
    expect(answer.text).toContain('HTTP Basic');
  });

  test('the right password sets the cookie and goes back; never to another site', () => {
    const answer = refused(
      check({ method: 'POST', url: TUNNEL_SIGN_IN_PATH, body: 'password=secret&next=%2Fadmin%3Ftab%3D1' })
    );
    expect(answer.status).toBe(303);
    expect(answer.header('location')).toBe('/admin?tab=1');
    expect(answer.header('set-cookie')).toBe(
      `${TUNNEL_AUTH_COOKIE}=${tunnelAuthToken('secret')}; Path=/; HttpOnly; Secure; SameSite=Lax`
    );
    for (const next of ['https://evil.example', '//evil.example', '/\\evil.example']) {
      const elsewhere = refused(
        check({ method: 'POST', url: TUNNEL_SIGN_IN_PATH, body: `password=secret&next=${encodeURIComponent(next)}` })
      );
      expect(elsewhere.header('location')).toBe('/');
    }
  });

  test('a wrong password shows the form again, escaped', () => {
    const answer = refused(
      check({ method: 'POST', url: TUNNEL_SIGN_IN_PATH, body: 'password=nope&next=%2F%22%3E%3Cscript%3E' })
    );
    expect(answer.status).toBe(401);
    expect(answer.text).toContain('That password is not right.');
    expect(answer.text).not.toContain('"><script>');
    expect(answer.header('set-cookie')).toBeUndefined();
  });
});

describe('WebSocket handshakes', () => {
  test.each([
    [
      'as a function URL passes it on, without Upgrade',
      [
        ['Sec-WebSocket-Key', 'dGhlIHNhbXBsZSBub25jZQ=='],
        ['Sec-WebSocket-Version', '13']
      ],
      true
    ],
    ['with the Upgrade header', [['Upgrade', 'websocket']], true],
    ['a plain request', [['Accept', 'text/html']], false]
  ] as const)('%s', (_, headers, expected) => {
    expect(isWebSocketUpgrade(headers as unknown as Array<[string, string]>)).toBe(expected);
  });
});

describe('tunnel names', () => {
  test.each([
    ['my-app', 'my-app'],
    ['My App', 'my-app'],
    ['Čongrády_projekt', 'congrady-projekt'],
    ['--weird--', 'weird'],
    ['a'.repeat(60), 'a'.repeat(40)],
    [`${'a'.repeat(39)}-b`, 'a'.repeat(39)],
    ['日本', '']
  ])('%s → %s', (raw, expected) => {
    expect(sanitizeTunnelName(raw)).toBe(expected);
    if (expected) expect(TUNNEL_NAME_PATTERN.test(expected)).toBe(true);
  });

  test('a name given with --name must already be valid', () => {
    expect(TUNNEL_NAME_PATTERN.test('Game')).toBe(false);
    expect(TUNNEL_NAME_PATTERN.test('game-')).toBe(false);
    expect(TUNNEL_NAME_PATTERN.test('g')).toBe(true);
  });
});

test('a lease is live until it expires', () => {
  const lease = { session: 's', label: 'l', since: 0, expiresAt: 100 };
  expect(isLeaseLive(lease, 99)).toBe(true);
  expect(isLeaseLive(lease, 100)).toBe(false);
  expect(isLeaseLive(undefined, 0)).toBe(false);
});
