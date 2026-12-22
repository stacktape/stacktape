import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { TUNNEL_INGRESS_SOURCE } from './ingress-source';

/**
 * Test support: runs the exact ingress source the endpoint deploys, in this process. The source is written as
 * `index.js` next to a link to the CLI's `node_modules`, where it finds the AWS SDK as it does in the Lambda runtime,
 * and the two globals the Node.js runtime gives response-streaming functions are provided here.
 */

export type StreamMetadata = { statusCode: number; headers?: Record<string, string>; cookies?: string[] };

/** The response stream Lambda passes to a streaming handler, writing to a real HTTP response. */
class ResponseStream extends Writable {
  readonly #response: import('node:http').ServerResponse;

  constructor(response: import('node:http').ServerResponse) {
    super();
    this.#response = response;
  }

  setMetadata({ statusCode, headers = {}, cookies = [] }: StreamMetadata) {
    this.#response.writeHead(statusCode, { ...headers, ...(cookies.length ? { 'set-cookie': cookies } : {}) });
    this.#response.flushHeaders();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    if (this.#response.write(chunk)) callback();
    else this.#response.once('drain', () => callback());
  }

  override _final(callback: (error?: Error | null) => void) {
    if (!this.#response.headersSent) {
      this.#response.writeHead(502, { 'content-type': 'application/json' });
      this.#response.end('Internal Server Error', () => callback());
      return;
    }
    this.#response.end(callback);
  }
}

const installRuntimeGlobals = () => {
  Object.assign(globalThis, {
    awslambda: {
      streamifyResponse: (handler: unknown) => handler,
      HttpResponseStream: {
        // Like the Node.js runtime: the metadata goes out with the first write() call only. end(data) does not call
        // write(), so a response that starts with it has no metadata, which the function URL answers with a 502.
        from: (stream: ResponseStream, metadata: StreamMetadata) => {
          const write = stream.write.bind(stream);
          let first = true;
          stream.write = ((chunk: unknown, ...rest: unknown[]) => {
            if (first) {
              first = false;
              stream.setMetadata(metadata);
            }
            return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
          }) as typeof stream.write;
          return stream;
        }
      }
    }
  });
};

export type IngressModule = {
  handler: (event: unknown, responseStream: Writable) => Promise<void>;
  toRequest: (event: unknown) => { meta: Record<string, unknown>; body: Buffer };
  encodeRequestMessages: (input: {
    id: string;
    session: string;
    queuedAt: number;
    meta: Record<string, unknown>;
    body: Buffer;
  }) => string[];
  toMetadata: (item: Record<string, AttributeValue>) => StreamMetadata;
};

const cliNodeModules = join(dirname(fileURLToPath(import.meta.url)), '../../../node_modules');

/**
 * Loads a fresh copy of the ingress. `environment` is set on `process.env` first, because the module creates its AWS
 * clients when it loads, as it does in Lambda.
 */
export const loadIngress = async (environment: Record<string, string> = {}) => {
  const directory = await mkdtemp(join(tmpdir(), 'stp-tunnel-ingress-'));
  await writeFile(join(directory, 'index.js'), TUNNEL_INGRESS_SOURCE);
  await symlink(cliNodeModules, join(directory, 'node_modules'), 'dir');
  Object.assign(process.env, environment);
  installRuntimeGlobals();
  const ingress = createRequire(join(directory, 'index.js'))(join(directory, 'index.js')) as IngressModule;
  return { ingress, cleanup: () => rm(directory, { recursive: true, force: true }) };
};

/** A function URL event (payload format 2.0) for a request as the function URL receives it. */
export const toFunctionUrlEvent = ({
  request,
  body,
  sourceIp,
  domainName
}: {
  request: IncomingMessage;
  body: Buffer;
  sourceIp: string;
  domainName: string;
}) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const headers: Record<string, string> = {};
  let cookies: string[] | undefined;
  for (let index = 0; index + 1 < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index].toLowerCase();
    const value = request.rawHeaders[index + 1];
    // Like the function URL, which drops these before the function sees the request.
    if (name === 'upgrade' || name === 'connection') continue;
    if (name === 'cookie') cookies = [...(cookies ?? []), ...value.split(/;\s*/)];
    else if (name === 'host') headers.host = domainName;
    else headers[name] = headers[name] === undefined ? value : `${headers[name]},${value}`;
  }
  const rawQueryString = (request.url ?? '').includes('?') ? (request.url ?? '').split('?').slice(1).join('?') : '';
  return {
    version: '2.0',
    rawPath: url.pathname,
    rawQueryString,
    headers,
    ...(cookies ? { cookies } : {}),
    requestContext: { domainName, http: { method: request.method, path: url.pathname, sourceIp } },
    ...(body.length ? { body: body.toString('base64'), isBase64Encoded: true } : { isBase64Encoded: false })
  };
};

/** A local stand-in for the function URL in front of the ingress: one event per HTTP request, streamed responses. */
export const serveFunctionUrl = async ({
  ingress,
  sourceIp = '203.0.113.7',
  domainName = 'abcdefghijklmnop.lambda-url.eu-west-1.on.aws'
}: {
  ingress: IngressModule;
  sourceIp?: string;
  domainName?: string;
}) => {
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const event = toFunctionUrlEvent({ request, body: Buffer.concat(chunks), sourceIp, domainName });
    const stream = new ResponseStream(response);
    try {
      await ingress.handler(event, stream);
    } catch (error) {
      if (!response.headersSent) response.writeHead(500);
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  };
};
