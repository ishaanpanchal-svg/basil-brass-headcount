// Local stand-in for Vercel: serves /public and routes /api/* to the same handlers. Run: npm run dev
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.svg': 'image/svg+xml', '.png': 'image/png' };
const port = Number(process.env.PORT) || 3000;

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      const mod = await import(`../api/${url.pathname.slice(5).replace(/[^a-z-]/g, '')}.js`);
      const handler = mod[req.method];
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
      const r = handler ? await handler(new Request(url, { method: req.method, headers: req.headers, body, duplex: 'half' })) : new Response('Method not allowed', { status: 405 });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    let p = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    if (!extname(p)) p += '.html';
    const file = await readFile(new URL(`../public${p}`, import.meta.url));
    res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' });
    res.end(file);
  } catch {
    res.writeHead(404); res.end('Not found');
  }
}).listen(port, () => console.log(`http://localhost:${port}`));
