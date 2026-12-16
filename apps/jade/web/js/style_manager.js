'use strict';

// AtlasInk Jade — 独立视觉风格管理器 (StyleSpec v2)
// 严格执行「内容与风格彻底解耦」原则：
//   风格配置只管画面视觉，绝对不包含国家自定义颜色、政区归属、占领关系、地名、国名偏移、年代、视角与地理数据源。

import {
  DEFAULT_THEME_ID,
  FONT_PRESETS,
  LOOK_DEFAULTS,
  SHORE_EFFECT_PRESETS,
  getTheme,
} from './themes.js?v=24';

export const STYLE_SCHEMA_VERSION = 7;
export const CUSTOM_STYLES_STORAGE_KEY = 'atlasink_jade_custom_styles_v1';
export const ACTIVE_STYLE_STORAGE_KEY = 'atlasink_jade_active_style_v7';
const LEGACY_CUSTOM_STYLES_KEY = 'atlasjade_ink_custom_styles_v1';
const LEGACY_ACTIVE_STYLE_KEY = 'atlasink_jade_active_style_v1';

export function rgb255ToHex(arr) {
  if (!arr || arr.length < 3) return '#46648c';
  const c = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0))).toString(16).padStart(2, '0');
  return `#${c(arr[0])}${c(arr[1])}${c(arr[2])}`;
}

export function rgb01ToHex(arr) {
  if (!arr || arr.length < 3) return '#333333';
  return rgb255ToHex([arr[0] * 255, arr[1] * 255, arr[2] * 255]);
}

export function normalizeHex(str) {
  if (typeof str !== 'string') return null;
  let h = str.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(h)) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return `#${h.toLowerCase()}`;
}

export function hexToRgb255(hex) {
  const n = normalizeHex(hex);
  if (!n) return null;
  const v = parseInt(n.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function hexToRgb01(hex) {
  const rgb = hexToRgb255(hex);
  if (!rgb) return null;
  return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
}

function inferShoreEffect(sh) {
  const hasShelf = (sh.seaShelf ?? 0) > 0.02;
  const hasRim = (sh.waterRimK ?? 0) > 0.02;
  const hasWaves = (sh.waterlines ?? 0) > 0.02;
  if (!hasShelf && !hasRim && !hasWaves) return 'none';
  if (hasWaves && (sh.seaGrad ?? 0) > 0.5) return 'glow_waves';
  if (hasWaves) return 'waterlines';
  if (hasRim && (sh.waterRimK ?? 0) >= 0.64) return 'glow';
  return 'shelf';
}

// 默认要素层配置（按完整风格模板的 defaults 全套联动初始化）
export function createDefaultConfig(themeId = DEFAULT_THEME_ID) {
  const th = getTheme(themeId);
  const sh = th.shader || {};
  const lk = { ...LOOK_DEFAULTS, ...(th.look || {}) };
  const def = th.defaults || {};

  const coastStyleVal = sh.coastStyle ?? 0;
  let coastMode = def.coastMode || 'a1';
  if (!def.coastMode) {
    if (coastStyleVal > 0.5) coastMode = 'a2';
    else if ((sh.coastOutDark ?? 0.3) <= 0.01 && (lk.coast_seam ?? 0.3) <= 0.01) coastMode = 'none';
  }

  const mouthMode = def.mouthMode || sh.mouthMode || (coastStyleVal > 0.5 ? 'coast' : 'none');
  const borderStyle = def.countryBorderStyle || ((sh.borderGlow ?? 0) > 0.5 ? 'glow' : 'solid');
  const innerPreset = def.innerGlowPreset || (
    (sh.innerTint ?? 0) <= 0.02 ? 'off' : ((sh.innerWide ?? 0) >= 0.45 ? 'wide' : 'tight')
  );
  const shoreEffect = def.shoreEffect && SHORE_EFFECT_PRESETS[def.shoreEffect]
    ? def.shoreEffect
    : inferShoreEffect(sh);
  const shoreFlags = SHORE_EFFECT_PRESETS[shoreEffect] || SHORE_EFFECT_PRESETS.shelf;

  return {
    // 1. 海洋与水域
    oceanMode: sh.oceanMode || 'full',                         // 'full' | 'white' | 'transparent'
    seaGradMode: def.seaGradMode || ((sh.seaGrad ?? 0) > 0.5 ? 'gradient' : 'solid'), // 'solid' | 'gradient' | 'bathy_steps' | 'engraved_sea' | 'parchment_rhumb'
    shoreEffect,                                               // 'shelf' | 'waterlines' | 'glow' | 'glow_waves' | 'none'
    showSeaShelf: shoreFlags.showSeaShelf,
    showWaterRim: shoreFlags.showWaterRim,
    showWaterlines: shoreFlags.showWaterlines,
    showSeaLandShadow: def.showSeaLandShadow !== false,        // 40K 陆地投海阴影（默认开启）
    showOceanRelief: (sh.oceanRelief ?? 0) > 0.02,
    caspianMode: 'ocean',                                      // 'ocean' | 'lake'

    // 2. 河流与湖泊
    showRivers: true,
    riverDetail: 'auto',                                       // 'auto' | 'world' | 'major' | 'regional' | 'medium' | 'all'
    showWideRivers: true,
    wideRiverStyle: def.wideRiverStyle || 'solid',             // 'lake_bank' (浅填水蓝+细岸线) | 'solid' (同河流实心填充)
    mouthMode,                                                 // 'none' | 'coast' | 'shallow'
    showLakes: true,

    // 3. 地形与海岸
    landPalette: def.landPalette || 'classic',                 // 'classic' | 'hypsometric' | 'parchment'
    coastMode,                                                 // 'a1' | 'a2' | 'emboss' | 'cel_wave' | 'ink_brush' | 'none'
    reliefMode: def.reliefMode || 'default',                   // 'default' | 'cel' | 'ink' | 'flat'

    // 4. 政区、边界与占领
    fillStyle: def.fillStyle || 'watercolor',                  // 'relief' | 'watercolor' | 'hollow_band' | 'engraving' | 'parchment_wash' | 'cel_block' | 'ink_mineral' | 'halftone_dot' | 'solid' | 'wireframe'
    innerGlowPreset: innerPreset,                              // 'off' | 'tight' | 'wide'
    countryBorderStyle: borderStyle,                           // 'none' | 'solid' | 'double_cased' | 'shadow_groove' | 'ink_brush' | 'glow' | 'dashed' | 'dashdot' | 'dashdotdot'
    showProvBorder: def.showProvBorder !== undefined ? Boolean(def.showProvBorder) : false,
    showPrefBorder: def.showPrefBorder !== undefined ? Boolean(def.showPrefBorder) : false,
    showCntyBorder: def.showCntyBorder !== undefined ? Boolean(def.showCntyBorder) : false,
    subBorderDash: def.subBorderDash || 'solid',               // 'solid' | 'dashed' | 'dashdot' | 'dashdotdot'
    occColorMode: 'occupier',                                  // 'occupier' | 'custom'
    occCustomColor: '#1f1b24',
    occDensity: 0.55,
    occAlpha: 0.78,

    // 5. 文字与经纬网
    showLabels: true,
    showCities: true,
    cityLevel: def.cityLevel || 'prov',                        // 'capital' | 'prov' | 'pref'
    showGraticule: true,
    textTone: 'auto',                                          // 'auto' | 'light' | 'dark'
    fontPreset: def.fontPreset || 'kangxi',
    labelScale: 1.0,
    labelCurve: def.labelCurve ?? 1.0,                         // 弯曲弧度系数 (0=拉直, 1=自然贴合领土骨架, 1.8=增强弧度)
    labelSpacing: def.labelSpacing ?? 1.0,                     // 字距舒展系数
    labelStrokePreset: def.labelStrokePreset || (th.textTone === 'dark' ? 'thin' : 'normal'), // 'thin' | 'normal' | 'thick' | 'none'
    labelStrokeMode: 'auto',                                   // 'auto' | 'custom'
    labelStrokeColor: '#120c20',
    labelStrokeWidth: def.labelStrokeWidth ?? 1.0,
    labelShadow: def.labelShadow ?? 1.0,                       // 文字立体阴影强弱 (0..1.6)
  };
}

export function createDefaultFilters(themeId = DEFAULT_THEME_ID) {
  const th = getTheme(themeId);
  const bmDef = th.defaults?.basemapFilters || {};
  return {
    basemap: {
      warmth: Number(bmDef.warmth ?? 0.0),
      clarity: Number(bmDef.clarity ?? 0.0),
      vintage: Number(bmDef.vintage ?? 0.0),
      vignette: Number(bmDef.vignette ?? 0.0),
      seaGradShift: Number(bmDef.seaGradShift ?? 0.0),
      halftone: Number(bmDef.halftone ?? 0.0),
      misregister: Number(bmDef.misregister ?? 0.0),
      inkLine: Number(bmDef.inkLine ?? 0.0),
    },
    frame: {
      vintage: 0.0,
      vignette: 0.0,
      contrast: 1.0,
    },
  };
}

export function createBaselineStyle(themeId = DEFAULT_THEME_ID) {
  const th = getTheme(themeId);
  return {
    schemaVersion: STYLE_SCHEMA_VERSION,
    kind: 'atlasink-jade-style',
    id: th.id,
    name: th.label.split('·')[0].trim(),
    baseThemeId: th.id,
    config: createDefaultConfig(th.id),
    shaderOverrides: {},
    lookOverrides: {},
    filters: createDefaultFilters(th.id),
  };
}

export function cloneStyle(style) {
  return JSON.parse(JSON.stringify(style));
}

export function sanitizeStyleSpec(raw, fallbackThemeId = DEFAULT_THEME_ID) {
  const baseId = (raw && typeof raw.baseThemeId === 'string') ? getTheme(raw.baseThemeId).id : getTheme(fallbackThemeId).id;
  const base = createBaselineStyle(baseId);
  if (!raw || typeof raw !== 'object') return base;

  if (typeof raw.id === 'string' && raw.id.trim()) base.id = raw.id.trim();
  if (typeof raw.name === 'string' && raw.name.trim()) base.name = raw.name.trim();

  if (raw.config && typeof raw.config === 'object') {
    for (const k of Object.keys(base.config)) {
      if (raw.config[k] !== undefined && raw.config[k] !== null) {
        base.config[k] = raw.config[k];
      }
    }
    if (!FONT_PRESETS[base.config.fontPreset]) {
      base.config.fontPreset = 'kangxi';
    }
    // 若加载旧存档未带 shoreEffect 字段，根据旧三个开关自动反推
    if (!raw.config.shoreEffect) {
      const s = base.config.showSeaShelf !== false;
      const r = base.config.showWaterRim !== false;
      const w = base.config.showWaterlines === true;
      if (!s && !r && !w) base.config.shoreEffect = 'none';
      else if (w && base.config.seaGradMode === 'gradient') base.config.shoreEffect = 'glow_waves';
      else if (w) base.config.shoreEffect = 'waterlines';
      else base.config.shoreEffect = 'shelf';
    }
  }

  if (raw.shaderOverrides && typeof raw.shaderOverrides === 'object') {
    for (const [k, v] of Object.entries(raw.shaderOverrides)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        base.shaderOverrides[k] = v;
      } else if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        base.shaderOverrides[k] = [...v];
      }
    }
  }

  if (raw.lookOverrides && typeof raw.lookOverrides === 'object') {
    for (const [k, v] of Object.entries(raw.lookOverrides)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        base.lookOverrides[k] = v;
      }
    }
  }

  if (raw.filters && typeof raw.filters === 'object') {
    if (raw.filters.basemap && typeof raw.filters.basemap === 'object') {
      for (const k of Object.keys(base.filters.basemap)) {
        const v = Number(raw.filters.basemap[k]);
        if (Number.isFinite(v)) base.filters.basemap[k] = v;
      }
    }
    if (raw.filters.frame && typeof raw.filters.frame === 'object') {
      for (const k of Object.keys(base.filters.frame)) {
        const v = Number(raw.filters.frame[k]);
        if (Number.isFinite(v)) base.filters.frame[k] = v;
      }
    }
  }

  return base;
}

export function getStyleValueAndDefault(style, kind, key) {
  const th = getTheme(style.baseThemeId);
  const baseCfg = createDefaultConfig(style.baseThemeId);
  const baseFlt = createDefaultFilters(style.baseThemeId);

  if (kind === 'shader') {
    const defVal = th.shader[key] !== undefined
      ? th.shader[key]
      : (key === 'celLitCol' ? [255.0, 246.0, 218.0] : (key === 'celShdCol' ? [174.0, 192.0, 224.0] : undefined));
    const curVal = style.shaderOverrides[key] !== undefined ? style.shaderOverrides[key] : defVal;
    const modified = style.shaderOverrides[key] !== undefined && !valuesEqual(curVal, defVal);
    return { value: curVal, defaultValue: defVal, modified };
  }
  if (kind === 'look') {
    const defVal = th.look?.[key] ?? LOOK_DEFAULTS[key] ?? 0;
    const curVal = style.lookOverrides[key] !== undefined ? style.lookOverrides[key] : defVal;
    const modified = style.lookOverrides[key] !== undefined && !valuesEqual(curVal, defVal);
    return { value: curVal, defaultValue: defVal, modified };
  }
  if (kind === 'basemapFilter') {
    const defVal = baseFlt.basemap[key] ?? 0;
    const curVal = style.filters?.basemap?.[key] ?? defVal;
    return { value: curVal, defaultValue: defVal, modified: !valuesEqual(curVal, defVal) };
  }
  if (kind === 'frameFilter') {
    const defVal = baseFlt.frame[key] ?? 0;
    const curVal = style.filters?.frame?.[key] ?? defVal;
    return { value: curVal, defaultValue: defVal, modified: !valuesEqual(curVal, defVal) };
  }
  if (kind === 'config') {
    const defVal = baseCfg[key];
    const curVal = style.config?.[key] ?? defVal;
    return { value: curVal, defaultValue: defVal, modified: !valuesEqual(curVal, defVal) };
  }
  return { value: 0, defaultValue: 0, modified: false };
}

function valuesEqual(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 1e-3) return false;
    }
    return true;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-4;
  }
  return a === b;
}

export function countStyleModifications(style) {
  let n = 0;
  const base = createBaselineStyle(style.baseThemeId);
  const skipCfg = new Set(['showSeaShelf', 'showWaterRim', 'showWaterlines']);
  for (const k of Object.keys(base.config)) {
    if (skipCfg.has(k)) continue;
    if (!valuesEqual(style.config[k], base.config[k])) n++;
  }
  for (const [k, v] of Object.entries(style.shaderOverrides || {})) {
    const def = getTheme(style.baseThemeId).shader[k];
    if (!valuesEqual(v, def)) n++;
  }
  for (const [k, v] of Object.entries(style.lookOverrides || {})) {
    const def = getTheme(style.baseThemeId).look?.[k] ?? LOOK_DEFAULTS[k] ?? 0;
    if (!valuesEqual(v, def)) n++;
  }
  for (const k of Object.keys(base.filters.basemap)) {
    if (!valuesEqual(style.filters?.basemap?.[k], base.filters.basemap[k])) n++;
  }
  for (const k of Object.keys(base.filters.frame)) {
    if (!valuesEqual(style.filters?.frame?.[k], base.filters.frame[k])) n++;
  }
  return n;
}

export function resolveFontFamily(presetKey) {
  return (FONT_PRESETS[presetKey] && FONT_PRESETS[presetKey].family) || FONT_PRESETS.kangxi.family;
}

export function loadCustomStyles() {
  try {
    const raw = localStorage.getItem(CUSTOM_STYLES_STORAGE_KEY) || localStorage.getItem(LEGACY_CUSTOM_STYLES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((it) => sanitizeStyleSpec(it));
  } catch {
    return [];
  }
}

export function saveCustomStyles(list) {
  try {
    localStorage.setItem(CUSTOM_STYLES_STORAGE_KEY, JSON.stringify(list));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || '浏览器存储空间不足' };
  }
}

export function loadActiveStyle() {
  try {
    // 仅读取当前 v3 架构的活动风格缓存，避免旧版粗黑国界与宋体缓存覆盖全新的康熙内府简 + 无界水彩晕边标杆
    const raw = localStorage.getItem(ACTIVE_STYLE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Number(parsed.schemaVersion || 0) < STYLE_SCHEMA_VERSION) return null;
    return sanitizeStyleSpec(parsed);
  } catch {
    return null;
  }
}

export function saveActiveStyle(style) {
  try {
    localStorage.setItem(ACTIVE_STYLE_STORAGE_KEY, JSON.stringify(style));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || '浏览器存储空间不足' };
  }
}
