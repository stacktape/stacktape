import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import {
  SSR_ORIGIN_GRACE_UNTIL_ENV,
  SSR_ORIGIN_SECRET_ENV,
  SSR_ORIGIN_VERIFY_HEADER,
  SSR_ORIGINAL_URI_HEADER
} from './constants';
import { createServerWrapper, getPassthroughWrapperSource, getServerWrapperSource } from './ssr-web-shared';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { force: true, recursive: true })));
  roots.length = 0;
});

const createRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-ssr-web-'));
  roots.push(root);
  return root;
};

// The application at the framework boundary echoes what it received; `/pixel` answers with binary bytes. Remix's
// `createRequestHandler` is the one framework call the web-fetch wrapper makes, so the fixture supplies it.
const pixel = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);
const echoApplications = {
  'node-http': {
    handlerFileName: 'server.mjs',
    files: {
      'server.mjs': `export default (request, response) => {
        const chunks = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => {
          if (request.url.startsWith("/empty")) {
            response.statusCode = 204;
            return response.end();
          }
          if (request.url.startsWith("/redirect")) {
            response.statusCode = 303;
            response.setHeader("location", "/signed-in");
            response.setHeader("content-type", "text/html");
            response.setHeader("set-cookie", "session=new; Path=/; HttpOnly");
            return response.end();
          }
          if (request.url === "/pixel") {
            response.setHeader("content-type", "image/png");
            return response.end(Buffer.from(${JSON.stringify([...pixel])}));
          }
          response.setHeader("content-type", "application/json");
          response.setHeader("set-cookie", ["session=new; Path=/; HttpOnly", "theme=dark; Path=/"]);
          response.end(JSON.stringify({
            method: request.method,
            url: (request.socket.encrypted ? "https" : "http") + "://" + request.headers.host + request.url,
            cookie: request.headers.cookie,
            body: Buffer.concat(chunks).toString("utf8")
          }));
        });
      };`
    }
  },
  'web-fetch': {
    handlerFileName: 'index.js',
    files: {
      'node_modules/@remix-run/node/package.json': '{"name":"@remix-run/node","type":"module","main":"index.js"}',
      'node_modules/@remix-run/node/index.js':
        'export const createRequestHandler = (build) => (request) => build.default(request);',
      'index.js': `export default async (request) => {
        if (new URL(request.url).pathname === "/pixel") {
          return new Response(Buffer.from(${JSON.stringify([...pixel])}), { headers: { "content-type": "image/png" } });
        }
        const headers = new Headers({ "content-type": "application/json" });
        headers.append("set-cookie", "session=new; Path=/; HttpOnly");
        headers.append("set-cookie", "theme=dark; Path=/");
        return new Response(JSON.stringify({
          method: request.method,
          url: request.url,
          cookie: request.headers.get("cookie"),
          body: await request.text()
        }), { headers });
      };`
    }
  }
} as const;

// What a function URL or HTTP API sends: the method only in requestContext, cookies outside the headers, the
// body base64-encoded and the public host in x-forwarded-host.
const httpApiEvent = (method: string, rawPath: string, body?: string) => ({
  version: '2.0',
  rawPath,
  rawQueryString: 'q=red%20apple',
  cookies: ['session=abc', 'theme=light'],
  headers: {
    host: 'internal.lambda-url.example',
    'x-forwarded-host': 'public.example.com',
    'x-forwarded-proto': 'https',
    'content-type': 'application/x-www-form-urlencoded'
  },
  requestContext: { http: { method } },
  ...(body === undefined ? {} : { body: Buffer.from(body).toString('base64'), isBase64Encoded: true })
});

describe('SSR Lambda wrappers', () => {
  test.each(['node-http', 'web-fetch'] as const)(
    '%s passes an HTTP API v2 request through intact and answers in the v2 shape',
    async (wrapperType) => {
      const root = await createRoot();
      const application = echoApplications[wrapperType];
      await Promise.all(
        Object.entries(application.files).map(async ([path, contents]) => {
          await mkdir(dirname(join(root, 'server-function', path)), { recursive: true });
          await writeFile(join(root, 'server-function', path), contents);
        })
      );
      await createServerWrapper({ distFolderPath: root, handlerFileName: application.handlerFileName, wrapperType });
      const { handler } = await import(
        `${pathToFileURL(join(root, 'server-function', 'index-wrap.mjs')).href}?test=${Date.now()}`
      );
      const response = await handler(httpApiEvent('POST', '/orders/42', 'item=caf%C3%A9&qty=2'));
      expect(response.statusCode).toBe(200);
      expect(response.cookies).toEqual(['session=new; Path=/; HttpOnly', 'theme=dark; Path=/']);
      expect(response.multiValueHeaders).toBeUndefined();
      expect(JSON.parse(response.body)).toEqual({
        method: 'POST',
        url: 'https://public.example.com/orders/42?q=red%20apple',
        cookie: 'session=abc; theme=light',
        body: 'item=caf%C3%A9&qty=2'
      });

      // Function URLs pass text bodies such as JSON through unencoded.
      const json = await handler({ ...httpApiEvent('PUT', '/orders/42'), body: '{"qty":3}', isBase64Encoded: false });
      expect(JSON.parse(json.body)).toMatchObject({ method: 'PUT', body: '{"qty":3}' });

      const image = await handler({ ...httpApiEvent('GET', '/pixel'), rawQueryString: '' });
      expect(image.isBase64Encoded).toBe(true);
      expect(Buffer.from(image.body, 'base64')).toEqual(pixel);
    }
  );

  test('drops the encoding of a response fetch already decompressed', async () => {
    const root = await createRoot();
    const serverFunctionPath = join(root, 'server-function');
    await mkdir(serverFunctionPath, { recursive: true });
    await writeFile(
      join(serverFunctionPath, 'server.mjs'),
      `import { gzipSync } from "node:zlib";
       export default (request, response) => {
         const body = gzipSync("compressed body");
         response.setHeader("content-type", "text/plain");
         response.setHeader("content-encoding", "gzip");
         response.setHeader("connection", "keep-alive");
         response.setHeader("content-length", String(body.length));
         response.end(body);
       };`
    );
    await createServerWrapper({
      distFolderPath: root,
      handlerFileName: 'server.mjs',
      wrapperType: 'node-http'
    });
    const wrapperUrl = `${pathToFileURL(join(serverFunctionPath, 'index-wrap.mjs')).href}?test=${Date.now()}`;
    const { handler } = await import(wrapperUrl);

    const response = await handler({
      version: '2.0',
      requestContext: { http: { method: 'GET' } },
      rawPath: '/',
      rawQueryString: '',
      headers: { host: 'internal.lambda-url.example' }
    });

    expect(response.body).toBe('compressed body');
    expect(response.isBase64Encoded).toBe(false);
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers['content-length']).toBeUndefined();
    expect(response.headers.connection).toBeUndefined();
  });
});

const writeEchoApplication = async (root: string) => {
  const application = echoApplications['node-http'];
  await Promise.all(
    Object.entries(application.files).map(async ([path, contents]) => {
      await mkdir(dirname(join(root, 'server-function', path)), { recursive: true });
      await writeFile(join(root, 'server-function', path), contents);
    })
  );
  await createServerWrapper({
    distFolderPath: root,
    handlerFileName: application.handlerFileName,
    wrapperType: 'node-http'
  });
};

/** Imports a wrapper with the given environment. The wrappers read it once, when they load. */
const importWithEnvironment = async (path: string, environment: Record<string, string>) => {
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  try {
    return await import(`${pathToFileURL(path).href}?test=${Date.now()}-${Math.random()}`);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

const withHeaders = (event: ReturnType<typeof httpApiEvent>, headers: Record<string, string>) => ({
  ...event,
  headers: { ...event.headers, ...headers }
});

// Lambda gives a function a full CPU while it initialises, and only the function's share of one during a request.
describe('SSR application loading', () => {
  const handlerFileName = 'app.mjs';
  test.each([
    ['passthrough', getServerWrapperSource({ handlerFileName, wrapperType: 'passthrough' })],
    ['streaming passthrough', getPassthroughWrapperSource({ handlerFileName, streaming: true })],
    ['node-http', getServerWrapperSource({ handlerFileName, wrapperType: 'node-http' })],
    ['web-fetch', getServerWrapperSource({ handlerFileName, wrapperType: 'web-fetch' })]
  ])(
    'the %s wrapper loads the application before the first request, which reports a failed load',
    async (_, source) => {
      const root = await createRoot();
      const files = {
        ...echoApplications['web-fetch'].files,
        'index-wrap.mjs': source,
        [handlerFileName]: `import { writeFileSync } from "node:fs";
        writeFileSync(new URL("./loaded", import.meta.url), "");
        throw new Error("DATABASE_URL is not set");`
      };
      await Promise.all(
        Object.entries(files).map(async ([path, contents]) => {
          await mkdir(dirname(join(root, path)), { recursive: true });
          await writeFile(join(root, path), contents);
        })
      );
      const { handler } = await importWithEnvironment(join(root, 'index-wrap.mjs'), {});
      expect(existsSync(join(root, 'loaded'))).toBe(true);
      await expect(handler(httpApiEvent('GET', '/'), new PassThrough())).rejects.toThrow('DATABASE_URL is not set');
    }
  );

  test('a failure that happens only once is reported by the first accepted request, and the next one succeeds', async () => {
    const root = await createRoot();
    await writeFile(
      join(root, 'index-wrap.mjs'),
      getServerWrapperSource({ handlerFileName: 'server.mjs', wrapperType: 'node-http' })
    );
    await writeFile(
      join(root, 'server.mjs'),
      `import { Server } from "node:http";
      const listen = Server.prototype.listen;
      Server.prototype.listen = function () {
        Server.prototype.listen = listen;
        queueMicrotask(() => this.emit("error", new Error("listen EMFILE")));
        return this;
      };
      ${echoApplications['node-http'].files['server.mjs']}`
    );
    const { handler } = await importWithEnvironment(join(root, 'index-wrap.mjs'), {
      [SSR_ORIGIN_SECRET_ENV]: 'expected-secret'
    });
    const accepted = () => withHeaders(httpApiEvent('GET', '/'), { [SSR_ORIGIN_VERIFY_HEADER]: 'expected-secret' });

    expect((await handler(httpApiEvent('GET', '/'))).statusCode).toBe(403);
    await expect(handler(accepted())).rejects.toThrow('listen EMFILE');
    expect((await handler(accepted())).statusCode).toBe(200);
  });
});

describe('SSR origin verification', () => {
  test('rejects requests without the CDN secret and restores the path CloudFront rewrote for the bucket', async () => {
    const root = await createRoot();
    await writeEchoApplication(root);
    const { handler } = await importWithEnvironment(join(root, 'server-function', 'index-wrap.mjs'), {
      [SSR_ORIGIN_SECRET_ENV]: 'expected-secret'
    });

    expect((await handler(httpApiEvent('GET', '/orders'))).statusCode).toBe(403);
    expect(
      (await handler(withHeaders(httpApiEvent('GET', '/orders'), { [SSR_ORIGIN_VERIFY_HEADER]: 'other-secret' })))
        .statusCode
    ).toBe(403);

    const response = await handler(
      withHeaders(httpApiEvent('GET', '/blog/new-post/index.html'), {
        [SSR_ORIGIN_VERIFY_HEADER.toUpperCase()]: 'expected-secret',
        [SSR_ORIGINAL_URI_HEADER]: '/blog/new-post'
      })
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).url).toBe('https://public.example.com/blog/new-post?q=red%20apple');
  });

  test('lets requests without the secret through until the switch-over grace period ends', async () => {
    const root = await createRoot();
    await writeEchoApplication(root);
    const wrapperPath = join(root, 'server-function', 'index-wrap.mjs');
    const during = await importWithEnvironment(wrapperPath, {
      [SSR_ORIGIN_SECRET_ENV]: 'expected-secret',
      [SSR_ORIGIN_GRACE_UNTIL_ENV]: String(Date.now() + 60_000)
    });
    expect((await during.handler(httpApiEvent('GET', '/'))).statusCode).toBe(200);
    expect(
      (await during.handler(withHeaders(httpApiEvent('GET', '/'), { [SSR_ORIGIN_VERIFY_HEADER]: 'other-secret' })))
        .statusCode
    ).toBe(403);

    // A second copy, since a module reads its environment only once.
    const laterWrapperPath = join(root, 'server-function', 'index-wrap-later.mjs');
    await copyFile(wrapperPath, laterWrapperPath);
    const after = await importWithEnvironment(laterWrapperPath, {
      [SSR_ORIGIN_SECRET_ENV]: 'expected-secret',
      [SSR_ORIGIN_GRACE_UNTIL_ENV]: String(Date.now() - 1)
    });
    expect((await after.handler(httpApiEvent('GET', '/'))).statusCode).toBe(403);
  });
});

const streamedBody = (response: { chunks: Buffer[] }) => Buffer.concat(response.chunks);

describe('SSR response streaming', () => {
  type StreamedResponse = { metadata: unknown; sent: boolean; chunks: Buffer[]; ended: Promise<void> };

  /**
   * The parts of the Lambda Node.js runtime's `awslambda` global the wrappers use. Like the runtime, the stream sends
   * the status and headers on its first `write()` call only: `end(chunk)` alone sends nothing, and Lambda answers 502.
   */
  const installLambdaStreamingRuntime = () => {
    const responses: StreamedResponse[] = [];
    (globalThis as { awslambda?: unknown }).awslambda = {
      streamifyResponse: (handler: unknown) => handler,
      HttpResponseStream: {
        from: (stream: PassThrough, metadata: unknown) => {
          const response: StreamedResponse = {
            metadata,
            sent: false,
            chunks: [],
            ended: new Promise((resolve) => stream.on('end', () => resolve()))
          };
          stream.on('data', (chunk: Buffer) => response.chunks.push(chunk));
          const write = stream.write.bind(stream);
          stream.write = ((...args: Parameters<PassThrough['write']>) => {
            response.sent = true;
            return write(...args);
          }) as PassThrough['write'];
          responses.push(response);
          return stream;
        }
      }
    };
    return responses;
  };

  afterEach(() => {
    delete (globalThis as { awslambda?: unknown }).awslambda;
  });

  test('the Node HTTP wrapper streams the framework response through the Lambda response stream', async () => {
    const responses = installLambdaStreamingRuntime();
    const root = await createRoot();
    await writeEchoApplication(root);
    const { handler } = await importWithEnvironment(join(root, 'server-function', 'index-wrap.mjs'), {});
    await handler(httpApiEvent('POST', '/orders/42', 'qty=2'), new PassThrough());
    await responses[0]!.ended;
    expect(responses[0]!.metadata).toMatchObject({
      statusCode: 200,
      cookies: ['session=new; Path=/; HttpOnly', 'theme=dark; Path=/']
    });
    expect(responses[0]!.sent).toBe(true);
    expect(JSON.parse(Buffer.concat(responses[0]!.chunks).toString())).toMatchObject({
      method: 'POST',
      body: 'qty=2'
    });
  });

  test('a streaming passthrough wrapper checks the request and hands the stream to the wrapped handler', async () => {
    const responses = installLambdaStreamingRuntime();
    const root = await createRoot();
    await writeFile(
      join(root, 'index.mjs'),
      'export const handler = async (event, responseStream) => { responseStream.end("streamed " + event.rawPath); };'
    );
    await writeFile(
      join(root, 'index-wrap.mjs'),
      getPassthroughWrapperSource({ handlerFileName: 'index.mjs', streaming: true })
    );
    const { handler } = await importWithEnvironment(join(root, 'index-wrap.mjs'), {
      [SSR_ORIGIN_SECRET_ENV]: 'expected-secret'
    });

    await handler(httpApiEvent('GET', '/page'), new PassThrough());
    await responses[0]!.ended;
    expect(responses[0]!.metadata).toMatchObject({ statusCode: 403 });
    expect(responses[0]!.sent).toBe(true);

    const passed = new PassThrough();
    const chunks: Buffer[] = [];
    passed.on('data', (chunk: Buffer) => chunks.push(chunk));
    const ended = new Promise((resolve) => passed.on('end', resolve));
    await handler(withHeaders(httpApiEvent('GET', '/page'), { [SSR_ORIGIN_VERIFY_HEADER]: 'expected-secret' }), passed);
    await ended;
    expect(Buffer.concat(chunks).toString()).toBe('streamed /page');
  });

  test('a response without a body still sends its status, and a forbidden request gets 403', async () => {
    const responses = installLambdaStreamingRuntime();
    const root = await createRoot();
    await writeEchoApplication(root);
    const { handler } = await importWithEnvironment(join(root, 'server-function', 'index-wrap.mjs'), {
      [SSR_ORIGIN_SECRET_ENV]: 'expected-secret'
    });
    await handler(
      withHeaders(httpApiEvent('GET', '/empty'), { [SSR_ORIGIN_VERIFY_HEADER]: 'expected-secret' }),
      new PassThrough()
    );
    await responses[0]!.ended;
    expect(responses[0]!.metadata).toMatchObject({ statusCode: 204 });
    expect(responses[0]!.sent).toBe(true);

    await handler(httpApiEvent('GET', '/empty'), new PassThrough());
    await responses[1]!.ended;
    expect(responses[1]!.metadata).toMatchObject({ statusCode: 403 });
    expect(responses[1]!.sent).toBe(true);
  });

  test('a redirect with an empty body keeps its status, location and cookies', async () => {
    const responses = installLambdaStreamingRuntime();
    const root = await createRoot();
    await writeEchoApplication(root);
    const { handler } = await importWithEnvironment(join(root, 'server-function', 'index-wrap.mjs'), {});
    await handler(withHeaders(httpApiEvent('POST', '/redirect'), { 'accept-encoding': 'br, gzip' }), new PassThrough());
    await responses[0]!.ended;
    expect(responses[0]!.metadata).toMatchObject({
      statusCode: 303,
      headers: { location: '/signed-in' },
      cookies: ['session=new; Path=/; HttpOnly']
    });
    expect((responses[0]!.metadata as { headers: Record<string, string> }).headers['content-encoding']).toBeUndefined();
    expect(responses[0]!.sent).toBe(true);
    expect(Buffer.concat(responses[0]!.chunks).length).toBe(0);
  });

  // CloudFront compresses only responses with a known length, so the wrapper compresses streamed text itself.
  test('streamed text is compressed in the encoding the CDN asks for, binary responses are not', async () => {
    const responses = installLambdaStreamingRuntime();
    const root = await createRoot();
    await writeEchoApplication(root);
    const { handler } = await importWithEnvironment(join(root, 'server-function', 'index-wrap.mjs'), {});

    await handler(withHeaders(httpApiEvent('GET', '/br'), { 'accept-encoding': 'br,gzip' }), new PassThrough());
    await handler(withHeaders(httpApiEvent('GET', '/gzip'), { 'accept-encoding': 'gzip' }), new PassThrough());
    await handler(httpApiEvent('GET', '/plain'), new PassThrough());
    await handler(
      withHeaders({ ...httpApiEvent('GET', '/pixel'), rawQueryString: '' }, { 'accept-encoding': 'br,gzip' }),
      new PassThrough()
    );
    await Promise.all(responses.map(({ ended }) => ended));

    const [brotli, gzip, plain, image] = responses as [
      StreamedResponse,
      StreamedResponse,
      StreamedResponse,
      StreamedResponse
    ];
    expect(brotli.metadata).toMatchObject({ headers: { 'content-encoding': 'br', vary: 'accept-encoding' } });
    expect(JSON.parse(brotliDecompressSync(streamedBody(brotli)).toString()).url).toEndWith('/br?q=red%20apple');
    expect(gzip.metadata).toMatchObject({ headers: { 'content-encoding': 'gzip' } });
    expect(JSON.parse(gunzipSync(streamedBody(gzip)).toString()).url).toEndWith('/gzip?q=red%20apple');
    expect((plain.metadata as { headers: Record<string, string> }).headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(streamedBody(plain).toString()).url).toEndWith('/plain?q=red%20apple');
    expect((image.metadata as { headers: Record<string, string> }).headers['content-encoding']).toBeUndefined();
    expect(streamedBody(image)).toEqual(pixel);
  });

  // Nitro builds the request URL from Host, which holds the function URL's host.
  test('a passthrough wrapper hands the wrapped handler the public host', async () => {
    const root = await createRoot();
    await writeFile(join(root, 'index.mjs'), 'export const handler = async (event) => ({ host: event.headers.host });');
    await writeFile(join(root, 'index-wrap.mjs'), getPassthroughWrapperSource({ handlerFileName: 'index.mjs' }));
    const { handler } = await importWithEnvironment(join(root, 'index-wrap.mjs'), {});
    expect(await handler(httpApiEvent('GET', '/'))).toEqual({ host: 'public.example.com' });
  });

  test('invocations that are not HTTP requests, such as a warmer, skip the origin check', async () => {
    const root = await createRoot();
    await writeFile(join(root, 'index.mjs'), 'export const handler = async (event) => ({ warmed: event.type });');
    await writeFile(join(root, 'index-wrap.mjs'), getPassthroughWrapperSource({ handlerFileName: 'index.mjs' }));
    const { handler } = await importWithEnvironment(join(root, 'index-wrap.mjs'), {
      [SSR_ORIGIN_SECRET_ENV]: 'expected-secret'
    });
    expect(await handler({ type: 'warmer', warmerId: 'w1' })).toEqual({ warmed: 'warmer' });
    expect((await handler(httpApiEvent('GET', '/'))).statusCode).toBe(403);
  });
});
