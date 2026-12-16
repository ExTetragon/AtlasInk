'use strict';

// AtlasInk Jade — TNO 式图幅预设、两点自由定框与自动分块大图导出控制器
// 特点：
// 1. 常用图幅预设 + 自定义图幅预设永久保存，复刻同范围系列图一像素不差；
// 2. 两点定框时不锁地图：左键定左上角 → 中键拖图/滚轮缩放精调视角 → 左键定右下角；
// 3. 裁切框绑定地图地理坐标，支持自由拖拽四边/四角微调，面积不再受屏幕窗口限制；
// 4. 底层自动分块渲染拼接，突破单画布与 64 块瓦片上限；默认「高清展开更多细节」，并支持临时内容开关。

import { JADE_CONFIG } from './config.js?v=5';
import { formatBytes } from './project_guard.js?v=3';

const CUSTOM_FRAMES_KEY = 'atlasink_jade_export_frames_v1';

const ASPECT_RATIOS = {
  free: null,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '3:2': 3 / 2,
  '1:1': 1,
  a3: 420 / 297,
};

// 全球紧凑米勒底图常用历史图幅预设（归一化比例 [u0, v0, u1, v1]）
const BUILTIN_WORLD_FRAMES = [
  { id: 'current_view', name: '当前屏幕画面', frac: null },
  { id: 'global',       name: '全球完整全图', frac: [0.00, 0.00, 1.00, 1.00] },
  { id: 'east_asia',    name: '东亚与西太平洋', frac: [0.70, 0.22, 0.94, 0.57] },
  { id: 'china',        name: '中国全境',     frac: [0.695, 0.24, 0.885, 0.51] },
  { id: 'central_cn',   name: '中原与华东',   frac: [0.77, 0.32, 0.865, 0.455] },
  { id: 'eurasia',      name: '欧亚大陆',     frac: [0.44, 0.14, 0.94, 0.58] },
  { id: 'europe',       name: '欧洲全景',     frac: [0.46, 0.17, 0.65, 0.40] },
  { id: 'middle_east',  name: '中东与印度洋', frac: [0.57, 0.34, 0.79, 0.59] },
  { id: 'americas',     name: '美洲大陆',     frac: [0.03, 0.14, 0.41, 0.88] },
];

export class CropExportController {
  constructor({ renderer, onToast, onLoading, onOpenTileDialog }) {
    this.renderer = renderer;
    this.onToast = onToast || (() => {});
    this.onLoading = onLoading || (() => {});
    this.onOpenTileDialog = onOpenTileDialog || null;

    this.active = false;
    this.pickPhase = 'ready'; // 'tl' (等点左上角) | 'br' (等点右下角) | 'ready' (已成框可微调)
    this.anchorTL = null;     // 地图坐标 { x, y }
    this.hoverMapPt = null;   // 两点选框预览光标地图坐标 { x, y }
    this.mapRect = null;      // 最终地理框 { x0, y0, x1, y1 } (底图像素坐标)

    this.aspectKey = 'free';
    this.resMode = '4096';    // 'native_40k' | '2048' | '4096' | '8192' | '12288' | '16384' | 'custom'
    this.customW = 4096;
    this.customH = 2304;
    this.format = 'jpeg';     // 'jpeg' | 'png'
    this.quality = 0.90;
    this.detailMode = 'hd';   // 'hd' (默认高清展开更多细节) | 'wysiwyg' (严格按屏幕观感放大)

    // 临时内容开关（仅影响本次导出，绝不改主界面）
    this.optLabels = true;
    this.optCountries = true;
    this.optTransparent = false;

    this.serverStitchCap = false;
    this.customFrames = this._loadCustomFrames();
    this.dragState = null;
    this.panState = null;
    this._syncRaf = 0;

    this._probeServerCapabilities();
    this._bindDom();
  }

  async _probeServerCapabilities() {
    if (!JADE_CONFIG.enableServerStitch) {
      this.serverStitchCap = false;
      return;
    }
    try {
      const apiBase = String(JADE_CONFIG.apiBaseUrl || '').replace(/\/+$/, '');
      const resp = await fetch(`${apiBase}/api/capabilities`);
      if (resp.ok) {
        const j = await resp.json();
        this.serverStitchCap = Boolean(j && j.serverStitch);
      }
    } catch {
      this.serverStitchCap = false;
    }
  }

  _loadCustomFrames() {
    try {
      const raw = localStorage.getItem(CUSTOM_FRAMES_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  _saveCustomFrames() {
    try {
      localStorage.setItem(CUSTOM_FRAMES_KEY, JSON.stringify(this.customFrames));
    } catch {}
  }

  _bindDom() {
    this.overlayEl = document.getElementById('cropExportOverlay');
    this.pickLayerEl = document.getElementById('cropPickLayer');
    this.boxEl = document.getElementById('cropBox');
    this.dimBadge = document.getElementById('cropDimBadge');
    this.stepBanner = document.getElementById('cropStepBanner');
    this.stepText = document.getElementById('cropStepText');
    this.btnRepick = document.getElementById('btnCropRepick');
    this.btnSaveFrame = document.getElementById('btnCropSaveFrame');
    this.framePresetSel = document.getElementById('cropFramePresetSelect');
    this.btnDelFrame = document.getElementById('btnCropDelFrame');

    this.aspectSel = document.getElementById('cropAspectSelect');
    this.resSel = document.getElementById('cropResSelect');
    this.wInput = document.getElementById('cropCustomW');
    this.hInput = document.getElementById('cropCustomH');
    this.detailSel = document.getElementById('cropDetailSelect');
    this.fmtSel = document.getElementById('cropFormatSelect');
    this.qualWrap = document.getElementById('cropQualityWrap');
    this.qualInput = document.getElementById('cropQualitySlider');
    this.qualVal = document.getElementById('cropQualityVal');
    this.chkLabels = document.getElementById('cropOptLabels');
    this.chkCountries = document.getElementById('cropOptCountries');
    this.chkTransparent = document.getElementById('cropOptTransparent');
    this.warnEl = document.getElementById('cropWarnBanner');
    this.btnRun = document.getElementById('btnCropConfirm');
    this.btnCancel = document.getElementById('btnCropCancel');

    if (!this.overlayEl || !this.boxEl) return;

    this.framePresetSel?.addEventListener('change', () => {
      const id = this.framePresetSel.value;
      this._applyFramePreset(id);
    });

    this.btnRepick?.addEventListener('click', () => {
      this.startTwoPointPick();
    });

    this.btnSaveFrame?.addEventListener('click', () => {
      if (!this.mapRect) {
        this.onToast('请先在地图上框选好范围', 'warn');
        return;
      }
      const name = prompt('给当前导出范围起个名字（以后可一键复用）：', '常用图幅');
      if (!name || !name.trim()) return;
      const item = {
        id: `cf_${Date.now().toString(36)}`,
        name: name.trim(),
        packId: this.renderer.pack?.id || 'world',
        frac: [
          this.mapRect.x0 / this.renderer.mapW,
          this.mapRect.y0 / this.renderer.mapH,
          this.mapRect.x1 / this.renderer.mapW,
          this.mapRect.y1 / this.renderer.mapH,
        ],
      };
      this.customFrames.unshift(item);
      this._saveCustomFrames();
      this._renderFramePresetOptions(item.id);
      this.onToast(`已保存图幅预设「${item.name}」`, 'ok');
    });

    this.btnDelFrame?.addEventListener('click', () => {
      const id = this.framePresetSel?.value || '';
      const hit = this.customFrames.find((f) => f.id === id);
      if (!hit) return;
      if (!confirm(`确定删除自定义图幅预设「${hit.name}」？`)) return;
      this.customFrames = this.customFrames.filter((f) => f.id !== id);
      this._saveCustomFrames();
      this._renderFramePresetOptions('custom_drawn');
      this.onToast(`已删除图幅预设「${hit.name}」`, 'info');
    });

    this.aspectSel?.addEventListener('change', () => {
      this.aspectKey = this.aspectSel.value;
      this._enforceAspectOnMapRect();
      this._recomputeExportDims();
      this._renderOverlayBox();
    });

    this.resSel?.addEventListener('change', () => {
      this.resMode = this.resSel.value;
      this._recomputeExportDims();
      this._syncToolbarUI();
    });

    const onCustomDimChange = () => {
      this.resMode = 'custom';
      if (this.resSel) this.resSel.value = 'custom';
      this.customW = Math.max(64, Math.round(Number(this.wInput.value) || 4096));
      this.customH = Math.max(64, Math.round(Number(this.hInput.value) || 2304));
      this._validateCaps();
    };
    this.wInput?.addEventListener('change', onCustomDimChange);
    this.hInput?.addEventListener('change', onCustomDimChange);

    this.detailSel?.addEventListener('change', () => {
      this.detailMode = this.detailSel.value === 'wysiwyg' ? 'wysiwyg' : 'hd';
    });

    this.fmtSel?.addEventListener('change', () => {
      this.format = this.fmtSel.value === 'png' ? 'png' : 'jpeg';
      this._syncToolbarUI();
    });

    this.qualInput?.addEventListener('input', () => {
      const pct = Math.max(70, Math.min(98, Math.round(Number(this.qualInput.value) || 90)));
      this.quality = pct / 100;
      if (this.qualVal) this.qualVal.textContent = `${pct}%`;
      this._validateCaps();
    });

    this.chkLabels?.addEventListener('change', () => { this.optLabels = this.chkLabels.checked; });
    this.chkCountries?.addEventListener('change', () => { this.optCountries = this.chkCountries.checked; });
    this.chkTransparent?.addEventListener('change', () => {
      this.optTransparent = this.chkTransparent.checked;
      this._syncToolbarUI();
    });

    this.btnCancel?.addEventListener('click', () => this.close());
    this.btnRun?.addEventListener('click', () => this.runCropExport());

    // ===== 1. 背景交互层：始终允许中键拖图 & 滚轮缩放，两点模式左键定左上/右下角 =====
    if (this.pickLayerEl) {
      this.pickLayerEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (this.pickPhase === 'br') {
          this.anchorTL = null;
          this.pickPhase = 'tl';
          this._updateStepBanner();
          this._renderOverlayBox();
          this.onToast('已取消左上角，请重新左键点击左上角', 'info');
        }
      });

      this.pickLayerEl.addEventListener('wheel', (e) => {
        if (!this.active) return;
        e.preventDefault();
        this.renderer.applyWheelZoom(e.clientX, e.clientY, e.deltaY);
      }, { passive: false });

      this.pickLayerEl.addEventListener('pointerdown', (e) => {
        if (!this.active) return;
        // 中键拖拽，或已成框状态在框外左键拖拽 -> 自由平移地图！
        if (e.button === 1 || (e.button === 0 && (this.pickPhase === 'ready' || e.shiftKey))) {
          e.preventDefault();
          this.renderer.beginPan();
          this.pickLayerEl.setPointerCapture(e.pointerId);
          this.panState = { lastX: e.clientX, lastY: e.clientY, samples: [] };
          this.pickLayerEl.style.cursor = 'grabbing';
          return;
        }

        // 左键单击：两点定框（左上角 -> 右下角）
        if (e.button === 0 && (this.pickPhase === 'tl' || this.pickPhase === 'br')) {
          e.preventDefault();
          const mp = this._clampMapPoint(this.renderer.screenToMap(e.clientX, e.clientY));
          if (this.pickPhase === 'tl') {
            this.anchorTL = mp;
            this.hoverMapPt = mp;
            this.pickPhase = 'br';
            this._updateStepBanner();
            this._renderOverlayBox();
          } else {
            this._commitTwoPointRect(this.anchorTL, mp);
          }
        }
      });

      this.pickLayerEl.addEventListener('pointermove', (e) => {
        if (!this.active) return;
        if (this.panState) {
          const dx = e.clientX - this.panState.lastX;
          const dy = e.clientY - this.panState.lastY;
          this.panState.lastX = e.clientX;
          this.panState.lastY = e.clientY;
          const applied = this.renderer.panByScreenDelta(dx, dy);
          const now = performance.now();
          this.panState.samples.push({ t: now, dx: applied.dmx, dy: applied.dmy });
          while (this.panState.samples.length > 6 && now - this.panState.samples[0].t > 75) {
            this.panState.samples.shift();
          }
          this._renderOverlayBox();
          return;
        }
        if (this.pickPhase === 'br' && this.anchorTL) {
          this.hoverMapPt = this._clampMapPoint(this.renderer.screenToMap(e.clientX, e.clientY));
          this._renderOverlayBox();
        }
      });

      const endPan = () => {
        if (this.panState) {
          const now = performance.now();
          const recent = (this.panState.samples || []).filter((s) => now - s.t <= 80);
          let vx = 0, vy = 0;
          if (recent.length >= 2) {
            const dt = Math.max(0.016, (recent[recent.length - 1].t - recent[0].t) / 1000);
            for (const s of recent) { vx += s.dx; vy += s.dy; }
            vx = (vx / dt) * 0.55;
            vy = (vy / dt) * 0.55;
          }
          this.panState = null;
          this.renderer.endPanWithInertia(vx, vy);
          this._updateCursor();
        }
      };
      this.pickLayerEl.addEventListener('pointerup', endPan);
      this.pickLayerEl.addEventListener('pointercancel', endPan);
    }

    // ===== 2. 选框自身与四边/四角拖拽微调（直接修改地理坐标 mapRect，同时中键/滚轮照样自由动图！） =====
    this.boxEl.addEventListener('wheel', (e) => {
      if (!this.active) return;
      e.preventDefault();
      this.renderer.applyWheelZoom(e.clientX, e.clientY, e.deltaY);
    }, { passive: false });

    this.boxEl.addEventListener('pointerdown', (e) => {
      if (!this.active || this.pickPhase !== 'ready' || !this.mapRect) return;
      if (e.button === 1) {
        // 在选框内部按住中键同样自由拖动地图！
        e.preventDefault();
        e.stopPropagation();
        this.renderer.beginPan();
        this.boxEl.setPointerCapture(e.pointerId);
        this.panState = { lastX: e.clientX, lastY: e.clientY, samples: [] };
        return;
      }
      if (e.button !== 0) return;
      const handle = e.target.closest('[data-handle]')?.dataset.handle || 'move';
      e.preventDefault();
      e.stopPropagation();
      this.boxEl.setPointerCapture(e.pointerId);
      this.dragState = {
        handle,
        startMap: this.renderer.screenToMap(e.clientX, e.clientY),
        orig: { ...this.mapRect },
      };
    });

    this.boxEl.addEventListener('pointermove', (e) => {
      if (!this.active) return;
      if (this.panState) {
        const dx = e.clientX - this.panState.lastX;
        const dy = e.clientY - this.panState.lastY;
        this.panState.lastX = e.clientX;
        this.panState.lastY = e.clientY;
        const applied = this.renderer.panByScreenDelta(dx, dy);
        const now = performance.now();
        this.panState.samples.push({ t: now, dx: applied.dmx, dy: applied.dmy });
        while (this.panState.samples.length > 6 && now - this.panState.samples[0].t > 75) {
          this.panState.samples.shift();
        }
        this._renderOverlayBox();
        return;
      }
      if (!this.dragState) return;
      const curMap = this.renderer.screenToMap(e.clientX, e.clientY);
      const dmx = curMap.x - this.dragState.startMap.x;
      const dmy = curMap.y - this.dragState.startMap.y;
      const o = this.dragState.orig;
      const hd = this.dragState.handle;
      const minSpan = Math.max(8, this.renderer.mapW * 0.002);
      const maxH = this.renderer.mapH;
      const maxW = this.renderer.mapW;

      let { x0, y0, x1, y1 } = o;
      if (hd === 'move') {
        const w = o.x1 - o.x0;
        const h = o.y1 - o.y0;
        x0 = o.x0 + dmx;
        x1 = x0 + w;
        if (!this.renderer.wrapX) {
          x0 = Math.max(0, Math.min(maxW - w, x0));
          x1 = x0 + w;
        }
        y0 = Math.max(0, Math.min(maxH - h, o.y0 + dmy));
        y1 = y0 + h;
      } else {
        if (hd.includes('w')) x0 = Math.min(o.x1 - minSpan, o.x0 + dmx);
        if (hd.includes('e')) x1 = Math.max(o.x0 + minSpan, o.x1 + dmx);
        if (hd.includes('n')) y0 = Math.max(0, Math.min(o.y1 - minSpan, o.y0 + dmy));
        if (hd.includes('s')) y1 = Math.min(maxH, Math.max(o.y0 + minSpan, o.y1 + dmy));
        if (!this.renderer.wrapX) {
          x0 = Math.max(0, x0);
          x1 = Math.min(maxW, x1);
        }
        const ratio = ASPECT_RATIOS[this.aspectKey];
        if (ratio) {
          if (hd === 'n' || hd === 's') {
            const nw = (y1 - y0) * ratio;
            const cx = (o.x0 + o.x1) * 0.5;
            x0 = cx - nw * 0.5;
            x1 = cx + nw * 0.5;
          } else {
            const nh = (x1 - x0) / ratio;
            if (hd.includes('n')) y0 = Math.max(0, y1 - nh);
            else y1 = Math.min(maxH, y0 + nh);
          }
        }
      }
      this.mapRect = { x0, y0, x1, y1 };
      if (this.framePresetSel) this.framePresetSel.value = 'custom_drawn';
      if (this.btnDelFrame) this.btnDelFrame.style.display = 'none';
      this._recomputeExportDims();
      this._renderOverlayBox();
    });

    const endBoxOp = () => {
      if (this.panState) {
        const now = performance.now();
        const recent = (this.panState.samples || []).filter((s) => now - s.t <= 80);
        let vx = 0, vy = 0;
        if (recent.length >= 2) {
          const dt = Math.max(0.016, (recent[recent.length - 1].t - recent[0].t) / 1000);
          for (const s of recent) { vx += s.dx; vy += s.dy; }
          vx = (vx / dt) * 0.55;
          vy = (vy / dt) * 0.55;
        }
        this.panState = null;
        this.renderer.endPanWithInertia(vx, vy);
      }
      this.dragState = null;
    };
    this.boxEl.addEventListener('pointerup', endBoxOp);
    this.boxEl.addEventListener('pointercancel', endBoxOp);
  }

  _clampMapPoint(p) {
    const x = this.renderer.wrapX ? p.x : Math.max(0, Math.min(this.renderer.mapW, p.x));
    const y = Math.max(0, Math.min(this.renderer.mapH, p.y));
    return { x, y };
  }

  _commitTwoPointRect(pA, pB) {
    let x0 = Math.min(pA.x, pB.x);
    let x1 = Math.max(pA.x, pB.x);
    let y0 = Math.min(pA.y, pB.y);
    let y1 = Math.max(pA.y, pB.y);
    const minSpan = Math.max(12, this.renderer.mapW * 0.003);
    if (x1 - x0 < minSpan || y1 - y0 < minSpan) {
      this.onToast('选区太小，请拉开一点再点右下角', 'warn');
      return;
    }
    this.mapRect = { x0, y0, x1, y1 };
    this.anchorTL = null;
    this.hoverMapPt = null;
    this.pickPhase = 'ready';
    this._enforceAspectOnMapRect();
    if (this.framePresetSel) this.framePresetSel.value = 'custom_drawn';
    if (this.btnDelFrame) this.btnDelFrame.style.display = 'none';
    this._recomputeExportDims();
    this._updateStepBanner();
    this._updateCursor();
    this._renderOverlayBox();
    this.onToast('范围已定好，可继续拖边微调或直接导出', 'ok');
  }

  startTwoPointPick() {
    this.pickPhase = 'tl';
    this.anchorTL = null;
    this.hoverMapPt = null;
    this.mapRect = null;
    this._updateStepBanner();
    this._updateCursor();
    this._renderOverlayBox();
    this._validateCaps();
  }

  _renderFramePresetOptions(selectedId = 'current_view') {
    const sel = this.framePresetSel;
    if (!sel) return;
    sel.innerHTML = '';

    const addGroup = (label, items) => {
      if (!items.length) return;
      const g = document.createElement('optgroup');
      g.label = label;
      for (const it of items) {
        const opt = document.createElement('option');
        opt.value = it.id;
        opt.textContent = it.name;
        g.appendChild(opt);
      }
      sel.appendChild(g);
    };

    const optCustom = document.createElement('option');
    optCustom.value = 'custom_drawn';
    optCustom.textContent = '自由框选范围';
    sel.appendChild(optCustom);

    const builtins = this.renderer.wrapX
      ? BUILTIN_WORLD_FRAMES
      : [
          { id: 'current_view', name: '当前屏幕画面', frac: null },
          { id: 'global', name: '整幅底图全范围', frac: [0, 0, 1, 1] },
        ];
    addGroup('常用图幅预设', builtins);
    addGroup('我保存的图幅预设', this.customFrames);

    sel.value = selectedId;
    if (this.btnDelFrame) {
      this.btnDelFrame.style.display = this.customFrames.some((f) => f.id === sel.value) ? '' : 'none';
    }
  }

  _applyFramePreset(id) {
    if (id === 'custom_drawn') {
      if (this.btnDelFrame) this.btnDelFrame.style.display = 'none';
      return;
    }
    const W = this.renderer.mapW;
    const H = this.renderer.mapH;
    const isCustom = this.customFrames.some((f) => f.id === id);
    if (this.btnDelFrame) this.btnDelFrame.style.display = isCustom ? '' : 'none';

    if (id === 'current_view') {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const padX = Math.round(vw * 0.12);
      const padTop = 76;
      const padBot = 148;
      const p0 = this._clampMapPoint(this.renderer.screenToMap(padX, padTop));
      const p1 = this._clampMapPoint(this.renderer.screenToMap(vw - padX, Math.max(padTop + 120, vh - padBot)));
      this.mapRect = { x0: Math.min(p0.x, p1.x), y0: Math.min(p0.y, p1.y), x1: Math.max(p0.x, p1.x), y1: Math.max(p0.y, p1.y) };
      this.pickPhase = 'ready';
      this._enforceAspectOnMapRect();
      this._recomputeExportDims();
      this._updateStepBanner();
      this._updateCursor();
      this._renderOverlayBox();
      return;
    }

    const found = BUILTIN_WORLD_FRAMES.find((f) => f.id === id) || this.customFrames.find((f) => f.id === id);
    if (!found || !found.frac) return;
    const [u0, v0, u1, v1] = found.frac;
    this.mapRect = { x0: u0 * W, y0: v0 * H, x1: u1 * W, y1: v1 * H };
    this.pickPhase = 'ready';
    this._enforceAspectOnMapRect();
    this._recomputeExportDims();
    this._updateStepBanner();
    this._updateCursor();

    // 平滑飞跃让该图幅预设完整居中展示在屏幕上方可视区
    const cx = (this.mapRect.x0 + this.mapRect.x1) * 0.5;
    const cy = (this.mapRect.y0 + this.mapRect.y1) * 0.5;
    const spanW = Math.max(10, this.mapRect.x1 - this.mapRect.x0);
    const spanH = Math.max(10, this.mapRect.y1 - this.mapRect.y0);
    const availW = Math.max(320, window.innerWidth - 96);
    const availH = Math.max(240, window.innerHeight - 230);
    const targetZ = Math.min(availW / spanW, availH / spanH) * 0.88 * this.renderer.dpr;
    const clampedZ = Math.max(0.14 * this.renderer.dpr, Math.min(14.0 * this.renderer.dpr, targetZ));
    this.renderer.animateTo(cx, cy + (34 * this.renderer.dpr) / clampedZ, clampedZ, 440);
    this._renderOverlayBox();
  }

  _enforceAspectOnMapRect() {
    if (!this.mapRect) return;
    const ratio = ASPECT_RATIOS[this.aspectKey];
    if (!ratio) return;
    const cx = (this.mapRect.x0 + this.mapRect.x1) * 0.5;
    const cy = (this.mapRect.y0 + this.mapRect.y1) * 0.5;
    let w = this.mapRect.x1 - this.mapRect.x0;
    let h = w / ratio;
    if (h > this.renderer.mapH) {
      h = this.renderer.mapH;
      w = h * ratio;
    }
    this.mapRect = {
      x0: cx - w * 0.5,
      y0: Math.max(0, Math.min(this.renderer.mapH - h, cy - h * 0.5)),
      x1: cx + w * 0.5,
      y1: Math.min(this.renderer.mapH, Math.max(h, cy + h * 0.5)),
    };
  }

  _recomputeExportDims() {
    if (!this.mapRect) return;
    const spanW = Math.max(1, this.mapRect.x1 - this.mapRect.x0);
    const spanH = Math.max(1, this.mapRect.y1 - this.mapRect.y0);
    const ratio = spanW / spanH;

    if (this.resMode === 'custom') {
      this._validateCaps();
      return;
    }
    if (this.resMode === 'native_40k') {
      const caps = this.renderer.getExportCapabilities();
      this.customW = Math.max(64, Math.round((spanW / this.renderer.mapW) * caps.nativeW));
      this.customH = Math.max(64, Math.round((spanH / this.renderer.mapH) * caps.nativeH));
    } else {
      const longEdge = Number(this.resMode) || 4096;
      if (ratio >= 1) {
        this.customW = longEdge;
        this.customH = Math.max(64, Math.round(longEdge / ratio));
      } else {
        this.customH = longEdge;
        this.customW = Math.max(64, Math.round(longEdge * ratio));
      }
    }
    if (this.wInput) this.wInput.value = String(this.customW);
    if (this.hInput) this.hInput.value = String(this.customH);
    this._validateCaps();
  }

  open({ startPick = false } = {}) {
    if (!this.overlayEl) return;
    this.active = true;
    const vis = this.renderer.getResolvedVisual();
    this.optLabels = vis.showLabels;
    this.optCountries = !this.renderer.hideCountries;
    this.optTransparent = vis.oceanMode === 'transparent';

    if (this.chkLabels) this.chkLabels.checked = this.optLabels;
    if (this.chkCountries) this.chkCountries.checked = this.optCountries;
    if (this.chkTransparent) this.chkTransparent.checked = this.optTransparent;
    if (this.detailSel) this.detailSel.value = this.detailMode;
    if (this.resSel) this.resSel.value = this.resMode;

    this._renderFramePresetOptions(startPick ? 'custom_drawn' : 'current_view');
    if (startPick) {
      this.startTwoPointPick();
    } else {
      this._applyFramePreset('current_view');
    }
    this._syncToolbarUI();
    this.overlayEl.classList.add('open');
    this.overlayEl.setAttribute('aria-hidden', 'false');
    document.body.classList.add('crop-mode');
    this._startBoxSyncLoop();
  }

  close() {
    if (!this.active) return;
    this.active = false;
    this.dragState = null;
    this.panState = null;
    if (this._syncRaf) {
      cancelAnimationFrame(this._syncRaf);
      this._syncRaf = 0;
    }
    this.overlayEl?.classList.remove('open');
    this.overlayEl?.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('crop-mode');
  }

  _startBoxSyncLoop() {
    if (this._syncRaf) cancelAnimationFrame(this._syncRaf);
    const tick = () => {
      if (!this.active) return;
      this._renderOverlayBox();
      this._syncRaf = requestAnimationFrame(tick);
    };
    this._syncRaf = requestAnimationFrame(tick);
  }

  _updateStepBanner() {
    if (!this.stepText) return;
    if (this.pickPhase === 'tl') {
      this.stepText.innerHTML = '第 1 步：<strong>左键单击</strong>地图定下 <strong>左上角</strong>（可随时中键拖图、滚轮缩放）';
    } else if (this.pickPhase === 'br') {
      this.stepText.innerHTML = '第 2 步：<strong>左键单击</strong>定下 <strong>右下角</strong>（中键拖图 · 滚轮缩放 · 右键重选）';
    } else {
      this.stepText.innerHTML = '导出范围已选定 · 可拖动四边/四角微调，按住 <strong>中键</strong> 拖图、<strong>滚轮</strong> 缩放';
    }
    this.stepBanner?.classList.toggle('picking', this.pickPhase !== 'ready');
  }

  _updateCursor() {
    if (!this.pickLayerEl) return;
    this.pickLayerEl.style.cursor = this.pickPhase === 'ready' ? 'grab' : 'crosshair';
  }

  _syncToolbarUI() {
    const isTransparent = Boolean(this.optTransparent);
    if (this.fmtSel) {
      if (isTransparent) {
        this.fmtSel.value = 'png';
        this.fmtSel.disabled = true;
        this.fmtSel.title = '已勾选透明海洋抠底，自动使用透明无损 PNG';
      } else {
        this.fmtSel.disabled = false;
        this.fmtSel.value = this.format;
        this.fmtSel.title = '选择输出图片格式';
      }
    }
    const effFmt = isTransparent ? 'png' : this.format;
    if (this.qualWrap) this.qualWrap.style.display = effFmt === 'jpeg' ? '' : 'none';
    if (this.wInput) this.wInput.value = String(this.customW);
    if (this.hInput) this.hInput.value = String(this.customH);
    this._validateCaps();
  }

  _validateCaps() {
    const caps = this.renderer.getExportCapabilities();
    const hasRect = Boolean(this.mapRect);
    const overBrowser = this.customW > caps.maxDim || this.customH > caps.maxDim || (this.customW * this.customH) > caps.maxPixels;
    const overHard = this.customW > caps.maxServerDim || this.customH > caps.maxServerDim;
    const tilesEst = Math.ceil(this.customW / 2048) * Math.ceil(this.customH / 2048);
    const isTransparent = Boolean(this.optTransparent);

    if (this.dimBadge) {
      const fmtLabel = isTransparent ? '透明 PNG' : (this.format === 'png' ? '无损 PNG' : `JPG ${Math.round(this.quality * 100)}%`);
      const tileTag = tilesEst > 1 ? ` · 自动分 ${tilesEst} 块满清拼接` : '';
      this.dimBadge.textContent = `${this.customW} × ${this.customH}${tileTag} · ${fmtLabel}`;
    }

    if (this.warnEl) {
      if (!hasRect) {
        this.warnEl.textContent = '请在地图上依次左键点击「左上角」和「右下角」，或直接在下方选一个常用图幅预设。';
        this.warnEl.className = 'crop-warn info show';
      } else if (overHard) {
        this.warnEl.textContent = `导出尺寸超过允许的最大边长 (${caps.maxServerDim} 像素)，请适当调小尺寸。`;
        this.warnEl.className = 'crop-warn error show';
      } else if (overBrowser && !this.serverStitchCap) {
        this.warnEl.textContent = `超出纯浏览器单图上限（单边 ≤ ${caps.maxDim} 像素，总像素 ≤ ${(caps.maxPixels / 1e6).toFixed(0)} 百万），且当前未连接本地拼图服务。`;
        this.warnEl.className = 'crop-warn error show';
      } else if (overBrowser && this.serverStitchCap) {
        this.warnEl.textContent = `超大高清图（${this.customW} × ${this.customH}）：将自动拆分为 ${tilesEst} 块满清渲染，并在本地硬盘无缝拼成完整大图（绝不降清）。`;
        this.warnEl.className = 'crop-warn info show';
      } else if (isTransparent) {
        this.warnEl.textContent = tilesEst > 1
          ? `透明海洋抠底（自动存透明 PNG）· 将自动分 ${tilesEst} 块满清渲染并无缝拼接。`
          : '透明海洋抠底 · 自动以无损透明 PNG 输出。';
        this.warnEl.className = 'crop-warn info show';
      } else if (tilesEst > 1) {
        this.warnEl.textContent = `大尺寸高清导出 · 将自动拆分为 ${tilesEst} 块逐块满血加载 40K 底图后无缝拼合。`;
        this.warnEl.className = 'crop-warn info show';
      } else {
        this.warnEl.textContent = '';
        this.warnEl.className = 'crop-warn';
      }
    }

    if (this.btnRun) {
      this.btnRun.disabled = !hasRect || overHard || (overBrowser && !this.serverStitchCap);
    }
  }

  _renderOverlayBox() {
    if (!this.boxEl) return;
    let rectToDraw = this.mapRect;
    let isPreview = false;

    if (this.pickPhase === 'br' && this.anchorTL && this.hoverMapPt) {
      rectToDraw = {
        x0: Math.min(this.anchorTL.x, this.hoverMapPt.x),
        y0: Math.min(this.anchorTL.y, this.hoverMapPt.y),
        x1: Math.max(this.anchorTL.x, this.hoverMapPt.x),
        y1: Math.max(this.anchorTL.y, this.hoverMapPt.y),
      };
      isPreview = true;
    }

    if (!rectToDraw) {
      this.boxEl.style.display = 'none';
      return;
    }

    // 针对 360° 全球循环地图，挑选离当前视野中心最近的一个周期投影选框
    let rx0 = rectToDraw.x0;
    let rx1 = rectToDraw.x1;
    if (this.renderer.wrapX) {
      const W = this.renderer.mapW;
      const mid = (rx0 + rx1) * 0.5;
      const shift = Math.round((this.renderer.camX - mid) / W) * W;
      rx0 += shift;
      rx1 += shift;
    }

    const s0 = this.renderer.mapToScreenCss(rx0, rectToDraw.y0);
    const s1 = this.renderer.mapToScreenCss(rx1, rectToDraw.y1);
    const left = Math.min(s0.x, s1.x);
    const top = Math.min(s0.y, s1.y);
    const width = Math.max(2, Math.abs(s1.x - s0.x));
    const height = Math.max(2, Math.abs(s1.y - s0.y));

    this.boxEl.style.display = '';
    this.boxEl.classList.toggle('is-preview', isPreview);
    this.boxEl.style.left = `${left.toFixed(1)}px`;
    this.boxEl.style.top = `${top.toFixed(1)}px`;
    this.boxEl.style.width = `${width.toFixed(1)}px`;
    this.boxEl.style.height = `${height.toFixed(1)}px`;
  }

  // 统一执行导出（支持框选/当前画面/全图，以及浏览器直拼与本地硬盘超大图直拼）
  async executeExport(opts, filePrefix = 'AtlasInk_Jade') {
    const runOnce = async (extra = {}) => {
      this.onLoading(true, '正在准备高清底图与分块任务…');
      await new Promise((r) => setTimeout(r, 20));
      const res = await this.renderer.exportImage({
        ...opts,
        ...extra,
        filePrefix,
        serverStitch: this.serverStitchCap,
        onProgress: (msg) => this.onLoading(true, msg),
      });
      this.onLoading(false);
      return res;
    };

    let res = await runOnce({ timeoutMs: 15000, forcePartialTiles: false });

    while (!res.ok && res.errorType === 'TILES_INCOMPLETE') {
      const summaryLines = (res.incomplete || []).map((it) => `${it.layer}（已加载 ${it.loaded}/${it.total} 块，缺 ${it.missing} 块）`);
      let choice = 'cancel';
      if (this.onOpenTileDialog) {
        choice = await this.onOpenTileDialog({
          requested: res.requested,
          summaryLines,
          hasAtlasOverflow: false,
        });
      }
      if (choice === 'wait') {
        res = await runOnce({ timeoutMs: 20000, forcePartialTiles: false });
      } else if (choice === 'force') {
        res = await runOnce({ timeoutMs: 3000, forcePartialTiles: true });
      } else {
        this.onToast('已取消导出', 'info');
        return null;
      }
    }

    if (!res.ok) {
      if (res.errorType !== 'CANCELLED') {
        this.onToast(res.message || '导出失败', 'warn');
        alert(res.message || '导出失败');
      }
      return null;
    }

    const fmtDesc = res.transparentOcean
      ? '透明 PNG'
      : (res.format === 'png' ? '无损 PNG' : `JPG ${Math.round((res.quality || 0.9) * 100)}%`);

    if (res.serverStitched && res.downloadUrl) {
      const a = document.createElement('a');
      a.href = res.downloadUrl;
      a.download = res.fileName || `${filePrefix}_${res.width}x${res.height}.${res.format === 'png' ? 'png' : 'jpg'}`;
      a.click();
      this.onToast(`超大高清图已拼好并保存：${res.width} × ${res.height} · ${fmtDesc} · ${formatBytes(res.bytes)}`, 'ok');
      return res;
    }

    const ext = res.format === 'png' ? 'png' : 'jpg';
    const fname = `${filePrefix}_${res.width}x${res.height}.${ext}`;
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fname;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);

    this.onToast(`导出完成：${res.width} × ${res.height} · ${fmtDesc} · ${formatBytes(res.bytes)}`, 'ok');
    return res;
  }

  async runCropExport() {
    if (!this.mapRect) {
      this.onToast('请先选择导出范围', 'warn');
      return;
    }
    const vis = this.renderer.getResolvedVisual();
    const fmt = this.optTransparent ? 'png' : this.format;
    const res = await this.executeExport({
      mode: 'crop',
      cropRect: { ...this.mapRect },
      width: this.customW,
      height: this.customH,
      format: fmt,
      quality: this.quality,
      detailMode: this.detailMode,
      tempOverrides: {
        showLabels: this.optLabels,
        hideCountries: !this.optCountries,
        transparentOcean: this.optTransparent,
      },
    }, `AtlasInk_Jade_大图_${vis.spec.baseThemeId}`);
    if (res && res.ok) {
      this.close();
    }
  }
}
