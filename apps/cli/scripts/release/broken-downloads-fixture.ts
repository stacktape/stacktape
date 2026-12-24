import { createServer, type Socket } from 'node:net';

/**
 * Ways a download fails: the connection closes before the last byte, or stays open and sends nothing more, the response
 * redirects to itself, or its length is not a number, as after a proxy that joined two headers.
 */
export const BROKEN_DOWNLOADS = ['fixed-length', 'chunked', 'stalled', 'redirected', 'invalid-length'] as const;
export type BrokenDownload = (typeof BROKEN_DOWNLOADS)[number];

/** A server whose `/<broken download>/...` answers in that way, after five bytes where the response has a body. */
export const startBrokenDownloads = async () => {
  const sockets = new Set<Socket>();
  const urlOf = (kind: BrokenDownload) => {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('The fixture server has no TCP port.');
    return `http://127.0.0.1:${address.port}/${kind}/archive`;
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', (request) => {
      const kind = /^GET \/([^/ ]+)/.exec(request.toString())?.[1];
      const response =
        {
          redirected: `302 Found\r\nLocation: ${urlOf('redirected')}\r\nContent-Length: 0\r\n\r\n`,
          chunked: '200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n',
          'invalid-length': '200 OK\r\nContent-Length: 5, 5\r\n\r\nhello'
        }[kind ?? ''] ?? '200 OK\r\nContent-Length: 1000\r\n\r\nhello';
      socket.write(`HTTP/1.1 ${response.replace('\r\n', '\r\nConnection: close\r\n')}`, () => {
        if (kind !== 'stalled') socket.end();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: urlOf,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  };
};
