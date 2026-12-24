'use strict';

// AtlasInk Portal — 运行时配置解析模块
// 通过 window.__ATLASINK_PORTAL__（由 portal-config.js 注入）覆盖默认路径，
// 实现本地联调、Cloudflare Pages 整站聚合与外链模式之间的零代码切换。

const injected = (typeof window !== 'undefined' && window.__ATLASINK_PORTAL__) || {};

function normalizeDirUrl(url, fallback) {
  const raw = String(url || fallback || '').trim();
  if (!raw) return fallback;
  // 站内子目录路径统一确保以 / 结尾，避免相对资源解析偏移
  if (raw.startsWith('/') && !raw.endsWith('/') && !/\.[a-z0-9]+$/i.test(raw)) {
    return `${raw}/`;
  }
  return raw;
}

export const PORTAL_CONFIG = {
  appName: 'AtlasInk',
  jadeUrl: normalizeDirUrl(injected.jadeUrl, '/jade/'),
  jadeVersion: String(injected.jadeVersion || '0.2.1'),
  ravineStatus: String(injected.ravineStatus || 'planning'),
  ravineUrl: injected.ravineUrl ? normalizeDirUrl(injected.ravineUrl, '') : '',
  repoUrl: String(injected.repoUrl || 'https://github.com/ExTetragon/AtlasInk'),
  showcaseImages: (injected.showcaseImages && typeof injected.showcaseImages === 'object')
    ? { ...injected.showcaseImages }
    : {},
};

export function isExternalUrl(url) {
  return /^https?:\/\//i.test(String(url || ''));
}
