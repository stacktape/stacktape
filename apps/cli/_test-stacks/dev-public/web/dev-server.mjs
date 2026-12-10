// A stand-in for a framework dev server: it serves a page that calls `api` at the URL dev mode injected, and that URL
// itself at `/config`, so the canary can compare it with the public URL of `api`. Like Vite, it holds a hot reload
// WebSocket (`/__hmr`, which greets with `connected`), and `/crash` makes it exit, as a dev server that crashed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.env.PORT);
const server = createServer((request, response) => {
  if (request.url === '/config') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ apiUrl: process.env.API_URL ?? null }));
    return;
  }
  if (request.url === '/crash') {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('exiting', () => process.exit(1));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end(
    readFileSync(new URL('./index.html', import.meta.url), 'utf8').replace('__API_URL__', process.env.API_URL ?? '')
  );
});
// The hot reload socket: the handshake and one text frame, which is all a browser needs to see it connected.
server.on('upgrade', (request, socket) => {
  const key = request.headers['sec-websocket-key'];
  if (request.url !== '/__hmr' || typeof key !== 'string') {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  socket.write(Buffer.concat([Buffer.from([0x81, 9]), Buffer.from('connected')]));
  socket.on('error', () => socket.destroy());
  socket.on('data', () => {});
});
server.listen(port, process.env.HOST || '127.0.0.1', () => {
  console.info(`web listening on http://localhost:${port}`);
});
