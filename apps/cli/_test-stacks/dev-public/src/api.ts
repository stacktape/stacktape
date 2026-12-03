import { createServer } from 'node:http';

// Answers with what reached the container: through a public URL, the host is `localhost:<port>` and the public address
// is in `x-forwarded-host`.
createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  response.end(
    JSON.stringify({
      service: 'api',
      path: request.url,
      host: request.headers.host ?? null,
      forwardedHost: request.headers['x-forwarded-host'] ?? null
    })
  );
}).listen(Number(process.env.PORT) || 3000, () => {
  console.info('api listening');
});
