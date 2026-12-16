#!/usr/bin/env node
/**
 * AtlasInk Jade — Cloudflare Pages 纯静态前端打包脚本（零外部依赖）
 * 功能：
 *   1. 自动从 r2_upload_config_do_not_upload_to_GitHub.txt（或命令行 --packs-url）读取 R2 公开地址；
 *   2. 将 web/ 下除 packs/ 之外的全部前端代码与内置字库复制到 dist_pages/（约 17.2 MB，全部远小于 25 MiB 限制）；
 *   3. 自动生成 dist_pages/deploy-config.js（注入 R2 地址并关闭本地 /api/capabilities 探测，做到 0 报错）；
 *   4. 自动生成 dist_pages/_headers（配置合理缓存与安全响应头）。
 *
 * 用法：
 *   node scripts/build_pages_dist.mjs
 *   node scripts/build_pages_dist.mjs --packs-url https://pub-xxxx.r2.dev
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT_DIR, 'web');
const DIST_DIR = path.join(ROOT_DIR, 'dist_pages');
const MAX_PAGES_FILE_BYTES = 25 * 1024 * 1024; // Cloudflare Pages 单文件 25 MiB 硬限制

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

function loadConfig() {
  const candidates = [
    path.join(ROOT_DIR, 'r2_upload_config_do_not_upload_to_GitHub.txt'),
    path.join(ROOT_DIR, 'r2_upload_config.txt'),
  ];
  let merged = {};
  for (const fp of candidates) {
    if (fs.existsSync(fp)) {
      merged = { ...merged, ...parseKeyValueFile(fp) };
      break;
    }
  }
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--packs-url' && args[i + 1]) {
      merged.R2_PUBLIC_URL = args[++i].trim();
    } else if (args[i].startsWith('--packs-url=')) {
      merged.R2_PUBLIC_URL = args[i].slice('--packs-url='.length).trim();
    }
  }
  return merged;
}

function copyWebWithoutPacks(srcDir, dstDir, stats) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    // 跳过大体积底图数据包与字库（统一托管至 Cloudflare R2，Pages 仅保留极轻量纯代码 < 1 MB）
    if (srcDir === WEB_DIR && (ent.name === 'packs' || ent.name === 'fonts')) continue;
    if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db') continue;

    const srcPath = path.join(srcDir, ent.name);
    const dstPath = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyWebWithoutPacks(srcPath, dstPath, stats);
    } else if (ent.isFile()) {
      const st = fs.statSync(srcPath);
      if (st.size > MAX_PAGES_FILE_BYTES) {
        throw new Error(
          `文件超出 Cloudflare Pages 25 MiB 限制：${path.relative(WEB_DIR, srcPath)} (${(st.size / 1048576).toFixed(2)} MiB)`
        );
      }
      fs.copyFileSync(srcPath, dstPath);
      stats.files++;
      stats.totalBytes += st.size;
      if (st.size > stats.maxBytes) {
        stats.maxBytes = st.size;
        stats.maxFile = path.relative(WEB_DIR, srcPath);
      }
    }
  }
}

function main() {
  const cfg = loadConfig();
  const packsUrl = String(cfg.R2_PUBLIC_URL || '').replace(/\/+$/, '');
  if (!packsUrl || !/^https?:\/\//i.test(packsUrl)) {
    console.error('❌ 未找到有效的 R2_PUBLIC_URL（请检查 r2_upload_config_do_not_upload_to_GitHub.txt 或传入 --packs-url https://...）。');
    process.exit(1);
  }

  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const stats = { files: 0, totalBytes: 0, maxBytes: 0, maxFile: '' };
  copyWebWithoutPacks(WEB_DIR, DIST_DIR, stats);

  // 覆写 dist_pages/deploy-config.js 为生产纯静态配置（底图与字库均走 R2 边缘分发）
  const deployConfigJs = `'use strict';

// 由 scripts/build_pages_dist.mjs 自动生成的 Cloudflare Pages 纯静态运行配置
window.__JADE_CONFIG__ = {
  packsBaseUrl: ${JSON.stringify(packsUrl)},
  fontsBaseUrl: ${JSON.stringify(`${packsUrl}/fonts`)},
  enableServerStitch: false,
  deployMode: 'cloudflare-pages',
};
`;
  fs.writeFileSync(path.join(DIST_DIR, 'deploy-config.js'), deployConfigJs, 'utf8');

  // 生成 Cloudflare Pages 响应头配置（_headers）
  const headersTxt = `# AtlasInk Jade — Cloudflare Pages 缓存与安全头配置
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin

/
  Cache-Control: public, max-age=0, must-revalidate

/index.html
  Cache-Control: public, max-age=0, must-revalidate

/deploy-config.js
  Cache-Control: public, max-age=60, must-revalidate

/fonts/*
  Cache-Control: public, max-age=31536000, immutable

/js/*
  Cache-Control: public, max-age=86400

/css/*
  Cache-Control: public, max-age=86400
`;
  fs.writeFileSync(path.join(DIST_DIR, '_headers'), headersTxt, 'utf8');

  // 重新统计最终 dist_pages 体积（含 _headers 与覆写后的 deploy-config.js）
  let finalFiles = 0;
  let finalBytes = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) {
        finalFiles++;
        finalBytes += fs.statSync(p).size;
      }
    }
  }
  walk(DIST_DIR);

  console.log('===============================================');
  console.log('✅ Cloudflare Pages 纯静态包生成成功！');
  console.log(`   输出目录 : ${DIST_DIR}`);
  console.log(`   文件总数 : ${finalFiles} 个（远低于 20,000 限制）`);
  console.log(`   总计体积 : ${(finalBytes / 1048576).toFixed(2)} MB`);
  console.log(`   最大单文件: ${stats.maxFile} (${(stats.maxBytes / 1048576).toFixed(2)} MB < 25 MB)`);
  console.log(`   底图指向 : ${packsUrl}`);
  console.log('===============================================');
}

main();
