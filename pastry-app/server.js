#!/usr/bin/env node
/** Точка входа: HTTP-сервер приложения кондитерского цеха. */
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './src/db.js';
import { serveStatic } from './src/http.js';
import { buildRouter, handleApi, ensureDefaults } from './src/api.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '0.0.0.0';

const db = getDb();
ensureDefaults(db);
const router = buildRouter(db);

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(db, router, req, res, url);
    if (!serveStatic(PUBLIC_DIR, req, res, url.pathname)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено');
    }
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Внутренняя ошибка');
  }
});

server.listen(PORT, HOST, () => {
  const addrs = ['localhost'];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list || []) if (net.family === 'IPv4' && !net.internal) addrs.push(net.address);
  }
  console.log('Кондитерский цех — учёт запущен:');
  for (const a of addrs) console.log(`  http://${a}:${PORT}`);
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) {
    console.log('\nПервый запуск: откройте адрес выше и создайте администратора.');
    console.log('Либо заполните демо-данными: npm run seed');
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(); try { db.close(); } catch {} process.exit(0); });
}
