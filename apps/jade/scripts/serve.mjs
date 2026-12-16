import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.resolve(PROJECT_ROOT, 'web');
// 支持通过环境变量 JADE_DATA_DIR 指向仓库外的独立底图数据目录（实现代码与大型 GIS 数据物理分离）
const DATA_ROOT = process.env.JADE_DATA_DIR
  ? path.resolve(process.env.JADE_DATA_DIR)
  : path.resolve(WEB_ROOT, 'packs');
const EXPORT_OUT_DIR = path.resolve(PROJECT_ROOT, 'exports');
const PORT = Number(process.env.PORT || 8791);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bin':  'application/octet-stream',
  '.svg':  'image/svg+xml',
  '.ttf':  'font/ttf',
  '.otf':  'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const exportJobs = new Map();

function safeResolve(rootDir, relPath) {
  const full = path.resolve(rootDir, relPath);
  const normRoot = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  if (full !== rootDir && !full.startsWith(normRoot)) return null;
  return full;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

function readRequestBuffer(req, maxBytes = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('单块数据过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function findPythonForStitch() {
  const candidates = [
    process.env.JADE_PYTHON,
    'C:\\Program Files\\ArcGIS\\Pro\\bin\\Python\\envs\\arcgispro-py3\\python.exe',
    'python',
  ].filter(Boolean);
  for (const p of candidates) {
    if (p === 'python' || fs.existsSync(p)) return p;
  }
  return null;
}

function stitchTilesOnDisk(job) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(EXPORT_OUT_DIR, { recursive: true });
    const ext = job.format === 'png' ? 'png' : 'jpg';
    const safePrefix = String(job.filePrefix || 'AtlasInk_Jade').replace(/[\\/:*?"<>|]/g, '_');
    const outName = `${safePrefix}_${job.width}x${job.height}_${Date.now().toString(36)}.${ext}`;
    const outPath = path.join(EXPORT_OUT_DIR, outName);
    const metaPath = path.join(job.tmpDir, 'job.json');
    fs.writeFileSync(metaPath, JSON.stringify({
      width: job.width,
      height: job.height,
      format: job.format,
      quality: Math.round((job.quality || 0.9) * 100),
      transparent: Boolean(job.transparent),
      bgHex: job.bgHex || '#0e0e10',
      outPath,
      tiles: job.tiles,
    }, null, 2), 'utf-8');

    const pyExe = findPythonForStitch();
    const pyScript = path.join(job.tmpDir, 'stitch.py');
    fs.writeFileSync(pyScript, `
import json, sys
from pathlib import Path
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
meta = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
w, h = int(meta['width']), int(meta['height'])
mode = 'RGBA' if meta['format'] == 'png' else 'RGB'
if mode == 'RGBA':
    canvas = Image.new('RGBA', (w, h), (0, 0, 0, 0))
else:
    hx = meta.get('bgHex', '#0e0e10').lstrip('#')
    bg = tuple(int(hx[i:i+2], 16) for i in (0, 2, 4)) if len(hx) == 6 else (14, 14, 16)
    canvas = Image.new('RGB', (w, h), bg)
for t in meta['tiles']:
    im = Image.open(t['path'])
    if mode == 'RGBA':
        im = im.convert('RGBA')
        canvas.paste(im, (int(t['x']), int(t['y'])))
    else:
        if im.mode == 'RGBA':
            bg_tile = Image.new('RGB', im.size, bg)
            bg_tile.paste(im, mask=im.split()[3])
            canvas.paste(bg_tile, (int(t['x']), int(t['y'])))
        else:
            canvas.paste(im.convert('RGB'), (int(t['x']), int(t['y'])))
    im.close()
out_path = Path(meta['outPath'])
if meta['format'] == 'png':
    canvas.save(out_path, format='PNG', compress_level=6)
else:
    canvas.save(out_path, format='JPEG', quality=int(meta.get('quality', 90)), optimize=True)
print('OK')
`.trim(), 'utf-8');

    const runPowershellFallback = () => {
      const psScript = path.join(job.tmpDir, 'stitch.ps1');
      fs.writeFileSync(psScript, `
param([string]$MetaPath)
Add-Type -AssemblyName System.Drawing
$m = Get-Content -Raw -Encoding UTF8 $MetaPath | ConvertFrom-Json
$w = [int]$m.width; $h = [int]$m.height
$fmt = if ($m.format -eq 'png') { [System.Drawing.Imaging.PixelFormat]::Format32bppArgb } else { [System.Drawing.Imaging.PixelFormat]::Format24bppRgb }
$bmp = New-Object System.Drawing.Bitmap($w, $h, $fmt)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
if ($m.format -eq 'png') { $g.Clear([System.Drawing.Color]::Transparent) } else { $g.Clear([System.Drawing.ColorTranslator]::FromHtml($m.bgHex)) }
foreach ($t in $m.tiles) {
  $ti = [System.Drawing.Bitmap]::new($t.path)
  $g.DrawImageUnscaled($ti, [int]$t.x, [int]$t.y)
  $ti.Dispose()
}
$g.Dispose()
if ($m.format -eq 'png') {
  $bmp.Save($m.outPath, [System.Drawing.Imaging.ImageFormat]::Png)
} else {
  $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$m.quality)
  $bmp.Save($m.outPath, $enc, $ep)
}
$bmp.Dispose()
Write-Output 'OK'
`.trim(), 'utf-8');
      execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript, metaPath], { timeout: 600000 }, (err2, _so2, se2) => {
        if (err2) return reject(new Error(`本地拼图失败：${se2 || err2.message}`));
        const st = fs.statSync(outPath);
        resolve({ outPath, outName, bytes: st.size });
      });
    };

    if (pyExe) {
      execFile(pyExe, [pyScript, metaPath], { timeout: 600000 }, (err) => {
        if (!err && fs.existsSync(outPath)) {
          const st = fs.statSync(outPath);
          return resolve({ outPath, outName, bytes: st.size });
        }
        runPowershellFallback();
      });
    } else {
      runPowershellFallback();
    }
  });
}

async function handleApi(req, res, urlObj) {
  const p = urlObj.pathname;

  if (req.method === 'GET' && p === '/api/capabilities') {
    return sendJson(res, 200, {
      ok: true,
      serverStitch: true,
      maxServerDim: 45000,
      exportDir: EXPORT_OUT_DIR,
    });
  }

  if (req.method === 'POST' && p === '/api/export/start') {
    try {
      const buf = await readRequestBuffer(req, 1024 * 1024);
      const body = JSON.parse(buf.toString('utf-8'));
      const width = Math.max(64, Math.min(45000, Math.round(Number(body.width) || 0)));
      const height = Math.max(64, Math.min(45000, Math.round(Number(body.height) || 0)));
      const jobId = `exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `jade_${jobId}_`));
      exportJobs.set(jobId, {
        jobId,
        width,
        height,
        format: body.format === 'png' ? 'png' : 'jpeg',
        quality: Number(body.quality) || 0.90,
        transparent: Boolean(body.transparent),
        bgHex: body.bgHex || '#0e0e10',
        filePrefix: body.filePrefix || 'AtlasInk_Jade',
        tmpDir,
        tiles: [],
        outPath: null,
        outName: null,
      });
      return sendJson(res, 200, { ok: true, jobId });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && p === '/api/export/tile') {
    try {
      const jobId = urlObj.searchParams.get('jobId') || '';
      const x = Math.round(Number(urlObj.searchParams.get('x')) || 0);
      const y = Math.round(Number(urlObj.searchParams.get('y')) || 0);
      const job = exportJobs.get(jobId);
      if (!job) return sendJson(res, 404, { ok: false, error: '导出任务不存在' });
      const buf = await readRequestBuffer(req, 48 * 1024 * 1024);
      const idx = job.tiles.length;
      const tilePath = path.join(job.tmpDir, `tile_${idx}_${x}_${y}.png`);
      fs.writeFileSync(tilePath, buf);
      job.tiles.push({ x, y, path: tilePath });
      return sendJson(res, 200, { ok: true, count: job.tiles.length });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && p === '/api/export/finish') {
    try {
      const buf = await readRequestBuffer(req, 256 * 1024);
      const body = JSON.parse(buf.toString('utf-8'));
      const job = exportJobs.get(body.jobId);
      if (!job) return sendJson(res, 404, { ok: false, error: '导出任务不存在' });
      const result = await stitchTilesOnDisk(job);
      job.outPath = result.outPath;
      job.outName = result.outName;
      // 清理分块临时目录，保留成品大图
      try { fs.rmSync(job.tmpDir, { recursive: true, force: true }); } catch {}
      return sendJson(res, 200, {
        ok: true,
        width: job.width,
        height: job.height,
        bytes: result.bytes,
        fileName: result.outName,
        savedPath: result.outPath,
        downloadUrl: `/api/export/download/${encodeURIComponent(job.jobId)}`,
      });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && p.startsWith('/api/export/download/')) {
    const jobId = decodeURIComponent(p.slice('/api/export/download/'.length));
    const job = exportJobs.get(jobId);
    if (!job || !job.outPath || !fs.existsSync(job.outPath)) {
      res.writeHead(404); res.end('Not Found'); return;
    }
    const ext = path.extname(job.outPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.outName)}`,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(job.outPath).pipe(res);
    return;
  }

  return sendJson(res, 404, { ok: false, error: 'Unknown API' });
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (urlObj.pathname.startsWith('/api/')) {
    handleApi(req, res, urlObj);
    return;
  }

  const urlPath = decodeURIComponent(urlObj.pathname);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');

  let full = null;
  if (rel === 'packs' || rel.startsWith('packs/')) {
    const sub = rel === 'packs' ? '' : rel.slice('packs/'.length);
    full = safeResolve(DATA_ROOT, sub);
  } else {
    full = safeResolve(WEB_ROOT, rel);
  }

  if (!full) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404); res.end('Not Found'); return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(full).pipe(res);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`AtlasInk Jade running at http://127.0.0.1:${PORT}/ (data: ${DATA_ROOT})`);
});
