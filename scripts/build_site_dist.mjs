#!/usr/bin/env node
/**
 * AtlasInk — 整站静态聚合打包脚本（零外部依赖，适配 Cloudflare Pages）
 * 在不修改 apps/jade/ 任何源码的前提下，将门户与 Jade 聚合输出至 dist_site/：
 *   - /       <- apps/portal/web/
 *   - /jade/  <- apps/jade/web/（排除 packs/ 与 fonts/，并生成 deploy-config.js）
 *   - /_headers <- 合并顶层安全头与 /、/jade/* 缓存策略
 *
 * 用法：
 *   node scripts/build_site_dist.mjs --packs-url https://pub-xxxx.r2.dev
 *   node scripts/build_site_dist.mjs --portal-only --jade-url https://jade.example.com/
 *   JADE_PACKS_URL=https://pub-xxxx.r2.dev node scripts/build_site_dist.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PORTAL_WEB_DIR = path.join(REPO_ROOT, 'apps', 'portal', 'web');
const JADE_DIR = path.join(REPO_ROOT, 'apps', 'jade');
const JADE_WEB_DIR = path.join(JADE_DIR, 'web');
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

function parseCliArgs(argv) {
  const opts = {
    portalOnly: false,
    packsUrl: '',
    fontsUrl: '',
    jadeUrl: '',
    ravineUrl: '',
    ravineStatus: 'planning',
    repoUrl: 'https://github.com/ExTetragon/AtlasInk',
    outDir: path.join(REPO_ROOT, 'dist_site'),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const nextVal = () => (argv[i + 1] ? argv[++i].trim() : '');
    if (arg === '--portal-only') {
      opts.portalOnly = true;
    } else if (arg === '--packs-url') {
      opts.packsUrl = nextVal();
    } else if (arg.startsWith('--packs-url=')) {
      opts.packsUrl = arg.slice('--packs-url='.length).trim();
    } else if (arg === '--fonts-url') {
      opts.fontsUrl = nextVal();
    } else if (arg.startsWith('--fonts-url=')) {
      opts.fontsUrl = arg.slice('--fonts-url='.length).trim();
    } else if (arg === '--jade-url') {
      opts.jadeUrl = nextVal();
    } else if (arg.startsWith('--jade-url=')) {
      opts.jadeUrl = arg.slice('--jade-url='.length).trim();
    } else if (arg === '--ravine-url') {
      opts.ravineUrl = nextVal();
    } else if (arg.startsWith('--ravine-url=')) {
      opts.ravineUrl = arg.slice('--ravine-url='.length).trim();
    } else if (arg === '--ravine-status') {
      opts.ravineStatus = nextVal() || opts.ravineStatus;
    } else if (arg.startsWith('--ravine-status=')) {
      opts.ravineStatus = arg.slice('--ravine-status='.length).trim() || opts.ravineStatus;
    } else if (arg === '--repo-url') {
      opts.repoUrl = nextVal() || opts.repoUrl;
    } else if (arg.startsWith('--repo-url=')) {
      opts.repoUrl = arg.slice('--repo-url='.length).trim() || opts.repoUrl;
    } else if (arg === '--out') {
      const target = nextVal();
      if (target) opts.outDir = path.resolve(REPO_ROOT, target);
    } else if (arg.startsWith('--out=')) {
      const target = arg.slice('--out='.length).trim();
      if (target) opts.outDir = path.resolve(REPO_ROOT, target);
    } else if (arg === '--help' || arg === '-h') {
      console.log(`AtlasInk 整站静态聚合打包脚本

用法：
  node scripts/build_site_dist.mjs --packs-url <R2公开地址>
  node scripts/build_site_dist.mjs --portal-only [--jade-url <外部Jade地址>]

参数：
  --packs-url <url>     Jade R2 底图公开地址（也可通过环境变量 JADE_PACKS_URL 或 apps/jade/r2_upload_config*.txt 提供）
  --fonts-url <url>     可选自定义字库公开地址（默认 <packs-url>/fonts）
  --portal-only         仅打包门户站点（不复制 apps/jade/web/）
  --jade-url <url>      门户指向 Jade 的入口地址（完整模式默认 /jade/）
  --ravine-url <url>    可选 Ravine 入口地址
  --ravine-status <s>   Ravine 状态（planning | beta | live，默认 planning）
  --out <dir>           输出目录（默认 dist_site）
`);
      process.exit(0);
    }
  }

  return opts;
}

function resolvePacksUrl(cliPacksUrl) {
  if (cliPacksUrl) return cliPacksUrl.replace(/\/+$/, '');
  if (process.env.JADE_PACKS_URL) return String(process.env.JADE_PACKS_URL).trim().replace(/\/+$/, '');
  const candidates = [
    path.join(JADE_DIR, 'r2_upload_config_do_not_upload_to_GitHub.txt'),
    path.join(JADE_DIR, 'r2_upload_config.txt'),
  ];
  for (const fp of candidates) {
    const cfg = parseKeyValueFile(fp);
    if (cfg.R2_PUBLIC_URL) return cfg.R2_PUBLIC_URL.replace(/\/+$/, '');
  }
  return '';
}

function detectJadeVersion() {
  const cfgPath = path.join(JADE_WEB_DIR, 'js', 'config.js');
  if (!fs.existsSync(cfgPath)) return '0.2.1';
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const m = raw.match(/version\s*:\s*['"]([^'"]+)['"]/);
  return m ? m[1] : '0.2.1';
}

function copyTree(srcRoot, srcDir, dstDir, shouldSkip, stats) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db') continue;
    const srcPath = path.join(srcDir, ent.name);
    const relFromRoot = path.relative(srcRoot, srcPath).replace(/\\/g, '/');
    if (shouldSkip(relFromRoot, ent)) continue;

    const dstPath = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyTree(srcRoot, srcPath, dstPath, shouldSkip, stats);
    } else if (ent.isFile()) {
      const st = fs.statSync(srcPath);
      if (st.size > MAX_PAGES_FILE_BYTES) {
        throw new Error(
          `文件超出 Cloudflare Pages 25 MiB 单文件限制：${relFromRoot} (${(st.size / 1048576).toFixed(2)} MiB)`
        );
      }
      fs.copyFileSync(srcPath, dstPath);
      if (st.size > stats.maxBytes) {
        stats.maxBytes = st.size;
        stats.maxFile = path.relative(stats.distRoot, dstPath).replace(/\\/g, '/');
      }
    }
  }
}

function buildHeadersContent(includeJade) {
  const lines = [
    '# AtlasInk — Cloudflare Pages 顶层安全与缓存响应头（由 scripts/build_site_dist.mjs 自动生成）',
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '',
    '/',
    '  Cache-Control: public, max-age=0, must-revalidate',
    '',
    '/*.html',
    '  Cache-Control: public, max-age=0, must-revalidate',
    '',
    '/portal-config.js',
    '  Cache-Control: public, max-age=60, must-revalidate',
    '',
    '/css/*',
    '  Cache-Control: public, max-age=86400',
    '',
    '/js/*',
    '  Cache-Control: public, max-age=86400',
    '',
    '/assets/*',
    '  Cache-Control: public, max-age=86400',
    '',
  ];

  if (includeJade) {
    lines.push(
      '/jade/',
      '  Cache-Control: public, max-age=0, must-revalidate',
      '',
      '/jade/index.html',
      '  Cache-Control: public, max-age=0, must-revalidate',
      '',
      '/jade/deploy-config.js',
      '  Cache-Control: public, max-age=60, must-revalidate',
      '',
      '/jade/js/*',
      '  Cache-Control: public, max-age=86400',
      '',
      '/jade/css/*',
      '  Cache-Control: public, max-age=86400',
      ''
    );
  }

  return lines.join('\n');
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const includeJade = !opts.portalOnly;
  const packsUrl = includeJade ? resolvePacksUrl(opts.packsUrl) : '';

  if (includeJade && (!packsUrl || !/^https?:\/\//i.test(packsUrl))) {
    console.error(
      '❌ 完整聚合模式需要有效的 R2 底图公开地址。\n' +
      '   请传入 --packs-url https://... 或设置环境变量 JADE_PACKS_URL，\n' +
      '   或在 apps/jade/r2_upload_config_do_not_upload_to_GitHub.txt 中填写 R2_PUBLIC_URL。\n' +
      '   如仅需构建公用门户，请改用：node scripts/build_site_dist.mjs --portal-only'
    );
    process.exit(1);
  }

  // 安全保护：避免误删仓库根目录或其父目录
  const relOut = path.relative(REPO_ROOT, opts.outDir);
  if (!relOut || relOut.startsWith('..') || path.isAbsolute(relOut)) {
    console.error(`❌ 输出目录必须位于仓库目录内部子路径，当前无效路径：${opts.outDir}`);
    process.exit(1);
  }

  if (fs.existsSync(opts.outDir)) {
    fs.rmSync(opts.outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(opts.outDir, { recursive: true });

  const stats = { distRoot: opts.outDir, maxBytes: 0, maxFile: '' };

  // 1. 复制门户静态前端至 dist_site/
  copyTree(
    PORTAL_WEB_DIR,
    PORTAL_WEB_DIR,
    opts.outDir,
    (rel) => rel === 'assets/showcase/README.md',
    stats
  );

  // 2. 完整模式下只读复制 apps/jade/web/ 至 dist_site/jade/（排除大体积 packs/ 与 fonts/）
  const jadeVersion = detectJadeVersion();
  const fontsUrl = (opts.fontsUrl || (packsUrl ? `${packsUrl}/fonts` : '')).replace(/\/+$/, '');
  if (includeJade) {
    const jadeOutDir = path.join(opts.outDir, 'jade');
    copyTree(
      JADE_WEB_DIR,
      JADE_WEB_DIR,
      jadeOutDir,
      (rel) => rel === 'packs' || rel === 'fonts' || rel.startsWith('packs/') || rel.startsWith('fonts/'),
      stats
    );

    const jadeDeployConfig = `'use strict';

// 由 scripts/build_site_dist.mjs 自动生成的 Cloudflare Pages 纯静态运行配置
window.__JADE_CONFIG__ = {
  packsBaseUrl: ${JSON.stringify(packsUrl)},
  fontsBaseUrl: ${JSON.stringify(fontsUrl)},
  enableServerStitch: false,
  deployMode: 'cloudflare-pages',
};
`;
    fs.writeFileSync(path.join(jadeOutDir, 'deploy-config.js'), jadeDeployConfig, 'utf8');
  }

  // 3. 写入生产态 portal-config.js
  const jadeUrl = opts.jadeUrl || '/jade/';
  const portalConfigJs = `'use strict';

// 由 scripts/build_site_dist.mjs 自动生成的门户运行时配置
window.__ATLASINK_PORTAL__ = {
  jadeUrl: ${JSON.stringify(jadeUrl)},
  jadeVersion: ${JSON.stringify(jadeVersion)},
  ravineStatus: ${JSON.stringify(opts.ravineStatus)},
  ravineUrl: ${JSON.stringify(opts.ravineUrl)},
  repoUrl: ${JSON.stringify(opts.repoUrl)},
  showcaseImages: {},
};
`;
  fs.writeFileSync(path.join(opts.outDir, 'portal-config.js'), portalConfigJs, 'utf8');

  // 4. 写入顶层 Cloudflare Pages _headers
  fs.writeFileSync(path.join(opts.outDir, '_headers'), buildHeadersContent(includeJade), 'utf8');

  // 5. 统计最终输出体积
  let totalFiles = 0;
  let totalBytes = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) {
        totalFiles++;
        totalBytes += fs.statSync(p).size;
      }
    }
  }
  walk(opts.outDir);

  console.log('=======================================================');
  console.log('✅ AtlasInk 整站纯静态发布包构建成功！');
  console.log(`   构建模式  : ${includeJade ? '整站聚合 (/ + /jade/)' : '仅门户 (--portal-only)'}`);
  console.log(`   输出目录  : ${opts.outDir}`);
  console.log(`   文件总数  : ${totalFiles} 个`);
  console.log(`   总计体积  : ${(totalBytes / 1048576).toFixed(2)} MB`);
  console.log(`   最大单文件: ${stats.maxFile} (${(stats.maxBytes / 1048576).toFixed(2)} MB < 25 MB)`);
  console.log(`   Jade 入口 : ${jadeUrl} (v${jadeVersion})`);
  if (includeJade) {
    console.log(`   底图指向  : ${packsUrl}`);
    console.log(`   字库指向  : ${fontsUrl}`);
  }
  console.log('=======================================================');
}

main();
