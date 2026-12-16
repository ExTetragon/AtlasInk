#!/usr/bin/env node
/**
 * AtlasInk Jade — Cloudflare R2 底图数据包并发上传脚本（纯 Node.js 内置模块，零第三方依赖）
 * 特性：
 *   - 自动读取本机 r2_upload_config_do_not_upload_to_GitHub.txt（兼容 r2_upload_config.txt 与环境变量），不在日志打印任何密钥；
 *   - 纯 node:crypto 实现 AWS Signature Version 4；
 *   - 使用 ListObjectsV2（每次 1000 条，5 次请求仅需 ~2 秒）秒速拉取全桶清单，精确比对缺失/大小不一致文件，零冗余请求；
 *   - 对 > 8 MB 的大文件自动启用 S3 Multipart Upload（每片 5 MB，单片独立重试），彻底解决 49 MB 大文件单连接超时；
 *   - 按文件类型精准写入 Content-Type 与强缓存 Cache-Control，并在完成后自动抽检公开 URL 与 CORS 跨域头。
 *
 * 用法：
 *   node scripts/upload_r2_packs.mjs              # 极速对账 + 断点补传
 *   node scripts/upload_r2_packs.mjs --dry-run    # 仅检查配置与待传文件清单，不发网络请求
 *   node scripts/upload_r2_packs.mjs --force      # 强制全量覆盖上传
 *   node scripts/upload_r2_packs.mjs --concurrency=12
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PACKS_DIR = path.join(ROOT_DIR, 'web', 'packs');
const FONTS_DIR = path.join(ROOT_DIR, 'web', 'fonts');
// 仍在使用的内置字库白名单（已彻底停用并排除 hyswlongfangsong.ttf 汉仪长仿宋）
const ACTIVE_FONTS = new Set(['kangxi_neifujian.ttf', 'hanyi_xiaolishu.ttf']);

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const MULTIPART_THRESHOLD = 8 * 1024 * 1024; // 大于 8 MiB 自动切换分片上传
const MULTIPART_PART_SIZE = 5 * 1024 * 1024; // S3/R2 规范要求除最后一片外每片 >= 5 MiB

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, msg) {
  return crypto.createHmac('sha256', key).update(msg, 'utf8').digest();
}

function awsEncode(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function awsEncodePath(relPath) {
  return relPath
    .split('/')
    .filter((s) => s.length > 0)
    .map(awsEncode)
    .join('/');
}

function decodeXmlEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseKeyValueFile(filePath) {
  const result = {};
  if (!fs.existsSync(filePath)) return result;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const lineRaw of raw.split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (k && v) result[k] = v;
  }
  return result;
}

function parseArgs() {
  const opts = {
    dryRun: false,
    force: false,
    concurrency: 12,
  };
  for (const arg of process.argv.slice(2)) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--force') opts.force = true;
    else if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      if (Number.isFinite(n) && n >= 1 && n <= 32) opts.concurrency = Math.floor(n);
    }
  }
  return opts;
}

function loadR2Config() {
  const candidates = [
    path.join(ROOT_DIR, 'r2_upload_config_do_not_upload_to_GitHub.txt'),
    path.join(ROOT_DIR, 'r2_upload_config.txt'),
  ];
  let fileCfg = {};
  let usedFile = '';
  for (const fp of candidates) {
    if (fs.existsSync(fp)) {
      fileCfg = parseKeyValueFile(fp);
      usedFile = path.basename(fp);
      break;
    }
  }

  const bucket = (process.env.R2_BUCKET || fileCfg.R2_BUCKET || 'atlasink-jade-packs').trim();
  let endpointRaw = (process.env.R2_ENDPOINT || fileCfg.R2_ENDPOINT || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || fileCfg.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || fileCfg.R2_SECRET_ACCESS_KEY || '').trim();
  const publicUrl = (process.env.R2_PUBLIC_URL || fileCfg.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');

  if (endpointRaw) {
    endpointRaw = endpointRaw.replace(/\/+$/, '');
    try {
      const u = new URL(endpointRaw);
      const cleanPath = u.pathname.replace(/^\/+|\/+$/g, '');
      if (cleanPath === bucket) {
        endpointRaw = u.origin;
      } else {
        endpointRaw = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
      }
    } catch {}
  }

  return { usedFile, bucket, endpoint: endpointRaw, accessKeyId, secretAccessKey, publicUrl };
}

function getContentMeta(relKey) {
  const lower = relKey.toLowerCase();
  const ext = path.extname(lower);
  let contentType = 'application/octet-stream';
  if (ext === '.png') contentType = 'image/png';
  else if (ext === '.jpg' || ext === '.jpeg') contentType = 'image/jpeg';
  else if (ext === '.webp') contentType = 'image/webp';
  else if (ext === '.json') contentType = 'application/json; charset=utf-8';
  else if (ext === '.bin') contentType = 'application/octet-stream';
  else if (ext === '.svg') contentType = 'image/svg+xml';
  else if (ext === '.ttf') contentType = 'font/ttf';
  else if (ext === '.otf') contentType = 'font/otf';
  else if (ext === '.woff2') contentType = 'font/woff2';

  const base = path.basename(lower);
  const isMetaJson =
    base === 'index.json' ||
    base === 'pack.json' ||
    base === 'manifest.json' ||
    base.endsWith('_manifest.json') ||
    base.startsWith('preset_');
  const cacheControl = isMetaJson
    ? 'public, max-age=300'
    : 'public, max-age=31536000, immutable';

  return { contentType, cacheControl };
}

function collectPackFiles(dir, baseDir, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      collectPackFiles(full, baseDir, out);
    } else if (ent.isFile()) {
      const st = fs.statSync(full);
      const key = path.relative(baseDir, full).split(path.sep).join('/');
      out.push({ fullPath: full, key, size: st.size });
    }
  }
}

function buildSignedRequest({
  method,
  endpoint,
  bucket,
  key = '',
  queryParams = {},
  accessKeyId,
  secretAccessKey,
  body = null,
  extraHeaders = {},
}) {
  const ep = new URL(endpoint);
  const basePath = ep.pathname.replace(/\/+$/, '');
  const keyPart = key ? `/${awsEncodePath(key)}` : '';
  const canonicalUri = `${basePath}/${awsEncode(bucket)}${keyPart}`;

  // AWS SigV4 规范：Query 参数按编码后 key 字典序排列
  const qEntries = Object.entries(queryParams)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [awsEncode(k), awsEncode(String(v))])
    .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const canonicalQuery = qEntries.map(([k, v]) => `${k}=${v}`).join('&');
  const url = `${ep.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';

  const payloadBuf = body === null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'));
  const payloadHash = payloadBuf && payloadBuf.length > 0 ? sha256Hex(payloadBuf) : EMPTY_SHA256;

  const headersLower = {
    host: ep.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null && v !== '') {
      headersLower[k.toLowerCase()] = String(v).trim();
    }
  }

  const sortedKeys = Object.keys(headersLower).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersLower[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders = { ...headersLower, authorization };
  delete fetchHeaders.host;

  return { url, headers: fetchHeaders, body: payloadBuf };
}

// 极速拉取整个 R2 存储桶的对象清单（ListObjectsV2，每页 1000 条）
async function listAllRemoteObjects(cfg) {
  const remoteMap = new Map();
  let token = '';
  let pages = 0;

  while (true) {
    const queryParams = { 'list-type': '2', 'max-keys': '1000' };
    if (token) queryParams['continuation-token'] = token;

    const req = buildSignedRequest({
      method: 'GET',
      endpoint: cfg.endpoint,
      bucket: cfg.bucket,
      queryParams,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    });
    const resp = await fetch(req.url, { method: 'GET', headers: req.headers });
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`鉴权失败 (HTTP ${resp.status})，请检查 R2_ENDPOINT / 密钥及存储桶读写权限`);
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`ListObjectsV2 失败 (HTTP ${resp.status}): ${txt.slice(0, 200)}`);
    }
    const xml = await resp.text();
    pages++;

    const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
    let m;
    while ((m = contentsRe.exec(xml)) !== null) {
      const block = m[1];
      const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block);
      const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block);
      if (keyMatch && sizeMatch) {
        remoteMap.set(decodeXmlEntities(keyMatch[1]), Number(sizeMatch[1]));
      }
    }

    const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
    const nextMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
    if (truncated && nextMatch) {
      token = decodeXmlEntities(nextMatch[1]);
    } else {
      break;
    }
  }
  return { remoteMap, pages };
}

async function putSmallObject(cfg, item) {
  const body = fs.readFileSync(item.fullPath);
  const { contentType, cacheControl } = getContentMeta(item.key);
  const req = buildSignedRequest({
    method: 'PUT',
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    key: item.key,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    body,
    extraHeaders: {
      'content-type': contentType,
      'cache-control': cacheControl,
    },
  });
  const resp = await fetch(req.url, {
    method: 'PUT',
    headers: req.headers,
    body: req.body,
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`PUT ${item.key} 失败 (HTTP ${resp.status}): ${txt.slice(0, 200)}`);
  }
}

// 超过 8 MiB 的大文件走标准 S3 Multipart Upload（5 MiB 一片，单片独立重试，稳传不超时）
async function putLargeObjectMultipart(cfg, item) {
  const { contentType, cacheControl } = getContentMeta(item.key);
  const totalParts = Math.ceil(item.size / MULTIPART_PART_SIZE);
  console.log(`📦 大文件启用分片上传：${item.key} (${fmtMB(item.size)} MB，共 ${totalParts} 片 × 5 MB)`);

  // 1. Initiate Multipart Upload
  const initReq = buildSignedRequest({
    method: 'POST',
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    key: item.key,
    queryParams: { uploads: '' },
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    extraHeaders: {
      'content-type': contentType,
      'cache-control': cacheControl,
    },
  });
  const initResp = await fetch(initReq.url, { method: 'POST', headers: initReq.headers });
  const initXml = await initResp.text();
  if (!initResp.ok) {
    throw new Error(`初始化分片失败 (${item.key}, HTTP ${initResp.status}): ${initXml.slice(0, 200)}`);
  }
  const uploadIdMatch = /<UploadId>([\s\S]*?)<\/UploadId>/.exec(initXml);
  if (!uploadIdMatch) {
    throw new Error(`未获取到 UploadId (${item.key})`);
  }
  const uploadId = decodeXmlEntities(uploadIdMatch[1]);

  const fd = fs.openSync(item.fullPath, 'r');
  const uploadedParts = [];
  try {
    for (let partNum = 1; partNum <= totalParts; partNum++) {
      const offset = (partNum - 1) * MULTIPART_PART_SIZE;
      const len = Math.min(MULTIPART_PART_SIZE, item.size - offset);
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(fd, buf, 0, len, offset);

      const etag = await withRetry(async () => {
        const partReq = buildSignedRequest({
          method: 'PUT',
          endpoint: cfg.endpoint,
          bucket: cfg.bucket,
          key: item.key,
          queryParams: { partNumber: String(partNum), uploadId },
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
          body: buf,
        });
        const pResp = await fetch(partReq.url, {
          method: 'PUT',
          headers: partReq.headers,
          body: partReq.body,
        });
        if (!pResp.ok) {
          const txt = await pResp.text().catch(() => '');
          throw new Error(`分片 ${partNum}/${totalParts} 失败 (HTTP ${pResp.status}): ${txt.slice(0, 160)}`);
        }
        const tag = pResp.headers.get('etag');
        if (!tag) throw new Error(`分片 ${partNum} 未返回 ETag`);
        return tag;
      }, 5);

      uploadedParts.push({ partNum, etag });
      console.log(`   ↳ ${item.key} 分片 ${partNum}/${totalParts} 完成 (${fmtMB(offset + len)}/${fmtMB(item.size)} MB)`);
    }

    // 3. Complete Multipart Upload
    const completeXml =
      '<CompleteMultipartUpload>' +
      uploadedParts.map((p) => `<Part><PartNumber>${p.partNum}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('') +
      '</CompleteMultipartUpload>';

    await withRetry(async () => {
      const compReq = buildSignedRequest({
        method: 'POST',
        endpoint: cfg.endpoint,
        bucket: cfg.bucket,
        key: item.key,
        queryParams: { uploadId },
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        body: completeXml,
        extraHeaders: { 'content-type': 'application/xml' },
      });
      const cResp = await fetch(compReq.url, {
        method: 'POST',
        headers: compReq.headers,
        body: compReq.body,
      });
      if (!cResp.ok) {
        const txt = await cResp.text().catch(() => '');
        throw new Error(`合并分片失败 (HTTP ${cResp.status}): ${txt.slice(0, 200)}`);
      }
    }, 3);
    console.log(`✅ 大文件分片合并完成：${item.key}`);
  } catch (err) {
    // 失败时尽量清理未完成的分片碎片
    try {
      const abortReq = buildSignedRequest({
        method: 'DELETE',
        endpoint: cfg.endpoint,
        bucket: cfg.bucket,
        key: item.key,
        queryParams: { uploadId },
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      });
      await fetch(abortReq.url, { method: 'DELETE', headers: abortReq.headers });
    } catch {}
    throw err;
  } finally {
    fs.closeSync(fd);
  }
}

async function withRetry(fn, maxRetries = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      if (msg.includes('鉴权失败') || msg.includes('HTTP 401') || msg.includes('HTTP 403')) {
        throw err;
      }
      if (attempt < maxRetries) {
        const delayMs = 800 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr;
}

function fmtMB(bytes) {
  return (bytes / 1048576).toFixed(2);
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}分${r}秒` : `${r}秒`;
}

async function main() {
  const opts = parseArgs();
  const cfg = loadR2Config();

  if (!fs.existsSync(PACKS_DIR)) {
    console.error(`❌ 找不到底图数据目录：${PACKS_DIR}`);
    process.exit(1);
  }

  const missing = [];
  if (!cfg.endpoint) missing.push('R2_ENDPOINT');
  if (!cfg.accessKeyId) missing.push('R2_ACCESS_KEY_ID');
  if (!cfg.secretAccessKey) missing.push('R2_SECRET_ACCESS_KEY');
  if (missing.length > 0) {
    console.error(`❌ 配置文件（${cfg.usedFile || '未找到'}）缺少以下必填项：${missing.join(', ')}`);
    process.exit(1);
  }

  try {
    new URL(cfg.endpoint);
  } catch {
    console.error('❌ R2_ENDPOINT 不是合法的网址格式。');
    process.exit(1);
  }

  const allFiles = [];
  collectPackFiles(PACKS_DIR, PACKS_DIR, allFiles);
  // 同步仍在使用的内置字库到 R2 的 fonts/ 目录，大幅瘦身 Cloudflare Pages 静态包
  if (fs.existsSync(FONTS_DIR)) {
    for (const ent of fs.readdirSync(FONTS_DIR, { withFileTypes: true })) {
      if (!ent.isFile() || !ACTIVE_FONTS.has(ent.name)) continue;
      const full = path.join(FONTS_DIR, ent.name);
      const st = fs.statSync(full);
      allFiles.push({ fullPath: full, key: `fonts/${ent.name}`, size: st.size });
    }
  }
  allFiles.sort((a, b) => {
    if (a.key === 'index.json') return 1;
    if (b.key === 'index.json') return -1;
    return a.key.localeCompare(b.key);
  });

  const totalAllBytes = allFiles.reduce((acc, f) => acc + f.size, 0);
  console.log('===============================================');
  console.log('🚀 AtlasInk Jade — Cloudflare R2 底图批量上传工具 (v2 分片+极速对账)');
  console.log(`   配置文件 : ${cfg.usedFile || '环境变量'}（密钥已隐藏保护）`);
  console.log(`   目标存储桶: ${cfg.bucket}`);
  console.log(`   S3 终结点 : ${cfg.endpoint}`);
  console.log(`   本地总文件: ${allFiles.length} 个（总计 ${fmtMB(totalAllBytes)} MB）`);
  console.log('===============================================');

  if (opts.dryRun) {
    const bigFiles = allFiles.filter((f) => f.size >= MULTIPART_THRESHOLD);
    console.log(`✅ [--dry-run] 校验通过！其中大于 8 MB 将走 5 MB 分片上传的文件有 ${bigFiles.length} 个：`);
    for (const bf of bigFiles) console.log(`   - ${bf.key} (${fmtMB(bf.size)} MB)`);
    return;
  }

  let todoFiles = allFiles;
  let skippedCount = 0;

  if (!opts.force) {
    console.log('🔍 正在极速扫描 R2 桶内已有文件（ListObjectsV2）...');
    const { remoteMap, pages } = await withRetry(() => listAllRemoteObjects(cfg), 3);
    todoFiles = [];
    for (const f of allFiles) {
      if (remoteMap.get(f.key) === f.size) {
        skippedCount++;
      } else {
        todoFiles.push(f);
      }
    }
    console.log(
      `✨ 扫描完成（仅 ${pages} 次请求）：桶内已完整存在 ${skippedCount} 个，仅需补传 ${todoFiles.length} 个！`
    );
  }

  if (todoFiles.length === 0) {
    console.log('🎉 全部 4,581 个文件已在 R2 完整存在，无需重复上传！');
  } else {
    const todoBytes = todoFiles.reduce((acc, f) => acc + f.size, 0);
    // 先分出普通小文件与大文件：小文件并发传，大文件独占带宽顺序分片传更稳
    const smallFiles = todoFiles.filter((f) => f.size < MULTIPART_THRESHOLD);
    const largeFiles = todoFiles.filter((f) => f.size >= MULTIPART_THRESHOLD);
    console.log(
      `📤 开始上传：小文件 ${smallFiles.length} 个 + 大文件(5MB分片) ${largeFiles.length} 个，合计 ${fmtMB(todoBytes)} MB`
    );

    const t0 = Date.now();
    let doneCount = 0;
    let uploadedBytes = 0;
    const failures = [];
    let lastLogTime = 0;

    function logProgress(force = false) {
      const now = Date.now();
      if (!force && now - lastLogTime < 2500) return;
      lastLogTime = now;
      const elapsedSec = Math.max(0.1, (now - t0) / 1000);
      const pct = ((doneCount / todoFiles.length) * 100).toFixed(1);
      const speedMBs = uploadedBytes / 1048576 / elapsedSec;
      const remainBytes = Math.max(0, todoBytes - uploadedBytes);
      const etaSec = speedMBs > 0.01 ? remainBytes / 1048576 / speedMBs : 0;
      console.log(
        `[补传进度 ${pct}%] ${doneCount}/${todoFiles.length} 个 | 失败 ${failures.length} | ` +
        `${fmtMB(uploadedBytes)}/${fmtMB(todoBytes)} MB | 速率 ${speedMBs.toFixed(2)} MB/s | 预计剩余 ${fmtDuration(etaSec)}`
      );
    }

    // 1. 并发上传小文件
    let cursor = 0;
    const workerCount = Math.min(opts.concurrency, Math.max(1, smallFiles.length));
    async function smallWorker() {
      while (true) {
        const idx = cursor++;
        if (idx >= smallFiles.length) break;
        const item = smallFiles[idx];
        try {
          await withRetry(() => putSmallObject(cfg, item), 4);
          uploadedBytes += item.size;
        } catch (err) {
          failures.push({ key: item.key, error: String(err?.message || err) });
          console.error(`⚠️ 上传失败：${item.key} -> ${err?.message || err}`);
        } finally {
          doneCount++;
          logProgress(false);
        }
      }
    }
    if (smallFiles.length > 0) {
      await Promise.all(Array.from({ length: workerCount }, () => smallWorker()));
    }

    // 2. 顺序分片上传大文件（不互相抢带宽，每片 5 MB 独立重试）
    for (const lf of largeFiles) {
      try {
        await putLargeObjectMultipart(cfg, lf);
        uploadedBytes += lf.size;
      } catch (err) {
        failures.push({ key: lf.key, error: String(err?.message || err) });
        console.error(`⚠️ 大文件上传失败：${lf.key} -> ${err?.message || err}`);
      } finally {
        doneCount++;
        logProgress(true);
      }
    }

    const totalElapsed = (Date.now() - t0) / 1000;
    console.log('===============================================');
    if (failures.length === 0) {
      console.log(`🎉 全部 ${allFiles.length} 个底图文件已 100% 同步到 R2！本轮补传 ${todoFiles.length} 个，耗时 ${fmtDuration(totalElapsed)}。`);
    } else {
      console.error(`⚠️ 本轮仍有 ${failures.length} 个文件失败：`);
      for (const f of failures.slice(0, 15)) console.error(`   - ${f.key}: ${f.error}`);
      process.exitCode = 1;
      return;
    }
  }

  // 上传全部成功后，自动抽检公开地址与 CORS 跨域头
  if (cfg.publicUrl) {
    const checkUrl = `${cfg.publicUrl}/index.json`;
    console.log(`🔎 正在抽检公开访问与 CORS 跨域头：${checkUrl}`);
    try {
      const resp = await fetch(checkUrl, {
        headers: { Origin: 'https://atlasink-jade.pages.dev' },
      });
      const acao = resp.headers.get('access-control-allow-origin');
      const ct = resp.headers.get('content-type');
      if (resp.ok) {
        console.log(`   HTTP 状态: ${resp.status} OK | Content-Type: ${ct}`);
        if (acao) {
          console.log(`   CORS 跨域头: Access-Control-Allow-Origin = ${acao} ✅（网页跨域加载畅通！）`);
        } else {
          console.warn('   ⚠️ 警告：公开访问成功，但未检测到 Access-Control-Allow-Origin，请确认 R2 设置中的 CORS 策略已保存！');
        }
      } else {
        console.warn(`   ⚠️ 公开抽检返回 HTTP ${resp.status}`);
      }
    } catch (err) {
      console.warn(`   ⚠️ 公开抽检异常：${err?.message || err}`);
    }
  }
  console.log('===============================================');
}

main().catch((err) => {
  console.error('❌ 上传任务中止：', err?.message || err);
  process.exit(1);
});
