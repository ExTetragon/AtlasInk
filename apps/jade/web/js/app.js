'use strict';

// AtlasInk Jade v0.2.1 — 主工作台控制器
// 严格遵循：地图内容 (app.world) 与地图风格 (stylePanel.style) 彻底解耦。

import { JADE_CONFIG, resolvePackUrl } from './config.js?v=5';
import { HistoricalMapRenderer } from './renderer.js?v=40';
import { DEFAULT_THEME_ID, MAP_THEMES, getTheme } from './themes.js?v=24';
import {
  createBaselineStyle,
  loadActiveStyle,
  sanitizeStyleSpec,
} from './style_manager.js?v=13';
import { StylePanelController } from './style_ui.js?v=16';
import {
  safeAutoSaveWorld,
  loadAutoSavedWorld,
  listProtectionSnapshots,
  createProtectionSnapshot,
  deleteProtectionSnapshot,
  applyUndoCommand,
  describeUndoCommand,
  formatBytes,
  formatTimeStamp,
} from './project_guard.js?v=3';
import { CropExportController } from './crop_export.js?v=6';
import { enhanceAllSelects, enhanceAllColorPickers, initGlobalTooltip } from './ui_widgets.js?v=4';

export const APP_VERSION = JADE_CONFIG.version;

// 典雅历史地图册默认和谐配色池
const PALETTE = [
  '#b94a48', '#3c6e91', '#4d8263', '#c68f3d', '#7b5a92', '#b86a43',
  '#3e8286', '#9b4b6b', '#697f42', '#526596', '#b87d56', '#725c7d',
  '#4f7d99', '#a65c52', '#5b8a72', '#a8844c', '#6e6a9c', '#9c6848',
  '#477a6b', '#8e5166', '#6b8552', '#4c6d87', '#b56761', '#7d744a',
  '#5c5e8a', '#99645a', '#4b8085', '#a67b63',
];

const $ = (id) => document.getElementById(id);

const glCanvas = $('glCanvas');
const overlayCanvas = $('overlayCanvas');
const renderer = new HistoricalMapRenderer(glCanvas, overlayCanvas);

// 全局编辑器状态（内容层独立，绝不混入底图视觉参数）
const app = {
  version: APP_VERSION,
  packList: [],
  currentPackId: '',
  currentPackPresets: [],
  currentPresetId: '',
  defaultPreset: null,
  world: null,
  activeTag: 'QING',
  brushScope: 'pref',     // 'pref' | 'cnty' | 'prov' | 'country'
  paintMode: 'owner',     // 'owner' | 'occ'
  eraser: false,
  zenMode: false,
  inspectorOpen: true,
  layout: { top: false, left: false, right: false }, // 独立贴边状态（默认全悬浮胶囊模式）
  activeTab: 'factions',  // 'factions' | 'style' | 'project'
  factionFilterText: '',
  undoStack: [],
  redoStack: [],
  hasUnsavedEdits: false,
  editCounter: 0,
  lastAutoSaveInfo: null, // { ok, bytes, savedAt, error }
  byPref: new Map(),
  byProv: new Map(),
  // 交互与物理惯性状态
  isPanning: false,
  isPainting: false,
  draggingLabelTag: null,
  draggingLabelPrev: null,
  editingPropSnapshot: null, // 用于将名称/颜色连续输入合并为单条 Undo 命令
  spaceDown: false,
  lastPointer: { x: 0, y: 0 },
  panSamples: [],
  strokeChanges: null,
  saveTimer: 0,
  toastTimer: 0,
  cmdItems: [],
  cmdActiveIdx: 0,
  // 快捷导出选项
  quickExportFormat: 'jpeg',
  quickExportQuality: 0.90,
};

let stylePanel = null;
let cropExport = null;

// ================= 灵动胶囊通知 (Dynamic Pill Toast) =================
function showToast(msg, tone = 'info') {
  if (!msg) return;
  const pill = $('toastPill');
  const txt = $('toastText');
  const dot = $('toastDot');
  if ($('statusLeft')) $('statusLeft').textContent = msg;
  if (!pill || !txt) return;
  txt.textContent = msg;
  if (dot) {
    const col = tone === 'ok' ? '#4cb782' : (tone === 'warn' ? '#f06060' : '#60a5fa');
    dot.style.background = col;
    dot.style.boxShadow = `0 0 8px ${col}`;
  }
  pill.classList.add('show');
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => pill.classList.remove('show'), 2800);
}

function setStatus(left, right) {
  if (left != null) showToast(left);
  if (right != null && $('statusRight')) {
    $('statusRight').textContent = right;
  }
}

// ================= 精密测绘加载帷幕控制器（Rolling Counter + 24段电平表 + TNO 仪式感） =================
const LOADER_SEG_COUNT = 24;
const loaderState = {
  pct: -1,
  hideTimers: [],
  blurTimer: 0,
  segs: [],
};

function ensureLoaderMeterCells() {
  if (loaderState.segs.length === LOADER_SEG_COUNT) return loaderState.segs;
  const host = $('loaderMeterCells');
  if (!host) return [];
  host.innerHTML = '';
  const segs = [];
  for (let i = 0; i < LOADER_SEG_COUNT; i++) {
    const seg = document.createElement('span');
    seg.className = 'meter-seg';
    host.appendChild(seg);
    segs.push(seg);
  }
  loaderState.segs = segs;
  return segs;
}

function setLoaderProgressVisual(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const segs = ensureLoaderMeterCells();
  const fill = $('loaderProgressFill');
  if (fill) fill.style.width = `${clamped}%`;

  const litCount = clamped >= 100 ? LOADER_SEG_COUNT : Math.max(1, Math.round((clamped / 100) * LOADER_SEG_COUNT));
  for (let i = 0; i < segs.length; i++) {
    const isLit = i < litCount;
    const isHead = clamped < 100 && i === litCount - 1;
    segs[i].classList.toggle('lit', isLit && !isHead);
    segs[i].classList.toggle('head', isHead);
  }

  if (loaderState.pct === clamped) return;
  const prev = loaderState.pct;
  loaderState.pct = clamped;

  const d0 = Math.floor(clamped / 100);
  const d1 = Math.floor((clamped % 100) / 10);
  const d2 = clamped % 10;
  const slotH = 46;
  const slot0 = $('rcSlot0');
  const reels = [$('rcReel0'), $('rcReel1'), $('rcReel2')];
  const digits = [d0, d1, d2];

  if (slot0) slot0.classList.toggle('is-zero', d0 === 0);
  const animateBlur = prev >= 0 && Math.abs(clamped - prev) >= 4;
  reels.forEach((reel, i) => {
    if (!reel) return;
    if (animateBlur) reel.classList.add('rolling');
    reel.style.transform = `translateY(${-digits[i] * slotH}px)`;
  });
  if (animateBlur) {
    clearTimeout(loaderState.blurTimer);
    loaderState.blurTimer = setTimeout(() => {
      reels.forEach((r) => r?.classList.remove('rolling'));
    }, 150);
  }
}

function clearLoaderHideTimers() {
  while (loaderState.hideTimers.length) {
    clearTimeout(loaderState.hideTimers.pop());
  }
}

function inferLoaderProgress(text) {
  const s = String(text || '');
  // 大图分块导出实时进度（自动解析「第 X / Y 块」）
  const tileMatch = s.match(/第\s*(\d+)\s*\/\s*(\d+)\s*块/);
  if (tileMatch) {
    const cur = Number(tileMatch[1]) || 1;
    const tot = Math.max(1, Number(tileMatch[2]) || 1);
    const pct = Math.min(92, Math.max(12, Math.round(10 + (cur / tot) * 82)));
    return { pct, step: cur >= tot ? 3 : 2, isExport: true };
  }
  if (s.includes('无缝拼接') || s.includes('生成最终图片')) return { pct: 96, step: 3, isExport: true };
  if (s.includes('规划文字') || s.includes('准备高清')) return { pct: 12, step: 0, isExport: true };
  // 启动底图包真实分阶段进度
  if (s.includes('读取底图包') || s.includes('正在加载底图包')) return { pct: 16, step: 0, isExport: false };
  if (s.includes('并行加载地形')) return { pct: 42, step: 1, isExport: false };
  if (s.includes('解码高精度政区')) return { pct: 64, step: 2, isExport: false };
  if (s.includes('解析共享拓扑')) return { pct: 78, step: 2, isExport: false };
  if (s.includes('流式海岸') || s.includes('光追瓦片')) return { pct: 90, step: 3, isExport: false };
  if (s.includes('就绪')) return { pct: 100, step: 4, isExport: false };
  if (s.includes('历史格局')) return { pct: 55, step: 2, isExport: false };
  return null;
}

function updateLoaderStepRows(stepIdx, isExport) {
  const stepsBox = $('loaderSteps');
  const chip = $('loaderModeChip');
  if (chip) chip.textContent = isExport ? 'EXPORT' : (stepIdx >= 4 ? 'READY' : 'BOOT');
  if (!stepsBox) return;
  stepsBox.style.display = isExport ? 'none' : '';
  stepsBox.querySelectorAll('.loader-row').forEach((row) => {
    const idx = Number(row.dataset.step);
    const done = idx < stepIdx;
    const active = idx === stepIdx;
    row.classList.toggle('done', done);
    row.classList.toggle('active', active);
    const st = row.querySelector('.lr-state');
    if (st) st.textContent = done ? 'DONE' : (active ? 'LOAD' : 'WAIT');
  });
}

function showLoading(show, text = '') {
  const m = $('loadingMask');
  if (!m) return;
  clearLoaderHideTimers();
  ensureLoaderMeterCells();

  if (show) {
    m.classList.remove('hidden', 'leaving');
    if (text && $('loadingText')) $('loadingText').textContent = text;
    const info = inferLoaderProgress(text);
    if (info) {
      setLoaderProgressVisual(info.pct);
      updateLoaderStepRows(info.step, info.isExport);
    } else if (loaderState.pct < 0) {
      setLoaderProgressVisual(8);
      updateLoaderStepRows(0, false);
    }
  } else {
    setLoaderProgressVisual(100);
    updateLoaderStepRows(4, false);
    if ($('loadingText')) $('loadingText').textContent = '40K 地形与政区引擎已就绪';
    // 短暂停顿让 100% 滚动到位与 4 行 DONE 完整呈现，随后执行四角准星舒张收幕
    const t1 = setTimeout(() => {
      m.classList.add('leaving');
      const t2 = setTimeout(() => {
        m.classList.add('hidden');
        m.classList.remove('leaving');
      }, 430);
      loaderState.hideTimers.push(t2);
    }, 200);
    loaderState.hideTimers.push(t1);
  }
}

function triggerThemeRipple(clientX, clientY) {
  const el = $('themeRipple');
  if (!el) return;
  const rx = clientX != null ? `${Math.round((clientX / window.innerWidth) * 100)}%` : '82%';
  const ry = clientY != null ? `${Math.round((clientY / window.innerHeight) * 100)}%` : '24%';
  el.style.setProperty('--rx', rx);
  el.style.setProperty('--ry', ry);
  el.classList.remove('animate');
  void el.offsetWidth;
  el.classList.add('animate');
}

function closeAllPopovers(exceptId = '') {
  document.querySelectorAll('.glass-popover.open').forEach((p) => {
    if (p.id !== exceptId) p.classList.remove('open');
  });
}

function hasAnyModalOpen() {
  return Boolean(
    $('cmdModal')?.classList.contains('open')
    || $('helpModal')?.classList.contains('open')
    || $('guardModal')?.classList.contains('open')
    || $('tileWarnModal')?.classList.contains('open')
    || cropExport?.active
  );
}

function syncRendererViewportInsets() {
  if (app.zenMode || cropExport?.active) {
    renderer.setViewportInsets({ top: 0, right: 0, bottom: 0, left: 0 });
    return;
  }
  const lay = app.layout || { top: false, left: false, right: false };
  // 贴边顶栏高 44px；悬浮顶栏下沿在 52px（+4px 呼吸缝），保证北极上边界始终可拉至顶栏下方完整露出
  const top = lay.top ? 44 : 56;
  const left = lay.left ? 48 : 0;
  const right = (lay.right && app.inspectorOpen) ? 332 : 0;
  renderer.setViewportInsets({ top, right, bottom: 0, left });
}

// ================= 纯屏演示模式 (Tab) =================
function setZenMode(on) {
  const next = Boolean(on);
  if (app.zenMode === next) return;
  app.zenMode = next;
  closeAllPopovers();
  document.body.classList.toggle('zen-mode', next);
  $('btnZenToggle')?.classList.toggle('active', next);
  syncRendererViewportInsets();
  if (next) {
    showToast('已进入极净纯屏演示（按 Tab 或 Esc 恢复界面）', 'info');
  }
}

// ================= 右侧单栏检查器抽屉 & 布局贴边系统（全局一键 ⇄ 单胶囊独立贴边） =================
const LAYOUT_STORAGE_KEY = 'atlasink_jade_layout_v1';

function loadSavedLayout() {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return { top: false, left: false, right: false };
    const p = JSON.parse(raw);
    return {
      top: Boolean(p?.top),
      left: Boolean(p?.left),
      right: Boolean(p?.right),
    };
  } catch {
    return { top: false, left: false, right: false };
  }
}

function saveLayoutState() {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(app.layout));
  } catch {}
}

function syncTopDockDensity() {
  const lay = app.layout || { top: false, left: false, right: false };
  const vw = window.innerWidth || 1440;
  const availW = lay.top
    ? vw - 20
    : vw - (lay.left ? 48 : 0) - (lay.right && app.inspectorOpen ? 332 : 0) - 24;
  document.body.classList.toggle('top-compact', availW < 1560);
  document.body.classList.toggle('top-tight', availW < 1260);
  requestAnimationFrame(() => updateEraSliderPos());
}

function applyLayoutState({ save = true, toastMsg = '' } = {}) {
  const lay = app.layout;
  document.body.classList.toggle('dock-top', Boolean(lay.top));
  document.body.classList.toggle('dock-left', Boolean(lay.left));
  document.body.classList.toggle('dock-right', Boolean(lay.right));
  document.body.classList.toggle('inspector-collapsed', !app.inspectorOpen);

  const allDocked = Boolean(lay.top && lay.left && lay.right);
  const btnGlobal = $('btnLayoutMode');
  if (btnGlobal) {
    btnGlobal.classList.toggle('active', allDocked);
    btnGlobal.setAttribute('data-tip', allDocked ? '一键切回：悬浮胶囊模式' : '一键切换：贴边侧栏工作台');
  }
  const btnTop = $('btnDockTop');
  if (btnTop) {
    btnTop.classList.toggle('active', lay.top);
    btnTop.setAttribute('data-tip', lay.top ? '顶栏：浮回悬浮胶囊' : '顶栏：单独吸顶贴边');
  }
  const btnLeft = $('btnDockLeft');
  if (btnLeft) {
    btnLeft.classList.toggle('active', lay.left);
    btnLeft.setAttribute('data-tip', lay.left ? '左侧工具栏：浮回悬浮胶囊' : '左侧工具栏：单独贴左变侧栏');
  }
  const btnRight = $('btnDockRight');
  if (btnRight) {
    btnRight.classList.toggle('active', lay.right);
    const tip = lay.right ? '右侧面板：浮回悬浮胶囊' : '右侧面板：单独贴右变成满高侧栏';
    btnRight.setAttribute('data-jtip', tip);
    btnRight.removeAttribute('title');
  }

  syncTopDockDensity();
  syncRendererViewportInsets();
  if (save) saveLayoutState();
  if (toastMsg) showToast(toastMsg, 'info');
}

function toggleGlobalLayoutMode() {
  const allDocked = Boolean(app.layout.top && app.layout.left && app.layout.right);
  const next = !allDocked;
  app.layout = { top: next, left: next, right: next };
  applyLayoutState({
    save: true,
    toastMsg: next ? '已切换为「贴边侧栏工作台」模式' : '已切换为「悬浮胶囊」模式',
  });
}

function toggleSingleDock(part) {
  if (!['top', 'left', 'right'].includes(part)) return;
  app.layout[part] = !app.layout[part];
  const names = { top: '顶栏', left: '左侧工具栏', right: '右侧面板' };
  applyLayoutState({
    save: true,
    toastMsg: app.layout[part] ? `${names[part]}已单独贴边为侧栏` : `${names[part]}已浮回悬浮胶囊`,
  });
}

function setInspectorOpen(open) {
  app.inspectorOpen = Boolean(open);
  $('inspectorDrawer')?.classList.toggle('collapsed', !app.inspectorOpen);
  $('btnToggleInspector')?.classList.toggle('active', app.inspectorOpen);
  document.body.classList.toggle('inspector-collapsed', !app.inspectorOpen);
  syncTopDockDensity();
  syncRendererViewportInsets();
}

function switchInspectorTab(tabName) {
  const tabs = ['factions', 'style', 'project'];
  const idx = Math.max(0, tabs.indexOf(tabName));
  app.activeTab = tabs[idx];
  const slider = $('tabSlider');
  if (slider) slider.style.transform = `translateX(${idx * 100}%)`;
  document.querySelectorAll('#inspectorTabs .tab-btn').forEach((btn) => {
    const on = btn.dataset.tab === app.activeTab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  tabs.forEach((t) => {
    $(`pane-${t}`)?.classList.toggle('active', t === app.activeTab);
  });
  if (app.activeTab === 'project') {
    renderProjectTab();
  }
}

// ================= 自动保存显式状态灯 & 工程 Tab 渲染 =================
function setAutoSaveIndicator(state, detailMsg = '') {
  const dot = $('saveLedDot');
  const txt = $('saveLedText');
  const btn = $('btnSaveIndicator');
  const badge = $('autoSaveBadge');
  const card = $('autoSaveCard');
  const detail = $('autoSaveDetail');

  if (dot) dot.className = `save-led ${state}`;
  if (btn) btn.classList.toggle('is-error', state === 'error');
  if (txt) {
    txt.textContent = state === 'saving' ? '保存中…' : (state === 'error' ? '保存失败!' : '已保存');
  }
  if (badge) {
    badge.className = `status-tag ${state}`;
    badge.textContent = state === 'saving' ? '写入中' : (state === 'error' ? '写入失败' : '正常');
  }
  if (card) card.classList.toggle('is-error', state === 'error');
  if (detail && detailMsg) detail.textContent = detailMsg;
}

function areWorldOwnersCompatible(owners) {
  if (!owners || typeof owners !== 'object' || Array.isArray(owners)) return false;
  for (const ridKey of Object.keys(owners)) {
    if (!renderer.regionById.has(Number(ridKey))) return false;
  }
  return true;
}

function flushAutoSaveNow() {
  clearTimeout(app.saveTimer);
  app.saveTimer = null;
  if (!app.world || !app.currentPackId) return null;
  if (renderer.pack?.borderVersion && !app.world.borderVersion) {
    app.world.borderVersion = renderer.pack.borderVersion;
  }
  const res = safeAutoSaveWorld(app.currentPackId, app.world);
  app.lastAutoSaveInfo = res;
  if (res.ok) {
    setAutoSaveIndicator(
      'ok',
      `最近自动保存：${formatTimeStamp(res.savedAt)}（${formatBytes(res.bytes)}）`
    );
  } else {
    setAutoSaveIndicator('error', res.error);
    showToast(res.error, 'warn');
  }
  if (app.activeTab === 'project') renderProjectStatsOnly();
  return res;
}

function scheduleAutoSave({ markDirty = true, immediate = false } = {}) {
  if (markDirty) {
    app.hasUnsavedEdits = true;
    app.editCounter++;
  }
  if (immediate) {
    flushAutoSaveNow();
    return;
  }
  setAutoSaveIndicator('saving', '正在将当前修改写入浏览器本地缓存…');
  clearTimeout(app.saveTimer);
  app.saveTimer = setTimeout(() => flushAutoSaveNow(), 450);
}

window.addEventListener('beforeunload', () => {
  if (app.saveTimer) flushAutoSaveNow();
});

function exportCurrentProjectFile() {
  if (!app.world) return false;
  // 工程文件保存内容层 + 可选引用风格（导入时明确区分内容与风格）
  const payload = {
    schemaVersion: 2,
    format: 'atlasink-jade-project-v2',
    appVersion: APP_VERSION,
    packId: app.currentPackId,
    borderVersion: app.world.borderVersion || renderer.pack?.borderVersion || '',
    presetId: app.currentPresetId,
    title: app.world.title || '未命名历史地图工程',
    year: app.world.year || 1911,
    countries: app.world.countries,
    owners: app.world.owners,
    occupations: app.world.occupations || {},
    labelOverrides: app.world.labelOverrides || {},
    attachedStyle: stylePanel ? sanitizeStyleSpec(stylePanel.style) : null,
  };
  const jsonStr = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(payload.title || 'AtlasInk_Jade_工程').replace(/[\\/:*?"<>|]/g, '_')}.hmap.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  app.hasUnsavedEdits = false;
  showToast(`工程已导出 (.hmap.json · ${formatBytes(blob.size)})`, 'ok');
  return true;
}

function renderProjectStatsOnly() {
  if (!app.world) return;
  if ($('projYearBadge')) $('projYearBadge').textContent = String(app.world.year || '—');
  const titleInp = $('projTitleInput');
  if (titleInp && document.activeElement !== titleInp) {
    titleInp.value = app.world.title || '';
  }
  if ($('statCountries')) $('statCountries').textContent = String(Object.keys(app.world.countries || {}).length);
  if ($('statOwners')) $('statOwners').textContent = String(Object.keys(app.world.owners || {}).length);
  if ($('statOcc')) $('statOcc').textContent = String(Object.keys(app.world.occupations || {}).length);
}

function renderSnapshotsList() {
  const list = listProtectionSnapshots();
  if ($('snapshotCountBadge')) $('snapshotCountBadge').textContent = String(list.length);
  const box = $('snapshotList');
  if (!box) return;
  box.innerHTML = '';
  if (!list.length) {
    box.innerHTML = '<div class="custom-empty">暂无保护快照 · 切换年代/导入工程时可自动生成，也可点击上方手动新建</div>';
    return;
  }
  for (const snap of list) {
    const div = document.createElement('div');
    div.className = 'snapshot-item';
    div.innerHTML =
      `<div class="snap-top"><span class="snap-title" title="${snap.title}">${snap.title}</span><span class="snap-time">${formatTimeStamp(snap.createdAt)}</span></div>` +
      `<div class="snap-meta">${snap.reason} · ${snap.countryCount} 势力 · ${snap.ownerCount} 地块</div>` +
      `<div class="snap-actions"><button class="subtle-btn btn-snap-restore">恢复此快照</button><button class="subtle-btn danger-text btn-snap-del">删除</button></div>`;

    div.querySelector('.btn-snap-restore').addEventListener('click', async () => {
      if (snap.packId && snap.packId !== app.currentPackId) {
        showToast(`该快照属于底图包「${snap.packId}」，请先切换至对应底图包再恢复`, 'warn');
        return;
      }
      const curBorderVer = renderer.pack?.borderVersion || '';
      if (curBorderVer && snap.world?.borderVersion && snap.world.borderVersion !== curBorderVer) {
        showToast(`该快照边界版本（${snap.world.borderVersion}）与当前底图（${curBorderVer}）不匹配，已阻止恢复`, 'warn');
        return;
      }
      if (!areWorldOwnersCompatible(snap.world?.owners)) {
        showToast('该快照包含当前底图不存在的政区 ID，无法恢复', 'warn');
        return;
      }
      await guardDestructiveAction(`恢复快照「${snap.title}」`, () => {
        app.world = JSON.parse(JSON.stringify(snap.world));
        if (curBorderVer && !app.world.borderVersion) app.world.borderVersion = curBorderVer;
        app.undoStack.length = 0;
        app.redoStack.length = 0;
        app.hasUnsavedEdits = true;
        renderer.syncWorld(app.world);
        renderCountryList();
        renderProjectTab();
        scheduleAutoSave({ markDirty: true, immediate: true });
        showToast(`已恢复保护快照：${snap.title}`, 'ok');
      }, { skipGuardIfClean: false });
    });

    div.querySelector('.btn-snap-del').addEventListener('click', () => {
      deleteProtectionSnapshot(snap.id);
      renderSnapshotsList();
      showToast('已删除该保护快照', 'info');
    });
    box.appendChild(div);
  }
}

function renderPackMetaCard() {
  const card = $('packMetaCard');
  if (!card) return;
  const p = renderer.pack;
  const caps = renderer.getExportCapabilities();
  const rows = [
    ['当前版本', `${JADE_CONFIG.appName} v${APP_VERSION}`],
    ['底图包 ID', app.currentPackId || '—'],
    ['投影定义', p?.projection?.name || 'Compact Miller'],
    ['政区数量', `${p?.regionCount || renderer.regions.length} 块`],
    ['水系版本', p?.hydroVersion || '标准'],
    ['山影精度', renderer.reliefPyramid?.ready ? `40K 流式 (${renderer.reliefPyramid.meta.width}×${renderer.reliefPyramid.meta.height})` : renderer.reliefEngine],
    ['显卡纹理上限', `${caps.maxTextureSize} px`],
    ['大图导出模式', cropExport?.serverStitchCap ? '自动分块（支持 40K 本地拼图）' : `自动分块（浏览器 ≤ ${caps.maxDim} px）`],
  ];
  card.innerHTML = rows.map(([k, v]) => `<div class="meta-kv"><span>${k}</span><strong title="${v}">${v}</strong></div>`).join('');
}

function renderProjectTab() {
  renderProjectStatsOnly();
  renderSnapshotsList();
  renderPackMetaCard();
}

// ================= 防丢档保护确认弹窗（覆盖所有高危操作） =================
function openGuardModal(actionTitle, detailDesc) {
  return new Promise((resolve) => {
    const modal = $('guardModal');
    if (!modal) { resolve('discard'); return; }
    $('guardModalTitle').textContent = `确认执行：${actionTitle}`;
    $('guardModalDesc').textContent = detailDesc;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');

    const cleanup = (choice) => {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
      $('btnGuardExportFirst').onclick = null;
      $('btnGuardSnapAndGo').onclick = null;
      $('btnGuardDiscardGo').onclick = null;
      $('btnGuardCancel').onclick = null;
      $('btnGuardClose').onclick = null;
      modal.onclick = null;
      resolve(choice);
    };

    $('btnGuardExportFirst').onclick = () => {
      exportCurrentProjectFile();
      $('guardModalDesc').textContent = '已为您导出当前工程 (.hmap.json)。现在可放心选择「存保护快照并继续」或「放弃改动并继续」。';
    };
    $('btnGuardSnapAndGo').onclick = () => cleanup('snapshot');
    $('btnGuardDiscardGo').onclick = () => cleanup('discard');
    $('btnGuardCancel').onclick = () => cleanup('cancel');
    $('btnGuardClose').onclick = () => cleanup('cancel');
    modal.onclick = (e) => { if (e.target === modal) cleanup('cancel'); };
  });
}

async function guardDestructiveAction(actionLabel, onProceed, { onCancel = null, skipGuardIfClean = true } = {}) {
  const hasEdits = app.hasUnsavedEdits || app.undoStack.length > 0;
  if (skipGuardIfClean && !hasEdits) {
    await onProceed();
    return true;
  }
  const summary = app.world
    ? `当前工程「${app.world.title || '未命名'}」（${Object.keys(app.world.countries || {}).length} 个势力，累计 ${app.editCounter} 次修改）将被「${actionLabel}」整体覆盖。建议先导出工程文件或保存一份独立保护快照。`
    : `此操作将覆盖当前工程内容，请确认是否先备份。`;

  const choice = await openGuardModal(actionLabel, summary);
  if (choice === 'cancel') {
    if (onCancel) onCancel();
    showToast(`已取消：${actionLabel}`, 'info');
    return false;
  }
  if (choice === 'snapshot') {
    const snapRes = createProtectionSnapshot({
      packId: app.currentPackId,
      presetId: app.currentPresetId,
      reason: `${actionLabel}前自动保护`,
      world: app.world,
    });
    if (!snapRes.ok) {
      setAutoSaveIndicator('error', snapRes.error);
      showToast(snapRes.error, 'warn');
      alert(`${snapRes.error}\n\n操作已中止以防数据丢失，请先点击导出 .hmap.json！`);
      if (onCancel) onCancel();
      return false;
    }
    renderSnapshotsList();
    showToast(`已创建保护快照「${snapRes.snapshot.title}」`, 'ok');
  }
  await onProceed();
  return true;
}

// ================= 高清导出瓦片不完整核验弹窗 =================
function openTileWarnDialog({ requested, summaryLines, hasAtlasOverflow }) {
  return new Promise((resolve) => {
    const modal = $('tileWarnModal');
    if (!modal) { resolve('cancel'); return; }
    $('tileWarnDesc').textContent = hasAtlasOverflow
      ? `请求尺寸 (${requested[0]} × ${requested[1]}) 单帧所需 40K 瓦片数超过 GPU 图集缓存上限，强行导出可能出现局部降清，建议缩小框选范围或降低分辨率：`
      : `目标导出区域 (${requested[0]} × ${requested[1]}) 的 40K 高清瓦片在规定时间内尚未全部加载完成，为避免静默输出局部糊图，请选择处理方式：`;
    const ul = $('tileWarnList');
    ul.innerHTML = summaryLines.map((s) => `<li>${s}</li>`).join('');
    $('btnTileWaitMore').style.display = hasAtlasOverflow ? 'none' : '';
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');

    const cleanup = (choice) => {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
      $('btnTileWaitMore').onclick = null;
      $('btnTileForceGo').onclick = null;
      $('btnTileCancel').onclick = null;
      $('btnTileWarnClose').onclick = null;
      modal.onclick = null;
      resolve(choice);
    };
    $('btnTileWaitMore').onclick = () => cleanup('wait');
    $('btnTileForceGo').onclick = () => cleanup('force');
    $('btnTileCancel').onclick = () => cleanup('cancel');
    $('btnTileWarnClose').onclick = () => cleanup('cancel');
    modal.onclick = (e) => { if (e.target === modal) cleanup('cancel'); };
  });
}

// ================= 政区索引与完整命令式 Undo/Redo =================
function buildRegionIndexes() {
  app.byPref.clear();
  app.byProv.clear();
  for (const r of renderer.regions) {
    const pk = `${r.prov}||${r.pref}`;
    if (!app.byPref.has(pk)) app.byPref.set(pk, []);
    app.byPref.get(pk).push(r.id);
    if (!app.byProv.has(r.prov)) app.byProv.set(r.prov, []);
    app.byProv.get(r.prov).push(r.id);
  }
}

function getEffectiveScope(ev) {
  if (ev && ev.altKey) return 'cnty';
  if (ev && ev.shiftKey) return 'prov';
  return app.brushScope;
}

function collectTargetRegionIds(rid, scope) {
  const reg = renderer.regionById.get(rid);
  if (!reg) return [];
  if (scope === 'cnty') return [rid];
  if (scope === 'pref') return app.byPref.get(`${reg.prov}||${reg.pref}`) || [rid];
  if (scope === 'prov') return app.byProv.get(reg.prov) || [rid];
  if (scope === 'country') {
    const owners = app.world.owners || {};
    const targetTag = owners[rid] || '';
    const out = [];
    for (const r of renderer.regions) {
      if ((owners[r.id] || '') === targetTag) out.push(r.id);
    }
    return out;
  }
  return [rid];
}

function pushUndoCommand(cmd) {
  if (!cmd) return;
  if (cmd.type === 'regions' && (!cmd.changes || !cmd.changes.length)) return;
  app.undoStack.push(cmd);
  if (app.undoStack.length > 80) app.undoStack.shift();
  app.redoStack.length = 0;
  scheduleAutoSave({ markDirty: true });
}

function undo() {
  const cmd = app.undoStack.pop();
  if (!cmd) { showToast('没有可撤销的操作'); return; }
  app.redoStack.push(cmd);
  const res = applyUndoCommand(app.world, cmd, false);
  if (res.activeTag && app.world.countries[res.activeTag]) app.activeTag = res.activeTag;
  renderer.syncWorld(app.world, {
    rebuildInnerField: res.rebuildInnerField,
    rebuildBorders: res.rebuildBorders,
    rebuildLabels: res.rebuildLabels,
  });
  renderCountryList();
  scheduleAutoSave({ markDirty: true });
  showToast(`已撤销：${describeUndoCommand(cmd)}`);
}

function redo() {
  const cmd = app.redoStack.pop();
  if (!cmd) { showToast('没有可重做的操作'); return; }
  app.undoStack.push(cmd);
  const res = applyUndoCommand(app.world, cmd, true);
  if (res.activeTag && app.world.countries[res.activeTag]) app.activeTag = res.activeTag;
  renderer.syncWorld(app.world, {
    rebuildInnerField: res.rebuildInnerField,
    rebuildBorders: res.rebuildBorders,
    rebuildLabels: res.rebuildLabels,
  });
  renderCountryList();
  scheduleAutoSave({ markDirty: true });
  showToast(`已重做：${describeUndoCommand(cmd)}`);
}

// ================= 快捷导出设置联动 =================
function syncQuickExportUI() {
  const vis = renderer.getResolvedVisual();
  const isTransparent = vis.oceanMode === 'transparent';
  const fmtSel = $('quickExportFormat');
  const qRow = $('quickExportQualityRow');
  const hint = $('quickExportTransparentHint');

  if (fmtSel) {
    if (isTransparent) {
      fmtSel.value = 'png';
      fmtSel.disabled = true;
    } else {
      fmtSel.disabled = false;
      fmtSel.value = app.quickExportFormat;
    }
  }
  const effFmt = isTransparent ? 'png' : app.quickExportFormat;
  if (qRow) qRow.style.display = effFmt === 'jpeg' ? '' : 'none';
  if (hint) hint.style.display = isTransparent ? '' : 'none';
}

// ================= 势力列表与编辑 =================
function renderCountryList() {
  if (!app.world) return;
  const countries = app.world.countries || {};
  const owners = app.world.owners || {};
  const counts = {};
  for (const tag of Object.values(owners)) {
    if (tag) counts[tag] = (counts[tag] || 0) + 1;
  }

  const allTags = Object.keys(countries).sort((a, b) => (counts[b] || 0) - (counts[a] || 0));
  if ($('countryCount')) $('countryCount').textContent = String(allTags.length);

  if (!countries[app.activeTag] && allTags.length) {
    app.activeTag = allTags[0];
  }

  const q = (app.factionFilterText || '').trim().toLowerCase();
  const tags = q
    ? allTags.filter((t) => `${countries[t]?.name || ''} ${t}`.toLowerCase().includes(q))
    : allTags;

  const box = $('countryList');
  if (!box) return;
  box.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const tag of tags) {
    const info = countries[tag];
    const div = document.createElement('div');
    div.className = 'country-item' + (tag === app.activeTag && !app.eraser ? ' selected' : '');
    div.innerHTML =
      `<span class="swatch" style="background:${info.color || '#888'}"></span>` +
      `<span class="cname" title="${info.name} (${tag})">${info.name}</span>` +
      `<span class="ccnt">${counts[tag] || 0}</span>`;
    div.addEventListener('click', () => {
      app.activeTag = tag;
      app.eraser = false;
      $('btnEraser')?.classList.remove('active');
      syncActiveCountryEditor();
      renderCountryList();
    });
    frag.appendChild(div);
  }
  box.appendChild(frag);
  syncActiveCountryEditor();
  if (app.activeTab === 'project') renderProjectStatsOnly();
}

function syncActiveCountryEditor() {
  const info = app.world?.countries?.[app.activeTag];
  const col = info?.color || '#c9a24b';
  if ($('editColor')) $('editColor').value = col;
  if ($('editColorPreview')) $('editColorPreview').style.background = col;
  if ($('editName') && document.activeElement !== $('editName')) {
    $('editName').value = info?.name || '';
  }
  if ($('activeFactionOrb')) {
    $('activeFactionOrb').style.background = app.eraser ? 'transparent' : col;
    $('activeFactionOrb').style.borderStyle = app.eraser ? 'dashed' : 'solid';
  }
}

function addNewCountry() {
  if (!app.world) return;
  const existing = Object.keys(app.world.countries || {});
  let n = existing.length + 1;
  while (app.world.countries[`F${n}`]) n++;
  const tag = `F${n}`;
  const prevActive = app.activeTag;
  const info = { name: `新政权 ${n}`, color: PALETTE[(n - 1) % PALETTE.length], short: `${n}` };
  app.world.countries[tag] = info;
  app.activeTag = tag;
  app.eraser = false;
  $('btnEraser')?.classList.remove('active');
  pushUndoCommand({ type: 'addCountry', tag, info: { ...info }, prevActiveTag: prevActive });
  renderer.syncWorld(app.world, { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: true });
  renderCountryList();
  $('editName')?.focus();
  $('editName')?.select();
  showToast(`已新建势力：${info.name}`, 'ok');
}

// ================= 顶栏合并历史年代切换（宽屏分段胶囊 / 窄屏自动切换暗玻璃下拉） =================
function renderEraDock(presetsList, activeId) {
  const segBox = $('eraSegments');
  const compactSel = $('eraCompactSelect');
  app.currentPresetId = activeId || presetsList[0]?.id || '';

  if (segBox) {
    segBox.querySelectorAll('.era-btn').forEach((b) => b.remove());
    presetsList.forEach((pr) => {
      const btn = document.createElement('button');
      btn.className = 'era-btn' + (pr.id === app.currentPresetId ? ' active' : '');
      btn.dataset.presetId = pr.id;
      const parts = pr.name.split('·').map(s => s.trim());
      const yr = parts[0] || pr.name;
      const eraTag = parts.length > 1 ? parts[1].replace(/(前夕|后|铁幕|基准)$/, '') : '';
      if (eraTag) {
        btn.innerHTML = `<span class="era-yr">${yr}</span><span class="era-tag"> ${eraTag}</span>`;
      } else {
        btn.innerHTML = `<span class="era-yr">${yr}</span>`;
      }
      btn.title = pr.name;
      btn.addEventListener('click', () => switchEraPreset(pr.id));
      segBox.appendChild(btn);
    });
  }

  if (compactSel) {
    compactSel.innerHTML = '';
    presetsList.forEach((pr) => {
      const opt = document.createElement('option');
      opt.value = pr.id;
      const parts = pr.name.split('·').map(s => s.trim());
      const eraTag = parts.length > 1 ? parts[1].replace(/(前夕|后|铁幕|基准)$/, '') : '';
      opt.textContent = eraTag ? `${parts[0]} ${eraTag}` : pr.name;
      compactSel.appendChild(opt);
    });
    compactSel.value = app.currentPresetId;
  }

  requestAnimationFrame(() => updateEraSliderPos());
}

function updateEraSliderPos() {
  const slider = $('eraSlider');
  const activeBtn = document.querySelector('#eraSegments .era-btn.active');
  if (!slider || !activeBtn || !activeBtn.offsetWidth) return;
  slider.style.width = `${activeBtn.offsetWidth}px`;
  slider.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

async function switchEraPreset(presetId) {
  if (presetId === app.currentPresetId) return;
  const entry = app.packList.find(x => x.id === app.currentPackId);
  const pr = (app.currentPackPresets || []).find(x => x.id === presetId);
  if (!entry || !pr) return;

  await guardDestructiveAction(`切换年代至「${pr.name}」`, async () => {
    app.currentPresetId = pr.id;
    if ($('presetSelect')) $('presetSelect').value = pr.id;
    if ($('eraCompactSelect')) $('eraCompactSelect').value = pr.id;
    document.querySelectorAll('#eraSegments .era-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.presetId === pr.id);
    });
    updateEraSliderPos();

    showLoading(true, `正在加载 ${pr.name} 历史格局…`);
    const bVer = renderer.pack?.borderVersion ? `?v=${encodeURIComponent(renderer.pack.borderVersion)}` : '';
    const preset = await (await fetch(`${resolvePackUrl(entry.path)}/${pr.file}${bVer}`)).json();
    if (renderer.pack?.borderVersion && !preset.borderVersion) preset.borderVersion = renderer.pack.borderVersion;
    app.defaultPreset = preset;
    app.world = JSON.parse(JSON.stringify(preset));
    app.undoStack.length = 0;
    app.redoStack.length = 0;
    app.hasUnsavedEdits = false;
    app.editCounter = 0;
    renderer.syncWorld(app.world);
    renderCountryList();
    renderProjectTab();
    scheduleAutoSave({ markDirty: false, immediate: true });
    showLoading(false);
    showToast(`已切换至 ${pr.name}`, 'ok');
  }, {
    onCancel: () => {
      if ($('presetSelect')) $('presetSelect').value = app.currentPresetId;
      if ($('eraCompactSelect')) $('eraCompactSelect').value = app.currentPresetId;
    },
  });
}

// ================= 全局命令搜索弹窗 (Ctrl+K) =================
function openCmdModal() {
  closeAllPopovers();
  const m = $('cmdModal');
  m.classList.add('open');
  m.setAttribute('aria-hidden', 'false');
  const inp = $('regionSearch');
  inp.value = '';
  renderCmdResults('');
  setTimeout(() => inp.focus(), 20);
}

function closeCmdModal() {
  const m = $('cmdModal');
  m.classList.remove('open');
  m.setAttribute('aria-hidden', 'true');
}

function renderCmdResults(rawQ) {
  const q = rawQ.trim().toLowerCase();
  const box = $('searchResults');
  box.innerHTML = '';
  app.cmdItems = [];
  app.cmdActiveIdx = 0;

  const addGroup = (title, items) => {
    if (!items.length) return;
    const h = document.createElement('div');
    h.className = 'cmd-group-title';
    h.textContent = title;
    box.appendChild(h);
    for (const it of items) {
      const idx = app.cmdItems.length;
      app.cmdItems.push(it);
      const row = document.createElement('div');
      row.className = 'search-hit' + (idx === 0 ? ' active' : '');
      row.dataset.idx = String(idx);
      const dotHtml = it.color ? `<span class="hit-dot" style="background:${it.color}"></span>` : '';
      row.innerHTML = `<div class="hit-left">${dotHtml}<span class="hit-name">${it.name}</span></div><span class="hit-meta">${it.meta || ''}</span>`;
      row.addEventListener('mouseenter', () => setCmdActive(idx));
      row.addEventListener('click', () => executeCmdItem(idx));
      box.appendChild(row);
    }
  };

  if (!q) {
    const bms = (renderer.pack?.bookmarks || []).map((bm) => ({
      name: bm.name,
      meta: '快捷视角',
      color: '#60a5fa',
      run: () => { renderer.flyTo(bm.cx, bm.cy, bm.zoomMul, true); showToast(`视角飞跃：${bm.name}`); },
    }));
    addGroup('快捷视角书签', bms);

    const themes = MAP_THEMES.slice(0, 5).map((t) => ({
      name: t.label.split('（')[0].trim(),
      meta: '底图风格预设',
      color: `rgb(${Math.round(t.shader.waterCol[0])},${Math.round(t.shader.waterCol[1])},${Math.round(t.shader.waterCol[2])})`,
      run: () => stylePanel?.setStyle(createBaselineStyle(t.id)),
    }));
    addGroup('渲染风格快切', themes);
    return;
  }

  // 1. 匹配势力
  const facHits = [];
  for (const [tag, info] of Object.entries(app.world?.countries || {})) {
    if (`${info.name} ${tag}`.toLowerCase().includes(q)) {
      facHits.push({
        name: info.name,
        meta: `选中势力 · ${tag}`,
        color: info.color || '#888',
        run: () => {
          app.activeTag = tag;
          app.eraser = false;
          $('btnEraser')?.classList.remove('active');
          renderCountryList();
          const lb = renderer.computedLabels.find((l) => l.tag === tag);
          if (lb) renderer.animateTo(lb.x, lb.y, Math.max(renderer.zoom, 1.05 * renderer.dpr), 500);
          showToast(`已选中并定位：${info.name}`, 'ok');
        },
      });
      if (facHits.length >= 6) break;
    }
  }
  addGroup('历史势力', facHits);

  // 2. 匹配政区
  const regHits = [];
  for (const r of renderer.regions) {
    const hay = `${r.name} ${r.pref} ${r.prov} ${r.country} ${r.nameFt || ''} ${r.nameEn || ''} ${r.provEn || ''}`.toLowerCase();
    if (hay.includes(q)) {
      const ownTag = app.world?.owners?.[r.id];
      const ownCol = ownTag ? app.world?.countries?.[ownTag]?.color : null;
      regHits.push({
        name: r.name,
        meta: r.src === 'CHGIS_1911' ? `${r.prov} · ${r.pref}` : `${r.country} · ${r.prov}`,
        color: ownCol || '#64748b',
        run: () => {
          renderer.animateTo(r.cx, r.cy, Math.max(renderer.zoom, 2.8 * renderer.dpr), 520);
          renderer.hoverRegionId = r.id;
          updateHoverHud(r.id, null);
          showToast(`已定位至：${r.prov} · ${r.name}`);
        },
      });
      if (regHits.length >= 24) break;
    }
  }
  addGroup('政区与地理单元', regHits);

  // 3. 快捷地理坐标
  const geoSpots = [
    { name: '里海（海洋 / 湖泊可切换）', keys: '里海 caspian 高加索 巴库', cx: 0.640, cy: 0.335, z: 6.2 },
    { name: '渤海湾 · 黄河口', keys: '渤海 黄河口 辽河口 莱州湾', cx: 0.831, cy: 0.354, z: 7.5 },
    { name: '孟加拉 · 恒河口', keys: '恒河 恒河口 孟加拉 加尔各答', cx: 0.750, cy: 0.456, z: 7.2 },
    { name: '长三角 · 长江口与太湖', keys: '长江口 太湖 上海 崇明 南京', cx: 0.835, cy: 0.405, z: 7.8 },
  ];
  const bmHits = [
    ...(renderer.pack?.bookmarks || [])
      .filter((bm) => bm.name.toLowerCase().includes(q))
      .map((bm) => ({
        name: bm.name.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim() || bm.name,
        meta: '快捷视角',
        color: '#60a5fa',
        run: () => { renderer.flyTo(bm.cx, bm.cy, bm.zoomMul, true); showToast(`视角飞跃：${bm.name}`); },
      })),
    ...geoSpots
      .filter((g) => `${g.name} ${g.keys}`.toLowerCase().includes(q))
      .map((g) => ({
        name: g.name,
        meta: '地理坐标',
        color: '#4cb782',
        run: () => { renderer.flyTo(g.cx, g.cy, g.z, true); showToast(`已飞跃至：${g.name}`); },
      })),
  ];
  addGroup('视角与地标', bmHits);

  if (!app.cmdItems.length) {
    box.innerHTML = `<div class="cmd-group-title" style="padding:18px 12px;text-align:center;">未找到匹配「${rawQ}」的政区或势力</div>`;
  }
}

function setCmdActive(idx) {
  if (!app.cmdItems.length) return;
  app.cmdActiveIdx = ((idx % app.cmdItems.length) + app.cmdItems.length) % app.cmdItems.length;
  document.querySelectorAll('#searchResults .search-hit').forEach((el) => {
    const on = Number(el.dataset.idx) === app.cmdActiveIdx;
    el.classList.toggle('active', on);
    if (on) el.scrollIntoView({ block: 'nearest' });
  });
}

function executeCmdItem(idx) {
  const it = app.cmdItems[idx];
  if (!it) return;
  closeCmdModal();
  it.run();
}

// ================= 画布交互 =================
function findLabelUnder(mx, my) {
  if (!renderer.getResolvedVisual().showLabels) return null;
  const wx = renderer.wrapX;
  const W = renderer.mapW;
  const nmx = wx ? (((mx % W) + W) % W) : mx;
  for (const lb of renderer.computedLabels) {
    const hitR = Math.max(22, lb.size * 0.9);
    let dx = nmx - lb.x;
    if (wx && Math.abs(dx) > W * 0.5) dx = dx > 0 ? dx - W : dx + W;
    const dy = my - lb.y;
    if (dx * dx + dy * dy <= hitR * hitR) return lb;
  }
  return null;
}

function paintAt(rid, ev) {
  if (!rid || !app.world) return;
  const scope = getEffectiveScope(ev);
  const targetRids = collectTargetRegionIds(rid, scope);
  const field = app.paintMode === 'occ' ? 'occ' : 'owner';
  const dict = field === 'occ' ? app.world.occupations : app.world.owners;
  const newTag = app.eraser ? '' : app.activeTag;

  let changed = false;
  for (const id of targetRids) {
    const key = String(id);
    const prev = dict[key] || '';
    if (prev === newTag) continue;
    if (newTag) dict[key] = newTag;
    else delete dict[key];
    app.strokeChanges.set(`${field}:${key}`, {
      field, rid: key,
      prev: app.strokeChanges.has(`${field}:${key}`) ? app.strokeChanges.get(`${field}:${key}`).prev : prev,
      next: newTag,
    });
    changed = true;
  }
  if (changed) {
    renderer.syncWorld(app.world, { rebuildInnerField: false, rebuildBorders: true, rebuildLabels: false });
  }
}

function updateHoverHud(rid, ev) {
  const mainEl = $('hudMain');
  const subEl = $('hudSub');
  const swEl = $('hudSwatch');
  if (!mainEl || !subEl) return;

  if (renderer.hideCountries) {
    const r = rid ? renderer.regionById.get(rid) : null;
    const locStr = r
      ? (r.src === 'CHGIS_1911' ? `${r.prov} · ${r.pref} · ${r.name}` : `${r.country} · ${r.prov}${r.name !== r.prov ? ` · ${r.name}` : ''}`)
      : '海洋 / 自然地理底图';
    mainEl.textContent = locStr;
    subEl.textContent = '纯自然底图模式 · 左键拖图 · Tab 纯屏演示';
    if (swEl) swEl.style.background = '#4cb782';
    return;
  }
  if (!rid) {
    mainEl.textContent = '海域 · 自然地理空间';
    subEl.textContent = '左键拖图 · 滚轮平滑缩放 · Ctrl+K 搜索 · Tab 纯屏';
    if (swEl) swEl.style.background = 'rgba(255,255,255,0.22)';
    return;
  }
  const r = renderer.regionById.get(rid);
  if (!r) return;
  const ownTag = app.world?.owners?.[rid] || '';
  const occTag = app.world?.occupations?.[rid] || '';
  const ownInfo = ownTag ? app.world.countries[ownTag] : null;
  const ownName = ownInfo ? ownInfo.name : '无归属（空白）';
  const occStr = occTag && occTag !== ownTag ? ` · 占领：${app.world.countries[occTag]?.name || occTag}` : '';
  const scopeLabel = { pref: '按府', cnty: '按县', prov: '按省', country: '整国' }[getEffectiveScope(ev)];
  const pathStr = r.src === 'CHGIS_1911'
    ? `${r.prov} · ${r.pref} · ${r.name}${r.type ? ` (${r.type})` : ''}`
    : `${r.country} · ${r.prov}${r.name !== r.prov ? ` · ${r.name}` : ''}`;
  mainEl.textContent = pathStr;
  subEl.textContent = `${ownName}${occStr} · ${scopeLabel}笔刷`;
  if (swEl) swEl.style.background = ownInfo?.color || 'rgba(255,255,255,0.28)';
}

function isEditableElement(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

function bindCanvasEvents() {
  renderer.onCameraChange = (cssZoom) => {
    const mz = $('metricZoom');
    if (mz) mz.textContent = `${cssZoom.toFixed(2)}×`;
    if (cropExport?.active) cropExport._renderOverlayBox();
  };

  // 地图极地/边界弹性张力微光（橡皮筋拉扯与回弹时实时显现并柔滑消散）
  const edgeTop = $('edgeTensionTop');
  const edgeBottom = $('edgeTensionBottom');
  const edgeLeft = $('edgeTensionLeft');
  const edgeRight = $('edgeTensionRight');
  renderer.onOverscrollChange = (top01, bottom01, left01, right01) => {
    const applyEdge = (el, val, axis) => {
      if (!el) return;
      if (val <= 0.01) {
        el.style.opacity = '0';
        el.style.transform = axis === 'y' ? 'scaleY(0.5)' : 'scaleX(0.5)';
      } else {
        const eased = Math.pow(val, 0.72);
        el.style.opacity = String(Math.min(1, eased * 0.92).toFixed(3));
        const sc = (0.55 + eased * 0.85).toFixed(3);
        el.style.transform = axis === 'y' ? `scaleY(${sc})` : `scaleX(${sc})`;
      }
    };
    applyEdge(edgeTop, top01, 'y');
    applyEdge(edgeBottom, bottom01, 'y');
    applyEdge(edgeLeft, left01, 'x');
    applyEdge(edgeRight, right01, 'x');
  };

  glCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

  glCanvas.addEventListener('pointerdown', (e) => {
    if (cropExport?.active) return;
    closeAllPopovers();
    renderer.cancelCameraAnim();
    glCanvas.setPointerCapture(e.pointerId);
    app.lastPointer = { x: e.clientX, y: e.clientY };
    app.panSamples = [];
    const mp = renderer.screenToMap(e.clientX, e.clientY);

    if (e.button === 1 || (e.button === 0 && app.spaceDown)) {
      app.isPanning = true;
      renderer.beginPan();
      glCanvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button === 2) {
      const rid = renderer.pickRegionAt(mp.x, mp.y);
      if (rid) {
        const tag = app.world?.owners?.[rid];
        if (tag && app.world.countries[tag]) {
          app.activeTag = tag;
          app.eraser = false;
          $('btnEraser')?.classList.remove('active');
          renderCountryList();
          showToast(`已吸取势力：${app.world.countries[tag].name}`, 'ok');
        }
      }
      return;
    }

    if (e.button === 0) {
      if (renderer.hideCountries || app.zenMode) {
        app.isPanning = true;
        renderer.beginPan();
        glCanvas.style.cursor = 'grabbing';
        return;
      }
      if (e.ctrlKey) {
        const lb = findLabelUnder(mp.x, mp.y);
        if (lb) {
          app.draggingLabelTag = lb.tag;
          const prevOv = app.world?.labelOverrides?.[lb.tag];
          app.draggingLabelPrev = prevOv ? { ...prevOv } : null;
          glCanvas.style.cursor = 'move';
          showToast(`拖拽微调国名：${lb.name}`);
          return;
        }
      }
      const rid = renderer.pickRegionAt(mp.x, mp.y);
      if (rid) {
        app.isPainting = true;
        app.strokeChanges = new Map();
        paintAt(rid, e);
      } else {
        app.isPanning = true;
        renderer.beginPan();
        glCanvas.style.cursor = 'grabbing';
      }
    }
  });

  glCanvas.addEventListener('pointermove', (e) => {
    const dx = e.clientX - app.lastPointer.x;
    const dy = e.clientY - app.lastPointer.y;
    app.lastPointer = { x: e.clientX, y: e.clientY };

    if (app.isPanning) {
      const applied = renderer.panByScreenDelta(dx, dy);
      const now = performance.now();
      app.panSamples.push({ t: now, dx: applied.dmx, dy: applied.dmy });
      while (app.panSamples.length > 6 && now - app.panSamples[0].t > 75) {
        app.panSamples.shift();
      }
      return;
    }

    const mp = renderer.screenToMap(e.clientX, e.clientY);

    if (app.draggingLabelTag) {
      const ov = app.world.labelOverrides || (app.world.labelOverrides = {});
      ov[app.draggingLabelTag] = { ...(ov[app.draggingLabelTag] || {}), x: Math.round(mp.x * 10) / 10, y: Math.round(mp.y * 10) / 10 };
      renderer.syncWorld(app.world, { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: true });
      return;
    }

    const rid = renderer.pickRegionAt(mp.x, mp.y);
    if (rid !== renderer.hoverRegionId) {
      renderer.hoverRegionId = rid;
      renderer.requestRender();
    }
    updateHoverHud(rid, e);

    if (app.isPainting && rid) {
      paintAt(rid, e);
    }
  });

  const endStroke = () => {
    if (app.isPanning) {
      app.isPanning = false;
      glCanvas.style.cursor = (renderer.hideCountries || app.zenMode) ? 'grab' : 'crosshair';
      const now = performance.now();
      const recent = app.panSamples.filter((s) => now - s.t <= 80);
      let vx = 0, vy = 0;
      if (recent.length >= 2) {
        const dt = Math.max(0.016, (recent[recent.length - 1].t - recent[0].t) / 1000);
        let sumX = 0, sumY = 0;
        for (const s of recent) { sumX += s.dx; sumY += s.dy; }
        vx = (sumX / dt) * 0.55;
        vy = (sumY / dt) * 0.55;
      }
      renderer.endPanWithInertia(vx, vy);
      app.panSamples = [];
    }
    if (app.draggingLabelTag) {
      const tag = app.draggingLabelTag;
      const nextOv = app.world?.labelOverrides?.[tag] ? { ...app.world.labelOverrides[tag] } : null;
      pushUndoCommand({ type: 'moveLabel', tag, prev: app.draggingLabelPrev, next: nextOv });
      app.draggingLabelTag = null;
      app.draggingLabelPrev = null;
      glCanvas.style.cursor = 'crosshair';
      showToast('已保存国名自定义位置（支持撤销）', 'ok');
    }
    if (app.isPainting) {
      app.isPainting = false;
      const changes = Array.from(app.strokeChanges?.values() || []);
      app.strokeChanges = null;
      if (changes.length) {
        pushUndoCommand({ type: 'regions', changes });
        renderer.syncWorld(app.world, { rebuildInnerField: true, rebuildBorders: false, rebuildLabels: true });
        renderCountryList();
        showToast(`已涂改 ${changes.length} 个地块`);
      }
    }
  };
  glCanvas.addEventListener('pointerup', endStroke);
  glCanvas.addEventListener('pointercancel', endStroke);

  glCanvas.addEventListener('wheel', (e) => {
    if (cropExport?.active) return;
    e.preventDefault();
    renderer.applyWheelZoom(e.clientX, e.clientY, e.deltaY);
  }, { passive: false });

  // 全局键盘快捷键（严格确保 Tab 纯屏绝不干扰输入框、下拉框及任何弹窗的正常键盘焦点切换）
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      if ($('guardModal')?.classList.contains('open') || $('tileWarnModal')?.classList.contains('open')) return;
      e.preventDefault();
      if ($('cmdModal').classList.contains('open')) closeCmdModal();
      else openCmdModal();
      return;
    }

    if (e.key === 'Escape') {
      if (cropExport?.active) { cropExport.close(); return; }
      if ($('cmdModal')?.classList.contains('open')) { closeCmdModal(); return; }
      if ($('helpModal')?.classList.contains('open')) { $('helpModal').classList.remove('open'); return; }
      if (app.zenMode) { setZenMode(false); return; }
      closeAllPopovers();
      return;
    }

    if ($('cmdModal')?.classList.contains('open')) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setCmdActive(app.cmdActiveIdx + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setCmdActive(app.cmdActiveIdx - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); executeCmdItem(app.cmdActiveIdx); }
      return;
    }

    // 输入框、下拉框、文本区及任意模态弹窗开启时，一律放行原生键盘行为（含 Tab 切焦点）
    if (isEditableElement(e.target) || isEditableElement(document.activeElement) || hasAnyModalOpen()) {
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      setZenMode(!app.zenMode);
      return;
    }

    const k = e.key.toLowerCase();
    if (e.code === 'Space') { app.spaceDown = true; glCanvas.style.cursor = 'grab'; e.preventDefault(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); }
    else if (k === ']') { setInspectorOpen(!app.inspectorOpen); }
    else if (k === 'n') { $('btnBlankMap')?.click(); }
    else if (k === 'r') { renderer.resetCamera(true); showToast('视角已平滑居中'); }
    else if (k === '1') { selectBrushScope('pref'); }
    else if (k === '2') { selectBrushScope('cnty'); }
    else if (k === '3') { selectBrushScope('prov'); }
    else if (k === '4') { selectBrushScope('country'); }
    else if (k === 'q') { selectPaintMode('owner'); }
    else if (k === 'w') { selectPaintMode('occ'); }
    else if (k === 'e') { $('btnEraser')?.click(); }
    else if (k === 'b') { togglePopover('bookmarkPopover'); }
    else if (e.key === '?' || (e.shiftKey && k === '/')) {
      $('helpModal')?.classList.toggle('open');
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      app.spaceDown = false;
      glCanvas.style.cursor = (renderer.hideCountries || app.zenMode) ? 'grab' : 'crosshair';
    }
  });
}

function selectBrushScope(scope) {
  app.brushScope = scope;
  $('brushScopeGroup')?.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.scope === scope));
  const mapCn = { pref: '按府涂色', cnty: '按单县精涂', prov: '按整省涂色', country: '整国一键换色' };
  showToast(`笔刷切换：${mapCn[scope] || scope}`);
}

function selectPaintMode(mode) {
  app.paintMode = mode;
  app.eraser = false;
  $('btnEraser')?.classList.remove('active');
  $('paintModeGroup')?.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  syncActiveCountryEditor();
  showToast(mode === 'occ' ? '已切换：军事占领斜纹' : '已切换：主权归属涂色');
}

function togglePopover(id) {
  const el = $(id);
  if (!el) return;
  const willOpen = !el.classList.contains('open');
  closeAllPopovers(id);
  el.classList.toggle('open', willOpen);
}

// ================= 全部控件绑定 =================
function bindControls() {
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.popover-anchor')) closeAllPopovers();
  });

  $('btnProjMenu')?.addEventListener('click', (e) => { e.stopPropagation(); togglePopover('projPopover'); });
  $('btnExportMenu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    syncQuickExportUI();
    togglePopover('exportPopover');
  });
  $('btnBookmarkMenu')?.addEventListener('click', (e) => { e.stopPropagation(); togglePopover('bookmarkPopover'); });

  $('btnSaveIndicator')?.addEventListener('click', () => {
    setInspectorOpen(true);
    switchInspectorTab('project');
  });
  $('btnZenToggle')?.addEventListener('click', () => setZenMode(!app.zenMode));
  $('btnExitZen')?.addEventListener('click', () => setZenMode(false));
  $('btnLayoutMode')?.addEventListener('click', toggleGlobalLayoutMode);
  $('btnDockTop')?.addEventListener('click', () => toggleSingleDock('top'));
  $('btnDockLeft')?.addEventListener('click', () => toggleSingleDock('left'));
  $('btnDockRight')?.addEventListener('click', () => toggleSingleDock('right'));
  $('eraCompactSelect')?.addEventListener('change', (e) => switchEraPreset(e.target.value));

  $('btnToggleInspector')?.addEventListener('click', () => setInspectorOpen(!app.inspectorOpen));
  document.querySelectorAll('#inspectorTabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchInspectorTab(btn.dataset.tab));
  });
  $('btnActiveFactionSwatch')?.addEventListener('click', () => {
    setInspectorOpen(true);
    switchInspectorTab('factions');
    $('editName')?.focus();
  });

  // 搜索与帮助菜单
  $('btnCommandSearch')?.addEventListener('click', openCmdModal);
  $('cmdModal')?.addEventListener('click', (e) => { if (e.target === $('cmdModal')) closeCmdModal(); });
  $('regionSearch')?.addEventListener('input', (e) => renderCmdResults(e.target.value));
  const openHelp = () => { closeAllPopovers(); $('helpModal')?.classList.add('open'); };
  $('btnShortcuts')?.addEventListener('click', openHelp);
  $('btnMenuHelp')?.addEventListener('click', openHelp);
  $('btnCloseHelp')?.addEventListener('click', () => $('helpModal')?.classList.remove('open'));
  $('helpModal')?.addEventListener('click', (e) => { if (e.target === $('helpModal')) $('helpModal').classList.remove('open'); });

  // 左侧工具
  $('brushScopeGroup')?.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => selectBrushScope(btn.dataset.scope));
  });
  $('paintModeGroup')?.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => selectPaintMode(btn.dataset.mode));
  });
  $('btnEraser')?.addEventListener('click', () => {
    app.eraser = !app.eraser;
    $('btnEraser').classList.toggle('active', app.eraser);
    renderCountryList();
    showToast(app.eraser ? '已启用橡皮擦（左键擦除归属）' : '已退出橡皮擦');
  });
  $('btnClearOcc')?.addEventListener('click', () => {
    if (!app.world) return;
    const prevOcc = { ...(app.world.occupations || {}) };
    if (!Object.keys(prevOcc).length) {
      showToast('当前全图没有军事占领斜纹');
      return;
    }
    app.world.occupations = {};
    pushUndoCommand({ type: 'clearOcc', prevOccupations: prevOcc });
    renderer.syncWorld(app.world);
    showToast('已清除全部军事占领斜纹（支持 Ctrl+Z 撤销）', 'ok');
  });

  $('btnUndo')?.addEventListener('click', undo);
  $('btnRedo')?.addEventListener('click', redo);
  $('btnResetCam')?.addEventListener('click', () => { renderer.resetCamera(true); showToast('视角已平滑居中'); });

  // 重置当前年代（受防丢保护）
  $('btnPreset1911')?.addEventListener('click', () => {
    if (!app.defaultPreset) return;
    guardDestructiveAction('重置回当前年代基准', () => {
      app.world = JSON.parse(JSON.stringify(app.defaultPreset));
      app.undoStack.length = 0;
      app.redoStack.length = 0;
      app.hasUnsavedEdits = false;
      app.editCounter = 0;
      renderer.syncWorld(app.world);
      renderCountryList();
      renderProjectTab();
      scheduleAutoSave({ markDirty: false });
      showToast(`已重置回：${app.world.title || '当前年代基准'}`, 'ok');
    });
  });
  $('presetSelect')?.addEventListener('change', (e) => switchEraPreset(e.target.value));

  // 全局纯自然底图开关（独立于 StyleSpec）
  $('btnBlankMap')?.addEventListener('click', () => {
    const next = !renderer.hideCountries;
    renderer.hideCountries = next;
    glCanvas.style.cursor = next ? 'grab' : 'crosshair';
    $('btnBlankMap').classList.toggle('active', next);
    renderer.requestRender();
    updateHoverHud(renderer.hoverRegionId, null);
    showToast(next ? '已切换至纯自然底图（左键拖图防误涂）' : '已恢复政区编辑模式', 'ok');
  });

  // 势力编辑器（全部支持合并命令式 Undo/Redo！）
  $('factionFilter')?.addEventListener('input', (e) => {
    app.factionFilterText = e.target.value;
    renderCountryList();
  });
  $('btnAddCountry')?.addEventListener('click', addNewCountry);

  const editColor = $('editColor');
  if (editColor) {
    editColor.addEventListener('focus', () => {
      const info = app.world?.countries?.[app.activeTag];
      if (info) app.editingPropSnapshot = { tag: app.activeTag, prop: 'color', prev: info.color };
    });
    editColor.addEventListener('input', (e) => {
      const info = app.world?.countries?.[app.activeTag];
      if (!info) return;
      if (!app.editingPropSnapshot || app.editingPropSnapshot.tag !== app.activeTag || app.editingPropSnapshot.prop !== 'color') {
        app.editingPropSnapshot = { tag: app.activeTag, prop: 'color', prev: info.color };
      }
      info.color = e.target.value;
      renderer.syncWorld(app.world, { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: false });
      renderCountryList();
    });
    editColor.addEventListener('change', () => {
      const snap = app.editingPropSnapshot;
      const info = snap ? app.world?.countries?.[snap.tag] : null;
      if (snap && snap.prop === 'color' && info && info.color !== snap.prev) {
        pushUndoCommand({ type: 'editCountry', tag: snap.tag, prop: 'color', prev: snap.prev, next: info.color });
      }
      app.editingPropSnapshot = null;
    });
  }

  const editName = $('editName');
  if (editName) {
    editName.addEventListener('focus', () => {
      const info = app.world?.countries?.[app.activeTag];
      if (info) app.editingPropSnapshot = { tag: app.activeTag, prop: 'name', prev: info.name };
    });
    editName.addEventListener('input', (e) => {
      const info = app.world?.countries?.[app.activeTag];
      if (!info) return;
      info.name = e.target.value;
      renderer.syncWorld(app.world, { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: true });
      renderCountryList();
    });
    const commitNameUndo = () => {
      const snap = app.editingPropSnapshot;
      const info = snap ? app.world?.countries?.[snap.tag] : null;
      if (snap && snap.prop === 'name' && info && info.name !== snap.prev) {
        pushUndoCommand({ type: 'editCountry', tag: snap.tag, prop: 'name', prev: snap.prev, next: info.name });
      }
      app.editingPropSnapshot = null;
    };
    editName.addEventListener('blur', commitNameUndo);
    editName.addEventListener('keydown', (e) => { if (e.key === 'Enter') editName.blur(); });
  }

  $('btnFocusCountry')?.addEventListener('click', () => {
    const lb = renderer.computedLabels.find(l => l.tag === app.activeTag);
    if (lb) {
      renderer.animateTo(lb.x, lb.y, Math.max(renderer.zoom, 1.05 * renderer.dpr), 500);
      showToast(`已定位至：${lb.name}`);
    }
  });
  $('btnResetLabel')?.addEventListener('click', () => {
    const prev = app.world?.labelOverrides?.[app.activeTag];
    if (prev) {
      delete app.world.labelOverrides[app.activeTag];
      pushUndoCommand({ type: 'moveLabel', tag: app.activeTag, prev: { ...prev }, next: null });
      renderer.syncWorld(app.world, { rebuildInnerField: false, rebuildBorders: false, rebuildLabels: true });
      showToast('已复位该国弯曲国名位置（可撤销）', 'ok');
    }
  });
  $('btnDelCountry')?.addEventListener('click', () => {
    const tag = app.activeTag;
    const info = app.world?.countries?.[tag];
    if (!info) return;
    const ownedRids = [];
    const occRids = [];
    for (const [rid, t] of Object.entries(app.world.owners)) if (t === tag) { ownedRids.push(rid); delete app.world.owners[rid]; }
    for (const [rid, t] of Object.entries(app.world.occupations)) if (t === tag) { occRids.push(rid); delete app.world.occupations[rid]; }
    const labelOverride = app.world.labelOverrides?.[tag] ? { ...app.world.labelOverrides[tag] } : null;
    if (app.world.labelOverrides) delete app.world.labelOverrides[tag];
    delete app.world.countries[tag];
    pushUndoCommand({ type: 'delCountry', tag, info: { ...info }, ownedRids, occRids, labelOverride });
    renderer.syncWorld(app.world);
    renderCountryList();
    showToast(`已删除势力「${info.name}」（可 Ctrl+Z 恢复）`, 'info');
  });

  // 工程 Tab 控件与手动保护快照
  $('projTitleInput')?.addEventListener('change', (e) => {
    if (!app.world) return;
    app.world.title = e.target.value.trim() || '未命名历史地图工程';
    scheduleAutoSave({ markDirty: true });
    showToast('工程名称已更新', 'ok');
  });
  const doManualSnapshot = () => {
    closeAllPopovers();
    const res = createProtectionSnapshot({
      packId: app.currentPackId,
      presetId: app.currentPresetId,
      reason: '手动保护快照',
      world: app.world,
    });
    if (res.ok) {
      renderSnapshotsList();
      showToast(`已创建独立保护快照（${formatBytes(res.bytes)}）`, 'ok');
    } else {
      setAutoSaveIndicator('error', res.error);
      showToast(res.error, 'warn');
    }
  };
  $('btnQuickSnapshot')?.addEventListener('click', doManualSnapshot);
  $('btnCreateSnapNow')?.addEventListener('click', doManualSnapshot);
  $('btnProjManualExport')?.addEventListener('click', exportCurrentProjectFile);
  $('btnSaveProj')?.addEventListener('click', () => { closeAllPopovers(); exportCurrentProjectFile(); });

  // 导入工程（严格走防丢保护，且内容与风格可保持独立）
  const loadJsonText = async (txt) => {
    let obj;
    try {
      obj = JSON.parse(txt);
      if (!obj || !obj.countries || !obj.owners) throw new Error('缺少 countries/owners 字段');
    } catch (err) {
      alert(`导入工程失败：${err.message}`);
      return;
    }
    if (obj.packId && app.currentPackId && obj.packId !== app.currentPackId) {
      alert(`该工程属于底图包「${obj.packId}」，请先切换到对应底图包后再导入。`);
      return;
    }
    const curBorderVer = renderer.pack?.borderVersion || '';
    if (curBorderVer && obj.borderVersion && obj.borderVersion !== curBorderVer) {
      alert(`导入工程失败：工程边界版本（${obj.borderVersion}）与当前底图边界版本（${curBorderVer}）不兼容，为避免政区错位已阻止导入。`);
      return;
    }
    if (!areWorldOwnersCompatible(obj.owners)) {
      alert('导入工程失败：工程中包含当前底图不存在的政区 ID，请确认底图包与版本是否匹配。');
      return;
    }
    await guardDestructiveAction(`导入工程「${obj.title || '外部工程'}」`, () => {
      app.world = {
        format: 'atlasink-jade-project-v2',
        packId: obj.packId || app.currentPackId,
        borderVersion: obj.borderVersion || curBorderVer,
        title: obj.title || '导入的历史地图',
        year: obj.year || 1911,
        countries: obj.countries,
        owners: obj.owners,
        occupations: obj.occupations || {},
        labelOverrides: obj.labelOverrides || {},
      };
      app.undoStack.length = 0;
      app.redoStack.length = 0;
      app.hasUnsavedEdits = false;
      app.editCounter = 0;
      renderer.syncWorld(app.world);
      renderCountryList();
      renderProjectTab();
      scheduleAutoSave({ markDirty: false, immediate: true });
      showToast(`已导入工程「${app.world.title}」（保持当前底图风格不变）`, 'ok');
    });
  };

  $('btnLoadProj')?.addEventListener('click', () => { closeAllPopovers(); $('fileLoadProj')?.click(); });
  $('fileLoadProj')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    await loadJsonText(await f.text());
    e.target.value = '';
  });

  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (!f || !f.name.endsWith('.json')) return;
    if (f.name.endsWith('.hstyle.json')) {
      try {
        const parsed = JSON.parse(await f.text());
        stylePanel?.setStyle(sanitizeStyleSpec(parsed));
      } catch (err) {
        showToast(`拖入风格文件解析失败：${err.message}`, 'warn');
      }
      return;
    }
    await loadJsonText(await f.text());
  });

  // 导出设置与统一严谨导出入口
  $('quickExportFormat')?.addEventListener('change', (e) => {
    app.quickExportFormat = e.target.value === 'png' ? 'png' : 'jpeg';
    syncQuickExportUI();
  });
  $('quickExportQuality')?.addEventListener('input', (e) => {
    const pct = Math.max(75, Math.min(96, Math.round(Number(e.target.value) || 90)));
    app.quickExportQuality = pct / 100;
    if ($('quickExportQualityVal')) $('quickExportQualityVal').textContent = `${pct}%`;
  });

  $('btnExportCrop')?.addEventListener('click', () => {
    closeAllPopovers();
    cropExport?.open();
  });
  $('btnExportView')?.addEventListener('click', async () => {
    closeAllPopovers();
    const vis = renderer.getResolvedVisual();
    await cropExport?.executeExport({
      mode: 'view',
      format: vis.oceanMode === 'transparent' ? 'png' : app.quickExportFormat,
      quality: app.quickExportQuality,
    }, `AtlasInk_Jade_视口_${vis.spec.baseThemeId}`);
  });
  $('btnExport4K')?.addEventListener('click', async () => {
    closeAllPopovers();
    const vis = renderer.getResolvedVisual();
    await cropExport?.executeExport({
      mode: 'full',
      scale: 1,
      detailMode: 'hd',
      format: vis.oceanMode === 'transparent' ? 'png' : app.quickExportFormat,
      quality: app.quickExportQuality,
    }, `AtlasInk_Jade_全图6K_${vis.spec.baseThemeId}`);
  });
  $('btnExport8K')?.addEventListener('click', async () => {
    closeAllPopovers();
    const vis = renderer.getResolvedVisual();
    await cropExport?.executeExport({
      mode: 'full',
      scale: 2,
      detailMode: 'hd',
      format: vis.oceanMode === 'transparent' ? 'png' : app.quickExportFormat,
      quality: app.quickExportQuality,
    }, `AtlasInk_Jade_全图12K_${vis.spec.baseThemeId}`);
  });
}

// ================= 底图包切换与初始化 =================
async function loadSelectedPack(packEntry) {
  showLoading(true, `正在加载底图包：${packEntry.name}…`);
  app.currentPackId = packEntry.id;
  const packUrl = resolvePackUrl(packEntry.path);
  const pack = await renderer.loadPack(packUrl, (msg) => showLoading(true, msg));
  buildRegionIndexes();

  const bVer = pack.borderVersion ? `?v=${encodeURIComponent(pack.borderVersion)}` : '';
  const preset = await (await fetch(`${packUrl}/${pack.files.defaultPreset}${bVer}`)).json();
  if (pack.borderVersion && !preset.borderVersion) preset.borderVersion = pack.borderVersion;
  app.defaultPreset = preset;

  const presetsList = (pack.presets && pack.presets.length)
    ? pack.presets
    : [{ id: 'default', name: '1911 · 宣统基准', file: pack.files.defaultPreset }];
  app.currentPackPresets = presetsList;

  const prSel = $('presetSelect');
  if (prSel) {
    prSel.innerHTML = '';
    for (const pr of presetsList) {
      const opt = document.createElement('option');
      opt.value = pr.id;
      opt.textContent = pr.name;
      prSel.appendChild(opt);
    }
  }
  renderEraDock(presetsList, presetsList[0]?.id);

  const loadedRaw = loadAutoSavedWorld(app.currentPackId);
  const ownersOk = Boolean(loadedRaw && areWorldOwnersCompatible(loadedRaw.owners));
  const versionOk = Boolean(loadedRaw && (!pack.borderVersion || loadedRaw.borderVersion === pack.borderVersion));
  const autoSaveCompatible = ownersOk && versionOk;
  const loaded = autoSaveCompatible ? loadedRaw : null;
  app.world = loaded || JSON.parse(JSON.stringify(preset));
  if (pack.borderVersion && !app.world.borderVersion) app.world.borderVersion = pack.borderVersion;
  app.undoStack.length = 0;
  app.redoStack.length = 0;
  app.hasUnsavedEdits = false;
  app.editCounter = 0;

  renderer.resize();
  renderer.syncWorld(app.world);
  renderCountryList();
  renderBookmarks(pack.bookmarks || []);
  renderProjectTab();
  if (loaded) {
    setAutoSaveIndicator('ok', '已恢复上次自动保存的工程进度');
  } else if (loadedRaw) {
    const mismatchMsg = !versionOk
      ? '本地自动存档边界版本与当前底图不一致，已载入默认格局'
      : '本地自动存档政区编号与当前底图不兼容，已载入默认格局';
    setAutoSaveIndicator('error', mismatchMsg);
    showToast(mismatchMsg, 'warn');
  } else {
    setAutoSaveIndicator('ok', '已加载年代初始格局');
  }
  showLoading(false);

  const resTag = renderer.reliefPyramid?.ready
    ? `${Math.round(renderer.reliefPyramid.meta.width / 1024)}K STREAM`
    : '8K CYCLES';
  setStatus(
    `${JADE_CONFIG.appName} v${APP_VERSION} 就绪 · ${pack.regionCount} 个政区`,
    `${pack.wrapX ? 'COMILL 360°' : 'LOCAL'} · ${resTag}`
  );
  if (typeof renderer.onCameraChange === 'function') {
    renderer.onCameraChange(renderer.zoom / Math.max(0.5, renderer.dpr), renderer.camX, renderer.camY);
  }
}

function renderBookmarks(bookmarks) {
  const anchor = $('bookmarkAnchor');
  const box = $('bookmarkButtons');
  if (!anchor || !box) return;
  box.innerHTML = '';
  if (!bookmarks.length) {
    anchor.style.display = 'none';
    return;
  }
  anchor.style.display = '';
  for (const bm of bookmarks) {
    const btn = document.createElement('button');
    const cleanName = bm.name.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim() || bm.name;
    btn.textContent = cleanName;
    btn.addEventListener('click', () => {
      closeAllPopovers();
      renderer.flyTo(bm.cx, bm.cy, bm.zoomMul, true);
      showToast(`视角飞跃：${cleanName}`);
    });
    box.appendChild(btn);
  }
}

async function boot() {
  ensureLoaderMeterCells();
  setLoaderProgressVisual(10);
  // 1. 恢复独立视觉风格（严格不触碰内容；首次访问默认使用「现代百科」第一标杆）
  const savedStyle = loadActiveStyle() || createBaselineStyle(DEFAULT_THEME_ID);
  renderer.applyStyleSpec(savedStyle);

  stylePanel = new StylePanelController({
    renderer,
    onToast: showToast,
    onThemeRipple: triggerThemeRipple,
    onStyleChange: () => {
      syncQuickExportUI();
    },
  });

  cropExport = new CropExportController({
    renderer,
    onToast: showToast,
    onLoading: showLoading,
    onOpenTileDialog: openTileWarnDialog,
  });

  bindCanvasEvents();
  bindControls();
  initGlobalTooltip();
  enhanceAllSelects(document);
  enhanceAllColorPickers(document);
  app.layout = loadSavedLayout();
  applyLayoutState({ save: false });
  window.addEventListener('resize', () => {
    renderer.resize();
    syncTopDockDensity();
  });
  renderer.resize();

  const idx = await (await fetch(resolvePackUrl('index.json'))).json();
  app.packList = idx.packs || [];
  const pSel = $('packSelect');
  pSel.innerHTML = '';
  for (const p of app.packList) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name.split('（')[0].trim();
    pSel.appendChild(opt);
  }
  pSel.addEventListener('change', async () => {
    const nextId = pSel.value;
    if (nextId === app.currentPackId) return;
    const entry = app.packList.find(x => x.id === nextId);
    if (!entry) return;
    await guardDestructiveAction(`切换底图包至「${entry.name.split('（')[0].trim()}」`, async () => {
      await loadSelectedPack(entry);
    }, {
      onCancel: () => { pSel.value = app.currentPackId; },
    });
  });

  if (app.packList.length) {
    await loadSelectedPack(app.packList[0]);
  }

  // 暴露只读检验句柄（同时保留旧别名兼容）
  const handle = {
    version: APP_VERSION,
    renderer,
    stylePanel,
    cropExport,
    app,
    showLoading,
  };
  window.__ATLASINK_JADE__ = handle;
  window.__ATLASJADE_INK__ = handle;
}

boot().catch((err) => {
  console.error(err);
  showLoading(true, `启动失败：${err.message}`);
});
