import { createServer, type Socket } from 'node:net';

/** Ways a download ends before its last byte: the connection closes, or it stays open and sends nothing more. */
export const BROKEN_DOWNLOADS = ['fixed-length', 'chunked', 'stalled'] as const;
export type BrokenDownload = (typeof BROKEN_DOWNLOADS)[number];

/** A server whose `/<broken download>/...` starts a 200 response, sends five bytes and breaks it that way. */
export const startBrokenDownloads = async () => {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', (request) => {
      const kind = /^GET \/([^/ ]+)/.exec(request.toString())?.[1];
      const response =
        kind === 'chunked' ? 'Transfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n' : 'Content-Length: 1000\r\n\r\nhello';
      socket.write(`HTTP/1.1 200 OK\r\nConnection: close\r\n${response}`, () => {
        if (kind !== 'stalled') socket.end();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The fixture server has no TCP port.');
  return {
    url: (kind: BrokenDownload) => `http://127.0.0.1:${address.port}/${kind}/archive`,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  };
};
