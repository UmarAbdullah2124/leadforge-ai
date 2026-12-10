import { createServer as tcpServer, connect } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { once } from 'node:events';

function relay(port, host, target) {
  const server = tcpServer(local => {
    const upstream = connect(target, host);
    local.on('error', () => upstream.destroy());
    upstream.on('error', () => local.destroy());
    local.on('close', () => upstream.destroy());
    upstream.on('close', () => local.destroy());
    local.pipe(upstream).pipe(local);
  });
  server.listen(port, '127.0.0.1');
  return once(server, 'listening').then(() => server.unref());
}

const auth = httpServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', process.env.APP_ORIGIN);
  response.setHeader('Access-Control-Allow-Headers', 'authorization,apikey,x-client-info,x-supabase-api-version,content-type');
  response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
  if (!request.url?.startsWith('/auth/v1/')) { response.writeHead(404).end(); return; }
  try {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const headers = new Headers();
    for (const key of ['authorization', 'content-type', 'x-supabase-api-version']) {
      if (request.headers[key]) headers.set(key, request.headers[key]);
    }
    const upstream = await fetch('http://auth:9999' + request.url.slice('/auth/v1'.length), {
      method: request.method, headers, body: body.length ? Buffer.concat(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json' });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  } catch { response.writeHead(502).end(); }
});
auth.listen(5085, '0.0.0.0');
await Promise.all([once(auth, 'listening').then(() => auth.unref()), relay(56432, 'db', 5432), relay(56434, 'storage', 5000)]);
