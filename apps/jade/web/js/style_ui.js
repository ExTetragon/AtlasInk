'use strict';

// AtlasInk Jade — GIS 思路三层底图定制面板（风格 ｜ 要素 ｜ 高级）
// 分层原则：
// 1. 风格：一键切换完整风格模板，以及个人自定义风格管理；
// 2. 要素：像 GIS 图层面板一样，只管「开/关 + 预设美术样式 + 主颜色/主粗细」，底部可一键跳到对应高级组；
// 3. 高级：最上方放画面调色与滤镜，下方按与「要素」完全相同的 5 个分组展开每类要素的深度参数；
// 4. 严格与地图内容分离：切换风格或调节参数绝不影响国家自定义颜色、政区归属、占领、地名、年代和视角。

import {
  DEFAULT_THEME_ID,
  FONT_PRESETS,
  MAP_THEMES,
  SHORE_EFFECT_PRESETS,
  getTheme,
} from './themes.js?v=24';
import { LABEL_STROKE_PRESETS } from './label_font.js?v=6';
import {
  createBaselineStyle,
  createDefaultConfig,
  createDefaultFilters,
  cloneStyle,
  sanitizeStyleSpec,
  getStyleValueAndDefault,
  countStyleModifications,
  rgb255ToHex,
  rgb01ToHex,
  hexToRgb255,
  hexToRgb01,
  normalizeHex,
  loadCustomStyles,
  saveCustomStyles,
  saveActiveStyle,
} from './style_manager.js?v=13';
import { enhanceSelect, enhanceColorInput } from './ui_widgets.js?v=4';

function rgbCss(arr) {
  if (!arr || arr.length < 3) return '#46648c';
  return `rgb(${Math.round(arr[0])}, ${Math.round(arr[1])}, ${Math.round(arr[2])})`;
}

export class StylePanelController {
  constructor({ renderer, onToast, onThemeRipple, onStyleChange }) {
    this.renderer = renderer;
    this.onToast = onToast || (() => {});
    this.onThemeRipple = onThemeRipple || (() => {});
    this.onStyleChange = onStyleChange || (() => {});

    this.activeTier = 'preset'; // 'preset' (风格) | 'config' (要素) | 'tune' (高级)
    this.style = cloneStyle(renderer.styleSpec || createBaselineStyle(DEFAULT_THEME_ID));
    this.customStyles = loadCustomStyles();
    this.activeCustomId = '';
    this.bindings = [];
    this.advSections = new Map(); // groupId -> <details>

    this._initTierTabs();
    this._initPresetTier();
    this._buildElementsTier();
    this._buildAdvancedTier();
    this._bindCompareAndReset();
    this.syncUI();
  }

  setStyle(newStyle, { silent = false, rippleEvent = null, customId = '' } = {}) {
    this.style = sanitizeStyleSpec(newStyle, this.style?.baseThemeId || DEFAULT_THEME_ID);
    this.activeCustomId = customId || '';
    this.renderer.applyStyleSpec(this.style);
    saveActiveStyle(this.style);
    this.syncUI();
    this.onStyleChange(this.style);
    if (rippleEvent) this.onThemeRipple(rippleEvent.clientX, rippleEvent.clientY);
    if (!silent) {
      const th = getTheme(this.style.baseThemeId);
      this.onToast(`已应用风格：${this.style.name || th.label.split('·')[0].trim()}`, 'ok');
    }
  }

  _commitChange({ silentSave = false } = {}) {
    this.renderer.applyStyleSpec(this.style);
    if (!silentSave) saveActiveStyle(this.style);
    this.syncUI();
    this.onStyleChange(this.style);
  }

  _setParam(kind, key, val) {
    if (kind === 'config') {
      this.style.config[key] = val;
    } else if (kind === 'shader') {
      this.style.shaderOverrides[key] = Array.isArray(val) ? [...val] : val;
    } else if (kind === 'look') {
      this.style.lookOverrides[key] = val;
    } else if (kind === 'basemapFilter') {
      this.style.filters.basemap[key] = val;
    } else if (kind === 'frameFilter') {
      this.style.filters.frame[key] = val;
    }
    this._commitChange();
  }

  _resetParam(kind, key, label = '') {
    const baseCfg = createDefaultConfig(this.style.baseThemeId);
    const baseFlt = createDefaultFilters(this.style.baseThemeId);
    if (kind === 'config') {
      this.style.config[key] = baseCfg[key];
    } else if (kind === 'shader') {
      delete this.style.shaderOverrides[key];
    } else if (kind === 'look') {
      delete this.style.lookOverrides[key];
    } else if (kind === 'basemapFilter') {
      this.style.filters.basemap[key] = baseFlt.basemap[key];
    } else if (kind === 'frameFilter') {
      this.style.filters.frame[key] = baseFlt.frame[key];
    }
    this._commitChange();
    if (label) this.onToast(`${label} 已恢复默认`, 'info');
  }

  _resetGroup(items, groupTitle) {
    const baseCfg = createDefaultConfig(this.style.baseThemeId);
    const baseFlt = createDefaultFilters(this.style.baseThemeId);
    for (const it of items) {
      if (it.kind === 'config') this.style.config[it.key] = baseCfg[it.key];
      else if (it.kind === 'shader') delete this.style.shaderOverrides[it.key];
      else if (it.kind === 'look') delete this.style.lookOverrides[it.key];
      else if (it.kind === 'basemapFilter') this.style.filters.basemap[it.key] = baseFlt.basemap[it.key];
      else if (it.kind === 'frameFilter') this.style.filters.frame[it.key] = baseFlt.frame[it.key];
    }
    this._commitChange();
    this.onToast(`「${groupTitle}」已恢复当前风格默认`, 'ok');
  }

  jumpToAdvancedGroup(groupId) {
    this.switchTier('tune');
    for (const [id, det] of this.advSections.entries()) {
      det.open = id === groupId;
    }
    const target = this.advSections.get(groupId);
    if (target) {
      requestAnimationFrame(() => {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  // ================= 三档胶囊切换（风格 ｜ 要素 ｜ 高级） =================
  _initTierTabs() {
    const tabs = ['preset', 'config', 'tune'];
    const switchTier = (name) => {
      const idx = Math.max(0, tabs.indexOf(name));
      this.activeTier = tabs[idx];
      const slider = document.getElementById('tierSlider');
      if (slider) slider.style.transform = `translateX(${idx * 100}%)`;
      document.querySelectorAll('#styleTierTabs .tier-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.tier === this.activeTier);
      });
      tabs.forEach((t) => {
        document.getElementById(`tier-${t}`)?.classList.toggle('active', t === this.activeTier);
      });
    };
    this.switchTier = switchTier;
    document.querySelectorAll('#styleTierTabs .tier-btn').forEach((b) => {
      b.addEventListener('click', () => switchTier(b.dataset.tier));
    });
  }

  _bindCompareAndReset() {
    const btnCmp = document.getElementById('btnHoldCompare');
    if (btnCmp) {
      const startCmp = (e) => {
        e.preventDefault();
        btnCmp.classList.add('comparing');
        btnCmp.textContent = '对比原效中…';
        this.renderer.setCompareStyleSpec(createBaselineStyle(this.style.baseThemeId));
      };
      const endCmp = () => {
        if (!btnCmp.classList.contains('comparing')) return;
        btnCmp.classList.remove('comparing');
        btnCmp.textContent = '按住对比';
        this.renderer.setCompareStyleSpec(null);
      };
      btnCmp.addEventListener('pointerdown', startCmp);
      btnCmp.addEventListener('pointerup', endCmp);
      btnCmp.addEventListener('pointerleave', endCmp);
      btnCmp.addEventListener('pointercancel', endCmp);
      window.addEventListener('blur', endCmp);
    }

    document.getElementById('btnResetTheme')?.addEventListener('click', (e) => {
      this.setStyle(createBaselineStyle(this.style.baseThemeId), { silent: true, rippleEvent: e });
      this.onToast('全部底图视觉已恢复当前风格默认', 'ok');
    });
  }

  // ================= 第一层 · 风格（内置完整模板 + 个人自定义风格） =================
  _initPresetTier() {
    const sel = document.getElementById('themeSelect');
    const grid = document.getElementById('themeCardGrid');
    if (sel) sel.innerHTML = '';
    if (grid) grid.innerHTML = '';

    for (const t of MAP_THEMES) {
      if (sel) {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = t.label;
        sel.appendChild(opt);
      }
      if (grid) {
        const shortTitle = t.label.split('·')[0].trim();
        const s = t.shader || {};
        const c1 = rgbCss(s.waterCol);
        const c2 = rgbCss(s.waterColSouth && s.seaGrad > 0.5 ? s.waterColSouth : (s.shelfCol || s.waterCol));
        const tag = t.tier === 'benchmark' ? '<span class="theme-pill-tag">标杆</span>'
          : (t.tier === 'featured' ? '<span class="theme-pill-tag accent">招牌</span>'
            : (t.tier === 'art' ? '<span class="theme-pill-tag accent">艺术</span>'
              : (t.tier === 'specialty' ? '<span class="theme-pill-tag">特色</span>'
                : (t.tier === 'utility' ? '<span class="theme-pill-tag">排版</span>' : ''))));
        const card = document.createElement('button');
        card.className = 'theme-card' + (t.tier === 'draft' ? ' is-draft' : '');
        card.dataset.themeId = t.id;
        card.title = t.desc || t.label;
        card.innerHTML =
          `<span class="theme-chip" style="background:linear-gradient(135deg, ${c1} 0%, ${c2} 100%);"></span>` +
          `<span class="theme-title">${shortTitle}</span>${tag}`;
        card.addEventListener('click', (e) => {
          this.setStyle(createBaselineStyle(t.id), { rippleEvent: e });
        });
        grid.appendChild(card);
      }
    }

    sel?.addEventListener('change', () => {
      this.setStyle(createBaselineStyle(sel.value));
    });

    document.getElementById('btnSaveCustomStyle')?.addEventListener('click', () => {
      const defName = `${getTheme(this.style.baseThemeId).label.split('·')[0].trim()} · 自定义`;
      const name = prompt('给当前自定义风格起个名字：', defName);
      if (!name || !name.trim()) return;
      const item = cloneStyle(this.style);
      item.id = `custom_${Date.now().toString(36)}`;
      item.name = name.trim();
      this.customStyles.unshift(item);
      const res = saveCustomStyles(this.customStyles);
      if (!res.ok) {
        this.onToast(`保存风格失败：${res.error}`, 'warn');
        return;
      }
      this.activeCustomId = item.id;
      this._renderCustomStyles();
      this.onToast(`已保存自定义风格「${item.name}」`, 'ok');
    });

    document.getElementById('btnExportStyle')?.addEventListener('click', () => {
      const clean = sanitizeStyleSpec(this.style);
      const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(clean.name || clean.baseThemeId).replace(/[\\/:*?"<>|]/g, '_')}.hstyle.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      this.onToast('风格文件 (.hstyle.json) 已导出', 'ok');
    });

    const fileInp = document.getElementById('fileImportStyle');
    document.getElementById('btnImportStyle')?.addEventListener('click', () => fileInp?.click());
    fileInp?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (!parsed || typeof parsed !== 'object' || (!parsed.baseThemeId && !parsed.config && !parsed.shaderOverrides)) {
          throw new Error('不是有效的 AtlasInk Jade 风格文件');
        }
        const clean = sanitizeStyleSpec(parsed);
        this.setStyle(clean, { silent: true });
        this.onToast(`已导入风格「${clean.name}」（未改动任何地图政区内容）`, 'ok');
      } catch (err) {
        this.onToast(`导入风格失败：${err.message}`, 'warn');
      }
      e.target.value = '';
    });

    this._renderCustomStyles();
  }

  _renderCustomStyles() {
    const box = document.getElementById('customStyleList');
    if (!box) return;
    box.innerHTML = '';
    if (!this.customStyles.length) {
      box.innerHTML = '<div class="custom-empty">暂无自定义风格 · 在「要素 / 高级」调好后可点右上角保存</div>';
      return;
    }
    for (const item of this.customStyles) {
      const th = getTheme(item.baseThemeId);
      const effW = item.shaderOverrides?.waterCol || th.shader.waterCol;
      const effS = item.shaderOverrides?.waterColSouth || th.shader.waterColSouth || th.shader.shelfCol;
      const card = document.createElement('div');
      card.className = 'custom-style-card' + (this.activeCustomId === item.id ? ' active' : '');

      const main = document.createElement('div');
      main.className = 'custom-style-main';
      main.innerHTML =
        `<span class="theme-chip" style="background:linear-gradient(135deg, ${rgbCss(effW)} 0%, ${rgbCss(effS)} 100%);"></span>` +
        `<div class="custom-style-meta"><strong>${item.name}</strong><small>基于 ${th.label.split('·')[0].trim()}</small></div>`;
      main.addEventListener('click', (e) => {
        this.setStyle(cloneStyle(item), { rippleEvent: e, customId: item.id });
      });

      const ops = document.createElement('div');
      ops.className = 'custom-style-ops';
      const btnRen = document.createElement('button');
      btnRen.className = 'tiny-icon-btn';
      btnRen.title = '重命名风格';
      btnRen.textContent = '✎';
      btnRen.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextName = prompt('重命名自定义风格：', item.name);
        if (!nextName || !nextName.trim()) return;
        item.name = nextName.trim();
        saveCustomStyles(this.customStyles);
        this._renderCustomStyles();
      });

      const btnDel = document.createElement('button');
      btnDel.className = 'tiny-icon-btn danger';
      btnDel.title = '删除风格';
      btnDel.textContent = '✕';
      btnDel.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!confirm(`确定删除自定义风格「${item.name}」？`)) return;
        this.customStyles = this.customStyles.filter((x) => x.id !== item.id);
        if (this.activeCustomId === item.id) this.activeCustomId = '';
        saveCustomStyles(this.customStyles);
        this._renderCustomStyles();
        this.onToast(`已删除风格「${item.name}」`, 'info');
      });

      ops.appendChild(btnRen);
      ops.appendChild(btnDel);
      card.appendChild(main);
      card.appendChild(ops);
      box.appendChild(card);
    }
  }

  // ================= 通用控件构建器 =================
  _bindVisibility(el, visibleWhen) {
    if (!visibleWhen) return;
    this.bindings.push(() => {
      el.style.display = visibleWhen(this.style) ? '' : 'none';
    });
  }

  _createSection(parent, { id = '', title, hint = '', open = false, resetItems = [] }) {
    const det = document.createElement('details');
    det.className = 'tier-section';
    if (id) {
      det.dataset.groupId = id;
      this.advSections.set(id, det);
    }
    if (open) det.open = true;

    const sum = document.createElement('summary');
    const titleWrap = document.createElement('div');
    titleWrap.className = 'sec-title-wrap';
    titleWrap.innerHTML = `<span>${title}</span>`;
    sum.appendChild(titleWrap);

    if (resetItems.length) {
      const btnR = document.createElement('button');
      btnR.className = 'group-reset-btn';
      btnR.type = 'button';
      btnR.textContent = '重置本组';
      btnR.title = `将「${title}」恢复为当前风格默认`;
      btnR.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._resetGroup(resetItems, title);
      });
      sum.appendChild(btnR);
    }

    det.appendChild(sum);
    if (hint) {
      const h = document.createElement('div');
      h.className = 'sec-hint';
      h.textContent = hint;
      det.appendChild(h);
    }
    const body = document.createElement('div');
    body.className = 'sec-body';
    det.appendChild(body);
    parent.appendChild(det);
    return body;
  }

  _addSubHeading(parent, text, visibleWhen = null) {
    const div = document.createElement('div');
    div.className = 'sub-divider-label';
    div.textContent = text;
    parent.appendChild(div);
    this._bindVisibility(div, visibleWhen);
    return div;
  }

  _addNotice(parent, text, visibleWhen = null) {
    const div = document.createElement('div');
    div.className = 'inline-notice';
    div.textContent = text;
    parent.appendChild(div);
    this._bindVisibility(div, visibleWhen);
    return div;
  }

  _addJumpToAdv(parent, label, groupId) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'jump-adv-btn';
    btn.innerHTML = `<span>${label}</span><span>→</span>`;
    btn.addEventListener('click', () => this.jumpToAdvancedGroup(groupId));
    parent.appendChild(btn);
    return btn;
  }

  _addSelect(parent, { kind, key, label, options, onCustomChange = null, visibleWhen = null }) {
    const row = document.createElement('div');
    row.className = 'prop-row mod-track';
    const lbl = document.createElement('span');
    lbl.className = 'prop-label';
    lbl.title = `${label}（双击恢复默认）`;
    lbl.innerHTML = `<span class="mod-dot"></span><span>${label}</span>`;
    lbl.addEventListener('dblclick', () => this._resetParam(kind, key, label));

    const wrap = document.createElement('div');
    wrap.className = 'select-wrap';
    const sel = document.createElement('select');
    sel.className = 'well-select';
    for (const [val, txt] of options) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = txt;
      sel.appendChild(opt);
    }
    wrap.appendChild(sel);
    wrap.insertAdjacentHTML('beforeend', '<svg class="chev" viewBox="0 0 16 16" fill="none"><path d="M4.5 6.5L8 10l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>');

    sel.addEventListener('change', () => {
      if (onCustomChange) onCustomChange(sel.value);
      else this._setParam(kind, key, sel.value);
    });

    row.appendChild(lbl);
    row.appendChild(wrap);
    parent.appendChild(row);
    enhanceSelect(sel);
    this._bindVisibility(row, visibleWhen);

    this.bindings.push(() => {
      const { value, modified } = getStyleValueAndDefault(this.style, kind, key);
      if (value !== undefined) sel.value = String(value);
      row.classList.toggle('modified', Boolean(modified));
    });
    return { row, sel };
  }

  _addSwitch(parent, { kind, key, label, visibleWhen = null }) {
    const row = document.createElement('label');
    row.className = 'compact-switch-row';
    row.innerHTML =
      `<span class="csw-label"><span class="mod-dot"></span><span>${label}</span></span>` +
      `<span class="switch-ctrl"><input type="checkbox" /><span class="switch-track"></span></span>`;
    const inp = row.querySelector('input');
    inp.addEventListener('change', () => {
      this._setParam(kind, key, inp.checked);
    });
    parent.appendChild(row);
    this._bindVisibility(row, visibleWhen);
    this.bindings.push(() => {
      const { value, modified } = getStyleValueAndDefault(this.style, kind, key);
      inp.checked = Boolean(value);
      row.classList.toggle('modified', Boolean(modified));
    });
    return { row, inp };
  }

  _addSlider(parent, {
    kind, key, label, min, max, step, digits = 2,
    visibleWhen = null,
    getCustom = null, setCustom = null, resetCustom = null,
  }) {
    const row = document.createElement('div');
    row.className = 'slider-row pro-row';
    row.innerHTML =
      `<label title="${label}（双击滑块或名称恢复默认）"><span class="mod-dot"></span><span>${label}</span></label>` +
      `<div class="range-shell"><div class="range-fill"></div><input type="range" min="${min}" max="${max}" step="${step}" /></div>` +
      `<input type="text" class="num-inline" inputmode="decimal" title="可直接输入数字按 Enter" />`;
    parent.appendChild(row);
    this._bindVisibility(row, visibleWhen);

    const lbl = row.querySelector('label');
    const range = row.querySelector('input[type="range"]');
    const fill = row.querySelector('.range-fill');
    const numInp = row.querySelector('.num-inline');

    const updateBar = (v) => {
      const pct = max > min ? Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100)) : 0;
      fill.style.width = `${pct.toFixed(1)}%`;
    };
    const readState = () => (getCustom ? getCustom(this.style) : getStyleValueAndDefault(this.style, kind, key));
    const writeVal = (v) => {
      if (setCustom) { setCustom(this.style, v); this._commitChange(); }
      else this._setParam(kind, key, v);
    };

    range.addEventListener('pointerdown', () => row.classList.add('dragging'));
    window.addEventListener('pointerup', () => row.classList.remove('dragging'));
    range.addEventListener('input', () => {
      const v = parseFloat(range.value);
      updateBar(v);
      numInp.value = v.toFixed(digits);
      writeVal(v);
    });

    const commitManual = () => {
      const parsed = parseFloat(numInp.value);
      if (!Number.isFinite(parsed)) {
        numInp.value = Number(readState().value ?? 0).toFixed(digits);
        return;
      }
      const clamped = Math.max(min, Math.min(max, parsed));
      range.value = String(clamped);
      numInp.value = clamped.toFixed(digits);
      updateBar(clamped);
      writeVal(clamped);
    };
    numInp.addEventListener('change', commitManual);
    numInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { commitManual(); numInp.blur(); }
    });

    const doReset = () => {
      if (resetCustom) {
        resetCustom(this.style);
        this._commitChange();
        this.onToast(`${label} 已恢复默认`, 'info');
      } else {
        this._resetParam(kind, key, label);
      }
    };
    range.addEventListener('dblclick', doReset);
    lbl.addEventListener('dblclick', doReset);

    this.bindings.push(() => {
      const { value, modified } = readState();
      const v = Number(value ?? 0);
      range.value = String(v);
      if (document.activeElement !== numInp) numInp.value = v.toFixed(digits);
      updateBar(v);
      row.classList.toggle('modified', Boolean(modified));
    });
    return row;
  }

  _addColor(parent, { kind, key, label, format = 'rgb255', visibleWhen = null }) {
    const row = document.createElement('div');
    row.className = 'color-prop-row';
    row.innerHTML =
      `<label class="c-label" title="${label}（双击名称恢复默认）"><span class="mod-dot"></span><span>${label}</span></label>` +
      `<div class="mini-swatch-wrap"><input type="color" /><span class="mini-swatch-fill"></span></div>` +
      `<input type="text" class="hex-input" maxlength="7" spellcheck="false" title="输入 #RRGGBB 颜色代码" />` +
      `<button type="button" class="tiny-icon-btn" title="复制颜色代码">⧉</button>`;
    parent.appendChild(row);
    this._bindVisibility(row, visibleWhen);

    const lbl = row.querySelector('.c-label');
    const colInp = row.querySelector('input[type="color"]');
    const swFill = row.querySelector('.mini-swatch-fill');
    const hexInp = row.querySelector('.hex-input');
    const copyBtn = row.querySelector('.tiny-icon-btn');

    const toHex = (rawVal) => (format === 'hex' ? (normalizeHex(rawVal) || '#222222') : (format === 'rgb01' ? rgb01ToHex(rawVal) : rgb255ToHex(rawVal)));
    const fromHex = (hex) => (format === 'hex' ? hex : (format === 'rgb01' ? hexToRgb01(hex) : hexToRgb255(hex)));

    colInp.addEventListener('input', () => {
      const h = normalizeHex(colInp.value);
      if (!h) return;
      swFill.style.background = h;
      hexInp.value = h.toUpperCase();
      hexInp.classList.remove('invalid');
      this._setParam(kind, key, fromHex(h));
    });

    const commitHex = () => {
      const h = normalizeHex(hexInp.value);
      if (!h) { hexInp.classList.add('invalid'); return; }
      hexInp.classList.remove('invalid');
      hexInp.value = h.toUpperCase();
      colInp.value = h;
      swFill.style.background = h;
      this._setParam(kind, key, fromHex(h));
    };
    hexInp.addEventListener('change', commitHex);
    hexInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commitHex(); hexInp.blur(); } });

    copyBtn.addEventListener('click', async () => {
      const txt = hexInp.value.toUpperCase();
      try { await navigator.clipboard.writeText(txt); } catch { hexInp.select(); document.execCommand('copy'); }
      this.onToast(`已复制颜色 ${txt}`, 'ok');
    });

    lbl.addEventListener('dblclick', () => this._resetParam(kind, key, label));
    enhanceColorInput(colInp, { label });

    this.bindings.push(() => {
      const { value, modified } = getStyleValueAndDefault(this.style, kind, key);
      const h = toHex(value);
      colInp.value = h;
      swFill.style.background = h;
      if (document.activeElement !== hexInp) {
        hexInp.value = h.toUpperCase();
        hexInp.classList.remove('invalid');
      }
      row.classList.toggle('modified', Boolean(modified));
    });
    return row;
  }

  // ================= 第二层 · 要素（GIS 图层符号视角：开关 + 预设效果样式 + 主色/主粗细） =================
  _buildElementsTier() {
    const root = document.getElementById('configTierRoot');
    if (!root) return;
    root.innerHTML = '';

    const isFullOcean = (st) => (st.config?.oceanMode || 'full') === 'full';
    const isNotTransp = (st) => (st.config?.oceanMode || 'full') !== 'transparent';
    const showRiv = (st) => st.config?.showRivers !== false;
    const showLake = (st) => st.config?.showLakes !== false;

    // 1. 海洋与水域
    const e1 = this._createSection(root, {
      title: '海洋与水域',
      open: true,
      resetItems: [
        { kind: 'config', key: 'oceanMode' }, { kind: 'config', key: 'seaGradMode' },
        { kind: 'config', key: 'shoreEffect' }, { kind: 'config', key: 'showSeaLandShadow' },
        { kind: 'config', key: 'showOceanRelief' }, { kind: 'config', key: 'caspianMode' },
      ],
    });
    this._addSelect(e1, {
      kind: 'config', key: 'oceanMode', label: '海洋显示',
      options: [
        ['full', '完整海洋'],
        ['white', '纯白海面（排版底）'],
        ['transparent', '透明抠底（导出 PNG）'],
      ],
    });
    this._addSelect(e1, {
      kind: 'config', key: 'seaGradMode', label: '海面风格',
      options: [
        ['solid', '统一纯色海面'],
        ['gradient', '多段渐变海色'],
        ['bathy_steps', '阶梯等深线海面（谭图 / 百科）'],
        ['engraved_sea', '铜版海岸并行刻线海'],
        ['parchment_rhumb', '古羊皮纸海 + 航海罗盘射线'],
      ],
      visibleWhen: isFullOcean,
    });
    this._addSelect(e1, {
      kind: 'config', key: 'shoreEffect', label: '近岸装饰',
      options: Object.entries(SHORE_EFFECT_PRESETS).map(([k, v]) => [k, v.label]),
      visibleWhen: isFullOcean,
      onCustomChange: (val) => {
        const p = SHORE_EFFECT_PRESETS[val] || SHORE_EFFECT_PRESETS.shelf;
        this.style.config.shoreEffect = val;
        this.style.config.showSeaShelf = p.showSeaShelf;
        this.style.config.showWaterRim = p.showWaterRim;
        this.style.config.showWaterlines = p.showWaterlines;
        delete this.style.shaderOverrides.seaShelf;
        delete this.style.shaderOverrides.waterRimK;
        delete this.style.shaderOverrides.waterlines;
        this._commitChange();
      },
    });
    this._addSwitch(e1, { kind: 'config', key: 'showSeaLandShadow', label: '陆地投海阴影', visibleWhen: isNotTransp });
    this._addSwitch(e1, { kind: 'config', key: 'showOceanRelief', label: '海底地形浮雕', visibleWhen: isFullOcean });
    this._addSelect(e1, {
      kind: 'config', key: 'caspianMode', label: '里海效果',
      options: [['ocean', '随海洋显示'], ['lake', '随湖泊显示']],
    });
    this._addJumpToAdv(e1, '进入「海洋与水域高级」调海色与阴影', 'adv-ocean');

    // 2. 河流与湖泊
    const e2 = this._createSection(root, {
      title: '河流与湖泊',
      open: true,
      resetItems: [
        { kind: 'config', key: 'showRivers' }, { kind: 'config', key: 'riverDetail' },
        { kind: 'config', key: 'showWideRivers' }, { kind: 'config', key: 'mouthMode' },
        { kind: 'look', key: 'river_width' }, { kind: 'shader', key: 'riverCore' },
        { kind: 'config', key: 'showLakes' }, { kind: 'shader', key: 'lakeCol' },
      ],
    });
    this._addSwitch(e2, { kind: 'config', key: 'showRivers', label: '显示河流' });
    this._addSelect(e2, {
      kind: 'config', key: 'riverDetail', label: '河网疏密',
      options: [
        ['auto', '随缩放自动渐现（5级）'],
        ['world', '仅世界大江（全幅极简）'],
        ['major', '洲际主干河'],
        ['regional', '区域干流（省区级）'],
        ['medium', '干流 + 地方中河'],
        ['all', '详尽全水系（含毛细支流）'],
      ],
      visibleWhen: showRiv,
    });
    this._addSwitch(e2, { kind: 'config', key: 'showWideRivers', label: '大江宽河道面', visibleWhen: showRiv });
    this._addSelect(e2, {
      kind: 'config', key: 'mouthMode', label: '河口过渡',
      options: [
        ['none', '利落汇海（无渐变）'],
        ['coast', '渐变为海岸线色'],
        ['shallow', '渐变为浅海色'],
      ],
      visibleWhen: (st) => showRiv(st) && st.config?.showWideRivers !== false && isNotTransp(st),
    });
    this._addSlider(e2, { kind: 'look', key: 'river_width', label: '河流粗细', min: 0.4, max: 2.2, step: 0.05, visibleWhen: showRiv });
    this._addColor(e2, { kind: 'shader', key: 'riverCore', label: '河流颜色', format: 'rgb255', visibleWhen: showRiv });
    this._addSwitch(e2, { kind: 'config', key: 'showLakes', label: '显示天然湖泊' });
    this._addColor(e2, { kind: 'shader', key: 'lakeCol', label: '湖泊颜色', format: 'rgb255', visibleWhen: showLake });
    this._addJumpToAdv(e2, '进入「河流与湖泊高级」调透明度与光泽', 'adv-water');

    // 3. 地形与海岸
    const e3 = this._createSection(root, {
      title: '地形与海岸',
      open: false,
      resetItems: [
        { kind: 'config', key: 'landPalette' },
        { kind: 'config', key: 'reliefMode' }, { kind: 'look', key: 'relief_strength' },
        { kind: 'config', key: 'coastMode' }, { kind: 'shader', key: 'coastCol' },
      ],
    });
    this._addSelect(e3, {
      kind: 'config', key: 'landPalette', label: '陆地底色',
      options: [
        ['classic', '经典暖米素底'],
        ['hypsometric', '分层设色地形（绿原褐山）'],
        ['parchment', '古羊皮纸旧底'],
      ],
    });
    this._addSelect(e3, {
      kind: 'config', key: 'reliefMode', label: '立体山影',
      options: [
        ['default', '开启 40K 立体山影'],
        ['flat', '纯平素底（关闭山影）'],
      ],
      onCustomChange: (val) => {
        this.style.config.reliefMode = val === 'flat' ? 'flat' : 'default';
        this._commitChange();
      },
    });
    this._addSlider(e3, {
      kind: 'look', key: 'relief_strength', label: '山影浓淡', min: 0.0, max: 1.0, step: 0.02,
      visibleWhen: (st) => st.config?.reliefMode !== 'flat',
    });
    this._addSelect(e3, {
      kind: 'config', key: 'coastMode', label: '海岸样式',
      options: [
        ['a1', '经典细暗线'],
        ['a2', '与河流同色加粗'],
        ['emboss', '浮雕双缘海岸（外亮内暗）'],
        ['none', '无海岸描边'],
      ],
    });
    this._addColor(e3, {
      kind: 'shader', key: 'coastCol', label: '海岸颜色', format: 'rgb255',
      visibleWhen: (st) => st.config?.coastMode === 'a2',
    });
    this._addJumpToAdv(e3, '进入「地形与海岸高级」调锐度与坡光', 'adv-terrain');

    // 4. 政区与边界（清晰三小段）
    const e4 = this._createSection(root, {
      title: '政区与边界',
      open: false,
      resetItems: [
        { kind: 'config', key: 'fillStyle' }, { kind: 'look', key: 'fill_alpha' },
        { kind: 'config', key: 'countryBorderStyle' }, { kind: 'look', key: 'country_border_width' },
        { kind: 'shader', key: 'borderCountry' }, { kind: 'config', key: 'showProvBorder' },
        { kind: 'config', key: 'showPrefBorder' }, { kind: 'config', key: 'showCntyBorder' },
        { kind: 'config', key: 'subBorderDash' }, { kind: 'config', key: 'occColorMode' },
      ],
    });
    this._addSubHeading(e4, '政区填色');
    this._addSelect(e4, {
      kind: 'config', key: 'fillStyle', label: '填色风格',
      options: [
        ['relief', '通透叠山影'],
        ['watercolor', '复古水彩晕边'],
        ['hollow_band', '空心彩边（谭图 / 古舆图）'],
        ['engraving', '铜版排线肌理'],
        ['parchment_wash', '羊皮纸旧彩'],
        ['solid', '浓郁实色'],
        ['wireframe', '纯线稿（无填色）'],
      ],
    });
    this._addSlider(e4, {
      kind: 'look', key: 'fill_alpha', label: '填色浓淡', min: 0.0, max: 1.0, step: 0.02,
      visibleWhen: (st) => st.config?.fillStyle !== 'wireframe',
    });

    this._addSubHeading(e4, '国界与次级界');
    this._addSelect(e4, {
      kind: 'config', key: 'countryBorderStyle', label: '国界样式',
      options: [
        ['none', '无硬国界（纯水彩晕边）'],
        ['solid', '纤细墨线'],
        ['double_cased', '双线夹心国界（清晰醒目）'],
        ['shadow_groove', '柔和压槽暗影界'],
        ['glow', '流光双层国界'],
        ['dashed', '细虚线国界'],
        ['dashdot', '细点划线国界'],
        ['dashdotdot', '双点划线（— · · —）'],
      ],
    });
    this._addSlider(e4, {
      kind: 'look', key: 'country_border_width', label: '国界粗细', min: 0.35, max: 2.2, step: 0.05,
      visibleWhen: (st) => st.config?.countryBorderStyle !== 'none',
    });
    this._addColor(e4, {
      kind: 'shader', key: 'borderCountry', label: '国界颜色', format: 'rgb01',
      visibleWhen: (st) => !['none', 'glow'].includes(st.config?.countryBorderStyle),
    });
    this._addSwitch(e4, { kind: 'config', key: 'showProvBorder', label: '显示省 / 一级界' });
    this._addSwitch(e4, { kind: 'config', key: 'showPrefBorder', label: '显示府 / 二级界' });
    this._addSwitch(e4, { kind: 'config', key: 'showCntyBorder', label: '显示县 / 三级界' });
    this._addSelect(e4, {
      kind: 'config', key: 'subBorderDash', label: '次级线型',
      options: [['solid', '实线'], ['dashed', '虚线'], ['dashdot', '点划线'], ['dashdotdot', '双点划线']],
      visibleWhen: (st) => Boolean(st.config?.showProvBorder || st.config?.showPrefBorder || st.config?.showCntyBorder),
    });

    this._addSubHeading(e4, '军事占领');
    this._addSelect(e4, {
      kind: 'config', key: 'occColorMode', label: '占领斜纹',
      options: [['occupier', '跟随占领国颜色'], ['custom', '统一自定义颜色']],
    });
    this._addJumpToAdv(e4, '进入「政区与边界高级」调晕边、各级界色与斜纹', 'adv-political');

    // 5. 文字与经纬网
    const showLbl = (st) => st.config?.showLabels !== false;
    const e5 = this._createSection(root, {
      title: '文字与经纬网',
      open: false,
      resetItems: [
        { kind: 'config', key: 'showLabels' }, { kind: 'config', key: 'fontPreset' },
        { kind: 'config', key: 'labelScale' }, { kind: 'config', key: 'labelCurve' },
        { kind: 'config', key: 'labelStrokePreset' }, { kind: 'config', key: 'textTone' },
        { kind: 'config', key: 'showCities' }, { kind: 'config', key: 'cityLevel' },
        { kind: 'config', key: 'showGraticule' },
      ],
    });
    this._addSwitch(e5, { kind: 'config', key: 'showLabels', label: '显示弯曲国名' });
    this._addSelect(e5, {
      kind: 'config', key: 'fontPreset', label: '国名字体',
      options: Object.entries(FONT_PRESETS).map(([k, v]) => [k, v.label]),
      visibleWhen: (st) => showLbl(st) || st.config?.showCities !== false,
    });
    this._addSlider(e5, { kind: 'config', key: 'labelScale', label: '字号大小', min: 0.65, max: 1.6, step: 0.05, visibleWhen: showLbl });
    this._addSlider(e5, { kind: 'config', key: 'labelCurve', label: '国名弯曲度', min: 0.0, max: 1.8, step: 0.05, visibleWhen: showLbl });
    this._addSelect(e5, {
      kind: 'config', key: 'labelStrokePreset', label: '描边质感',
      options: Object.entries(LABEL_STROKE_PRESETS).map(([k, v]) => [k, v.label]),
      visibleWhen: showLbl,
    });
    this._addSelect(e5, {
      kind: 'config', key: 'textTone', label: '文字明暗',
      options: [['auto', '跟随风格自动'], ['light', '浅白字 · 暗描边'], ['dark', '深墨字 · 柔纸晕']],
      visibleWhen: (st) => showLbl(st) || st.config?.showCities !== false,
    });
    this._addSwitch(e5, { kind: 'config', key: 'showCities', label: '显示历史城池' });
    this._addSelect(e5, {
      kind: 'config', key: 'cityLevel', label: '城池等级',
      options: [['capital', '仅显示国都'], ['prov', '国都 + 省会'], ['pref', '国都 + 省会 + 府治重镇']],
      visibleWhen: (st) => st.config?.showCities !== false,
    });
    this._addSwitch(e5, { kind: 'config', key: 'showGraticule', label: '显示经纬网' });
    this._addJumpToAdv(e5, '进入「文字与经纬网高级」调字距、描边与投影', 'adv-labels');
  }

  // ================= 第三层 · 高级（画面滤镜 + 与「要素」严格同名的 5 个要素深度分组） =================
  _buildAdvancedTier() {
    const root = document.getElementById('tuneTierRoot');
    if (!root) return;
    root.innerHTML = '';

    const isFullOcean = (st) => (st.config?.oceanMode || 'full') === 'full';
    const isGradOcean = (st) => isFullOcean(st) && st.config?.seaGradMode === 'gradient';
    const isNotTransp = (st) => (st.config?.oceanMode || 'full') !== 'transparent';

    // 0. 画面调色与滤镜
    const a0 = this._createSection(root, {
      id: 'adv-filter',
      title: '画面调色与滤镜',
      hint: '上面一组只作用于地图底图，绝不会让文字变糊；下面一组可选连文字一起做旧',
      open: true,
      resetItems: [
        { kind: 'look', key: 'brightness' }, { kind: 'look', key: 'gamma' },
        { kind: 'look', key: 'saturation' }, { kind: 'basemapFilter', key: 'warmth' },
        { kind: 'basemapFilter', key: 'clarity' }, { kind: 'shader', key: 'landPaper' },
        { kind: 'basemapFilter', key: 'vintage' }, { kind: 'basemapFilter', key: 'vignette' },
        { kind: 'frameFilter', key: 'vintage' }, { kind: 'frameFilter', key: 'vignette' },
        { kind: 'frameFilter', key: 'contrast' },
      ],
    });
    this._addSubHeading(a0, '底图调色（不影响文字清晰度）');
    this._addSlider(a0, { kind: 'look', key: 'brightness', label: '画面亮度', min: 0.70, max: 1.60, step: 0.02 });
    this._addSlider(a0, {
      label: '画面对比度', min: 0.65, max: 1.35, step: 0.02,
      getCustom: (st) => {
        const { value, defaultValue, modified } = getStyleValueAndDefault(st, 'look', 'gamma');
        return { value: 1.94 - Number(value ?? 0.94), defaultValue: 1.94 - Number(defaultValue ?? 0.94), modified };
      },
      setCustom: (st, uiVal) => {
        st.lookOverrides.gamma = Number(Math.max(0.55, Math.min(1.40, 1.94 - uiVal)).toFixed(3));
      },
      resetCustom: (st) => { delete st.lookOverrides.gamma; },
    });
    this._addSlider(a0, { kind: 'look', key: 'saturation', label: '全局饱和度', min: 0.30, max: 1.50, step: 0.02 });
    this._addSlider(a0, { kind: 'basemapFilter', key: 'warmth', label: '冷暖色温', min: -1.0, max: 1.0, step: 0.05 });
    this._addSlider(a0, { kind: 'basemapFilter', key: 'clarity', label: '柔焦 / 锐度', min: -1.0, max: 1.0, step: 0.05 });
    this._addSlider(a0, { kind: 'shader', key: 'landPaper', label: '宣纸肌理', min: 0.0, max: 1.0, step: 0.02 });
    this._addSlider(a0, { kind: 'basemapFilter', key: 'vintage', label: '复古泛黄', min: 0.0, max: 1.0, step: 0.02 });
    this._addSlider(a0, { kind: 'basemapFilter', key: 'vignette', label: '四周暗角', min: 0.0, max: 1.0, step: 0.02 });

    this._addSubHeading(a0, '整体画面滤镜（连文字一起调，默认关）');
    this._addSlider(a0, { kind: 'frameFilter', key: 'vintage', label: '整图泛黄', min: 0.0, max: 1.0, step: 0.02 });
    this._addSlider(a0, { kind: 'frameFilter', key: 'vignette', label: '整图暗角', min: 0.0, max: 1.0, step: 0.02 });
    this._addSlider(a0, { kind: 'frameFilter', key: 'contrast', label: '整图对比度', min: 0.85, max: 1.20, step: 0.01 });

    // 1. 海洋与水域高级
    const a1 = this._createSection(root, {
      id: 'adv-ocean',
      title: '海洋与水域高级',
      open: false,
      resetItems: [
        { kind: 'shader', key: 'waterColNorth' }, { kind: 'shader', key: 'waterCol' },
        { kind: 'shader', key: 'waterColMid' }, { kind: 'shader', key: 'waterColSouth' },
        { kind: 'basemapFilter', key: 'seaGradShift' }, { kind: 'shader', key: 'shelfCol' },
        { kind: 'shader', key: 'waterRimCol' }, { kind: 'shader', key: 'seaLandShadow' },
        { kind: 'shader', key: 'seaShelf' }, { kind: 'shader', key: 'bathyMix' },
        { kind: 'shader', key: 'oceanRelief' }, { kind: 'shader', key: 'waterRimK' },
        { kind: 'shader', key: 'waterlines' }, { kind: 'shader', key: 'seaBright' },
      ],
    });
    this._addNotice(a1, '当前为透明海洋抠底模式，切回完整或纯白海洋后可调节海面阴影与海色。', (st) => !isNotTransp(st));
    this._addSlider(a1, { kind: 'shader', key: 'seaLandShadow', label: '陆地投海阴影', min: 0.0, max: 1.4, step: 0.02, visibleWhen: isNotTransp });
    this._addColor(a1, { kind: 'shader', key: 'waterColNorth', label: '极地深海色', format: 'rgb255', visibleWhen: isGradOcean });
    this._addColor(a1, { kind: 'shader', key: 'waterCol', label: '主海面颜色', format: 'rgb255', visibleWhen: isFullOcean });
    this._addColor(a1, { kind: 'shader', key: 'waterColMid', label: '中纬过渡色', format: 'rgb255', visibleWhen: isGradOcean });
    this._addColor(a1, { kind: 'shader', key: 'waterColSouth', label: '低纬暮海色', format: 'rgb255', visibleWhen: isGradOcean });
    this._addSlider(a1, { kind: 'basemapFilter', key: 'seaGradShift', label: '色带南北平移', min: -0.35, max: 0.35, step: 0.01, visibleWhen: isGradOcean });
    this._addColor(a1, { kind: 'shader', key: 'shelfCol', label: '浅海颜色', format: 'rgb255', visibleWhen: isFullOcean });
    this._addColor(a1, { kind: 'shader', key: 'waterRimCol', label: '近岸浅滩光色', format: 'rgb255', visibleWhen: isFullOcean });
    this._addSlider(a1, { kind: 'shader', key: 'seaShelf', label: '浅海范围', min: 0.0, max: 1.0, step: 0.02, visibleWhen: isFullOcean });
    this._addSlider(a1, { kind: 'shader', key: 'bathyMix', label: '真实水深比重', min: 0.0, max: 1.0, step: 0.02, visibleWhen: isFullOcean });
    this._addSlider(a1, { kind: 'shader', key: 'oceanRelief', label: '海底浮雕强弱', min: 0.0, max: 1.0, step: 0.02, visibleWhen: isFullOcean });
    this._addSlider(a1, { kind: 'shader', key: 'waterRimK', label: '近岸光强度', min: 0.0, max: 1.0, step: 0.02, visibleWhen: isFullOcean });
    this._addSlider(a1, { kind: 'shader', key: 'waterlines', label: '水波纹浓淡', min: 0.0, max: 1.0, step: 0.02, visibleWhen: isFullOcean });
    this._addSlider(a1, { kind: 'shader', key: 'seaBright', label: '海洋整体明暗', min: 0.5, max: 1.5, step: 0.02, visibleWhen: isFullOcean });

    // 2. 河流与湖泊高级
    const a2 = this._createSection(root, {
      id: 'adv-water',
      title: '河流与湖泊高级',
      open: false,
      resetItems: [
        { kind: 'config', key: 'wideRiverStyle' },
        { kind: 'look', key: 'river_alpha' },
        { kind: 'shader', key: 'riverRim' },
      ],
    });
    this._addSelect(a2, {
      kind: 'config', key: 'wideRiverStyle', label: '宽河道面样式',
      options: [
        ['lake_bank', '浅水蓝填色 + 细河岸线（百科推荐）'],
        ['solid', '同河流实心填充（石印 / 星图）'],
      ],
      visibleWhen: (st) => st.config?.showRivers !== false && st.config?.showWideRivers !== false,
    });
    this._addSlider(a2, { kind: 'look', key: 'river_alpha', label: '河流透明度', min: 0.0, max: 1.0, step: 0.02 });
    this._addColor(a2, { kind: 'shader', key: 'riverRim', label: '河岸浅晕色', format: 'rgb255' });

    // 3. 地形与海岸高级
    const a3 = this._createSection(root, {
      id: 'adv-terrain',
      title: '地形与海岸高级',
      open: false,
      resetItems: [
        { kind: 'look', key: 'terrain_bump' }, { kind: 'shader', key: 'reliefWarm' },
        { kind: 'look', key: 'base_dim' }, { kind: 'look', key: 'coast_seam' },
        { kind: 'shader', key: 'coastOutDark' },
      ],
    });
    this._addSlider(a3, { kind: 'look', key: 'terrain_bump', label: '山脊细节锐度', min: 0.0, max: 0.6, step: 0.02 });
    this._addSlider(a3, { kind: 'shader', key: 'reliefWarm', label: '山川冷暖光照', min: 0.0, max: 1.0, step: 0.02 });
    this._addSlider(a3, { kind: 'look', key: 'base_dim', label: '陆地底色明度', min: 0.45, max: 1.15, step: 0.02 });
    this._addSlider(a3, {
      label: '海岸线浓淡', min: 0.0, max: 1.0, step: 0.02,
      visibleWhen: (st) => st.config?.coastMode === 'a1',
      getCustom: (st) => {
        const s1 = getStyleValueAndDefault(st, 'look', 'coast_seam');
        const s2 = getStyleValueAndDefault(st, 'shader', 'coastOutDark');
        return {
          value: (Number(s1.value ?? 0.4) + Number(s2.value ?? 0.4)) * 0.5,
          defaultValue: (Number(s1.defaultValue ?? 0.4) + Number(s2.defaultValue ?? 0.4)) * 0.5,
          modified: s1.modified || s2.modified,
        };
      },
      setCustom: (st, v) => {
        st.lookOverrides.coast_seam = v;
        st.shaderOverrides.coastOutDark = v;
      },
      resetCustom: (st) => {
        delete st.lookOverrides.coast_seam;
        delete st.shaderOverrides.coastOutDark;
      },
    });

    // 4. 政区与边界高级
    const a4 = this._createSection(root, {
      id: 'adv-political',
      title: '政区与边界高级',
      open: false,
      resetItems: [
        { kind: 'look', key: 'country_saturation' }, { kind: 'look', key: 'country_brightness' },
        { kind: 'config', key: 'innerGlowPreset' }, { kind: 'shader', key: 'innerTint' },
        { kind: 'shader', key: 'innerWide' }, { kind: 'look', key: 'border_alpha' },
        { kind: 'shader', key: 'borderCore' }, { kind: 'shader', key: 'borderHalo' },
        { kind: 'look', key: 'prov_border_alpha' }, { kind: 'shader', key: 'borderProv' },
        { kind: 'look', key: 'pref_border_alpha' }, { kind: 'shader', key: 'borderPref' },
        { kind: 'look', key: 'cnty_border_alpha' }, { kind: 'shader', key: 'borderCnty' },
        { kind: 'config', key: 'occCustomColor' }, { kind: 'config', key: 'occDensity' },
        { kind: 'config', key: 'occAlpha' },
      ],
    });
    this._addSubHeading(a4, '政区色彩与水彩晕边');
    this._addSlider(a4, { kind: 'look', key: 'country_saturation', label: '政区饱和度', min: 0.3, max: 1.5, step: 0.02 });
    this._addSlider(a4, { kind: 'look', key: 'country_brightness', label: '政区明度', min: 0.6, max: 1.35, step: 0.02 });
    this._addSelect(a4, {
      kind: 'config', key: 'innerGlowPreset', label: '边缘晕染模式',
      options: [['off', '关闭晕边'], ['tight', '锐利细内边'], ['wide', '水彩宽晕边']],
      onCustomChange: (val) => {
        this.style.config.innerGlowPreset = val;
        delete this.style.shaderOverrides.innerTint;
        delete this.style.shaderOverrides.innerWide;
        this._commitChange();
      },
    });
    this._addSlider(a4, { kind: 'shader', key: 'innerTint', label: '晕边浓度', min: 0.0, max: 1.0, step: 0.02 });
    this._addSlider(a4, { kind: 'shader', key: 'innerWide', label: '宽晕扩散范围', min: 0.0, max: 1.0, step: 0.02 });

    this._addSubHeading(a4, '各级边界精调');
    this._addSlider(a4, { kind: 'look', key: 'border_alpha', label: '国界整体浓淡', min: 0.0, max: 1.8, step: 0.02 });
    this._addColor(a4, {
      kind: 'shader', key: 'borderCore', label: '夹心 / 发光核心色', format: 'rgb01',
      visibleWhen: (st) => st.config?.countryBorderStyle === 'glow' || st.config?.countryBorderStyle === 'double_cased',
    });
    this._addColor(a4, {
      kind: 'shader', key: 'borderHalo', label: '发光外晕色', format: 'rgb01',
      visibleWhen: (st) => st.config?.countryBorderStyle === 'glow',
    });
    this._addSlider(a4, { kind: 'look', key: 'prov_border_alpha', label: '省界透明度', min: 0.0, max: 1.0, step: 0.02 });
    this._addColor(a4, { kind: 'shader', key: 'borderProv', label: '省界颜色', format: 'rgb01' });
    this._addSlider(a4, { kind: 'look', key: 'pref_border_alpha', label: '府界透明度', min: 0.0, max: 1.0, step: 0.02 });
    this._addColor(a4, { kind: 'shader', key: 'borderPref', label: '府界颜色', format: 'rgb01' });
    this._addSlider(a4, { kind: 'look', key: 'cnty_border_alpha', label: '县界透明度', min: 0.0, max: 1.0, step: 0.02 });
    this._addColor(a4, { kind: 'shader', key: 'borderCnty', label: '县界颜色', format: 'rgb01' });

    this._addSubHeading(a4, '占领斜纹精调');
    this._addColor(a4, {
      kind: 'config', key: 'occCustomColor', label: '自定义斜纹色', format: 'hex',
      visibleWhen: (st) => st.config?.occColorMode === 'custom',
    });
    this._addSlider(a4, { kind: 'config', key: 'occDensity', label: '斜纹疏密', min: 0.2, max: 1.6, step: 0.05 });
    this._addSlider(a4, { kind: 'config', key: 'occAlpha', label: '斜纹浓淡', min: 0.15, max: 1.0, step: 0.02 });

    // 5. 文字与经纬网高级
    const a5 = this._createSection(root, {
      id: 'adv-labels',
      title: '文字与经纬网高级',
      open: false,
      resetItems: [
        { kind: 'config', key: 'labelCurve' }, { kind: 'config', key: 'labelSpacing' },
        { kind: 'config', key: 'labelShadow' }, { kind: 'config', key: 'labelStrokePreset' },
        { kind: 'config', key: 'labelStrokeWidth' }, { kind: 'config', key: 'labelStrokeMode' },
        { kind: 'config', key: 'labelStrokeColor' }, { kind: 'shader', key: 'gridAlpha' },
        { kind: 'shader', key: 'gridCol' },
      ],
    });
    this._addSlider(a5, { kind: 'config', key: 'labelCurve', label: '国名弯曲弧度', min: 0.0, max: 1.8, step: 0.05 });
    this._addSlider(a5, { kind: 'config', key: 'labelSpacing', label: '国名字距舒展', min: 0.5, max: 1.8, step: 0.05 });
    this._addSlider(a5, { kind: 'config', key: 'labelShadow', label: '文字立体投影', min: 0.0, max: 1.6, step: 0.05 });
    this._addSelect(a5, {
      kind: 'config', key: 'labelStrokePreset', label: '描边预设',
      options: Object.entries(LABEL_STROKE_PRESETS).map(([k, v]) => [k, v.label]),
    });
    this._addSlider(a5, {
      kind: 'config', key: 'labelStrokeWidth', label: '描边粗细倍率', min: 0.0, max: 2.0, step: 0.05,
      visibleWhen: (st) => st.config?.labelStrokePreset !== 'none',
    });
    this._addSelect(a5, {
      kind: 'config', key: 'labelStrokeMode', label: '描边颜色',
      options: [['auto', '跟随明暗自动'], ['custom', '自定义颜色']],
      visibleWhen: (st) => st.config?.labelStrokePreset !== 'none' && Number(st.config?.labelStrokeWidth ?? 1) > 0.01,
    });
    this._addColor(a5, {
      kind: 'config', key: 'labelStrokeColor', label: '自定义描边色', format: 'hex',
      visibleWhen: (st) => st.config?.labelStrokePreset !== 'none' && st.config?.labelStrokeMode === 'custom' && Number(st.config?.labelStrokeWidth ?? 1) > 0.01,
    });
    this._addSlider(a5, { kind: 'shader', key: 'gridAlpha', label: '经纬网透明度', min: 0.0, max: 0.6, step: 0.02 });
    this._addColor(a5, { kind: 'shader', key: 'gridCol', label: '经纬网颜色', format: 'rgb255' });
  }

  syncUI() {
    const th = getTheme(this.style.baseThemeId);
    const sel = document.getElementById('themeSelect');
    if (sel) sel.value = this.style.baseThemeId;
    const desc = document.getElementById('themeDesc');
    if (desc) desc.textContent = th.desc;

    document.querySelectorAll('#themeCardGrid .theme-card').forEach((card) => {
      card.classList.toggle('active', !this.activeCustomId && card.dataset.themeId === this.style.baseThemeId);
    });
    this._renderCustomStyles();

    for (const fn of this.bindings) fn();

    const modCount = countStyleModifications(this.style);
    const badge = document.getElementById('styleModCount');
    if (badge) {
      badge.textContent = modCount > 0 ? `已改 ${modCount} 项` : '默认';
      badge.classList.toggle('has-mods', modCount > 0);
    }
  }
}
