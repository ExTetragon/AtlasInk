#!/usr/bin/env node
/**
 * AtlasInk Portal — 独立本地预览服务（零外部依赖，默认 127.0.0.1:8792）
 * 仅托管 apps/portal/web/，如需同时联调 /jade/ 请使用仓库根目录 scripts/serve_site.mjs。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_ROOT = path.resolve(__dirname, '..', 'web');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8792);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function safeResolve(rootDir, relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '');
  const full = path.resolve(rootDir, clean);
  const normRoot = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  if (full !== rootDir && !full.startsWith(normRoot)) return null;
  return full;
}

const server = http.createServer((req, res) => {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let pathname = '/';
  try {
    const u = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
    pathname = decodeURIComponent(u.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  let target = safeResolve(WEB_ROOT, rel);
  if (target && fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }
  if (target && !fs.existsSync(target) && !path.extname(target)) {
    const htmlAlt = `${target}.html`;
    if (fs.existsSync(htmlAlt)) target = htmlAlt;
  }

  if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const stat = fs.statSync(target);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(target).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`AtlasInk Portal 独立预览服务已启动: http://${HOST}:${PORT}/`);
});
