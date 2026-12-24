#!/usr/bin/env node
/**
 * AtlasInk — 本地整站一体化预览服务（零外部依赖）
 * 同时托管：
 *   - /         -> apps/portal/web/
 *   - /jade/    -> apps/jade/web/（支持 JADE_DATA_DIR 指向外部底图数据包目录）
 *
 * 用法：
 *   node scripts/serve_site.mjs
 *   node scripts/serve_site.mjs --port 8790
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PORTAL_ROOT = path.join(REPO_ROOT, 'apps', 'portal', 'web');
const JADE_ROOT = path.join(REPO_ROOT, 'apps', 'jade', 'web');
const JADE_DATA_ROOT = process.env.JADE_DATA_DIR
  ? path.resolve(process.env.JADE_DATA_DIR)
  : path.join(JADE_ROOT, 'packs');

function parsePort() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) return Number(args[i + 1]) || 8790;
    if (args[i].startsWith('--port=')) return Number(args[i].slice('--port='.length)) || 8790;
  }
  return Number(process.env.PORT || 8790);
}

const HOST = process.env.HOST || '127.0.0.1';
const PORT = parsePort();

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
  '.bin': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function safeResolve(rootDir, relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '');
  const full = path.resolve(rootDir, clean);
  const normRoot = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  if (full !== rootDir && !full.startsWith(normRoot)) return null;
  return full;
}

function sendFile(res, filePath, headOnly = false) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (headOnly) {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

function sendNotFound(res, pathname, headOnly = false) {
  const safePath = String(pathname || '').replace(/[<>&"']/g, (ch) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
  const title = '页面未找到';
  const desc = `未找到路径 <code>${safePath}</code> 对应的静态资源。`;

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} — AtlasInk</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0e10;color:#ededef;font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;padding:24px;}
    .box{max-width:460px;width:100%;padding:28px;border-radius:16px;background:rgba(22,22,26,.85);border:1px solid rgba(255,255,255,.1);box-shadow:0 18px 48px rgba(0,0,0,.35);}
    .code{font-family:Consolas,monospace;font-size:12px;color:#d4a35a;letter-spacing:.12em;}
    h1{margin:10px 0 10px;font-size:20px;font-weight:600;}
    p{margin:0 0 22px;font-size:14px;line-height:1.7;color:rgba(237,237,239,.72);}
    code{padding:2px 6px;border-radius:6px;background:rgba(255,255,255,.07);font-family:Consolas,monospace;font-size:12.5px;color:#ededef;}
    a{display:inline-flex;align-items:center;height:36px;padding:0 16px;border-radius:8px;background:#3b82f6;color:#fff;text-decoration:none;font-size:13.5px;font-weight:500;}
  </style>
</head>
<body>
  <div class="box">
    <div class="code">HTTP 404 · LOCAL PREVIEW</div>
    <h1>${title}</h1>
    <p>${desc}</p>
    <a href="/">← 返回 AtlasInk 首页</a>
  </div>
</body>
</html>`;
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-cache',
  });
  res.end(headOnly ? undefined : buf);
}

function tryResolveStatic(rootDir, relPath) {
  let candidate = safeResolve(rootDir, relPath || 'index.html');
  if (!candidate) return null;

  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    candidate = path.join(candidate, 'index.html');
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }
  // 兼容 Cloudflare Pages Clean URLs（例如 /modules -> modules.html）
  if (!path.extname(candidate)) {
    const htmlCandidate = `${candidate}.html`;
    if (fs.existsSync(htmlCandidate) && fs.statSync(htmlCandidate).isFile()) {
      return htmlCandidate;
    }
  }
  return null;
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

  const headOnly = method === 'HEAD';

  // /jade 无尾斜杠时 301 重定向至 /jade/，保证相对资源路径正确解析
  if (pathname === '/jade') {
    res.writeHead(301, { Location: '/jade/' });
    res.end();
    return;
  }

  // /jade/packs/* 路由至本地 JADE_DATA_DIR 或默认 apps/jade/web/packs/
  if (pathname.startsWith('/jade/packs/')) {
    const rel = pathname.slice('/jade/packs/'.length);
    const hit = tryResolveStatic(JADE_DATA_ROOT, rel);
    if (hit) {
      sendFile(res, hit, headOnly);
      return;
    }
    sendNotFound(res, pathname, headOnly);
    return;
  }

  // /jade/* 路由至 apps/jade/web/
  if (pathname.startsWith('/jade/')) {
    const rel = pathname.slice('/jade/'.length) || 'index.html';
    const hit = tryResolveStatic(JADE_ROOT, rel);
    if (hit) {
      sendFile(res, hit, headOnly);
      return;
    }
    sendNotFound(res, pathname, headOnly);
    return;
  }

  // 默认路由至 apps/portal/web/
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const hit = tryResolveStatic(PORTAL_ROOT, rel);
  if (hit) {
    sendFile(res, hit, headOnly);
    return;
  }

  sendNotFound(res, pathname, headOnly);
});

server.listen(PORT, HOST, () => {
  console.log('=======================================================');
  console.log(' AtlasInk 本地整站一体化预览服务已启动');
  console.log(`  主站入口 : http://${HOST}:${PORT}/`);
  console.log(`  Jade 入口: http://${HOST}:${PORT}/jade/`);
  console.log(`  Portal 目录 : ${PORTAL_ROOT}`);
  console.log(`  Jade 目录   : ${JADE_ROOT}`);
  console.log(`  底图数据目录: ${JADE_DATA_ROOT}`);
  console.log('  按 Ctrl+C 停止服务');
  console.log('=======================================================');
});
