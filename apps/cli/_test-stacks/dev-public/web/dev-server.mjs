// A stand-in for a framework dev server: it serves a page that calls `api` at the URL dev mode injected, and that URL
// itself at `/config`, so the canary can compare it with the public URL of `api`.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.env.PORT);
createServer((request, response) => {
  if (request.url === '/config') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ apiUrl: process.env.API_URL ?? null }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end(
    readFileSync(new URL('./index.html', import.meta.url), 'utf8').replace('__API_URL__', process.env.API_URL ?? '')
  );
}).listen(port, process.env.HOST || '127.0.0.1', () => {
  console.info(`web listening on http://localhost:${port}`);
});
