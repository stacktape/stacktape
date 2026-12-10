import { createServer } from 'node:http';
import { acceptWebSocket } from './websocket';

// Answers with what reached the container: through a public URL, the host is `localhost:<port>` and the public address
// is in `x-forwarded-host`. `/ws` is a WebSocket that greets and echoes, for public URLs with `--websockets`.
const server = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  response.end(
    JSON.stringify({
      service: 'api',
      path: request.url,
      host: request.headers.host ?? null,
      forwardedHost: request.headers['x-forwarded-host'] ?? null
    })
  );
});
server.on('upgrade', (request, socket) => {
  if (!request.url?.startsWith('/ws')) {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  acceptWebSocket(request, socket, {
    greeting: 'hello from api',
    answer: (message, binary) => (binary ? message : `echo ${message.toString('utf8')}`)
  });
});
server.listen(Number(process.env.PORT) || 3000, () => {
  console.info('api listening');
});
