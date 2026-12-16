'use strict';

// AtlasInk Jade — 前端运行时路径与环境配置
// 未来迁移至 AtlasInk Monorepo (apps/jade/) 或挂载至主站子路由 (/jade/) 时，
// 仅需通过 window.__JADE_CONFIG__ 注入即可零代码修改切换数据与接口基址。

const injected = (typeof window !== 'undefined' && window.__JADE_CONFIG__) || {};

export const JADE_CONFIG = {
  appName: 'AtlasInk Jade',
  appShort: 'Jade',
  appCode: 'JADE',
  version: '0.2.1',
  // 默认相对路径，兼容独立运行与 /jade/ 子路径部署；纯静态托管时由 deploy-config.js 覆盖为 R2 公开地址
  packsBaseUrl: injected.packsBaseUrl || 'packs',
  // 内置字体基址：留空则加载本地 web/fonts/；纯静态托管时指向 R2 的 /fonts 以极致瘦身 Pages 前端包
  fontsBaseUrl: injected.fontsBaseUrl || '',
  apiBaseUrl: injected.apiBaseUrl || '',
  // 本地 Node 服务支持服务端超大拼接；Cloudflare Pages 等纯静态托管时由 deploy-config.js 置为 false（避免请求 /api/capabilities 产生 404）
  enableServerStitch: injected.enableServerStitch !== undefined ? Boolean(injected.enableServerStitch) : true,
  deployMode: injected.deployMode || 'local',
};

export function resolvePackUrl(relPath) {
  const base = String(JADE_CONFIG.packsBaseUrl || 'packs').replace(/\/+$/, '');
  const clean = String(relPath || '').replace(/^\/+/, '');
  if (!clean) return base;
  // 若 packs/index.json 中已带 packs/ 前缀，避免重复拼接
  if (clean.startsWith('packs/')) {
    return `${base}/${clean.slice('packs/'.length)}`;
  }
  return `${base}/${clean}`;
}

export function resolveFontUrl(relFile, moduleUrl) {
  const customBase = String(JADE_CONFIG.fontsBaseUrl || '').replace(/\/+$/, '');
  if (customBase) {
    const fileName = String(relFile || '').split('/').pop();
    return `${customBase}/${fileName}`;
  }
  return new URL(relFile, moduleUrl).href;
}
