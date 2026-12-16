'use strict';

// AtlasInk Jade — 历史舆图国名精品字体加载与 TNO 级单字离屏精灵渲染引擎
// 特点：
//   1. 内置「邯郸康熙字典体【内府简】」「汉仪小隶书」，以 ArrayBuffer + FontFace 直接装载，本地离线与 R2 跨域通用；
//   2. 严格保留字库原生态字重（绝不对雕版宋体触发浏览器丑陋的 700 合成假粗体）；
//   3. 参照 TNO 地图编辑器工艺：纯外圈挖空描边（destination-out 保护刀刻笔锋）+ 深墨字双层柔纸光晕 + 微偏移立体投影 + 通透墨色融合；
//   4. 轻量 LRU 单字精灵缓存，60fps 流畅缩放拖动，导出 40K 大图前支持异步等字体就绪并按精确字号光栅化。

import { resolveFontUrl } from './config.js?v=5';
import { FONT_PRESETS } from './themes.js?v=24';

export const LABEL_STROKE_PRESETS = {
  thin:   { label: '细描边（保笔锋 · 推荐）', ratio: 0.032, minPx: 0.72, alpha: 0.50, shadowAlpha: 0.22 },
  normal: { label: '标准描边（贴近 TNO）',   ratio: 0.048, minPx: 0.90, alpha: 0.58, shadowAlpha: 0.26 },
  thick:  { label: '粗描边（高对比醒目）',   ratio: 0.070, minPx: 1.20, alpha: 0.70, shadowAlpha: 0.30 },
  none:   { label: '无描边（仅轻柔投影）',   ratio: 0.000, minPx: 0.00, alpha: 0.00, shadowAlpha: 0.42 },
};

const fontPromises = new Map();
const fontLoadedNames = new Set();
const readyListeners = new Set();

// 单字精灵 LRU 缓存（控制总条目上限，切换风格或字体就绪时自动失效）
const MAX_SPRITE_CACHE = 3200;
const spriteCache = new Map();
let fontCacheEpoch = 0;

export function onLabelFontReady(cb) {
  if (typeof cb === 'function') readyListeners.add(cb);
  return () => readyListeners.delete(cb);
}

export function clearLabelSpriteCache() {
  spriteCache.clear();
  fontCacheEpoch++;
}

export function getFontPresetMeta(presetKey = 'kangxi') {
  return FONT_PRESETS[presetKey] || FONT_PRESETS.kangxi || FONT_PRESETS.songti;
}

export function getStrokePresetMeta(strokeKey = 'thin') {
  return LABEL_STROKE_PRESETS[strokeKey] || LABEL_STROKE_PRESETS.thin;
}

// 异步装载内置字体文件（使用 ArrayBuffer + FontFace，绕过静态服务 MIME 限制且支持离线）
export async function ensureLabelFontLoaded(presetKey = 'kangxi') {
  const meta = getFontPresetMeta(presetKey);
  if (!meta || typeof document === 'undefined' || !document.fonts) return true;

  let newlyLoaded = false;
  if (meta.file && meta.fontName && typeof FontFace !== 'undefined') {
    if (!fontLoadedNames.has(meta.fontName)) {
      let p = fontPromises.get(meta.fontName);
      if (!p) {
        p = (async () => {
          const url = resolveFontUrl(meta.file, import.meta.url);
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const buf = await resp.arrayBuffer();
          const ff = new FontFace(meta.fontName, buf, { weight: '400', style: 'normal' });
          const loaded = await ff.load();
          document.fonts.add(loaded);
          fontLoadedNames.add(meta.fontName);
          return true;
        })().catch((err) => {
          fontPromises.delete(meta.fontName);
          console.warn('[label_font] 内置字体载入失败，将回退系统字体:', meta.file, err);
          return false;
        });
        fontPromises.set(meta.fontName, p);
      }
      const ok = await p;
      if (ok) newlyLoaded = true;
    }
  }

  try {
    const w = meta.weight || '400';
    await document.fonts.load(`${w} 48px ${meta.family}`, '大清帝国俄罗斯中华民国英属印度法兰西');
  } catch (_) {}

  if (newlyLoaded) {
    clearLabelSpriteCache();
    readyListeners.forEach((fn) => {
      try { fn(presetKey); } catch (_) {}
    });
  }
  return true;
}

// 触发后台静默加载，不阻塞首帧渲染；字体就绪后自动回调重绘
export function kickLabelFontLoad(presetKey = 'kangxi') {
  const meta = getFontPresetMeta(presetKey);
  if (!meta || !meta.file || !meta.fontName) return;
  if (fontLoadedNames.has(meta.fontName) || fontPromises.has(meta.fontName)) return;
  ensureLabelFontLoaded(presetKey);
}

// 量化渲染字号以大幅提高精灵缓存命中率（导出时可传 exact=true 走精确字号）
function quantizePx(px, exact = false) {
  if (exact) return Math.max(8, Math.round(px * 2) / 2);
  if (px <= 20) return Math.max(8, Math.round(px));
  if (px <= 56) return Math.round(px / 2) * 2;
  return Math.round(px / 4) * 4;
}

// 构造高质感单字精灵（纯外圈挖空描边 + 双层纸色柔晕 + 微偏移投影 + 通透本体）
function buildGlyphSprite(ch, px, opts) {
  const meta = getFontPresetMeta(opts.fontPreset);
  const strokeDef = getStrokePresetMeta(opts.strokePreset);
  const weight = meta.weight || '400';
  const fontScale = Number(meta.scale || 1.0);
  const fontPx = Math.max(6, px * fontScale);
  const isDarkText = opts.mode === 'dark';

  const strokeWidthScale = Math.max(0, Number(opts.strokeWidthScale ?? 1.0));
  const shadowStrength = Math.max(0, Number(opts.shadowStrength ?? 1.0));

  const effStrokeRatio = strokeWidthScale <= 0.01 ? 0 : strokeDef.ratio * strokeWidthScale;
  const rawStrokeW = effStrokeRatio > 0
    ? Math.max(strokeDef.minPx * Math.min(1.2, strokeWidthScale), fontPx * effStrokeRatio * (meta.strokeMul || 1.0))
    : 0;

  const haloBlur = isDarkText
    ? Math.max(2.0, fontPx * 0.088)
    : (rawStrokeW > 0 ? Math.max(1.2, fontPx * 0.042) : Math.max(1.8, fontPx * 0.075));
  const dropBlur = Math.max(1.0, fontPx * (isDarkText ? 0.055 : 0.062));
  const dropOffX = Math.max(0.3, fontPx * 0.012);
  const dropOffY = Math.max(0.6, fontPx * (isDarkText ? 0.026 : 0.032));

  const pad = Math.ceil(rawStrokeW * 2.8 + Math.max(haloBlur, dropBlur) * 2.2 + dropOffY + 6);
  let size = Math.ceil(fontPx * 1.44 + pad * 2);
  if (size % 2 !== 0) size++;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5 + fontPx * 0.025;
  const fontStr = `${weight} ${fontPx.toFixed(2)}px ${meta.family}`;

  const strokeCol = opts.strokeColor || (isDarkText ? 'rgb(248, 243, 232)' : 'rgb(10, 12, 16)');
  const fillCol = opts.fillColor || (isDarkText ? '#1c1712' : '#f1ebe5');
  const strokeAlpha = Math.min(0.95, strokeDef.alpha * (isDarkText ? 0.96 : 1.0));

  // 第 1 层：纯外圈描边（先 strokeText 再 destination-out 挖空内部，绝不啃噬康熙内府简刀刻笔锋！）
  if (rawStrokeW > 0.05) {
    if (isDarkText) {
      // 1a) 外层广域柔纸光晕：跨越深色政区或浓重山影时自然托出深墨字，彻底告别死白塑料框
      const haloCv = document.createElement('canvas');
      haloCv.width = haloCv.height = size;
      const hctx = haloCv.getContext('2d');
      if (hctx) {
        hctx.font = fontStr;
        hctx.textAlign = 'center';
        hctx.textBaseline = 'middle';
        hctx.lineJoin = 'round';
        hctx.lineCap = 'round';
        hctx.miterLimit = 2;
        hctx.lineWidth = rawStrokeW * 2.55;
        hctx.strokeStyle = strokeCol;
        hctx.strokeText(ch, cx, cy);
        hctx.globalCompositeOperation = 'destination-out';
        hctx.fillStyle = '#000';
        hctx.fillText(ch, cx, cy);

        ctx.save();
        ctx.globalAlpha = Math.min(0.66, strokeAlpha * 0.80);
        ctx.shadowColor = strokeCol;
        ctx.shadowBlur = haloBlur;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
        ctx.drawImage(haloCv, 0, 0);
        ctx.restore();
      }

      // 1b) 内层精细贴边：保持雕版细横与小字锐利清朗，如同活字轻压在舆图宣纸之上
      const rimCv = document.createElement('canvas');
      rimCv.width = rimCv.height = size;
      const rctx = rimCv.getContext('2d');
      if (rctx) {
        rctx.font = fontStr;
        rctx.textAlign = 'center';
        rctx.textBaseline = 'middle';
        rctx.lineJoin = 'round';
        rctx.lineCap = 'round';
        rctx.miterLimit = 2;
        rctx.lineWidth = rawStrokeW * 1.28;
        rctx.strokeStyle = strokeCol;
        rctx.strokeText(ch, cx, cy);
        rctx.globalCompositeOperation = 'destination-out';
        rctx.fillStyle = '#000';
        rctx.fillText(ch, cx, cy);

        ctx.save();
        ctx.globalAlpha = Math.min(0.84, strokeAlpha * 1.12);
        ctx.drawImage(rimCv, 0, 0);
        ctx.restore();
      }
    } else {
      // 浅白字：TNO 原版纯外圈半透明暗墨描边 + 轻柔暗影
      const ringCv = document.createElement('canvas');
      ringCv.width = ringCv.height = size;
      const rctx = ringCv.getContext('2d');
      if (rctx) {
        rctx.font = fontStr;
        rctx.textAlign = 'center';
        rctx.textBaseline = 'middle';
        rctx.lineJoin = 'round';
        rctx.lineCap = 'round';
        rctx.miterLimit = 2;
        rctx.lineWidth = rawStrokeW * 2.0;
        rctx.strokeStyle = strokeCol;
        rctx.strokeText(ch, cx, cy);
        rctx.globalCompositeOperation = 'destination-out';
        rctx.fillStyle = '#000';
        rctx.fillText(ch, cx, cy);

        ctx.save();
        ctx.globalAlpha = strokeAlpha;
        if (shadowStrength > 0.01) {
          const shA = Math.min(0.55, strokeDef.shadowAlpha * 1.15 * shadowStrength);
          ctx.shadowColor = `rgba(0, 0, 0, ${shA.toFixed(3)})`;
          ctx.shadowBlur = haloBlur;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = Math.max(0.4, fontPx * 0.014);
        }
        ctx.drawImage(ringCv, 0, 0);
        ctx.restore();
      }
    }
  }

  // 第 2 层：通透本体字 + 细腻立体落影（深墨字自带微暗落影增加沉稳雕塑感；浅白字悬浮通透）
  ctx.save();
  ctx.font = fontStr;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = isDarkText ? 0.89 : 0.86;
  ctx.fillStyle = fillCol;

  if (shadowStrength > 0.01) {
    if (isDarkText) {
      // 深墨字在浅底上的微偏移墨影：克制雅致，赋予浮雕活字般的立体分量
      const baseSh = rawStrokeW > 0.05 ? 0.21 : 0.34;
      const shA = Math.min(0.50, baseSh * shadowStrength);
      ctx.shadowColor = `rgba(18, 14, 10, ${shA.toFixed(3)})`;
      ctx.shadowBlur = dropBlur;
      ctx.shadowOffsetX = dropOffX;
      ctx.shadowOffsetY = dropOffY;
    } else {
      const baseSh = rawStrokeW > 0.05 ? 0.30 : 0.48;
      const shA = Math.min(0.66, baseSh * shadowStrength);
      ctx.shadowColor = `rgba(0, 0, 0, ${shA.toFixed(3)})`;
      ctx.shadowBlur = dropBlur;
      ctx.shadowOffsetX = dropOffX;
      ctx.shadowOffsetY = dropOffY;
    }
  }
  ctx.fillText(ch, cx, cy);
  ctx.restore();

  return { canvas, size, renderPx: px };
}

export function getLabelGlyphSprite(ch, px, opts, exact = false) {
  if (!ch || !px || px <= 0 || typeof document === 'undefined') return null;
  kickLabelFontLoad(opts.fontPreset);

  const qPx = quantizePx(px, exact);
  const key = `${fontCacheEpoch}|${opts.fontPreset}|${opts.strokePreset}|${opts.mode}|${opts.fillColor}|${opts.strokeColor}|${Math.round((opts.strokeWidthScale ?? 1) * 100)}|${Math.round((opts.shadowStrength ?? 1) * 100)}|${qPx}|${ch}`;

  let hit = spriteCache.get(key);
  if (hit) {
    // 简单 LRU 刷新
    spriteCache.delete(key);
    spriteCache.set(key, hit);
    return hit;
  }

  hit = buildGlyphSprite(ch, qPx, opts);
  if (!hit) return null;

  if (spriteCache.size >= MAX_SPRITE_CACHE) {
    const firstKey = spriteCache.keys().next().value;
    if (firstKey !== undefined) spriteCache.delete(firstKey);
  }
  spriteCache.set(key, hit);
  return hit;
}
