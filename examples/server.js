// Copyright (c) 2026 Mamadou Kane Diallo <petitkanediallo@gmail.com>
// SPDX-License-Identifier: MIT
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {openReceiver, acceptMessage} from './sqlite-receiver.js';

const root = new URL('../', import.meta.url);
const files = new Map([['/', ['demo/index.html', 'text/html']], ['/demo/app.js', ['demo/app.js', 'text/javascript']],
  ['/demo/style.css', ['demo/style.css', 'text/css']], ['/src/outbox.js', ['src/outbox.js', 'text/javascript']],
  ['/src/indexeddb.js', ['src/indexeddb.js', 'text/javascript']], ['/src/codec.js', ['src/codec.js', 'text/javascript']]]);
const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"};
export function createDemoServer(db) {
  return createServer(async (req, res) => {
    const json = (status, value) => { res.writeHead(status, {...headers, 'Content-Type': 'application/json'}); res.end(JSON.stringify(value)); };
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.headers.origin && ![`http://localhost:${req.socket.localPort}`, `http://127.0.0.1:${req.socket.localPort}`].includes(req.headers.origin)) return json(403, {error: 'Cross-origin request refused'});
      if (req.method === 'GET' && path === '/_demo/messages') {
        return json(200, db.prepare('SELECT key,body,receipt_id,accepted_at FROM accepted_messages WHERE owner=? ORDER BY accepted_at DESC LIMIT 100').all('demo'));
      }
      if (req.method === 'POST' && path === '/api/messages') {
        let size = 0; const chunks = [];
        for await (const chunk of req) {
          if ((size += chunk.length) > 16_384) return json(413, {error: 'Body too large'});
          chunks.push(chunk);
        }
        let input; try { input = JSON.parse(Buffer.concat(chunks).toString()); } catch { return json(400, {error: 'Invalid JSON'}); }
        // DEMO ONLY: no real accounts. Production must replace this with its
        // verified session, CSRF checks and permission checks on EVERY retry.
        const authenticatedOwner = 'demo';
        if (input?.scope !== authenticatedOwner) return json(403, {error: 'Account scope changed'});
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) return json(400, {error: 'Invalid key'});
        const result = acceptMessage(db, authenticatedOwner, key, input.payload);
        // A deliberate fault AFTER commit demonstrates the ambiguous-ACK case.
        if (result.status === 201 && req.headers['x-demo-drop-ack'] === '1') { req.socket.destroy(); return; }
        return json(result.status, result.data);
      }
      if (req.method === 'GET' && files.has(path)) {
        const [file, type] = files.get(path); const bytes = await readFile(new URL(file, root));
        res.writeHead(200, {...headers, 'Content-Type': type + '; charset=utf-8'}); res.end(bytes); return;
      }
      json(404, {error: 'Not found'});
    } catch { if (!res.destroyed && !res.headersSent) json(500, {error: 'Request failed'}); }
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const port = Number(process.env.PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const db = openReceiver(process.env.DEMO_DB || 'demo-messages.sqlite');
  const server = createDemoServer(db);
  server.listen(port, '127.0.0.1', () => console.log(`Demo (fictional messages only): http://127.0.0.1:${port}`));
  const close = () => { server.close(() => db.close()); server.closeAllConnections(); };
  process.once('SIGINT', close); process.once('SIGTERM', close);
}
